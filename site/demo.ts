import type { Attempt, Config, Delivery, Transaction } from '../shared/model.js'
import { ok, negative, rejected } from '../shared/model.js'
import { ledger } from '../server/ledger.js'
import { Store } from '../server/store.js'
import { evaluate, UserError } from '../server/plan.js'
import { Runner, sleep } from '../server/runner.js'
import { query } from '../server/queries.js'
import type { Demo } from '../web/platform.js'

const makeKey = () => crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])

// No outbound delivery transport exists in the public demo.
class BrowserRunner extends Runner<undefined> {
  private payments = ledger(this.store.db)
  private key = makeKey()

  async send(c: Config, tx: Transaction, e: Delivery, kind: Attempt['kind']) {
    const probe = e.probe
    const start = performance.now()
    const a: Attempt = { kind, probe, at: Date.now(), sequence: ++this.sequence, ms: 0, code: 0 }
    this.peak = Math.max(this.peak, ++this.active)
    try {
      const fault = kind === 'initial' || (kind === 'retry' && tx.scenario === 'outage') ? tx.scenario : ''
      const safe = c.target === 'fixed'
      const now = Math.floor(a.at / 1000)
      const timestamp = now - (probe === 'expired' ? 600 : 0)
      const body = e.payload.id + '.' + timestamp + '.' + JSON.stringify(e.payload)
      const encoder = new TextEncoder()
      const key = await this.key
      const mac =
        probe === 'missing signature'
          ? null
          : await crypto.subtle.sign(
              'HMAC',
              probe === 'wrong key' ? await makeKey() : key,
              encoder.encode(body + (probe === 'modified body' ? ' ' : '')),
            )
      const processing = performance.now()
      if (
        safe &&
        (!mac ||
          now - timestamp > 300 ||
          !(await crypto.subtle.verify('HMAC', key, mac, encoder.encode(body))))
      )
        a.code = 401
      else if (fault === 'network') a.error = 'Network error'
      else if (fault === 'timeout') {
        await sleep(300)
        a.error = 'Request timed out'
      } else if (fault === 'retry' || fault === 'outage') a.code = 503
      else if (fault === 'rateLimit') {
        a.code = 429
        a.retryAfter = 1000
      } else if (fault === 'lostAck' && !safe) a.code = 204
      else {
        const result = this.payments.apply(e.payload, safe, fault)
        a.receiverMs = +(performance.now() - processing).toFixed(3)
        if (!result || fault === 'crash') {
          a.code = 500
          if (this.payments.outcome(tx.id).orders) a.committedBeforeError = true
        } else {
          a.code = 200
          a.result = result
        }
      }
      if (a.code && !ok(a)) a.error = negative(probe) && rejected(a) ? 'Signature rejected' : 'HTTP ' + a.code
      return a
    } finally {
      this.active--
      a.ms = +(performance.now() - start).toFixed(2)
    }
  }

  async assess(_c: Config, tx: Transaction) {
    tx.verification = 'ledger'
    evaluate(tx, this.payments.outcome(tx.id))
  }
}

export async function createDemo(): Promise<Demo> {
  const store = new Store(':memory:')
  const updates = new EventTarget()
  let timer: ReturnType<typeof setTimeout> | undefined
  const runner = new BrowserRunner(store, undefined, () => {
    timer ??= setTimeout(() => {
      timer = undefined
      updates.dispatchEvent(new Event('update'))
    }, 100)
  })
  // Generate fresh history in this tab. These are inputs, never canned results.
  for (const [scenario, count, target] of [
    ['succeeded', 8],
    ['failed', 3],
    ['reordered', 3, 'faulty'],
    ['pending', 5],
    ['refunded', 4],
    ['concurrent', 6],
    ['invalid', 1],
    ['missing', 1],
    ['cancelled', 3],
    ['distinct', 5],
    ['duplicate', 2, 'faulty'],
  ] as const)
    await runner.start({ scenario, count, target: target ?? 'fixed', concurrency: 4 }).done
  let failure: Error | undefined
  return {
    subscribe(refresh) {
      updates.addEventListener('update', refresh)
      return () => updates.removeEventListener('update', refresh)
    },
    async request(path, body) {
      if (failure) throw failure
      const url = new URL(path, 'https://demo.invalid/api/')
      if (path === 'compare') return runner.compare(body)
      if (path === 'runs') {
        const { run, done } = runner.start(body)
        done.catch((err) => {
          failure = err
          runner.changed()
        })
        return run
      }
      if (path === 'replay' && body && typeof body === 'object' && 'txId' in body && 'eventId' in body) {
        return runner.replay(String(body.txId), String(body.eventId), false)
      }
      const result = await query(runner, url.pathname, url.searchParams)
      if (result === undefined) throw new UserError('This record is unavailable in the current demo session.')
      return result
    },
  }
}
