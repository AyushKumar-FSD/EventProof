import { randomBytes } from 'node:crypto'
import { Runner } from './runner.js'
import type { Attempt, Config, Delivery, Transaction } from '../shared/model.js'
import { ok, rejected, negative } from '../shared/model.js'
import { evaluate } from './plan.js'
import { endpoint, readBody, receipt, sample, sign, now } from './webhook.js'
import { Store } from './store.js'
import type { PgStore } from './postgres.js'

type Demo = Awaited<ReturnType<typeof sample>>
type Custom = ReturnType<typeof endpoint>
const post = (url: string, body: string, headers: Record<string, string>, signal: AbortSignal) =>
  fetch(url, { method: 'POST', body, headers, redirect: 'manual', signal })

export class Engine<S extends Store | PgStore = Store> extends Runner<Custom, S> {
  constructor(
    store: S,
    readonly demo: Demo,
    custom: Custom,
    changed?: () => void,
  ) {
    super(store, custom, changed)
  }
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
      const res = await (custom?.deliver ?? post)(url, body, headers, signal)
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
      if (res.status === 500 && !custom && (await this.demo.outcome(tx.id)).orders > 0)
        a.committedBeforeError = true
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

  async assess(c: Config, tx: Transaction) {
    const lookup = c.target === 'custom' ? this.custom?.verifyUrl : undefined
    let outcome = c.target === 'custom' ? undefined : await this.demo.outcome(tx.id)
    tx.verification = outcome ? 'ledger' : 'receipts'
    if (lookup) {
      const body = JSON.stringify({ test: true, transactionId: tx.id })
      try {
        const res = await (this.custom?.deliver ?? post)(
          lookup,
          body,
          {
            'content-type': 'application/json',
            'x-correlation-id': tx.id,
            ...sign(this.custom!.key, 'check_' + tx.id, body),
          },
          AbortSignal.timeout(3000),
        )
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
}
