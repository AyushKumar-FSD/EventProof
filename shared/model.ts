export const states = ['succeeded', 'failed', 'pending', 'refunded', 'cancelled'] as const
export type State = (typeof states)[number]
export type Scenario = keyof typeof scenarios

export const scenarios = {
  duplicate: [
    'Duplicate payment',
    'Send the same confirmation twice.',
    'Claim the event ID and create the order in one transaction.',
  ],
  delayed: [
    'Delayed webhook',
    'Send a pending event, then wait before confirming.',
    'Keep the payment pending until confirmation or reconciliation.',
  ],
  reordered: [
    'Out-of-order events',
    'Deliver success before an older pending event.',
    'Reject stale versions and prevent terminal states from regressing.',
  ],
  retry: [
    'Webhook retry',
    'Return HTTP 503 on the first attempt.',
    'Retry transient failures with backoff and reuse the event ID.',
  ],
  concurrent: [
    'Concurrent duplicates',
    'Send identical confirmations in parallel.',
    'Use a unique event constraint inside the order transaction.',
  ],
  invalid: [
    'Invalid signature',
    'Send a signed control and four invalid signature probes.',
    'Verify the signature and timestamp before processing the body.',
  ],
  crash: [
    'Server crash',
    'Commit an order, then return HTTP 500 before acknowledgement.',
    'Persist the event claim with the order so retries are safe.',
  ],
  refund: [
    'Double refund',
    'Submit two full refunds with different event IDs.',
    'Check the refundable balance atomically for each payment.',
  ],
  timeout: [
    'Server timeout',
    'Stall the first request until the sender times out.',
    'Acknowledge persisted work quickly and retry with the same ID.',
  ],
  network: [
    'Network failure',
    'Reset the first connection before processing.',
    'Use bounded retries for transport errors.',
  ],
  missing: [
    'Missing webhook',
    'Withhold a payment confirmation after a pending update.',
    'Reconcile pending orders and replay the missing event.',
  ],
  outage: [
    'Endpoint outage',
    'Return HTTP 503 until manual replay.',
    'Restore the receiver, then replay the dead letters.',
  ],
  partialFailure: [
    'Order creation failure',
    'Fail between recording payment and creating its order.',
    'Roll back payment and order together or process a durable outbox.',
  ],
  distinct: [
    'Different IDs, one payment',
    'Send two success events with separate IDs for one payment.',
    'Enforce one order per payment as well as one claim per event.',
  ],
  earlyRefund: [
    'Refund before confirmation',
    'Send a full refund before its payment confirmation.',
    'Defer a refund until the original payment is confirmed.',
  ],
  partial: [
    'Partial refunds',
    'Send two half refunds and one more refund after the balance reaches zero.',
    'Check the remaining balance inside the transaction.',
  ],
  rollback: [
    'Database rollback',
    'Abort a database write after updating the payment.',
    'Include both event claims and effects in the database transaction.',
  ],
  stuck: [
    'Stuck pending payment',
    'Leave the confirmation unavailable beyond the reconciliation deadline.',
    'Reconcile pending items against the gateway and recover the confirmation.',
  ],
  refundRace: [
    'Concurrent refunds',
    'Submit two distinct full refund requests simultaneously.',
    'Serialize balance checks by payment ID before issuing a refund.',
  ],
  lostAck: [
    'Premature acknowledgement',
    'Test acknowledgement before the order is durably recorded.',
    'Persist the event before returning success.',
  ],
  rateLimit: [
    'Rate limiting',
    'Respond with HTTP 429 and a one-second Retry-After delay.',
    'Respect Retry-After and cap retries.',
  ],
  claimCrash: [
    'Crash after claim',
    'Stop after claiming the event but before recording the order.',
    'Roll back orphaned claims or resume incomplete work.',
  ],
  succeeded: ['Successful payment', 'Confirm a new payment.', 'Create one order when payment is confirmed.'],
  pending: [
    'Pending payment',
    'Leave a payment awaiting confirmation.',
    'Wait for confirmation before creating an order.',
  ],
  failed: [
    'Failed payment',
    'Decline a payment after authorization starts.',
    'Mark the payment failed and do not fulfil the order.',
  ],
  cancelled: [
    'Cancelled payment',
    'Cancel an in-progress payment.',
    'Do not capture or fulfil cancelled transactions.',
  ],
  refunded: [
    'Payment refund',
    'Refund a confirmed payment in full.',
    'Only refund completed payments and record the refund once.',
  ],
} as const
export const targets = { faulty: 'Faulty backend', fixed: 'Corrected backend', custom: 'Custom endpoint' }
export interface Config {
  scenario: Scenario
  target: keyof typeof targets
  count: number
  concurrency: number
  retries: number
  backoff: number
  policy: 'fixed' | 'exponential'
  delay: number
  copies: number
  injection: number
  amount: number
}
export const defaults: Config = {
  scenario: 'duplicate',
  target: 'faulty',
  count: 1,
  concurrency: 1,
  retries: 2,
  backoff: 100,
  policy: 'exponential',
  delay: 750,
  copies: 4,
  injection: 100,
  amount: 1000,
}
export const baseline = (s: Scenario) => states.some((state) => s === state)
export const localOnly = (s: Scenario) =>
  [
    'crash',
    'retry',
    'timeout',
    'network',
    'outage',
    'partialFailure',
    'rollback',
    'lostAck',
    'rateLimit',
    'claimCrash',
  ].includes(s)
