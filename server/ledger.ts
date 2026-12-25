import type { DatabaseSync } from 'node:sqlite'
import type { Outcome, Payment } from '../shared/model.js'

export function ledger(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS payments (id TEXT PRIMARY KEY, state TEXT, orders INTEGER, refunds INTEGER, version INTEGER);
    CREATE TABLE IF NOT EXISTS claims (id TEXT PRIMARY KEY)`)
  db.exec('CREATE TABLE IF NOT EXISTS balances (id TEXT PRIMARY KEY, refunded INTEGER, deferred INTEGER)')
  const select = db.prepare('SELECT state,orders,refunds,version FROM payments WHERE id=?')
  const balance = db.prepare('SELECT refunded,deferred FROM balances WHERE id=?')
  const claim = db.prepare('INSERT OR IGNORE INTO claims VALUES (?)')
  const put = db.prepare('INSERT OR REPLACE INTO payments VALUES (?,?,?,?,?)')
  const updateBalance = db.prepare('INSERT OR REPLACE INTO balances VALUES (?,?,?)')
  const read = (id: string) =>
    (select.get(id) as unknown as Outcome & { version: number }) ?? {
      state: 'none' as const,
      orders: 0,
      refunds: 0,
      version: 0,
    }
  const outcome = (id: string): Outcome => {
    const { state, orders, refunds } = read(id)
    const row = balance.get(id)
    return { state, orders, refunds, ...(row ? { refundedAmount: Number(row.refunded) } : {}) }
  }
  function apply(p: Payment, safe: boolean, fault: string) {
    const { transactionId: id, state, version, amount, refundAmount = amount } = p.data
    db.exec('BEGIN IMMEDIATE')
    try {
      const prev = read(id)
      const row = balance.get(id)
      let refunded = Number(row?.refunded ?? (prev.state === 'refunded' ? amount : 0))
      let deferred = Number(row?.deferred ?? 0)
      const duplicate = (safe || fault === 'claimCrash') && !claim.run(p.id).changes
      if (fault === 'claimCrash') {
        db.exec(safe ? 'ROLLBACK' : 'COMMIT')
        return
      }
      if (state === 'refunded' && safe && !duplicate && prev.state === 'none') {
        updateBalance.run(id, refunded, refundAmount)
      } else {
        const isRefund = state === 'refunded'
        const valid =
          version > prev.version &&
          (isRefund
            ? prev.state === 'succeeded' && refunded + refundAmount <= amount
            : prev.state === 'none' || prev.state === 'pending')
        const orphan = !safe && db.prepare('SELECT 1 FROM claims WHERE id=?').get(p.id)
        if (!orphan && (!safe || (!duplicate && valid))) {
          let next = state
          let refunds = prev.refunds
          if (isRefund || (state === 'succeeded' && deferred)) {
            refunded += isRefund ? refundAmount : deferred
            deferred = 0
            refunds++
            next = refunded >= amount ? 'refunded' : 'succeeded'
          }
          const failed =
            fault === 'partialFailure' || (!safe && prev.state === 'succeeded' && prev.orders === 0)
          const orders = prev.orders + Number(state === 'succeeded' && !failed)
          put.run(id, next, orders, refunds, version)
          if (isRefund || refunds) updateBalance.run(id, refunded, deferred)
          if (fault === 'partialFailure' || fault === 'rollback') {
            db.exec(safe ? 'ROLLBACK' : 'COMMIT')
            return
          }
        }
      }
      db.exec('COMMIT')
      return { ...outcome(id), duplicate }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  return { apply, outcome }
}
