import { scenarios, rates } from '../shared/model.js'
import type { Runner } from './runner.js'
import { UserError } from './plan.js'

export function query(
  engine: Runner<{ url: string; verifyUrl?: string } | undefined>,
  p: string,
  s: URLSearchParams,
  queue = false,
) {
  const { store, custom } = engine
  if (p === '/api/findings') return store.findings()
  if (p === '/api/summary')
    return {
      queue: !!queue,
      runs: store.runs(),
      busy: engine.busy,
      dead: store.deadCount(),
      endpoint: custom?.url,
    }
  const run = Number(s.get('run') || 0),
    offset = Number(s.get('offset') || 0)
  if (![run, offset].every((n) => Number.isSafeInteger(n) && n >= 0))
    throw new UserError('Invalid page or run.')
  if (p === '/api/tx' && s.has('id')) {
    const tx = store.tx(s.get('id')!)
    if (tx) return { ...tx, original: store.original(tx.id) }
  } else if (p === '/api/report' && run) {
    const item = store.run(run)
    if (item) {
      const [scenario, description, recommendation] = scenarios[item.config.scenario]
      const metrics = rates(item.stats)
      return {
        run: item,
        scenario,
        description,
        recommendation,
        metrics,
        transactions: store.originalTransactions(run),
        recoveries: store.history(run),
      }
    }
  } else if (['/api/tx', '/api/log', '/api/dead', '/api/audit'].includes(p)) {
    return store.page(
      p.slice(5) as 'tx' | 'log' | 'dead' | 'audit',
      run,
      (s.get('q') ?? '').slice(0, 100),
      offset,
    )
  }
}
