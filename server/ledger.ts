import type { DatabaseSync } from 'node:sqlite'
import type { Outcome, Payment } from '../shared/model.js'

// The same transition is committed by the SQLite and hosted PostgreSQL adapters.
export type Account = Outcome & { version: number; deferred: number }
export const emptyAccount = (): Account => ({ state: 'none', orders: 0, refunds: 0, version: 0, deferred: 0 })
export function effect({ state, orders, refunds, refundedAmount }: Account): Outcome {
  return { state, orders, refunds, ...(refundedAmount === undefined ? {} : { refundedAmount }) }
}
export function transition(prev: Account, claimed: boolean, p: Payment, safe: boolean, fault: string) {
  const { state, version, amount, refundAmount = amount } = p.data
  const next = { ...prev }
  const duplicate = safe && claimed
  const crash = fault === 'claimCrash'
  const claim = safe || crash
  let failed = crash
  if (!crash && !claimed) {
    const refunded = prev.refundedAmount ?? (prev.state === 'refunded' ? amount : 0)
    const refund = state === 'refunded'
    const valid =
      version > prev.version &&
      (refund
        ? prev.state === 'succeeded' && refunded + refundAmount <= amount
        : prev.state === 'none' || prev.state === 'pending')
    if (safe && refund && prev.state === 'none') {
      next.refundedAmount = refunded
      next.deferred = refundAmount
    } else if (!safe || valid) {
      next.state = state
      next.version = version
      if (refund || (state === 'succeeded' && prev.deferred)) {
        next.refundedAmount = refunded + (refund ? refundAmount : prev.deferred)
        next.deferred = 0
        next.refunds++
        next.state = next.refundedAmount >= amount ? 'refunded' : 'succeeded'
      }
      const partial = fault === 'partialFailure' || (!safe && prev.state === 'succeeded' && !prev.orders)
      if (state === 'succeeded' && !partial) next.orders++
      failed = fault === 'partialFailure' || fault === 'rollback'
    }
  }
  return {
    next,
    claim,
    rollback: safe && failed,
    result: failed ? undefined : { ...effect(next), duplicate },
  }
}

export function ledger(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS payments (id TEXT PRIMARY KEY, state TEXT, orders INTEGER, refunds INTEGER, version INTEGER);
    CREATE TABLE IF NOT EXISTS claims (id TEXT PRIMARY KEY)`)
  db.exec('CREATE TABLE IF NOT EXISTS balances (id TEXT PRIMARY KEY, refunded INTEGER, deferred INTEGER)')
  const select = db.prepare('SELECT state,orders,refunds,version FROM payments WHERE id=?')
  const balance = db.prepare('SELECT refunded,deferred FROM balances WHERE id=?')
  const claim = db.prepare('INSERT OR IGNORE INTO claims VALUES (?)')
  const put = db.prepare('INSERT OR REPLACE INTO payments VALUES (?,?,?,?,?)')
  const updateBalance = db.prepare('INSERT OR REPLACE INTO balances VALUES (?,?,?)')
  const read = (id: string): Account => {
    const prev = select.get(id) as unknown as Account | undefined
    const row = balance.get(id)
    return {
      ...emptyAccount(),
      ...prev,
      ...(row ? { refundedAmount: Number(row.refunded), deferred: Number(row.deferred) } : {}),
    }
  }
  const outcome = (id: string) => effect(read(id))
  const claimed = db.prepare('SELECT 1 FROM claims WHERE id=?')
  function apply(p: Payment, safe: boolean, fault: string) {
    const id = p.data.transactionId
    db.exec('BEGIN IMMEDIATE')
    try {
      const t = transition(read(id), !!claimed.get(p.id), p, safe, fault)
      if (!t.rollback) {
        if (t.claim) claim.run(p.id)
        const n = t.next
        put.run(id, n.state, n.orders, n.refunds, n.version)
        if (n.refundedAmount !== undefined) updateBalance.run(id, n.refundedAmount, n.deferred)
      }
      db.exec(t.rollback ? 'ROLLBACK' : 'COMMIT')
      return t.result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  return { apply, outcome }
}
