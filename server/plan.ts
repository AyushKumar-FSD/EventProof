import { randomUUID } from 'node:crypto'
import { baseline, defaults, localOnly, ok, rejected, scenarios, states, targets } from '../shared/model.js'
import type { Config, Delivery, Metrics, Outcome, Scenario, State, Transaction } from '../shared/model.js'

export class UserError extends Error {}

export function validate(input: unknown, custom: boolean): Config {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new UserError('Expected a configuration object.')
  const { authorized, ...body } = input as Record<string, unknown>
  const c = { ...defaults, ...body } as Config
  if (
    Object.keys(body).some((k) => !Object.hasOwn(defaults, k)) ||
    typeof c.target !== 'string' ||
    !Object.hasOwn(targets, c.target) ||
    typeof c.scenario !== 'string' ||
    !Object.hasOwn(scenarios, c.scenario)
  )
    throw new UserError('Unknown scenario, destination or option.')
  const external = c.target === 'custom'
  if (external && (!custom || authorized !== true || localOnly(c.scenario)))
    throw new UserError('Choose an authorized endpoint and a supported scenario.')
  const limit = (name: keyof Config, min: number, max: number) => {
    const n = c[name]
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < min || n > max)
      throw new UserError(`${name} must be an integer between ${min} and ${max}.`)
  }
  limit('count', 1, external ? 10 : 250)
  limit('concurrency', 1, external ? 2 : 16)
  limit('retries', 0, 3)
  limit('amount', 1, 1000000)
  limit('delay', 10, 5000)
  limit('copies', 2, external ? 4 : 8)
  limit('injection', 0, 100)
  if (baseline(c.scenario)) c.injection = 0
  return c
}

const uid = (prefix: string) => prefix + '_' + randomUUID().replaceAll('-', '').slice(0, 20)

export function plan(c: Config, runId: number, index: number): Transaction {
  const id = uid('txn')
  const scenario: Scenario =
    baseline(c.scenario) || index < Math.round((c.count * c.injection) / 100) ? c.scenario : 'succeeded'
  const event = (state: State, version = 1): Delivery => ({
    payload: {
      id: uid('evt'),
      type: 'payment.' + state,
      timestamp: new Date().toISOString(),
      test: true,
      data: { transactionId: id, amount: c.amount * 100, currency: 'INR', state, version },
    },
    done: false,
    dead: false,
    attempts: [],
  })
  let events = [event('succeeded')]
  let state: Outcome['state'] = 'succeeded'
  switch (scenario) {
    case 'reordered':
      events = [event('succeeded', 2), event('pending')]
      break
    case 'missing':
    case 'delayed':
      events = [event('pending'), event('succeeded', 2)]
      break
    case 'refunded':
    case 'refund':
      state = 'refunded'
      events.push(event('refunded', 2))
      if (scenario === 'refund') events.push(event('refunded', 3))
      break
    case 'failed':
    case 'cancelled':
      state = scenario
      events = [event('pending'), event(state, 2)]
      break
    case 'pending':
      state = 'pending'
      events = [event(state)]
      break
    case 'invalid':
      state = 'none'
  }
  const expected = {
    state,
    orders: Number(state === 'succeeded' || state === 'refunded'),
    refunds: Number(state === 'refunded'),
  }
  return { id, runId, scenario, expected, events, issues: [], verdict: 'Running' }
}

export function evaluate(tx: Transaction, demo?: Outcome) {
  const issues: string[] = []
  const attempts = tx.events.flatMap((e) => e.attempts).sort((a, b) => a.at + a.ms - (b.at + b.ms))
  const latest = attempts.findLast(ok)?.result
  tx.actual = demo ?? (latest && { state: latest.state, orders: latest.orders, refunds: latest.refunds })
  if (tx.scenario === 'invalid') {
    if (attempts.some(ok)) issues.push('Invalid signature accepted')
    else if (!attempts.every(rejected)) issues.push('Signature rejection not confirmed')
  }
  for (const e of tx.events) {
    if (e.dead) issues.push(e.payload.type + ' was not delivered')
  }
  const receipts = attempts.flatMap((a) => (a.result ? [a.result] : []))
  if (
    receipts.some((r, i) => {
      if (!i) return false
      const prev = receipts[i - 1]
      return (
        prev.state !== 'pending' &&
        prev.state !== 'none' &&
        prev.state !== r.state &&
        !(prev.state === 'succeeded' && r.state === 'refunded')
      )
    })
  )
    issues.push('Payment regressed after a terminal state')
  if (tx.actual) {
    const a = tx.actual,
      b = tx.expected
    if (a.orders > b.orders) issues.push(b.orders ? 'Duplicate order created' : 'Unexpected order created')
    if (a.orders < b.orders && !issues.length) issues.push('Missing order')
    if (a.refunds !== b.refunds)
      issues.push(a.refunds > b.refunds ? 'Excess refund processed' : 'Missing refund')
    if (
      a.state !== b.state &&
      a.state !== 'none' &&
      !issues.includes('Payment regressed after a terminal state')
    )
      issues.push(`Invalid payment state • ${a.state} instead of ${b.state}`)
    if (!issues.length && a.state !== b.state) issues.push('Missing payment state')
  }
  tx.issues = issues
  tx.verdict = issues.length ? 'Failed' : tx.actual || tx.scenario === 'invalid' ? 'Passed' : 'Unverified'
}

export function measure(transactions: Transaction[], peak: number, seconds: number): Metrics {
  const s: Metrics = {
    completed: 0,
    events: 0,
    attempts: 0,
    delivered: 0,
    latency: 0,
    responses: 0,
    p95: null,
    issues: 0,
    consistent: 0,
    verified: 0,
    failedEvents: 0,
    recovered: 0,
    tp: 0,
    fp: 0,
    fn: 0,
    peak,
    rps: 0,
    states: {},
  }
  const samples: number[] = []
  let initial = 0
  for (const tx of transactions) {
    if (tx.verdict !== 'Running') s.completed++
    s.issues += tx.issues.length
    if (tx.actual) {
      const { state, orders, refunds } = tx.actual
      if (states.some((v) => v === state)) s.states[state] = (s.states[state] ?? 0) + 1
      s.verified++
      if (state === tx.expected.state && orders === tx.expected.orders && refunds === tx.expected.refunds)
        s.consistent++
    }
    for (const e of tx.events) {
      s.events++
      let seen = false,
        failed = false,
        recovered = false
      for (const a of e.attempts) {
        if (a.kind !== 'withheld') {
          s.attempts++
          if (a.kind !== 'replay') initial++
          if (a.code) {
            samples.push(a.ms)
            s.latency += a.ms
          }
        }
        if (ok(a)) {
          s.delivered++
          if (failed) recovered = true
        } else if (tx.scenario !== 'invalid' || !rejected(a)) failed = true
        if (a.committedBeforeError) seen = true
        if (a.result) {
          if (a.result.duplicate === true) seen ? s.tp++ : s.fp++
          else if (a.result.duplicate === false && seen) s.fn++
          seen = true
        }
      }
      if (failed) s.failedEvents++
      if (recovered) s.recovered++
    }
  }
  samples.sort((a, b) => a - b)
  s.responses = samples.length
  s.p95 = samples[Math.ceil(samples.length * 0.95) - 1] ?? null
  s.rps = seconds > 0 ? +(initial / seconds).toFixed(2) : 0
  return s
}
