import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { endpoint, listen, now, readBody, sign, verify } from '../server/webhook.js'
import { application } from '../server/http.js'
import { validate } from '../server/plan.js'
import { scenarios } from '../shared/model.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('reject malformed config, unapproved targets, tampering and stale timestamps', () => {
  for (const value of [
    { count: 4000 },
    { target: 'custom' },
    { target: 'https://example.org' },
    { concurrency: 0 },
    { scenario: 'toString' },
    { amount: 1.2 },
    { copies: 100 },
    [],
  ])
    assert.throws(() => validate(value, false))
  const key = randomBytes(32)
  assert.throws(() => endpoint('http://example.org', 'whsec_' + key.toString('base64')))
  assert.equal(verify(key, sign(key, 'a', '{}'), '{}'), true)
  assert.equal(verify(key, sign(key, 'a', '{}'), '[]'), false)
  assert.equal(verify(key, sign(key, 'a', '{}', now() - 301), '{}'), false)
})

test('run all scenarios against real receivers, drain the queue and replay', async (t) => {
  const app = await application(':memory:', 0, false)
  t.after(() => app.close())
  const { engine } = app
  for (const scenario of Object.keys(scenarios)) {
    const result = await engine.start({ scenario, target: 'fixed', delay: 15 }).done
    const dead = ['outage', 'missing', 'stuck'].includes(scenario)
    assert.equal(result.verdict, dead ? 'Failed' : 'Passed', scenario)
    if (scenario === 'rateLimit')
      assert.ok(engine.store.transactions(result.id)[0].events[0].attempts[1].waitMs! >= 1000)
    if (scenario === 'partial')
      assert.equal(engine.store.transactions(result.id)[0].actual?.refundedAmount, 100000)
    if (dead) {
      const [tx] = engine.store.transactions(result.id)
      assert.equal(engine.store.deadCount(), 1)
      const replay = await engine.replay(tx.id, tx.events.at(-1)!.payload.id, false)
      assert.equal(replay.verdict, 'Passed')
      assert.equal(engine.store.deadCount(), 0)
      const saved = engine.store.run(result.id)!
      assert.equal(saved.recovery!.stats.recovered, 1)
      assert.equal(saved.recovery!.verdict, 'Passed')
      assert.equal(saved.verdict, 'Failed')
      assert.deepEqual(saved.stats, result.stats)
      assert.deepEqual(engine.store.originalTransactions(result.id), [tx])
      assert.equal(engine.store.history(result.id).length, 1)
      const current = await (await fetch(app.url + '/api/tx?id=' + tx.id)).json()
      assert.equal(current.original.verdict, 'Failed')
      assert.equal(current.verdict, 'Passed')
      const report = await (await fetch(app.url + '/api/report?run=' + result.id)).json()
      assert.deepEqual(report.transactions, [tx])
      assert.equal(report.recoveries[0].transaction.verdict, 'Passed')
    }
    if (['network', 'retry', 'timeout', 'crash'].includes(scenario)) {
      assert.equal(result.stats.attempts, 2)
      assert.equal(result.stats.recovered, 1)
      assert.equal(result.stats.fp, 0)
      assert.equal(result.stats.tp, scenario === 'crash' ? 1 : 0)
    }
    if (
      [
        'concurrent',
        'duplicate',
        'reordered',
        'refund',
        'invalid',
        'crash',
        'distinct',
        'earlyRefund',
        'partial',
        'refundRace',
        'lostAck',
        'claimCrash',
        'rollback',
        'partialFailure',
      ].includes(scenario)
    )
      assert.equal((await engine.start({ scenario, target: 'faulty' }).done).verdict, 'Failed', scenario)
  }
  const r = await engine.start({
    scenario: 'concurrent',
    count: 10,
    concurrency: 4,
    injection: 50,
    target: 'fixed',
  }).done
  assert.equal(r.stats.tp, 15)
  assert.equal(r.stats.peak, 16)
  assert.equal(r.stats.delivered, 25)
  const [tx] = engine.store.transactions(r.id)
  const replay = await engine.replay(tx.id, tx.events[0].payload.id, false)
  assert.equal(replay.events[0].attempts.at(-1)?.result?.duplicate, true)
  assert.equal(replay.actual?.orders, 1)
  const page = engine.store.page('tx', 0, 'state:failed', 0)
  assert.equal(page.total, 1)
  assert.ok(
    engine.store
      .findings()
      .some((f) => f.title === 'Duplicate order created' && f.severity === 'Critical' && f.count > 0),
  )
  const busy = engine.start({ scenario: 'delayed', delay: 20 })
  assert.throws(() => engine.start({ scenario: 'pending' }))
  await busy.done
})

test('HTTP API restricts origin, verifies authorized deliveries and distinguishes absent evidence', async (t) => {
  const key = randomBytes(32)
  let calls = 0
  const receiver = createServer(async (req, res) => {
    const body = await readBody(req)
    assert.ok(verify(key, req.headers, body))
    assert.equal(JSON.parse(body).test, true)
    assert.equal(req.headers['x-demo-token'], undefined)
    calls++
    if (calls === 2) return void res.writeHead(302, { location: '/redirect' }).end()
    res.writeHead(204).end()
  })
  const url = await listen(receiver)
  t.after(() => receiver.close())
  const app = await application(':memory:', 0, false, endpoint(url, 'whsec_' + key.toString('base64')))
  t.after(() => app.close())
  const submit = (data: unknown, origin = app.url) =>
    fetch(app.url + '/api/runs', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(data),
    })
  assert.equal((await submit({}, 'http://invalid.example')).status, 403)
  assert.equal((await submit({ target: 'custom' })).status, 400)
  const input = { target: 'custom', scenario: 'succeeded', authorized: true }
  assert.equal((await submit(input)).status, 202)
  while (app.engine.busy) await new Promise((r) => setTimeout(r, 10))
  assert.equal(app.engine.store.run(1)?.verdict, 'Unverified')
  const bad = await app.engine.start(input).done
  assert.equal(bad.verdict, 'Failed')
  assert.equal(calls, 2)
  const report = await (await fetch(app.url + '/api/report?run=1')).json()
  assert.equal(report.transactions[0].events[0].attempts[0].code, 204)
  assert.equal(report.metrics.consistency, null)
  assert.ok(report.recommendation)
})

test('persist a planned run and recover unfinished events after restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ep-test-'))
  const file = join(dir, 'test.sqlite')
  const app = await application(file, 0, false)
  const r = await app.engine.start({ scenario: 'succeeded', target: 'fixed' }).done
  const [tx] = app.engine.store.transactions(r.id)
  tx.events[0].done = false
  tx.verdict = r.verdict = 'Running'
  app.engine.store.save(tx)
  app.engine.store.update(r)
  app.close()
  const restarted = await application(file, 0, false)
  t.after(() => {
    restarted.close()
    rmSync(dir, { recursive: true, force: true })
  })
  assert.equal(restarted.engine.store.deadCount(), 1)
  assert.equal(restarted.engine.store.run(r.id)?.verdict, 'Interrupted')
  assert.equal((await restarted.engine.replay(tx.id, tx.events[0].payload.id, false)).actual?.orders, 1)
})
