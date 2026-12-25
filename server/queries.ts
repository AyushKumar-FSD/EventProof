import { scenarios, rates } from '../shared/model.js'
import type { Runner } from './runner.js'
import { UserError } from './plan.js'

export async function query(
  engine: Runner<
    { url: string; verifyUrl?: string } | undefined,
    import('./store.js').Store | import('./postgres.js').PgStore
  >,
  p: string,
  s: URLSearchParams,
  queue = false,
) {
  const { store, custom } = engine
  if (p === '/api/findings') return store.findings()
  if (p === '/api/summary')
    return {
      queue: !!queue,
      runs: await store.runs(),
      busy: engine.busy,
      dead: await store.deadCount(),
      endpoint: custom?.url,
    }
  const run = Number(s.get('run') || 0),
    offset = Number(s.get('offset') || 0)
  if (![run, offset].every((n) => Number.isSafeInteger(n) && n >= 0))
    throw new UserError('Invalid page or run.')
  if (p === '/api/tx' && s.has('id')) {
    const tx = await store.tx(s.get('id')!)
    if (tx) return { ...tx, original: await store.original(tx.id) }
  } else if (p === '/api/report' && run) {
    const item = await store.run(run)
    if (item) {
      const [scenario, description, recommendation] = scenarios[item.config.scenario]
      const metrics = rates(item.stats)
      return {
        run: item,
        scenario,
        description,
        recommendation,
        metrics,
        transactions: await store.originalTransactions(run),
        recoveries: await store.history(run),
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
