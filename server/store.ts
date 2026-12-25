import { DatabaseSync } from 'node:sqlite'
import type { Attempt, Recovery, Audit, Delivery, Log, Page, Run, Transaction } from '../shared/model.js'
import { diagnose, type Group } from '../shared/findings.js'
import { measure } from './plan.js'

export class Store {
  db: DatabaseSync
  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS runs (id INTEGER PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tx (id TEXT PRIMARY KEY, runId INTEGER REFERENCES runs(id), json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS by_run ON tx(runId);
      CREATE TABLE IF NOT EXISTS log (id INTEGER PRIMARY KEY, txId TEXT REFERENCES tx(id), runId INTEGER, eventId TEXT, type TEXT, attempt TEXT);
      CREATE INDEX IF NOT EXISTS log_tx ON log(txId);
      CREATE INDEX IF NOT EXISTS log_run ON log(runId);
      CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY, at INTEGER, action TEXT, runId INTEGER, detail TEXT);
      CREATE TABLE IF NOT EXISTS originals (txId TEXT PRIMARY KEY REFERENCES tx(id), json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS recoveries (id INTEGER PRIMARY KEY, runId INTEGER REFERENCES runs(id), json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS recovery_run ON recoveries(runId);
      CREATE TABLE IF NOT EXISTS dead (eventId TEXT PRIMARY KEY, txId TEXT REFERENCES tx(id), runId INTEGER, type TEXT, attempt TEXT);
    `)
    for (const run of this.runs().filter((r) => r.verdict === 'Running')) {
      const txs = this.transactions(run.id)
      for (const tx of txs.filter((t) => t.verdict === 'Running')) {
        for (const e of tx.events.filter((e) => !e.done)) {
          e.dead = e.done = true
          this.record(tx, e, {
            at: Date.now(),
            kind: 'withheld',
            sequence: Math.max(0, ...e.attempts.map((a) => a.sequence ?? 0)) + 1,
            ms: 0,
            code: 0,
            error: 'Worker interrupted',
          })
        }
        tx.verdict = 'Interrupted'
        tx.issues = ['Worker interrupted before completion']
        this.save(tx)
      }
      run.verdict = 'Interrupted'
      run.ended = Date.now()
      run.stats = measure(txs, run.stats.peak, 0)
      this.update(run)
      this.audit(run.id, 'Run interrupted', 'Unfinished events moved to the dead letter queue.')
    }
  }
  nextId() {
    return Number(this.db.prepare('SELECT coalesce(max(id),0)+1 AS next FROM runs').get()!.next)
  }
  atomic(fn: () => void) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      fn()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  private loadRun(row: { json: unknown }): Run {
    const run = JSON.parse(String(row.json)) as Run
    const recovery = this.db
      .prepare(
        "SELECT json_remove(json,'$.transaction') AS summary FROM recoveries WHERE runId=? ORDER BY id DESC LIMIT 1",
      )
      .get(run.id)
    if (recovery) run.recovery = JSON.parse(String(recovery.summary))
    return run
  }
  history(run: number): Recovery[] {
    return this.db
      .prepare('SELECT json FROM recoveries WHERE runId=? ORDER BY id')
      .all(run)
      .map((row) => JSON.parse(String(row.json)))
  }
  originalTransactions(run: number): Transaction[] {
    return this.db
      .prepare(
        'SELECT coalesce(originals.json,tx.json) AS json FROM tx LEFT JOIN originals ON tx.id=originals.txId WHERE runId=? ORDER BY tx.rowid',
      )
      .all(run)
      .map((row) => JSON.parse(String(row.json)))
  }
  runs(): Run[] {
    return this.db
      .prepare('SELECT json FROM runs ORDER BY id DESC')
      .all()
      .map((row) => this.loadRun(row as { json: unknown }))
  }
  run(id: number): Run | undefined {
    const row = this.db.prepare('SELECT json FROM runs WHERE id=?').get(id)
    if (row) return this.loadRun(row as { json: unknown })
  }
  tx(id: string): Transaction | undefined {
    const row = this.db.prepare('SELECT json FROM tx WHERE id=?').get(id)
    if (row) return JSON.parse(String(row.json))
  }
  original(id: string): Transaction | undefined {
    const row = this.db.prepare('SELECT json FROM originals WHERE txId=?').get(id)
    if (row) return JSON.parse(String(row.json))
  }
  transactions(run: number): Transaction[] {
    return this.db
      .prepare('SELECT json FROM tx WHERE runId=? ORDER BY rowid')
      .all(run)
      .map((row) => JSON.parse(String(row.json)))
  }
  update(run: Run) {
    this.db.prepare('UPDATE runs SET json=? WHERE id=?').run(JSON.stringify(run), run.id)
  }
  save(tx: Transaction) {
    this.db.prepare('UPDATE tx SET json=? WHERE id=?').run(JSON.stringify(tx), tx.id)
  }
  insert(run: Run, txs: Transaction[]) {
    this.atomic(() => {
      this.db.prepare('INSERT INTO runs VALUES (?,?)').run(run.id, JSON.stringify(run))
      const add = this.db.prepare('INSERT INTO tx VALUES (?,?,?)')
      for (const tx of txs) add.run(tx.id, tx.runId, JSON.stringify(tx))
      this.audit(
        run.id,
        'Simulation started',
        run.config.target + ' / ' + run.config.scenario + ' × ' + txs.length,
      )
    })
  }
  record(tx: Transaction, e: Delivery, a: Attempt) {
    e.attempts.push(a)
    this.atomic(() => this.writeAttempt(tx, e, a))
  }
  recover(tx: Transaction, e: Delivery, a: Attempt, entry: Recovery) {
    this.atomic(() => {
      this.db.prepare('INSERT OR IGNORE INTO originals SELECT id,json FROM tx WHERE id=?').run(tx.id)
      this.writeAttempt(tx, e, a)
      this.db.prepare('INSERT INTO recoveries(runId,json) VALUES (?,?)').run(tx.runId, JSON.stringify(entry))
      this.audit(tx.runId, 'Replay finished', e.payload.id + ' • ' + (a.error ?? a.code))
    })
  }
  private writeAttempt(tx: Transaction, e: Delivery, a: Attempt) {
    const args = [e.payload.id, tx.id, tx.runId, e.payload.type, JSON.stringify(a)] as const
    this.save(tx)
    this.db.prepare('INSERT INTO log (eventId,txId,runId,type,attempt) VALUES (?,?,?,?,?)').run(...args)
    if (e.dead) this.db.prepare('INSERT OR REPLACE INTO dead VALUES (?,?,?,?,?)').run(...args)
    else if (e.done) this.db.prepare('DELETE FROM dead WHERE eventId=?').run(e.payload.id)
  }
  audit(id: number, action: string, detail: string) {
    this.db
      .prepare('INSERT INTO audit (at,action,runId,detail) VALUES (?,?,?,?)')
      .run(Date.now(), action, id, detail)
  }
  findings() {
    const groups = new Map<string, Group>()
    const rows = this.db.prepare(
      "SELECT tx.json, json_extract(runs.json,'$.started') AS started,json_extract(runs.json,'$.config.target') AS target FROM tx JOIN runs ON tx.runId=runs.id WHERE json_array_length(tx.json,'$.issues')>0 OR json_extract(tx.json,'$.inconclusive') IS NOT NULL OR EXISTS(SELECT 1 FROM log WHERE log.txId=tx.id AND json_extract(attempt,'$.ms')>500 AND json_extract(attempt,'$.code')>0) ORDER BY tx.rowid DESC",
    )
    for (const row of rows.iterate()) {
      const tx: Transaction = JSON.parse(String(row.json))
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
            target: row.target as Group['target'],
            started: Number(row.started),
            scenario: tx.scenario,
          })
      }
    }
    return [...groups.values()]
  }
  deadCount() {
    return Number(this.db.prepare('SELECT count(*) AS n FROM dead').get()!.n)
  }
  page(
    table: 'tx' | 'dead' | 'log' | 'audit',
    run: number,
    q: string,
    offset: number,
  ): Page<Transaction | Log | Audit> {
    const field = {
      tx: "id||' '||json_extract(json,'$.scenario')||' '||json_extract(json,'$.verdict')||' '||coalesce(json_extract(json,'$.actual.state'),'')",
      dead: "txId||' '||eventId||' '||type||' '||attempt",
      log: "txId||' '||eventId||' '||type||' '||attempt",
      audit: "action||' '||detail",
    }[table]
    const args: (string | number)[] = []
    let from = ' FROM ' + table + ' WHERE 1=1'
    if (run) {
      from += ' AND runId=?'
      args.push(run)
    }
    if (table === 'tx' && q.startsWith('state:')) {
      from += " AND json_extract(json,'$.actual.state')=?"
      args.push(q.slice(6))
    } else if (q) {
      from += ' AND instr(lower(' + field + '),lower(?))>0'
      args.push(q)
    }
    const total = Number(this.db.prepare('SELECT count(*) AS n' + from).get(...args)!.n)
    const rows = this.db
      .prepare('SELECT *' + from + ' ORDER BY rowid DESC LIMIT 20 OFFSET ?')
      .all(...args, offset)
    return {
      total,
      rows: rows.map((r) =>
        table === 'tx'
          ? JSON.parse(String(r.json))
          : table === 'audit'
            ? r
            : { ...r, attempt: JSON.parse(String(r.attempt)), dead: table === 'dead' },
      ),
    }
  }
}
