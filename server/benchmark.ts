import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
try {
  await engine.start({ scenario: 'succeeded', count: 20, concurrency: 4 }).done
  for (const scenario of ['concurrent', 'crash'])
    for (const injection of [0, 25, 50, 100])
      for (const target of ['faulty', 'fixed']) {
        const {
          config,
          started,
          ended,
          stats: s,
        } = await engine.start({ scenario, target, injection, count: 100, concurrency: 4 }).done
        const metrics = rates(s)
        results.push({ config, started, ended, metrics, stats: s })
        console.log(
          scenario,
          injection + '%',
          target,
          '•',
          metrics.consistency + '% consistent •',
          s.issues,
          'issues •',
          s.rps,
          'req/s • P95',
          s.p95,
          'ms',
        )
      }
  writeFileSync(
    'benchmark-results.json',
    JSON.stringify(
      { node: process.version, os: platform() + ' ' + release(), cores: cpus().length, results },
      null,
      2,
    ) + '\n',
  )
} finally {
  demo.server.close()
  store.db.close()
  rmSync(dir, { recursive: true, force: true })
}
