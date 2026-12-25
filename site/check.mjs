import assert from 'node:assert/strict'
import { createDemo } from '../dist/demo-test.mjs'
import { scenarios } from '../dist/shared/model.js'

const demo = await createDemo()
const summary = await demo.request('summary')
assert.ok(summary.runs.length)
assert.equal(summary.dead, 1)
assert.equal(summary.endpoint, undefined)
await assert.rejects(demo.request('runs', { target: 'custom', authorized: true }))
await assert.rejects(demo.request('compare', { target: 'custom' }))
const [bad, good] = await demo.request('compare', { scenario: 'concurrent', copies: 4 })
assert.equal(bad.verdict, 'Failed')
assert.equal(good.stats.tp, 3)
assert.equal(good.verdict, 'Passed')
const [dead] = (await demo.request('dead')).rows
await demo.request('replay', dead)
const report = await demo.request('report?run=' + dead.runId)
assert.equal(report.run.verdict, 'Failed')
assert.equal(report.run.recovery.verdict, 'Passed')
assert.equal((await demo.request('summary')).dead, 0)
assert.ok((await demo.request('findings')).length)
assert.ok((await demo.request('audit')).total)
assert.ok((await demo.request('log')).total)
for (const scenario of Object.keys(scenarios)) {
  const [faulty, corrected] = await demo.request('compare', { scenario, delay: 10, backoff: 10 })
  assert.equal(
    corrected.verdict,
    ['missing', 'outage', 'stuck'].includes(scenario) ? 'Failed' : 'Passed',
    scenario,
  )
  if (['duplicate', 'concurrent', 'invalid', 'crash', 'refund', 'reordered'].includes(scenario))
    assert.equal(faulty.verdict, 'Failed', scenario)
}
console.log(
  'Demo verified with SQLite, all scenarios, replay, comparison and custom destination restrictions.',
)
