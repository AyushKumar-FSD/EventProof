import { Guests, Refusal, Stream } from './guests.js'
import type { Queue } from './queue.js'
import { spec } from './openapi.js'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { sample, listen, readBody, endpoint } from './webhook.js'
import { Store } from './store.js'
import { Engine } from './engine.js'
import { UserError } from './plan.js'
import { seed } from './demo.js'
import { query } from './queries.js'

export async function application(
  path: string,
  port: number,
  loadDemo: boolean,
  custom?: ReturnType<typeof endpoint>,
  queue?: Queue,
) {
  const stream = new Stream()
  const store = new Store(path)
  const demo = await sample(store.db)
  const engine = new Engine(store, demo, custom, stream.changed)
  const web = await serve(port, queue, { engine, stream, owner: '' })
  const ready = loadDemo && !store.runs().length ? seed(engine) : Promise.resolve()
  return {
    ...web,
    engine,
    ready,
    close() {
      web.close()
      stream.close()
      demo.server.closeAllConnections()
      demo.server.close()
      store.db.close()
    },
  }
}

export async function hosted(port: number, guests: Guests) {
  await guests.init()
  const web = await serve(port, guests.queue, undefined, guests)
  return {
    ...web,
    async close() {
      web.close()
      await guests.close()
    },
  }
}

async function serve(
  port: number,
  queue?: Queue,
  local?: { engine: Engine; stream: Stream; owner: string },
  guests?: Guests,
) {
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
      if (guests) guests.check(req)
      else if (!host || !hostnames.has(host) || (origin && origin !== 'http://' + host))
        return json({ error: 'Forbidden origin.' }, 403)
      const { pathname: p, searchParams: s } = new URL(req.url!, 'http://' + host)
      if (req.method === 'GET' && p === '/healthz') {
        if (queue) await queue.db.query('SELECT 1')
        return json({ status: 'ok', mode: guests ? 'hosted' : 'local', revision: process.env.REVISION })
      }
      if (req.method === 'GET' && p === '/') await guests?.cookie(req, res)
      const session =
        guests && (p.startsWith('/api/') || p === '/metrics') ? await guests.session(req) : undefined
      const workspace = session ?? local
      if (!workspace && req.method !== 'GET') return json({ error: 'Not found.' }, 404)
      if (req.method === 'POST') {
        if (req.headers['content-type']?.split(';')[0] !== 'application/json')
          return json({ error: 'JSON required.' }, 415)
        let body
        try {
          body = JSON.parse(await readBody(req))
        } catch {
          throw new UserError('Expected JSON up to 8 KB.')
        }
        const { engine, owner } = workspace!
        let release = session ? await guests!.reserve(session, p, body) : undefined
        try {
          if (p === '/api/jobs' && queue) return json(await queue.submit(body, owner), 202)
          if (p === '/api/compare') return json(await engine.compare(body))
          if (p === '/api/runs') {
            const { run, done, ready } = engine.start(body)
            const finish = release
            release = undefined
            done
              .catch((err) => {
                console.error('Simulation interrupted', err.message)
                if (local) {
                  process.exitCode = 1
                  server.close()
                  server.closeAllConnections()
                  local.engine.demo.server.close()
                }
              })
              .finally(finish)
            await ready
            return json(run, 202)
          }
          if (p === '/api/replay' && typeof body?.txId === 'string' && typeof body.eventId === 'string')
            return json(await engine.replay(body.txId, body.eventId, body.authorized === true))
        } finally {
          release?.()
        }
      }
      if (req.method === 'GET') {
        if (p === '/api/jobs' && queue) return json(await queue.list(s.get('id'), workspace!.owner))
        if (p === '/openapi.json') return json(spec)
        if (p === '/api/benchmarks') return json(JSON.parse(await readFile('benchmark-results.json', 'utf8')))
        if (p === '/metrics') {
          const { engine } = workspace!
          const store = engine.store
          const runs = await store.runs()
          const gauges = {
            runs: runs.length,
            dead_letters: await store.deadCount(),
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
          workspace!.stream.subscribe(res)
          return
        }
        if (p.startsWith('/api/')) {
          const result = await query(workspace!.engine, p, s, !!queue)
          if (session && p === '/api/summary')
            return json({
              ...result,
              expires: session.expires,
              ephemeral: process.env.EVENTPROOF_EPHEMERAL === '1',
            })
          if (result !== undefined) {
            if (p === '/api/report')
              res.setHeader(
                'Content-Disposition',
                'attachment; filename=eventproof-' + Number(s.get('run')) + '.json',
              )
            return json(result)
          }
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
      if (error instanceof Refusal) return json({ error: error.message }, error.status)
      if (error instanceof UserError) return json({ error: error.message }, 400)
      console.error(error)
      json({ error: 'Internal error. Check the server log.' }, 500)
    }
  })
  const url = await listen(server, port, process.env.EVENTPROOF_CONTAINER === '1' ? '0.0.0.0' : '127.0.0.1')
  hostnames.add(new URL(url).host)
  hostnames.add(new URL(url).host.replace('127.0.0.1', 'localhost'))
  server.requestTimeout = 10000
  server.headersTimeout = 10000
  const heartbeat = setInterval(() => {
    for (const res of local?.stream.clients ?? []) res.write(': live\n\n')
    guests?.heartbeat()
  }, 15000)
  return {
    url,
    close() {
      clearInterval(heartbeat)
      server.closeAllConnections()
      server.close()
    },
  }
}
