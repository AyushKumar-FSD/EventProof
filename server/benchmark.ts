import { mkdtempSync, rmSync, writeFileSync, renameSync } from 'node:fs'
import { cpus, platform, release } from 'node:os'
import { Engine } from './engine.js'
import { Store } from './store.js'
import { sample } from './webhook.js'
import { rates } from '../shared/model.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'eventproof-'))
const store = new Store(join(dir, 'benchmark.sqlite'))
const demo = await sample(store.db)
const engine = new Engine(store, demo, undefined)
const results = []
const groups = []
const trials = 5
const workloads = [
  ...[0, 10, 25, 50, 100].flatMap((injection) =>
    ['concurrent', 'crash'].map((scenario) => ({
      scenario,
      injection,
      count: 100,
      concurrency: 4,
      retries: 2,
    })),
  ),
  ...[1, 2, 4, 8, 16].map((concurrency) => ({
    scenario: 'succeeded',
    injection: 0,
    count: 100,
    concurrency,
    retries: 2,
  })),
  ...[50, 250].map((count) => ({
    scenario: 'concurrent',
    injection: 100,
    count,
    concurrency: 4,
    retries: 2,
  })),
  ...[0, 1, 2, 3].map((retries) => ({
    scenario: 'retry',
    injection: 100,
    count: 50,
    concurrency: 16,
    retries,
  })),
]
function range(values: (number | null | undefined)[]) {
  const sorted = values.filter((n): n is number => n != null).sort((a, b) => a - b)
  if (!sorted.length) return null
  return { min: sorted[0], median: sorted[Math.floor(sorted.length / 2)], max: sorted.at(-1) }
}
try {
  for (const target of ['fixed', 'faulty'])
    await engine.start({ target, scenario: 'succeeded', count: 20, concurrency: 4 }).done
  for (const work of workloads) {
    const group = []
    for (let trial = 1; trial <= trials; trial++) {
      for (const target of trial % 2 ? ['faulty', 'fixed'] : ['fixed', 'faulty']) {
        const { config, started, ended, stats } = await engine.start({ ...work, target, backoff: 10 }).done
        const metrics = rates(stats)
        const row = { trial, config, started, ended, metrics, stats }
        results.push(row)
        group.push(row)
      }
    }
    for (const target of ['faulty', 'fixed']) {
      const rows = group.filter((r) => r.config.target === target)
      const stats = rows.map((r) => r.stats)
      const g = {
        config: rows[0].config,
        rps: range(stats.map((s) => s.rps)),
        average: range(rows.map((r) => r.metrics.avgMs)),
        receiver: range(stats.map((s) => s.receiverAvg)),
        p50: range(stats.map((s) => s.p50)),
        p95: range(stats.map((s) => s.p95)),
        p99: range(stats.map((s) => s.p99)),
        consistency: range(rows.map((r) => r.metrics.consistency)),
        recovery: range(rows.map((r) => r.metrics.recovery)),
        issues: range(stats.map((s) => s.issues)),
      }
      groups.push(g)
    }
    console.log(
      results.length +
        ' trials complete • ' +
        work.scenario +
        ' ' +
        work.injection +
        '% · ' +
        work.count +
        ' payments · ' +
        work.concurrency +
        ' workers',
    )
  }
  const tmp = 'benchmark-results.' + process.pid + '.tmp'
  writeFileSync(
    tmp,
    JSON.stringify(
      {
        node: process.version,
        os: platform() + ' ' + release(),
        cores: cpus().length,
        trials,
        warmup: 40,
        groups,
        results,
      },
      null,
      2,
    ) + '\n',
  )
  renameSync(tmp, 'benchmark-results.json')
} finally {
  demo.server.close()
  store.db.close()
  rmSync(dir, { recursive: true, force: true })
}
