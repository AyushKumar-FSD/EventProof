import { randomUUID } from 'node:crypto'
import {
  baseline,
  defaults,
  localOnly,
  ok,
  rejected,
  negative,
  scenarios,
  states,
  targets,
} from '../shared/model.js'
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
  limit('backoff', 10, 2000)
  if (c.policy !== 'fixed' && c.policy !== 'exponential') throw new UserError('Unknown retry policy.')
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
    case 'stuck':
    case 'missing':
    case 'delayed':
      events = [event('pending'), event('succeeded', 2)]
      break
    case 'distinct':
      events.push(event('succeeded', 2))
      break
    case 'earlyRefund':
      state = 'refunded'
      events = [event('refunded', 2), event('succeeded')]
      break
    case 'partial':
      state = 'refunded'
      for (let version = 2; version <= 4; version++) {
        const part = event('refunded', version)
        part.payload.data.refundAmount = c.amount * 50
        events.push(part)
      }
      break
    case 'refundRace':
    case 'refunded':
    case 'refund':
      state = 'refunded'
      events.push(event('refunded', 2))
      if (scenario === 'refund' || scenario === 'refundRace') events.push(event('refunded', 3))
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
      events = (['control', 'wrong key', 'modified body', 'expired', 'missing signature'] as const).map(
        (probe) => {
          const e = event('succeeded')
          if (probe === 'control') e.payload.data.transactionId += '_control'
          return { ...e, probe }
        },
      )
  }
  const expected = {
    state,
    orders: Number(state === 'succeeded' || state === 'refunded'),
    refunds: scenario === 'partial' ? 2 : Number(state === 'refunded'),
    ...(state === 'refunded' ? { refundedAmount: c.amount * 100 } : {}),
  }
  return { id, runId, scenario, expected, events, issues: [], verdict: 'Running' }
}

