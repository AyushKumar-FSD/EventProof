import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { request as localRequest } from 'node:http'
import { pathToFileURL } from 'node:url'

// Exercise the same guest contract through Caddy in CI and on the live VM.
// Local tests inject a loopback listener only to avoid a dependency on a public certificate.
export async function verify(origin, local) {
  const url = new URL(origin)
  assert.equal(url.origin, origin)
  assert.equal(url.protocol, 'https:')
  if (local) assert.equal(new URL(local).hostname, '127.0.0.1')
  const call = (path, cookie = '', body, status = 200) =>
    new Promise((resolve, reject) => {
      const req = (local ? localRequest : request)(
        (local ?? origin) + path,
        {
          method: body ? 'POST' : 'GET',
          headers: { host: url.host, origin, cookie, 'content-type': 'application/json' },
          signal: AbortSignal.timeout(30000),
        },
        async (res) => {
          try {
            const chunks = []
            for await (const chunk of res) chunks.push(chunk)
            const raw = Buffer.concat(chunks).toString()
            assert.equal(res.statusCode, status, path + ' ' + raw.slice(0, 120))
            if (path === '/') {
              assert.match(raw, /main.js/)
              const value = res.headers['set-cookie'][0]
              assert.match(value, /HttpOnly; Secure; SameSite/)
              resolve(value.split(';')[0])
            } else resolve(JSON.parse(raw))
          } catch (e) {
            reject(e)
          }
        },
      )
      req.on('error', reject)
      req.end(body ? JSON.stringify(body) : undefined)
    })
  const health = await call('/healthz')
  assert.equal(health.mode, 'hosted')
  if (process.env.EXPECT_REVISION) assert.equal(health.revision, process.env.EXPECT_REVISION)
  const first = await call('/'),
    second = await call('/')
  assert.notEqual(first, second)
  const api = (path, body, status) => call('/api/' + path, first, body, status)
  const config = { scenario: 'concurrent', count: 8, copies: 4, concurrency: 4 }
  const trials = []
  for (let i = 0; i < 3; i++) {
    const [faulty, fixed] = await api('compare', config)
    assert.equal(faulty.stats.consistent, 0)
    assert.equal(fixed.stats.consistent, config.count)
    assert.equal(fixed.stats.tp, config.count * (config.copies - 1))
    for (const run of [faulty, fixed]) {
      assert.equal(run.stats.delivered, config.count * config.copies)
      const { attempts, consistent, tp, fp, fn, peak, rps, p95, latency, responses } = run.stats
      trials.push({
        trial: i + 1,
        target: run.config.target,
        attempts,
        consistent,
        tp,
        fp,
        fn,
        peak,
        rps,
        p95,
        meanMs: +(latency / responses).toFixed(2),
      })
    }
  }
  await call('/api/report?run=1', second, undefined, 404)
  const { id } = await api('runs', { scenario: 'outage', target: 'fixed', backoff: 20, retries: 1 }, 202)
  const wait = async (fn) => {
    for (let i = 0; i < 60; i++) {
      const result = await fn()
      if (result) return result
      await sleep(250)
    }
    throw Error('Run or worker did not finish in time')
  }
  await wait(async () => !(await api('summary')).busy)
  const { rows } = await api('dead?run=' + id)
  assert.equal(rows.length, 1)
  const { txId, eventId } = rows[0]
  await call('/api/replay', second, { txId, eventId }, 400)
  const replay = await api('replay', { txId, eventId })
  assert.equal(replay.verdict, 'Passed')
  const report = await api('report?run=' + id)
  assert.equal(report.run.verdict, 'Failed')
  assert.equal(report.recoveries.length, 1)
  assert.equal(report.run.recovery.verdict, 'Passed')
  const jobs = await Promise.all(
    [first, second].map(async (cookie) => {
      const job = await call('/api/jobs', cookie, { scenario: 'delayed', target: 'fixed', delay: 1000 }, 202)
      const result = await wait(async () => {
        const row = await call('/api/jobs?id=' + job.id, cookie)
        return row.finished && row
      })
      assert.equal(result.status, 'completed')
      assert.equal(result.result.metrics.consistency, 100)
      return result.worker
    }),
  )
  const results = {
    measuredAt: new Date().toISOString(),
    environment: local ? 'Local PostgreSQL and loopback HTTP' : origin,
    revision: health.revision,
    config,
    trials,
    recovery: 'Passed',
    workerCount: new Set(jobs).size,
  }
  console.log(JSON.stringify(results, null, 2))
  if (process.env.RESULT_FILE) writeFileSync(process.env.RESULT_FILE, JSON.stringify(results, null, 2) + '\n')
  return results
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await verify(process.argv[2])
