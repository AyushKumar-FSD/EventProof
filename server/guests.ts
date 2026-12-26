import { createHash, randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Engine } from './engine.js'
import { PgStore, migrate } from './postgres.js'
import { UserError, validate } from './plan.js'
import type { Queue } from './queue.js'
import { sample, type endpoint } from './webhook.js'

export class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export class Stream {
  clients = new Set<ServerResponse>()
  private timer?: NodeJS.Timeout
  changed = () => {
    this.timer ??= setTimeout(() => {
      this.timer = undefined
      for (const res of this.clients) res.write('data: update\n\n')
    }, 150)
  }
  subscribe(res: ServerResponse) {
    if (this.clients.size >= 4) throw new Refusal(429, 'Close another live tab and retry.')
    res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
    this.clients.add(res)
    res.on('close', () => this.clients.delete(res))
    res.write('data: connected\n\n')
  }
  close() {
    clearTimeout(this.timer)
    for (const res of this.clients) res.end()
  }
}

type Slot = { engine: Engine<PgStore>; stream: Stream; expires: number; owner: string }
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const lifetime = 7200
export class Guests {
  private slots = new Map<string, Promise<Slot>>()
  private buckets = new Map<string, number>()
  private minute = 0
  private writes = 0
  private timer?: NodeJS.Timeout
  constructor(
    readonly origin: string,
    readonly queue: Queue,
    readonly custom?: ReturnType<typeof endpoint>,
  ) {
    if (custom && !custom.deliver) throw new Error('Unverified hosted sandbox.')
    const url = new URL(origin)
    if (url.protocol !== 'https:' || url.origin !== origin)
      throw new Error('Use an exact HTTPS origin without a trailing slash.')
  }
  async init() {
    await migrate(this.queue.db)
    await this.expire()
    this.timer = setInterval(
      () => this.expire().catch((err) => console.error('Guest expiry failed', err.message)),
      60000,
    )
  }
  private async expire() {
    for (const [key, value] of this.slots) {
      const slot = await value.catch(() => undefined)
      if (slot && slot.expires <= Date.now() && !slot.engine.busy) this.drop(key, slot)
    }
    await this.queue.db.query(`DELETE FROM ep_guests WHERE expires < now() - interval '5 minutes'`)
    await this.queue.db.query(`DELETE FROM eventproof_jobs WHERE owner<>'' AND NOT EXISTS
      (SELECT 1 FROM ep_guests g WHERE g.owner=eventproof_jobs.owner)`)
  }
  private drop(key: string, slot: Slot) {
    slot.stream.close()
    slot.engine.demo.server.close()
    slot.engine.demo.server.closeAllConnections()
    this.slots.delete(key)
  }
  heartbeat() {
    for (const value of this.slots.values())
      value
        .then((slot) => {
          for (const res of slot.stream.clients) res.write(': live\n\n')
        })
        .catch(() => {})
  }
  async close() {
    clearInterval(this.timer)
    for (const [key, value] of this.slots) this.drop(key, await value)
  }
  private limit(key: string, max: number) {
    const minute = Math.floor(Date.now() / 60000)
    if (minute !== this.minute) {
      this.buckets.clear()
      this.minute = minute
    }
    const used = (this.buckets.get(key) ?? 0) + 1
    if (used > max) throw new Refusal(429, 'Demo limit reached. Try again in a minute.')
    this.buckets.set(key, used)
  }
  private client(req: IncomingMessage) {
    // Render terminates TLS through Cloudflare. The VM deployment uses Caddy.
    return (
      (process.env.RENDER_EXTERNAL_URL ? req.headers['cf-connecting-ip'] : req.headers['x-real-ip']) ??
      req.socket.remoteAddress
    )
  }
  check(req: IncomingMessage) {
    const { host, origin } = req.headers
    // The internal readiness probe can send the bound port in the Host header.
    const probe =
      req.method === 'GET' &&
      req.url === '/healthz' &&
      origin === undefined &&
      host === new URL(this.origin).hostname + ':' + req.socket.localPort
    if (
      (!probe && 'https://' + host !== this.origin) ||
      ((origin !== undefined || req.method === 'POST') && origin !== this.origin)
    )
      throw new Refusal(403, 'Forbidden origin.')
    const ip = this.client(req)
    this.limit('all', 2400)
    this.limit('ip/' + ip, 360)
    if (req.method === 'POST') {
      this.limit('post/' + ip, 30)
      this.limit('post', 120)
    }
  }
  async cookie(req: IncomingMessage, res: ServerResponse) {
    const current = this.token(req)
    if (
      current &&
      (await this.queue.db.query('SELECT 1 FROM ep_guests WHERE owner=$1 AND expires>now()', [current]))
        .rowCount
    )
      return
    this.limit('new/' + this.client(req), 8)
    this.limit('new', 40)
    const token = randomBytes(32).toString('hex')
    const created = await this.queue.db.query(
      `INSERT INTO ep_guests(owner,expires)
      SELECT $1,now()+$2*interval '1 second' WHERE (SELECT count(*) FROM ep_guests)<256`,
      [hash(token), lifetime],
    )
    if (!created.rowCount) throw new Refusal(503, 'Demo is full. Try the GitHub Pages demo or return later.')
    res.setHeader(
      'Set-Cookie',
      '__Host-ep=' + token + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + lifetime,
    )
  }
  private token(req: IncomingMessage) {
    const token = req.headers.cookie?.match(/(?:^|;\s*)__Host-ep=([a-f0-9]{64})(?:;|$)/)?.[1]
    return token && hash(token)
  }
  private async load(owner: string) {
    const { rows } = await this.queue.db.query(
      'SELECT expires FROM ep_guests WHERE owner=$1 AND expires>now()',
      [owner],
    )
    if (!rows.length) throw new Refusal(401, 'Session expired. Reload the page for a new workspace.')
    const store = new PgStore(this.queue.db, owner)
    await store.restore()
    const stream = new Stream()
    const engine = new Engine(store, await sample(store), this.custom, stream.changed)
    return { engine, stream, owner, expires: rows[0].expires.getTime() as number }
  }
  async session(req: IncomingMessage) {
    const owner = this.token(req)
    if (!owner) throw new Refusal(401, 'Open or reload the dashboard to start a guest session.')
    if (!this.slots.has(owner))
      this.slots.set(
        owner,
        this.load(owner).catch((err) => {
          this.slots.delete(owner)
          throw err
        }),
      )
    const slot = await this.slots.get(owner)!
    if (slot.expires <= Date.now())
      throw new Refusal(401, 'Session expired. Reload the page for a new workspace.')
    return slot
  }
  private pending = new Set<string>()
  async reserve(slot: Slot, path: string, body: unknown) {
    if (this.pending.has(slot.owner)) throw new Refusal(429, 'Wait for the current operation to finish.')
    if (this.writes >= 6) throw new Refusal(429, 'All demo runners are busy. Retry shortly.')
    if (path !== '/api/replay') {
      const c = validate(body, !!slot.engine.custom)
      if (c.count > 20 || c.concurrency > 4 || c.copies > 4 || c.delay > 1500 || c.backoff > 500)
        throw new UserError(
          'Guest maximums are 20 payments, 4 parallel, 4 copies, 1500 ms delay and 500 ms backoff.',
        )
      if (c.target === 'custom' && (c.count !== 1 || c.concurrency !== 1 || c.retries > 2))
        throw new UserError('Use one external payment, one worker and up to two retries.')
    }
    this.writes++
    this.pending.add(slot.owner)
    const release = () => {
      this.pending.delete(slot.owner)
      this.writes--
    }
    try {
      const { rows } = await this.queue.db.query(
        `SELECT
        (SELECT count(*) FROM ep_runs WHERE owner=$1)+(SELECT count(*) FROM ep_recovery WHERE owner=$1)+
        (SELECT count(*) FROM eventproof_jobs WHERE owner=$1) AS total,
        (SELECT count(*) FROM eventproof_jobs WHERE owner=$1 AND finished IS NULL) AS pending`,
        [slot.owner],
      )
      if (+rows[0].total + (path === '/api/compare' ? 2 : 1) > 60)
        throw new Refusal(429, 'Session limit reached. Export your reports before expiry.')
      if (path === '/api/jobs' && +rows[0].pending >= 2)
        throw new Refusal(429, 'Wait for a background job to finish.')
    } catch (e) {
      release()
      throw e
    }
    return release
  }
}