export type Outcome = { state: State | 'none'; orders: number; refunds: number; refundedAmount?: number }
export type Receipt = Outcome & { duplicate?: boolean }
export type Probe = 'control' | 'wrong key' | 'modified body' | 'expired' | 'missing signature'
export interface Attempt {
  sequence?: number
  receiverMs?: number
  waitMs?: number
  retryAfter?: number
  probe?: Probe
  at: number
  kind: 'initial' | 'duplicate' | 'retry' | 'replay' | 'withheld'
  code: number
  ms: number
  error?: string
  committedBeforeError?: boolean
  result?: Receipt
}
export interface Payment {
  id: string
  type: string
  test: true
  timestamp: string
  data: {
    transactionId: string
    amount: number
    currency: 'INR'
    refundAmount?: number
    state: State
    version: number
  }
}
export interface Delivery {
  probe?: Probe
  payload: Payment
  attempts: Attempt[]
  dead: boolean
  done: boolean
}
export type Verdict = 'Passed' | 'Failed' | 'Unverified' | 'Running' | 'Interrupted'
export interface Transaction {
  id: string
  runId: number
  scenario: Scenario
  expected: Outcome
  actual?: Outcome
  verification?: 'ledger' | 'lookup' | 'receipts' | 'unavailable'
  inconclusive?: string
  events: Delivery[]
  issues: string[]
  verdict: Verdict
}
export interface Metrics {
  completed: number
  events: number
  attempts: number
  delivered: number
  latency: number
  p95: number | null
  p50?: number | null
  p99?: number | null
  receiverAvg?: number | null
  responses: number
  issues: number
  consistent: number
  verified: number
  failedEvents: number
  recovered: number
  tp: number
  fp: number
  fn: number
  peak: number
  rps: number
  states: Record<string, number>
}
export interface Recovery {
  at: number
  txId: string
  eventId: string
  verdict: Verdict
  stats: Metrics
  transaction: Transaction
}
export interface Run {
  recovery?: Omit<Recovery, 'transaction'>
  verificationUrl?: string
  id: number
  started: number
  ended?: number
  config: Config
  stats: Metrics
  verdict: Verdict
  endpoint?: string
}
export interface Summary {
  ephemeral?: boolean
  expires?: number
  queue?: boolean
  runs: Run[]
  dead: number
  endpoint?: string
  busy: boolean
}
export interface Audit {
  id: number
  at: number
  action: string
  runId: number
  detail: string
}
export interface Page<T> {
  total: number
  rows: T[]
}
export interface Log {
  txId: string
  runId: number
  eventId: string
  type: string
  attempt: Attempt
  dead: boolean
}
export const ok = (a: Attempt) => a.code >= 200 && a.code < 300
export const negative = (probe?: Probe) => !!probe && probe !== 'control'
export const rejected = (a: Attempt) => [400, 401, 403].includes(a.code)
export const ratio = (n: number, d: number) => (d ? Number(((100 * n) / d).toFixed(2)) : null)
export function rates(s: Metrics) {
  return {
    consistency: ratio(s.consistent, s.verified),
    success: ratio(s.delivered, s.attempts),
    recovery: ratio(s.recovered, s.failedEvents),
    precision: ratio(s.tp, s.tp + s.fp),
    recall: ratio(s.tp, s.tp + s.fn),
    avgMs: s.responses ? +(s.latency / s.responses).toFixed(2) : null,
  }
}
