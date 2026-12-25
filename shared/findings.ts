import type { Transaction, Run } from './model.js'
import { scenarios, ok } from './model.js'

export type Severity = 'Critical' | 'High' | 'Medium'
export type Finding = { severity: Severity; title: string; evidence: string; cause: string; fix: string }
export type Group = Finding & {
  count: number
  txId: string
  runId: number
  target: Run['config']['target']
  scenario: Transaction['scenario']
  started: number
}

export function diagnose(t: Transaction): Finding[] {
  const events = t.events.filter((e) => e.probe !== 'control')
  const attempts = events
    .flatMap((e) => e.attempts)
    .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0) || a.at - b.at)
  const orders = Math.max(t.actual?.orders ?? 0, ...attempts.map((a) => a.result?.orders ?? 0))
  const refunds = Math.max(t.actual?.refunds ?? 0, ...attempts.map((a) => a.result?.refunds ?? 0))
  const codes = attempts.map((a) => a.code || a.error).join(' → ')
  const findings = t.issues.map((title): Finding => {
    let severity: Severity = 'High',
      evidence = 'Responses · ' + codes,
      cause = 'Incomplete processing or acknowledgement',
      fix: string = scenarios[t.scenario][2]
    if (/Duplicate order|Unexpected order/.test(title)) {
      severity = 'Critical'
      evidence =
        orders +
        ' orders observed, ' +
        t.expected.orders +
        ' expected across ' +
        events.length +
        (events.length === 1 ? ' event ID.' : ' event IDs.')
      cause =
        t.scenario === 'invalid'
          ? 'An invalid webhook changed the payment.'
          : events.length === 1
            ? 'Repeated delivery triggered the same side effect.'
            : 'Distinct events affected one payment more than once.'
      if (t.scenario !== 'invalid')
        fix = 'Claim the event ID and enforce one order per payment inside a transaction.'
    } else if (/refund/i.test(title)) {
      severity = 'Critical'
      evidence =
        refunds +
        ' refunds observed, ' +
        t.expected.refunds +
        ' expected. ' +
        (t.actual?.refundedAmount !== undefined
          ? 'Total refunded ' + t.actual.refundedAmount + ' paise.'
          : '')
      cause = 'The payment balance or the refund count is inconsistent.'
      fix = 'Lock the payment row and check the remaining refundable balance before updating it.'
    } else if (/signature/i.test(title)) {
      severity = 'Critical'
      cause = 'A malformed delivery reached the success path.'
      evidence = attempts
        .filter((a) => ok(a) && a.probe !== 'control')
        .map((a) => (a.probe ?? 'Invalid') + ' → ' + a.code)
        .join(' · ')
    } else if (/state|regressed/i.test(title)) {
      evidence =
        'Reported states · ' +
        attempts.flatMap((a) => (a.result ? [a.result.state] : [])).join(' → ') +
        ' · Expected ' +
        t.expected.state
      cause = 'A stale or disallowed transition may have changed the payment.'
    } else if (/delivered/.test(title)) {
      cause = attempts.some((a) => a.kind === 'withheld')
        ? 'The confirmation never reached the receiver.'
        : 'The delivery budget ended without a successful acknowledgement.'
      fix = 'Restore the endpoint, verify its current state and replay the queued event.'
    } else if (/Missing order/.test(title)) {
      cause = 'The payment was acknowledged without a durable order.'
    }
    return { severity, title, evidence, cause, fix }
  })
  if (t.inconclusive)
    findings.push({
      severity: 'High',
      title: 'Unverified result',
      cause: t.inconclusive,
      evidence: codes,
      fix: 'Check the valid control, response schema and state lookup.',
    })
  const slow = attempts.filter((a) => a.code > 0 && a.ms > 500)
  if (slow.length)
    findings.push({
      severity: 'Medium',
      title: 'Slow response',
      evidence: slow.length + ' HTTP responses above 500 ms.',
      cause: 'Receiver or network latency exceeded the advisory threshold.',
      fix: 'Compare receiver processing time with end-to-end latency.',
    })
  return findings
}
