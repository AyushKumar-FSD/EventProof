import type { Pool, PoolClient } from 'pg'
import type { Attempt, Audit, Delivery, Log, Page, Recovery, Run, Transaction } from '../shared/model.js'
import { diagnose, type Group } from '../shared/findings.js'
import { measure } from './plan.js'
import type { Payment } from '../shared/model.js'
import { emptyAccount, effect, transition, type Account } from './ledger.js'

export async function atomic<T>(db: Pool, fn: (client: PoolClient) => Promise<T>) {
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    const value = await fn(client)
    await client.query('COMMIT')
    return value
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

// Public installations run one API process and multiple independent queue workers.
export async function migrate(db: Pool) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS ep_guests (
      owner text PRIMARY KEY, expires timestamptz NOT NULL);
    CREATE TABLE IF NOT EXISTS ep_runs (
      owner text REFERENCES ep_guests ON DELETE CASCADE, run int, data jsonb NOT NULL,
      PRIMARY KEY (owner,run));
    CREATE TABLE IF NOT EXISTS ep_tx (
      owner text, run int, id text, seq bigserial, data jsonb NOT NULL, original jsonb,
      PRIMARY KEY(owner,id), FOREIGN KEY(owner,run) REFERENCES ep_runs ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS ep_log (
      owner text, run int, seq bigserial PRIMARY KEY, data jsonb NOT NULL,
      FOREIGN KEY(owner,run) REFERENCES ep_runs ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS ep_log_owner ON ep_log(owner,run);
    CREATE TABLE IF NOT EXISTS ep_audit (
      owner text, run int, seq bigserial PRIMARY KEY, data jsonb NOT NULL,
      FOREIGN KEY(owner,run) REFERENCES ep_runs ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS ep_audit_owner ON ep_audit(owner,run);
    CREATE TABLE IF NOT EXISTS ep_recovery (
      owner text, run int, seq bigserial PRIMARY KEY, data jsonb NOT NULL,
      FOREIGN KEY(owner,run) REFERENCES ep_runs ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS ep_rec_owner ON ep_recovery(owner,run);
    CREATE TABLE IF NOT EXISTS ep_payments (
      owner text REFERENCES ep_guests ON DELETE CASCADE, id text, data jsonb NOT NULL,
      PRIMARY KEY(owner,id));
  `)
}

const runs = `SELECT data, (SELECT rec.data - 'transaction' FROM ep_recovery rec
  WHERE rec.owner=r.owner AND rec.run=r.run ORDER BY seq DESC LIMIT 1) AS recovery
  FROM ep_runs r WHERE owner=$1`
const dead = `SELECT seq,run,jsonb_build_object('txId',id,'runId',run,'eventId',evt#>>'{payload,id}',
  'type',evt#>>'{payload,type}','attempt',evt->'attempts'->-1,'dead',true) AS data
  FROM ep_tx CROSS JOIN LATERAL jsonb_array_elements(data->'events') evt
  WHERE owner=$1 AND evt->>'dead'='true'`

export class PgStore {
  private last = 0
  constructor(
    readonly pool: Pool,
    readonly owner: string,
  ) {}
  async outcome(id: string) {
    const [row] = await this.rows('SELECT data FROM ep_payments WHERE owner=$1 AND id=$2', id)
    return effect(row?.data.account ?? emptyAccount())
  }
  async apply(p: Payment, safe: boolean, fault: string) {
    const id = p.data.transactionId
    return atomic(this.pool, async (db) => {
      // Lock even the first delivery, before a row exists for this payment.
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [this.owner + id])
      const { rows } = await db.query('SELECT data FROM ep_payments WHERE owner=$1 AND id=$2', [
        this.owner,
        id,
      ])
      const { account, claims }: { account: Account; claims: string[] } = rows[0]?.data ?? {
        account: emptyAccount(),
        claims: [],
      }
      const claimed = claims.includes(p.id)
      const t = transition(account, claimed, p, safe, fault)
      if (!t.rollback) {
        if (t.claim && !claimed) claims.push(p.id)
        await db.query(
          'INSERT INTO ep_payments VALUES($1,$2,$3) ON CONFLICT(owner,id) DO UPDATE SET data=excluded.data',
          [this.owner, id, { account: t.next, claims }],
        )
      }
      return t.result
    })
  }
  private async rows(sql: string, ...args: unknown[]) {
    return (await this.pool.query(sql, [this.owner, ...args])).rows
  }
  async restore() {
    const items = await this.runs()
    this.last = items[0]?.id ?? 0
    for (const run of items.filter((r) => r.verdict === 'Running')) {
      const txs = await this.transactions(run.id)
      for (const tx of txs.filter((t) => t.verdict === 'Running')) {
        for (const e of tx.events.filter((e) => !e.done)) {
          e.dead = e.done = true
          await this.record(tx, e, {
            at: Date.now(),
            kind: 'withheld',
            ms: 0,
            code: 0,
            error: 'Worker interrupted',
            sequence: 1 + Math.max(0, ...e.attempts.map((a) => a.sequence ?? 0)),
          })
        }
        tx.verdict = 'Interrupted'
        tx.issues = ['Worker interrupted before completion']
        await this.save(tx)
      }
      run.verdict = 'Interrupted'
      run.ended = Date.now()
      run.stats = measure(txs, run.stats.peak, 0)
      await this.update(run)
      await this.audit(run.id, 'Run interrupted', 'Unfinished events moved to the dead letter queue.')
    }
  }
  nextId() {
    return ++this.last
  }
  async runs(): Promise<Run[]> {
    return (await this.rows(runs + ' ORDER BY run DESC')).map((row) =>
      row.recovery ? { ...row.data, recovery: row.recovery } : row.data,
    )
  }
  async run(id: number): Promise<Run | undefined> {
    const [row] = await this.rows(runs + ' AND run=$2', id)
    return row?.recovery ? { ...row.data, recovery: row.recovery } : row?.data
  }
  async tx(id: string): Promise<Transaction | undefined> {
    return (await this.rows('SELECT data FROM ep_tx WHERE owner=$1 AND id=$2', id))[0]?.data
  }
  async original(id: string): Promise<Transaction | undefined> {
    return (
      (await this.rows('SELECT original FROM ep_tx WHERE owner=$1 AND id=$2', id))[0]?.original ?? undefined
    )
  }
  async transactions(run: number): Promise<Transaction[]> {
    return (await this.rows('SELECT data FROM ep_tx WHERE owner=$1 AND run=$2 ORDER BY seq', run)).map(
      (r) => r.data,
    )
  }
  async originalTransactions(run: number): Promise<Transaction[]> {
    return (
      await this.rows(
        'SELECT coalesce(original,data) AS data FROM ep_tx WHERE owner=$1 AND run=$2 ORDER BY seq',
        run,
      )
    ).map((r) => r.data)
  }
  async history(run: number): Promise<Recovery[]> {
    return (await this.rows('SELECT data FROM ep_recovery WHERE owner=$1 AND run=$2 ORDER BY seq', run)).map(
      (r) => r.data,
    )
  }
  async audit(runId: number, action: string, detail: string, db: Pool | PoolClient = this.pool) {
    await db.query('INSERT INTO ep_audit(owner,run,data) VALUES($1,$2,$3)', [
      this.owner,
      runId,
      { runId, action, detail, at: Date.now() },
    ])
  }
  async insert(run: Run, txs: Transaction[]) {
    await atomic(this.pool, async (db) => {
      await db.query('INSERT INTO ep_runs VALUES($1,$2,$3)', [this.owner, run.id, run])
      await db.query(
        `INSERT INTO ep_tx(owner,run,id,data) SELECT $1,$2,tx->>'id',tx FROM jsonb_array_elements($3) tx`,
        [this.owner, run.id, JSON.stringify(txs)],
      )
      await this.audit(
        run.id,
        'Simulation started',
        run.config.target + ' / ' + run.config.scenario + ' × ' + txs.length,
        db,
      )
    })
  }
  async update(run: Run) {
    await this.rows('UPDATE ep_runs SET data=$3 WHERE owner=$1 AND run=$2', run.id, run)
  }
  async save(tx: Transaction) {
    await this.rows('UPDATE ep_tx SET data=$3 WHERE owner=$1 AND id=$2', tx.id, tx)
  }
  private async write(tx: Transaction, e: Delivery, a: Attempt, entry?: Recovery) {
    await atomic(this.pool, async (db) => {
      // Lock before serializing the current transaction, including simultaneous copies.
      await db.query('SELECT 1 FROM ep_tx WHERE owner=$1 AND id=$2 FOR UPDATE', [this.owner, tx.id])
      await db.query(
        `UPDATE ep_tx SET original=CASE WHEN $4 THEN coalesce(original,data) ELSE original END,
        data=$3 WHERE owner=$1 AND id=$2`,
        [this.owner, tx.id, tx, !!entry],
      )
      const log: Log = {
        txId: tx.id,
        eventId: e.payload.id,
        runId: tx.runId,
        type: e.payload.type,
        attempt: a,
        dead: false,
      }
      await db.query('INSERT INTO ep_log(owner,run,data) VALUES($1,$2,$3)', [this.owner, tx.runId, log])
      if (entry) {
        await db.query('INSERT INTO ep_recovery(owner,run,data) VALUES($1,$2,$3)', [
          this.owner,
          tx.runId,
          entry,
        ])
        await this.audit(tx.runId, 'Replay finished', e.payload.id + ' • ' + (a.error ?? a.code), db)
      }
    })
  }
  record(tx: Transaction, e: Delivery, a: Attempt) {
    e.attempts.push(a)
    return this.write(tx, e, a)
  }
  recover(tx: Transaction, e: Delivery, a: Attempt, entry: Recovery) {
    return this.write(tx, e, a, entry)
  }
  async findings() {
    const groups = new Map<string, Group>()
    const rows = await this
      .rows(`SELECT t.data,r.data->'config'->>'target' AS target,r.data->'started' AS started
      FROM ep_tx t JOIN ep_runs r USING(owner,run) WHERE owner=$1 ORDER BY t.seq DESC`)
    for (const row of rows) {
      const tx: Transaction = row.data
      for (const finding of diagnose(tx)) {
        const key = tx.runId + '-' + tx.scenario + '-' + finding.title
        const prev = groups.get(key)
        if (prev) prev.count++
        else
          groups.set(key, {
            ...finding,
            count: 1,
            txId: tx.id,
            runId: tx.runId,
            target: row.target,
            started: row.started,
            scenario: tx.scenario,
          })
      }
    }
    return [...groups.values()]
  }
  async deadCount() {
    return (await this.rows('SELECT count(*)::int AS n FROM (' + dead + ') d'))[0].n as number
  }
  async page(
    table: 'tx' | 'log' | 'dead' | 'audit',
    run: number,
    q: string,
    offset: number,
  ): Promise<Page<Transaction | Log | Audit>> {
    const source = {
      dead,
      tx: 'SELECT seq,run,data FROM ep_tx WHERE owner=$1',
      log: 'SELECT seq,run,data FROM ep_log WHERE owner=$1',
      audit: "SELECT seq,run,data||jsonb_build_object('id',seq) AS data FROM ep_audit WHERE owner=$1",
    }[table]
    const state = table === 'tx' && q.startsWith('state:')
    const filter = state ? "data#>>'{actual,state}'=$3" : 'strpos(lower(data::text),lower($3))>0'
    const [result] = await this.rows(
      `WITH selected AS (SELECT seq,data FROM (${source}) items
      WHERE ($2::bigint=0 OR run=$2) AND ${filter})
      SELECT count(*)::int AS total,(SELECT jsonb_agg(data ORDER BY seq DESC) FROM
      (SELECT seq,data FROM selected ORDER BY seq DESC LIMIT 20 OFFSET $4) p) AS rows FROM selected`,
      run,
      state ? q.slice(6) : q,
      offset,
    )
    return { total: result.total, rows: result.rows ?? [] }
  }
}
