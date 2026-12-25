// Loopback-only sandbox adapter for verifying the custom integration contract.
import { createServer } from 'node:http'
import { endpoint, listen, readBody, verify } from '../dist/server/webhook.js'
const { key } = endpoint('http://127.0.0.1:4000/webhooks', process.env.SANDBOX_SECRET)
const orders = new Map(),
  seen = new Set()
const server = createServer(async (req, res) => {
  try {
    const body = await readBody(req)
    if (req.method !== 'POST' || !verify(key, req.headers, body)) return res.writeHead(401).end()
    const message = JSON.parse(body)
    if (message.test !== true) return res.writeHead(400).end()
    const id = message.transactionId ?? message.data?.transactionId
    if (typeof id !== 'string') return res.writeHead(400).end()
    if (req.url === '/state')
      return res.end(
        JSON.stringify({
          transactionId: id,
          state: orders.has(id) ? 'succeeded' : 'none',
          orders: orders.get(id) ?? 0,
          refunds: 0,
        }),
      )
    if (
      req.url !== '/webhooks' ||
      message.type !== 'payment.succeeded' ||
      message.id !== req.headers['webhook-id']
    )
      return res.writeHead(422).end()
    const duplicate = seen.has(message.id)
    seen.add(message.id)
    orders.set(id, 1)
    res.end(JSON.stringify({ state: 'succeeded', orders: 1, refunds: 0, duplicate }))
  } catch {
    res.writeHead(400).end()
  }
})
console.log(await listen(server, Number(process.env.PORT ?? 4000)))
