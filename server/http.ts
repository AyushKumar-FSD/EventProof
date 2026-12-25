import type { Queue } from './queue.js'
import { spec } from './openapi.js'
import { createServer, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { sample, listen, readBody, endpoint } from './webhook.js'
import { Store } from './store.js'
import { Engine } from './engine.js'
import { UserError } from './plan.js'
import { seed } from './demo.js'
import { scenarios, rates } from '../shared/model.js'

export async function application(
  path: string,
  port: number,
  loadDemo: boolean,
  custom?: ReturnType<typeof endpoint>,
  queue?: Queue,
) {
  const clients = new Set<ServerResponse>()
  let timer: NodeJS.Timeout | undefined
  function changed() {
    timer ??= setTimeout(() => {
      timer = undefined
      for (const client of clients) client.write('data: update\n\n')
    }, 150)
  }
  const hostnames = new Set<string>()
  const server = createServer(async (req, res) => {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; object-src 'none'; style-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    )
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Cache-Control', 'no-store')
    function json(value: unknown, status = 200) {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(value))
    }
    try {
      const { host, origin } = req.headers
      if (!host || !hostnames.has(host) || (origin && origin !== 'http://' + host))
        return json({ error: 'Forbidden origin.' }, 403)
      const { pathname: p, searchParams: s } = new URL(req.url!, 'http://' + host)
      if (req.method === 'POST') {
        if (req.headers['content-type']?.split(';')[0] !== 'application/json')
          return json({ error: 'JSON required.' }, 415)
        let body
        try {
          body = JSON.parse(await readBody(req))
        } catch {
          throw new UserError('Expected JSON up to 8 KB.')
        }
        if (p === '/api/jobs' && queue) return json(await queue.submit(body), 202)
        if (p === '/api/compare') {
          if (!body || typeof body !== 'object' || Array.isArray(body) || body.target === 'custom')
            throw new UserError('Compare the two local receivers only.')
          const faulty = await engine.start({ ...body, target: 'faulty' }).done
          const fixed = await engine.start({ ...body, target: 'fixed' }).done
          return json([faulty, fixed])
        }
        if (p === '/api/runs') {
          const { run, done } = engine.start(body)
          done.catch((err) => {
            console.error(err)
            process.exitCode = 1
            server.close()
            server.closeAllConnections()
            demo.server.close()
          })
          return json(run, 202)
        }
        if (p === '/api/replay' && typeof body?.txId === 'string' && typeof body.eventId === 'string')
          return json(await engine.replay(body.txId, body.eventId, body.authorized === true))
      }
      if (req.method === 'GET') {
        if (p === '/api/jobs' && queue) return json(await queue.list(s.get('id')))
        if (p === '/openapi.json') return json(spec)
        if (p === '/api/benchmarks') return json(JSON.parse(await readFile('benchmark-results.json', 'utf8')))
        if (p === '/metrics') {
          const runs = store.runs()
          const gauges = {
            runs: runs.length,
            dead_letters: store.deadCount(),
            busy: Number(engine.busy),
            transactions: runs.reduce((n, r) => n + r.stats.completed, 0),
            delivery_attempts: runs.reduce((n, r) => n + r.stats.attempts, 0),
            issues: runs.reduce((n, r) => n + r.stats.issues, 0),
          }
          res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' }).end(
            Object.entries(gauges)
              .map(
                ([name, value]) =>
                  '# TYPE eventproof_' + name + ' gauge\neventproof_' + name + ' ' + value + '\n',
              )
              .join(''),
          )
          return
        }
        if (p === '/api/live') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
          clients.add(res)
          res.on('close', () => clients.delete(res))
          res.write('data: connected\n\n')
          return
        }
        if (p === '/api/findings') return json(store.findings())
        if (p === '/api/summary')
          return json({
            queue: !!queue,
            runs: store.runs(),
            busy: engine.busy,
            dead: store.deadCount(),
            endpoint: custom?.url,
          })
        const run = Number(s.get('run') || 0),
          offset = Number(s.get('offset') || 0)
        if (![run, offset].every((n) => Number.isSafeInteger(n) && n >= 0))
          throw new UserError('Invalid page or run.')
        if (p === '/api/tx' && s.has('id')) {
          const tx = store.tx(s.get('id')!)
          if (tx) return json({ ...tx, original: store.original(tx.id) })
        } else if (p === '/api/report' && run) {
          const item = store.run(run)
          if (item) {
            res.setHeader('Content-Disposition', 'attachment; filename=eventproof-' + run + '.json')
            const [scenario, description, recommendation] = scenarios[item.config.scenario]
            const metrics = rates(item.stats)
            return json({
              run: item,
              scenario,
              description,
              recommendation,
              metrics,
              transactions: store.originalTransactions(run),
              recoveries: store.history(run),
            })
          }
        } else if (['/api/tx', '/api/log', '/api/dead', '/api/audit'].includes(p)) {
          return json(
            store.page(
              p.slice(5) as 'tx' | 'log' | 'dead' | 'audit',
              run,
              (s.get('q') ?? '').slice(0, 100),
              offset,
            ),
          )
        }
        const files: Record<string, [string, string]> = {
          '/': ['web/index.html', 'text/html; charset=utf-8'],
          '/main.js': ['dist/public/main.js', 'text/javascript'],
          '/main.css': ['dist/public/main.css', 'text/css'],
          '/logo.svg': ['web/logo.svg', 'image/svg+xml'],
        }
        if (/^\/inter-latin-wght-normal-[\w-]+\.woff2$/.test(p)) files[p] = ['dist/public' + p, 'font/woff2']
        if (Object.hasOwn(files, p)) {
          const [file, type] = files[p]
          const buf = await readFile(file)
          res.writeHead(200, { 'Content-Type': type }).end(buf)
          return
        }
      }
      json({ error: 'Not found.' }, 404)
    } catch (error) {
      if (error instanceof UserError) return json({ error: error.message }, 400)
      console.error(error)
      json({ error: 'Internal error. Check the server log.' }, 500)
    }
  })
  const url = await listen(server, port, process.env.EVENTPROOF_CONTAINER === '1' ? '0.0.0.0' : '127.0.0.1')
  const store = new Store(path)
  const demo = await sample(store.db)
  const engine = new Engine(store, demo, custom, changed)
  hostnames.add(new URL(url).host)
  hostnames.add(new URL(url).host.replace('127.0.0.1', 'localhost'))
  const heartbeat = setInterval(() => {
    for (const client of clients) client.write(': live\n\n')
  }, 15000)
  server.on('close', () => clearInterval(heartbeat))
  const ready = loadDemo && !store.runs().length ? seed(engine) : Promise.resolve()
  return {
    url,
    engine,
    ready,
    close() {
      server.closeAllConnections()
      server.close()
      demo.server.closeAllConnections()
      demo.server.close()
      store.db.close()
    },
  }
}
