import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Attempt, Config, Delivery, Run, Transaction } from '../shared/model.js'
import { ok, rejected, negative } from '../shared/model.js'
import { evaluate, measure, plan, UserError, validate } from './plan.js'
import { endpoint, readBody, receipt, sample, sign, now } from './webhook.js'
import { Store } from './store.js'

type Demo = Awaited<ReturnType<typeof sample>>
type Custom = ReturnType<typeof endpoint>

export class Engine {
  busy = false
  active = 0
  peak = 0
  sequence = 0
  constructor(
    readonly store: Store,
    readonly demo: Demo,
    readonly custom: Custom,
    readonly changed = () => {},
  ) {}
  async send(c: Config, tx: Transaction, e: Delivery, kind: Attempt['kind']): Promise<Attempt> {
    const custom = c.target === 'custom' ? this.custom : undefined
    const url = custom?.url ?? this.demo.url + '/' + c.target
    const body = JSON.stringify(e.payload)
    const probe = e.probe ?? (tx.scenario === 'invalid' ? 'wrong key' : undefined)
    const key = probe === 'wrong key' ? randomBytes(32) : (custom?.key ?? this.demo.key)
    const fault = kind === 'initial' || (kind === 'retry' && tx.scenario === 'outage') ? tx.scenario : ''
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'x-correlation-id': tx.id,
      'x-eventproof-run': String(tx.runId),
      ...sign(
        key,
        e.payload.id,
        probe === 'modified body' ? body + ' ' : body,
        now() - (probe === 'expired' ? 600 : 0),
      ),
    }
    if (probe === 'missing signature') delete headers['webhook-signature']
    if (!custom) {
      headers['x-demo-token'] = this.demo.token
      headers['x-fault'] = fault
    }
    const signal = AbortSignal.timeout(fault === 'timeout' ? 300 : 3000)
    const a: Attempt = { kind, sequence: ++this.sequence, probe, at: Date.now(), ms: 0, code: 0 }
    const start = performance.now()
    this.peak = Math.max(this.peak, ++this.active)
    try {
      const res = await fetch(url, { method: 'POST', body, headers, redirect: 'manual', signal })
      a.code = res.status
      const processing = res.headers.get('x-receiver-ms')
      if (!custom && processing) a.receiverMs = Number(processing)
      if (res.status === 429) {
        const retry = res.headers.get('retry-after')
        if (retry) {
          const delay = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()
          if (Number.isFinite(delay)) a.retryAfter = Math.max(0, delay)
        }
      }
      if (res.status === 500 && !custom && this.demo.outcome(tx.id).orders > 0) a.committedBeforeError = true
      if (res.body) {
        try {
          const raw = await readBody(res.body)
          if (ok(a) && raw) a.result = receipt(JSON.parse(raw))
        } catch {
          if (signal.aborted) throw new Error('Timeout')
          a.error = 'No usable receipt'
        }
      }
      if (!ok(a)) a.error = negative(probe) && rejected(a) ? 'Signature rejected' : 'HTTP ' + a.code
    } catch {
      a.code = 0
      a.error = signal.aborted ? 'Request timed out' : 'Network error'
    } finally {
      this.active--
      a.ms = +(performance.now() - start).toFixed(2)
    }
    return a
  }

  async deliver(c: Config, tx: Transaction, e: Delivery) {
    const scenario = tx.scenario
    if (e.payload.data.version === 2) {
      if (scenario === 'delayed' || scenario === 'stuck') await sleep(c.delay)
      if (scenario === 'missing' || scenario === 'stuck') {
        e.dead = e.done = true
        this.store.record(tx, e, {
          kind: 'withheld',
          sequence: ++this.sequence,
          at: Date.now(),
          code: 0,
          ms: 0,
          error: 'Webhook withheld',
        })
        return
      }
    }
    const copies = scenario === 'duplicate' ? 2 : scenario === 'concurrent' ? c.copies : 1
    let finished = 0,
      accepted = false
    const one = async (i: number) => {
      let wait = 0
      for (let n = 0; n <= c.retries; n++) {
        if (n) await sleep(wait)
        const a = await this.send(c, tx, e, n ? 'retry' : i ? 'duplicate' : 'initial')
        if (wait) a.waitMs = wait
        wait = Math.max(c.backoff * (c.policy === 'fixed' ? 1 : 2 ** n), a.retryAfter ?? 0)
        const retry =
          wait <= 10000 && n < c.retries && (!a.code || a.code >= 500 || [408, 429].includes(a.code))
        if (ok(a) || (negative(e.probe) && rejected(a))) accepted = true
        if (!retry && ++finished === copies) {
          e.done = true
          e.dead = !accepted
        }
        this.store.record(tx, e, a)
        this.changed()
        if (!retry) break
      }
    }
    if (scenario === 'concurrent') await Promise.all(Array.from({ length: copies }, (_, i) => one(i)))
    else for (let i = 0; i < copies; i++) await one(i)
  }

  async assess(c: Config, tx: Transaction) {
    const lookup = c.target === 'custom' ? this.custom?.verifyUrl : undefined
    let outcome = c.target === 'custom' ? undefined : this.demo.outcome(tx.id)
    tx.verification = outcome ? 'ledger' : 'receipts'
    if (lookup) {
      const body = JSON.stringify({ test: true, transactionId: tx.id })
      try {
        const res = await fetch(lookup, {
          method: 'POST',
          body,
          headers: {
            'content-type': 'application/json',
            'x-correlation-id': tx.id,
            ...sign(this.custom!.key, 'check_' + tx.id, body),
          },
          redirect: 'manual',
          signal: AbortSignal.timeout(3000),
        })
        if (res.ok && res.body) {
          const raw = JSON.parse(await readBody(res.body))
          const result = receipt(raw)
          if (result && raw.transactionId === tx.id) outcome = result
        } else await res.body?.cancel()
      } catch {
        /* An unavailable lookup cannot certify the transaction. */
      }
      tx.verification = outcome ? 'lookup' : 'unavailable'
    }
    evaluate(tx, outcome, !!lookup)
  }

  start(input: unknown) {
    if (this.busy) throw new UserError('Another simulation or replay is running.')
    const config = validate(input, !!this.custom)
    const id = Number(this.store.db.prepare('SELECT coalesce(max(id),0)+1 AS next FROM runs').get()!.next)
    const txs = Array.from({ length: config.count }, (_, i) => plan(config, id, i))
    const run: Run = {
      id,
      config,
      started: Date.now(),
      stats: measure(txs, 0, 0),
      verdict: 'Running',
      verificationUrl: config.target === 'custom' ? this.custom?.verifyUrl : undefined,
      endpoint: config.target === 'custom' ? this.custom!.url : undefined,
    }
    this.store.insert(run, txs)
    this.busy = true
    this.peak = 0
    this.changed()
    const done = this.execute(run, txs).finally(() => {
      this.busy = false
      this.changed()
    })
    return { run, done }
  }

  private async execute(run: Run, txs: Transaction[]) {
    const c = run.config
    let cursor = 0,
      updated = performance.now()
    const worker = async () => {
      while (cursor < txs.length) {
        const tx = txs[cursor++]
        if (tx.scenario === 'refundRace') {
          await this.deliver(c, tx, tx.events[0])
          await Promise.all(tx.events.slice(1).map((e) => this.deliver(c, tx, e)))
        } else for (const e of tx.events) await this.deliver(c, tx, e)
        await this.assess(c, tx)
        this.store.save(tx)
        if (performance.now() - updated > 200) {
          updated = performance.now()
          this.summarize(run, txs, false)
        }
      }
    }
    const width =
      c.scenario === 'refundRace'
        ? Math.min(8, c.concurrency)
        : c.scenario === 'concurrent'
          ? Math.min(c.concurrency, Math.floor((c.target === 'custom' ? 4 : 16) / c.copies))
          : c.concurrency
    const results = await Promise.allSettled(Array.from({ length: width }, worker))
    const failed = results.find((r) => r.status === 'rejected')
    if (failed) throw failed.reason
    run.ended = Date.now()
    this.summarize(run, txs, true)
    this.store.audit(run.id, 'Simulation finished', run.verdict + ' • ' + run.stats.issues + ' issues')
    return run
  }
  summarize(run: Run, txs: Transaction[], finished: boolean) {
    const s = measure(
      txs,
      Math.max(this.peak, run.stats.peak),
      Math.max(1, (run.ended ?? Date.now()) - run.started) / 1000,
    )
    run.stats = s
    if (finished)
      run.verdict = s.issues
        ? 'Failed'
        : txs.some((t) => t.verdict === 'Unverified')
          ? 'Unverified'
          : 'Passed'
    this.store.update(run)
    this.changed()
  }

  async replay(id: string, eventId: string, authorized: boolean) {
    if (this.busy) throw new UserError('Another simulation or replay is running.')
    const tx = this.store.tx(id)
    const e = tx?.events.find((item) => item.payload.id === eventId)
    if (!tx || !e) throw new UserError('Unknown event.')
    const run = this.store.run(tx.runId)!
    if (
      run.config.target === 'custom' &&
      (!authorized ||
        !this.custom ||
        this.custom.url !== run.endpoint ||
        this.custom.verifyUrl !== run.verificationUrl)
    )
      throw new UserError('The original authorized destination is required.')
    this.busy = true
    this.peak = 0
    try {
      this.store.audit(run.id, 'Replay started', eventId)
      this.sequence = Math.max(
        this.sequence,
        ...tx.events.flatMap((e) => e.attempts.map((a) => a.sequence ?? 0)),
      )
      const a = await this.send(run.config, tx, e, 'replay')
      e.done = true
      if (ok(a) || (negative(a.probe) && rejected(a))) e.dead = false
      else if (!e.attempts.some(ok)) e.dead = true
      e.attempts.push(a)
      await this.assess(run.config, tx)
      const current = this.store.transactions(run.id).map((t) => (t.id === tx.id ? tx : t))
      const stats = measure(current, run.stats.peak, 0)
      stats.rps = run.stats.rps
      const verdict = stats.issues
        ? 'Failed'
        : current.some((t) => t.verdict === 'Unverified')
          ? 'Unverified'
          : 'Passed'
      this.store.recover(tx, e, a, { txId: id, eventId, at: Date.now(), verdict, stats, transaction: tx })
      return tx
    } finally {
      this.busy = false
      this.changed()
    }
  }
}
