import { createServer } from 'node:http'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { application } from '../server/http.js'
import { listen, readBody, verify } from '../server/webhook.js'
import { rates } from '../shared/model.js'

test('custom receipts, reversed completion, independent verification and signature controls', async (t) => {
  let mode = 'deny',
    n = 0
  const key = randomBytes(32)
  const server = createServer(async (req, res) => {
    const body = await readBody(req)
    if (mode === 'deny') return void res.writeHead(403).end()
    if (!verify(key, req.headers, body)) return void res.writeHead(401).end()
    const i = ++n
    const data = JSON.parse(body)
    if (req.url === '/state')
      return void res.end(
        JSON.stringify({
          transactionId: data.transactionId,
          state: 'succeeded',
          orders: mode === 'wrong' ? 2 : 1,
          refunds: 0,
        }),
      )
    if (mode === 'bare' || mode === 'wrong' || (mode === 'partial' && i === 1))
      return void res.writeHead(204).end()
    const response = {
      state: mode === 'ambiguous' && i === 1 ? 'pending' : 'succeeded',
      orders: mode === 'double' ? i : 1,
      refunds: 0,
      duplicate: mode !== 'double' && i === 2,
    }
    setTimeout(() => res.end(JSON.stringify(response)), i === 1 ? 90 : 1)
  })
  const url = await listen(server)
  const custom = { url, key, verifyUrl: undefined as string | undefined }
  const app = await application(':memory:', 0, false, custom)
  t.after(() => {
    app.close()
    server.close()
  })
  const spec = await (await fetch(app.url + '/openapi.json')).json()
  assert.ok(spec.paths['/api/compare'].post)
  const pair = await (
    await fetch(app.url + '/api/compare', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"scenario":"duplicate"}',
    })
  ).json()
  assert.deepEqual(
    pair.map((r: { verdict: string }) => r.verdict),
    ['Failed', 'Passed'],
  )
  const meters = await (await fetch(app.url + '/metrics')).text()
  assert.match(meters, /eventproof_transactions 2\n/)
  assert.match(meters, /eventproof_delivery_attempts 4\n/)
  const run = (scenario: string) => {
    n = 0
    return app.engine.start({ target: 'custom', scenario, copies: 2, authorized: true }).done
  }
  assert.equal((await run('invalid')).verdict, 'Unverified')
  mode = 'single'
  const control = await run('invalid')
  assert.equal(control.verdict, 'Passed')
  assert.equal(control.stats.attempts, 5)
  const single = await run('concurrent')
  assert.equal(single.verdict, 'Passed')
  assert.equal(rates(single.stats).precision, 100)
  assert.equal(rates(single.stats).recall, 100)
  mode = 'partial'
  const partial = await run('concurrent')
  assert.equal(partial.verdict, 'Unverified')
  assert.equal(rates(partial.stats).precision, null)
  mode = 'ambiguous'
  assert.equal((await run('concurrent')).verdict, 'Unverified')
  mode = 'double'
  assert.equal((await run('concurrent')).verdict, 'Failed')
  custom.verifyUrl = url + '/state'
  mode = 'bare'
  assert.equal((await run('succeeded')).verdict, 'Passed')
  mode = 'wrong'
  assert.equal((await run('succeeded')).verdict, 'Failed')
  custom.verifyUrl = url + '/unavailable'
  mode = 'bare'
  assert.equal((await run('succeeded')).verdict, 'Unverified')
})