export function evaluate(tx: Transaction, verified?: Outcome, lookupRequired = false) {
  const issues: string[] = []
  delete tx.inconclusive
  const attempts = tx.events
    .flatMap((e) => e.attempts)
    .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0) || a.at - b.at)
  const effects = attempts.filter((a) => a.probe !== 'control' && ok(a))
  const receipts = effects.flatMap((a) => (a.result ? [a.result] : []))
  const last = effects.at(-1)?.result
  const concurrent = tx.scenario === 'concurrent'
  const parallelReceipts =
    tx.scenario === 'refundRace'
      ? effects
          .filter((a) => tx.events.slice(1).some((e) => e.attempts.includes(a)))
          .flatMap((a) => (a.result ? [a.result] : []))
      : concurrent
        ? receipts
        : []
  const conflict =
    !!last &&
    parallelReceipts.some(
      (r) => r.orders !== last.orders || r.refunds !== last.refunds || r.state !== last.state,
    )
  const incomplete = effects.length !== receipts.length
  tx.actual = verified
  if (!verified && !lookupRequired && last && !conflict && !incomplete)
    tx.actual = {
      state: last.state,
      orders: last.orders,
      refunds: last.refunds,
      refundedAmount: last.refundedAmount,
    }
  if (tx.scenario === 'partial' && tx.actual && tx.actual.refundedAmount === undefined) {
    delete tx.actual
    tx.inconclusive = 'Provide refundedAmount in paise to verify partial refunds.'
  }
  if (lookupRequired && !verified) tx.inconclusive = 'The independent state lookup failed.'
  else if (!verified && conflict) tx.inconclusive = 'Concurrent receipts disagree on the final state.'
  else if (!verified && incomplete) tx.inconclusive = 'A successful delivery omitted its state receipt.'
  if (tx.scenario === 'invalid') {
    const control = tx.events.find((e) => e.probe === 'control')
    if (!control?.attempts.some(ok))
      tx.inconclusive = 'The valid control was not accepted. Signature rejection is inconclusive.'
    for (const e of tx.events.filter((e) => negative(e.probe))) {
      if (e.attempts.some(ok)) issues.push('Invalid signature accepted • ' + e.probe)
      else if (!e.attempts.some(rejected)) tx.inconclusive = 'Signature rejection could not be confirmed.'
    }
  }
  for (const e of tx.events)
    if (e.dead && tx.scenario !== 'invalid') issues.push(e.payload.type + ' was not delivered')
  if (
    !concurrent &&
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
  const b = tx.expected
  if (Math.max(tx.actual?.orders ?? 0, ...receipts.map((r) => r.orders)) > b.orders)
    issues.push(b.orders ? 'Duplicate order created' : 'Unexpected order created')
  if (Math.max(tx.actual?.refunds ?? 0, ...receipts.map((r) => r.refunds)) > b.refunds)
    issues.push('Excess refund processed')
  if (
    b.refundedAmount !== undefined &&
    tx.actual?.refundedAmount !== undefined &&
    tx.actual.refundedAmount !== b.refundedAmount
  )
    issues.push('Incorrect refunded amount')
  if (tx.actual) {
    const a = tx.actual,
      b = tx.expected
    if (a.orders < b.orders && !issues.length) issues.push('Missing order')
    if (a.refunds < b.refunds) issues.push('Missing refund')
    if (
      a.state !== b.state &&
      a.state !== 'none' &&
      !issues.includes('Payment regressed after a terminal state')
    )
      issues.push(`Invalid payment state • ${a.state} instead of ${b.state}`)
    if (!issues.length && a.state !== b.state) issues.push('Missing payment state')
  }
  tx.issues = issues
  tx.verdict = issues.length
    ? 'Failed'
    : tx.inconclusive
      ? 'Unverified'
      : tx.actual || tx.scenario === 'invalid'
        ? 'Passed'
        : 'Unverified'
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
  let initial = 0,
    receiverTime = 0,
    measured = 0
  for (const tx of transactions) {
    if (tx.verdict !== 'Running') s.completed++
    s.issues += tx.issues.length
    if (tx.actual) {
      const { state, orders, refunds } = tx.actual
      if (states.some((v) => v === state)) s.states[state] = (s.states[state] ?? 0) + 1
      s.verified++
      if (
        state === tx.expected.state &&
        orders === tx.expected.orders &&
        refunds === tx.expected.refunds &&
        (tx.actual.refundedAmount === undefined ||
          tx.expected.refundedAmount === undefined ||
          tx.expected.refundedAmount === tx.actual.refundedAmount)
      )
        s.consistent++
    }
    for (const e of tx.events) {
      s.events++
      let failed = false,
        recovered = false
      // A parallel batch has one original and N−1 repeats, regardless of response order.
      let seen = false
      const attempts = [...e.attempts].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0) || a.at - b.at)
      const batch = tx.scenario === 'concurrent' ? attempts.filter((a) => a.kind !== 'replay' && ok(a)) : []
      if (batch.length && batch.every((a) => a.result?.duplicate !== undefined)) {
        const flagged = batch.filter((a) => a.result?.duplicate).length
        s.tp += Math.min(batch.length - 1, flagged)
        s.fp += Number(flagged === batch.length)
        s.fn += Math.max(0, batch.length - 1 - flagged)
      }
      for (const a of attempts) {
        if (a.kind !== 'withheld') {
          s.attempts++
          if (a.kind !== 'replay') initial++
          if (a.receiverMs !== undefined) {
            receiverTime += a.receiverMs
            measured++
          }
          if (a.code) {
            samples.push(a.ms)
            s.latency += a.ms
          }
        }
        if (ok(a)) {
          s.delivered++
          if (failed) recovered = true
        } else if (!negative(a.probe) || !rejected(a)) failed = true
        if (a.committedBeforeError) seen = true
        if (batch.includes(a)) {
          seen = true
          continue
        }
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
  s.receiverAvg = measured ? +(receiverTime / measured).toFixed(3) : null
  s.p50 = samples[Math.ceil(samples.length * 0.5) - 1] ?? null
  s.p99 = samples[Math.ceil(samples.length * 0.99) - 1] ?? null
  s.p95 = samples[Math.ceil(samples.length * 0.95) - 1] ?? null
  s.rps = seconds > 0 ? +(initial / seconds).toFixed(2) : 0
  return s
}
