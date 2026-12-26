import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { request } from 'node:http'
import { Pool } from 'pg'
import { openQueue } from '../server/queue.js'
import { hosted } from '../server/http.js'
import { Guests } from '../server/guests.js'
import { readBody } from '../server/webhook.js'
import { scenarios } from '../shared/model.js'
import { sleep } from '../server/runner.js'
import { sandboxPolicy, verifiedSandbox } from '../server/sandbox.js'

test('hosted sandbox consent binds paths and a public IP, and rejects unapproved requests before connecting', async () => {
  const target = { url: 'https://receiver.example/webhook', key: randomBytes(32) }
  for (const ip of [
    'localhost',
    '127.0.0.1',
    '10.0.0.1',
    '169.254.169.254',
    '192.168.0.4',
    '172.31.1.2',
    '100.100.100.200',
    '::1',
    '0.0.0.0',
    '198.51.100.2',
    '224.0.0.1',
  ])
    assert.throws(() => sandboxPolicy(target, ip))
  const address = '1.1.1.1'
  assert.throws(() => sandboxPolicy({ ...target, url: 'http://receiver.example' }, address))
  const original = sandboxPolicy(target, address)
  assert.notEqual(original.proof, sandboxPolicy({ ...target, url: target.url + '/second' }, address).proof)
  await assert.rejects(
    verifiedSandbox(target, address).deliver('https://other.example', '{}', {}, AbortSignal.timeout(10)),
    /Unapproved/,
  )
})

