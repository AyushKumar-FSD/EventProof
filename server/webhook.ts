import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { once } from 'node:events'
import type { DatabaseSync } from 'node:sqlite'
import { states } from '../shared/model.js'
import type { Payment, Outcome, Receipt } from '../shared/model.js'

export const now = () => Math.floor(Date.now() / 1000)
export function sign(key: Buffer, id: string, body: string, timestamp = now()) {
  const mac = createHmac('sha256', key)
    .update(id + '.' + timestamp + '.' + body)
    .digest('base64')
  return { 'webhook-id': id, 'webhook-timestamp': String(timestamp), 'webhook-signature': 'v1,' + mac }
}
export function verify(key: Buffer, headers: IncomingMessage['headers'], body: string) {
  const id = headers['webhook-id'],
    ts = headers['webhook-timestamp'],
    value = headers['webhook-signature']
  if (
    typeof id !== 'string' ||
    !id ||
    typeof ts !== 'string' ||
    !/^\d{10}$/.test(ts) ||
    typeof value !== 'string' ||
    Math.abs(now() - Number(ts)) > 300
  )
    return false
  const expected = Buffer.from(sign(key, id, body, Number(ts))['webhook-signature'])
  return value
    .split(' ')
    .some((v) => Buffer.byteLength(v) === expected.length && timingSafeEqual(Buffer.from(v), expected))
}
export async function readBody(stream: AsyncIterable<Uint8Array>, max = 8192) {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const part of stream) {
    size += part.length
    if (size > max) throw new Error('Body too large')
    chunks.push(part)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export function endpoint(
  url?: string,
  secret?: string,
  verifyUrl?: string,
): { url: string; key: Buffer; verifyUrl?: string } | undefined {
  if (!url) return
  const u = new URL(url)
  if (
    (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(u.hostname))) ||
    u.username ||
    u.password ||
    u.hash ||
    u.search ||
    !secret?.startsWith('whsec_')
  )
    throw new Error(
      'Use an authorized HTTPS or loopback URL without credentials, query or fragment and a whsec_ signing key.',
    )
  const key = Buffer.from(secret.slice(6), 'base64')
  if (key.length < 24 || key.length > 64 || 'whsec_' + key.toString('base64') !== secret)
    throw new Error('Expected whsec_ followed by 24–64 bytes encoded in base64.')
  if (verifyUrl) {
    const lookup = endpoint(verifyUrl, secret)!
    if (new URL(lookup.url).origin !== u.origin || lookup.url === u.href)
      throw new Error('Use a separate state URL on the sandbox origin.')
    verifyUrl = lookup.url
  }
  return { url: u.href, key, verifyUrl }
}

export function receipt(value: unknown): Receipt | undefined {
  if (!value || typeof value !== 'object') return
  const { state, orders, refunds, duplicate, refundedAmount } = value as Receipt
  if (
    (state === 'none' || states.includes(state)) &&
    [orders, refunds].every((n) => Number.isSafeInteger(n) && n >= 0)
  )
    return {
      state,
      orders,
      refunds,
      refundedAmount:
        Number.isSafeInteger(refundedAmount) && refundedAmount! >= 0 ? refundedAmount : undefined,
      duplicate: typeof duplicate === 'boolean' ? duplicate : undefined,
    }
}

export async function listen(server: Server, port = 0, host = '127.0.0.1') {
  server.listen(port, host)
  await once(server, 'listening')
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('No TCP listener')
  return 'http://127.0.0.1:' + addr.port
}

export async function sample(db: DatabaseSync) {
  const key = randomBytes(32),
    token = randomBytes(32).toString('hex')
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
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.headers['x-demo-token'] !== token) return void res.writeHead(404).end()
    const start = performance.now()
    try {
      const body = await readBody(req)
      const safe = req.url === '/fixed'
      if (safe && !verify(key, req.headers, body)) return void res.writeHead(401).end()
      const p = JSON.parse(body) as Payment
      if (!p.test || p.id !== req.headers['webhook-id'] || !states.includes(p.data.state))
        return void res.writeHead(400).end()
      const fault = req.headers['x-fault']
      if (fault === 'network') return req.socket.destroy()
      if (fault === 'timeout') {
        res.setTimeout(2000, () => res.destroy())
        return
      }
      if (fault === 'retry' || fault === 'outage') return void res.writeHead(503).end()
      if (fault === 'rateLimit') return void res.writeHead(429, { 'retry-after': '1' }).end()
      if (fault === 'lostAck' && !safe) return void res.writeHead(204).end()
      const result = apply(p, safe, String(fault))
      res.setHeader('x-receiver-ms', (performance.now() - start).toFixed(3))
      if (!result) return void res.writeHead(500).end()
      if (fault === 'crash') return void res.writeHead(500).end()
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result))
    } catch {
      res.writeHead(500).end()
    }
  })
  const url = await listen(server)
  return { server, url, key, token, outcome }
}
