#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from 'node:fs'
import { rates, scenarios, localOnly, type Scenario, type Config } from '../shared/model.js'
import { diagnose } from '../shared/findings.js'
import { Engine } from './engine.js'
import { Store } from './store.js'
import { sample, endpoint } from './webhook.js'
import { validate } from './plan.js'

const [command, suite, file = 'eventproof.config.json'] = process.argv.slice(2)
const path = 'data/cli-results.json'
const aliases: Record<string, string> = { 'duplicate-payment': 'duplicate', 'retry-failure': 'retry' }
async function run() {
  if (command === 'benchmark') {
    await import('./benchmark.js')
    return
  }
  if (command === 'report') {
    console.log(readFileSync(path, 'utf8'))
    return
  }
  if (command !== 'run' || !suite) {
    console.log(
      'eventproof run <scenario|all|suite> [config.json]  |  report  |  benchmark\n' +
        Object.keys(scenarios).join(', '),
    )
    if (command !== '--help') process.exitCode = 2
    return
  }
  const input =
    file === 'eventproof.config.json' && !existsSync(file) && !process.argv[4]
      ? {}
      : JSON.parse(readFileSync(file, 'utf8'))
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected a JSON object.')
  const { scenarios: list, thresholds = {}, ...options } = input
  if (!thresholds || typeof thresholds !== 'object' || Array.isArray(thresholds))
    throw new Error('Invalid thresholds')
  for (const [name, n] of Object.entries(thresholds))
    if (
      !['minimumConsistency', 'maximumP95Ms', 'maximumCriticalIssues'].includes(name) ||
      typeof n !== 'number' ||
      !Number.isFinite(n) ||
      n < 0 ||
      (name === 'minimumConsistency' && n > 100) ||
      (name === 'maximumCriticalIssues' && !Number.isInteger(n))
    )
      throw new Error('Invalid threshold ' + name)
  const custom =
    options.target === 'custom'
      ? endpoint(process.env.SANDBOX_URL, process.env.SANDBOX_SECRET, process.env.SANDBOX_VERIFY_URL)
      : undefined
  const selected =
    suite === 'all'
      ? Object.keys(scenarios).filter((s) => !custom || !localOnly(s as Scenario))
      : suite === 'suite'
        ? list
        : [suite]
  if (!Array.isArray(selected) || !selected.length || selected.length > Object.keys(scenarios).length)
    throw new Error('Provide a non-empty scenarios list.')
  const configs: Config[] = selected.map((name) =>
    validate(
      { target: 'fixed', ...options, scenario: Object.hasOwn(aliases, name) ? aliases[name] : name },
      !!custom,
    ),
  )
  const store = new Store(':memory:')
  const demo = await sample(store.db)
  const engine = new Engine(store, demo, custom)
  const reports = []
  try {
    for (const c of configs) {
      const result = await engine.start({ ...c, authorized: options.authorized }).done
      const transactions = store.transactions(result.id)
      const metrics = rates(result.stats)
      const critical = transactions.flatMap(diagnose).filter((f) => f.severity === 'Critical').length
      const violations = []
      if (result.verdict !== 'Passed') violations.push(result.verdict)
      if (
        thresholds.minimumConsistency !== undefined &&
        (metrics.consistency === null || metrics.consistency < thresholds.minimumConsistency)
      )
        violations.push('minimumConsistency')
      if (
        thresholds.maximumP95Ms !== undefined &&
        (result.stats.p95 === null || result.stats.p95 > thresholds.maximumP95Ms)
      )
        violations.push('maximumP95Ms')
      if (critical > thresholds.maximumCriticalIssues) violations.push('maximumCriticalIssues')
      reports.push({ run: result, metrics, critical, violations, transactions })
      console.log(
        c.scenario,
        result.verdict,
        metrics.consistency ?? 'unverified',
        'consistency (%) •',
        critical,
        'critical •',
        violations.join(', ') || 'checks passed',
      )
      if (violations.length) process.exitCode = 1
    }
    mkdirSync('data', { recursive: true })
    const tmp = path + '.' + process.pid
    writeFileSync(tmp, JSON.stringify(reports, null, 2) + '\n')
    renameSync(tmp, path)
  } finally {
    demo.server.close()
    store.db.close()
  }
}
run().catch((e) => {
  console.error(e.message)
  process.exitCode = 2
})