test(
  'hosted HTTP sessions isolate PostgreSQL history, receiver effects, jobs and recovery across restart',
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const schema = 'ep_' + randomBytes(6).toString('hex')
    const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL })
    await admin.query('CREATE SCHEMA ' + schema)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', '-c search_path=' + schema)
    const queue = await openQueue(url.href)
    const origin = 'https://eventproof.test'
    const launch = () => hosted(0, new Guests(origin, queue))
    let app = await launch()
    t.after(async () => {
      await app.close()
      await queue.db.end()
      await admin.query('DROP SCHEMA ' + schema + ' CASCADE')
      await admin.end()
    })
    const call = (path: string, cookie = '', body?: object, headers: Record<string, string> = {}) =>
      new Promise<{ status: number; cookie: string; data: any }>((resolve, reject) => {
        const req = request(
          app.url + path,
          {
            method: body ? 'POST' : 'GET',
            headers: {
              host: 'eventproof.test',
              cookie,
              origin,
              'content-type': 'application/json',
              ...headers,
            },
          },
          async (res) => {
            try {
              const raw = await readBody(res, 1024 * 1024)
              resolve({
                status: res.statusCode!,
                cookie: res.headers['set-cookie']?.[0] ?? '',
                data: res.headers['content-type']?.includes('json') ? JSON.parse(raw) : raw,
              })
            } catch (e) {
              reject(e)
            }
          },
        )
        req.on('error', reject)
        req.end(body ? JSON.stringify(body) : undefined)
      })
    assert.equal((await call('/healthz')).data.mode, 'hosted')
    const probeHost = 'eventproof.test:' + new URL(app.url).port
    const probe = (path: string, host: string) =>
      new Promise<number>((resolve, reject) => {
        const req = request(app.url + path, { headers: { host } }, (res) => {
          res.resume()
          resolve(res.statusCode!)
        })
        req.on('error', reject)
        req.end()
      })
    assert.equal(await probe('/healthz', probeHost), 200)
    assert.equal(await probe('/healthz', 'other.test:' + new URL(app.url).port), 403)
    assert.equal(await probe('/', probeHost), 403)
    assert.equal(await probe('/api/summary', probeHost), 403)
    assert.equal((await call('/api/summary')).status, 401)
    assert.equal((await call('/', '', undefined, { host: 'evil.test' })).status, 403)
    const first = await call('/')
    assert.match(first.cookie, /HttpOnly; Secure; SameSite=Lax/)
    const a = first.cookie.split(';')[0],
      b = (await call('/')).cookie.split(';')[0]
    assert.notEqual(a, b)
    assert.equal((await call('/api/runs', a, {}, { origin: 'https://evil.test' })).status, 403)
    assert.equal((await call('/api/jobs', a, { count: 21 })).status, 400)
    assert.equal((await call('/api/compare', a, { concurrency: 16 })).status, 400)
    assert.equal((await call('/api/runs', a, { target: 'custom', authorized: true })).status, 400)
    const pair = await call('/api/compare', a, {
      scenario: 'concurrent',
      count: 4,
      concurrency: 4,
      copies: 4,
    })
    assert.equal(pair.status, 200)
    assert.deepEqual(
      pair.data.map((r: any) => r.verdict),
      ['Failed', 'Passed'],
    )
    assert.equal(pair.data[1].stats.tp, 12)
    assert.equal((await call('/api/log', a)).data.total, 32)
    assert.equal((await call('/api/tx?q=state:succeeded', a)).data.total, 8)
    assert.ok((await call('/api/findings', a)).data.length)
    assert.equal((await call('/api/audit', a)).data.total, 4)
    for (const path of ['summary', 'log', 'audit', 'findings', 'tx']) {
      const response = await call('/api/' + path, b)
      assert.equal(response.data.total ?? response.data.runs?.length ?? response.data.length, 0)
    }
    const tx = (await call('/api/report?run=2', a)).data.transactions[0]
    const replay = { txId: tx.id, eventId: tx.events[0].payload.id }
    assert.equal((await call('/api/replay', b, replay)).status, 400)
    assert.equal((await call('/api/tx?id=' + tx.id, b)).status, 404)
    assert.equal((await call('/api/report?run=2', b)).status, 404)
    const job = await call('/api/jobs', a, { target: 'fixed' })
    assert.equal(job.status, 202)
    assert.equal((await call('/api/jobs?id=' + job.data.id, b)).status, 400)
    assert.equal((await call('/api/jobs', b)).data.length, 0)
    assert.ok(await queue.work('worker'))
    assert.equal((await call('/api/jobs?id=' + job.data.id, a)).data.status, 'completed')
    await app.close()
    app = await launch()
    assert.equal((await call('/api/summary', a)).data.runs.length, 2)
    const recovered = await call('/api/replay', a, replay)
    assert.equal(recovered.data.actual.orders, 1)
    assert.equal(recovered.data.events[0].attempts.at(-1).result.duplicate, true)
    const report = await call('/api/report?run=2', a)
    assert.equal(report.data.transactions[0].events[0].attempts.length, 4)
    assert.equal(report.data.recoveries.length, 1)
    assert.equal((await call('/api/summary', a)).data.runs[0].recovery.verdict, 'Passed')
    for (const [i, scenario] of Object.keys(scenarios).entries()) {
      const headers = { 'x-real-ip': '192.0.2.' + (i + 1) }
      const run = await call('/api/runs', a, { scenario, target: 'fixed', delay: 15, backoff: 10 }, headers)
      assert.equal(run.status, 202, scenario)
      const get = () => call('/api/report?run=' + run.data.id, a, undefined, headers)
      let r = await get()
      for (let n = 0; n < 120 && r.data.run.verdict === 'Running'; n++) {
        await sleep(40)
        r = await get()
      }
      if (['outage', 'missing', 'stuck'].includes(scenario)) {
        const {
          data: { rows },
        } = await call('/api/dead?run=' + run.data.id, a)
        assert.equal(rows.length, 1, scenario)
        const { txId, eventId } = rows[0]
        assert.equal((await call('/api/replay', a, { txId, eventId })).data.verdict, 'Passed', scenario)
        assert.equal((await call('/api/dead', a)).data.total, 0)
      } else assert.equal(r.data.run.verdict, 'Passed', scenario)
    }
    for (let i = 0; i < 30; i++) await call('/api/jobs', b, { count: 999 }, { 'x-real-ip': '192.0.2.99' })
    assert.equal((await call('/api/jobs', b, {}, { 'x-real-ip': '192.0.2.99' })).status, 429)
    await app.close()
    await queue.db.query("UPDATE ep_guests SET expires=now()-interval '10 minutes'")
    app = await launch()
    assert.equal((await call('/api/summary', a)).status, 401)
    for (const table of [
      'ep_guests',
      'ep_runs',
      'ep_tx',
      'ep_payments',
      'ep_log',
      'ep_recovery',
      'ep_audit',
      'eventproof_jobs',
    ])
      assert.equal((await queue.db.query('SELECT 1 FROM ' + table)).rowCount, 0)
  },
)
