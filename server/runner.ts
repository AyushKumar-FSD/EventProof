import type { Attempt, Config, Delivery, Run, Transaction } from '../shared/model.js'
import { ok, rejected, negative } from '../shared/model.js'
import { measure, plan, UserError, validate } from './plan.js'
import type { Store } from './store.js'
import type { PgStore } from './postgres.js'

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export abstract class Runner<
  Destination extends { url: string; verifyUrl?: string } | undefined,
  S extends Store | PgStore = Store,
> {
  busy = false
  active = 0
  peak = 0
  sequence = 0
  constructor(
    readonly store: S,
    readonly custom: Destination,
    readonly changed = () => {},
  ) {}
  abstract send(c: Config, tx: Transaction, e: Delivery, kind: Attempt['kind']): Promise<Attempt>
  abstract assess(c: Config, tx: Transaction): Promise<void>
  async deliver(c: Config, tx: Transaction, e: Delivery) {
    const scenario = tx.scenario
    if (e.payload.data.version === 2) {
      if (scenario === 'delayed' || scenario === 'stuck') await sleep(c.delay)
      if (scenario === 'missing' || scenario === 'stuck') {
        e.dead = e.done = true
        await this.store.record(tx, e, {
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
        await this.store.record(tx, e, a)
        this.changed()
        if (!retry) break
      }
    }
    if (scenario === 'concurrent') await Promise.all(Array.from({ length: copies }, (_, i) => one(i)))
    else for (let i = 0; i < copies; i++) await one(i)
  }

  async compare(body: unknown) {
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      ('target' in body && body.target === 'custom')
    )
      throw new UserError('Compare the two local receivers only.')
    const faulty = await this.start({ ...body, target: 'faulty' }).done
    const fixed = await this.start({ ...body, target: 'fixed' }).done
    return [faulty, fixed]
  }
  start(input: unknown) {
    if (this.busy) throw new UserError('Another simulation or replay is running.')
    const config = validate(input, !!this.custom)
    const id = this.store.nextId()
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
    const ready = Promise.resolve(this.store.insert(run, txs))
    this.busy = true
    this.peak = 0
    this.changed()
    const done = ready
      .then(() => this.execute(run, txs))
      .finally(() => {
        this.busy = false
        this.changed()
      })
    return { run, done, ready }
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
        await this.store.save(tx)
        if (performance.now() - updated > 200) {
          updated = performance.now()
          await this.summarize(run, txs, false)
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
    await this.summarize(run, txs, true)
    await this.store.audit(run.id, 'Simulation finished', run.verdict + ' • ' + run.stats.issues + ' issues')
    return run
  }
  async summarize(run: Run, txs: Transaction[], finished: boolean) {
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
    await this.store.update(run)
    this.changed()
  }

  async replay(id: string, eventId: string, authorized: boolean) {
    if (this.busy) throw new UserError('Another simulation or replay is running.')
    this.busy = true
    try {
      const tx = await this.store.tx(id)
      const e = tx?.events.find((item) => item.payload.id === eventId)
      if (!tx || !e) throw new UserError('Unknown event.')
      const run = (await this.store.run(tx.runId))!
      if (
        run.config.target === 'custom' &&
        (!authorized ||
          !this.custom ||
          this.custom.url !== run.endpoint ||
          this.custom.verifyUrl !== run.verificationUrl)
      )
        throw new UserError('The original authorized destination is required.')
      this.peak = 0
      await this.store.audit(run.id, 'Replay started', eventId)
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
      const current = (await this.store.transactions(run.id)).map((t) => (t.id === tx.id ? tx : t))
      const stats = measure(current, run.stats.peak, 0)
      stats.rps = run.stats.rps
      const verdict = stats.issues
        ? 'Failed'
        : current.some((t) => t.verdict === 'Unverified')
          ? 'Unverified'
          : 'Passed'
      await this.store.recover(tx, e, a, {
        txId: id,
        eventId,
        at: Date.now(),
        verdict,
        stats,
        transaction: tx,
      })
      return tx
    } finally {
      this.busy = false
      this.changed()
    }
  }
}
