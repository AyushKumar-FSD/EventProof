import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { rates, type Config, type Metrics } from '../shared/model.js'

test('published trials reproduce their rates, median throughput and latency ranges', () => {
  const data = JSON.parse(readFileSync('benchmark-results.json', 'utf8'))
  const results: { config: Config; stats: Metrics; trial: number; metrics: ReturnType<typeof rates> }[] =
    data.results
  assert.equal(data.trials, 5)
  assert.equal(data.groups.length, 42)
  assert.equal(results.length, data.groups.length * data.trials)
  const unique = new Set()
  for (const group of data.groups) {
    const key = JSON.stringify(group.config)
    unique.add(key)
    const rows = results.filter((row) => JSON.stringify(row.config) === key)
    assert.deepEqual(
      rows.map((r) => r.trial),
      [1, 2, 3, 4, 5],
    )
    for (const { config, stats, metrics } of rows) {
      assert.equal(stats.completed, config.count)
      assert.deepEqual(metrics, rates(stats))
      assert.ok(stats.peak <= 16)
      if (config.scenario === 'concurrent' && config.injection === 100) {
        assert.equal(stats.attempts, config.count * config.copies)
        assert.equal(metrics.success, 100)
        assert.equal(metrics.consistency, config.target === 'fixed' ? 100 : 0)
        assert.equal(metrics.recall, metrics.consistency)
      }
    }
    const means = rows.map((r) => r.metrics.avgMs!).sort((a, b) => a - b)
    assert.deepEqual(group.average, { min: means[0], median: means[2], max: means[4] })
    for (const field of ['rps', 'p50', 'p95', 'p99', 'issues'] as const) {
      const values = rows.map((r) => r.stats[field]!).sort((a, b) => a - b)
      assert.deepEqual(group[field], { min: values[0], median: values[2], max: values[4] })
    }
  }
  assert.equal(unique.size, data.groups.length)
})
