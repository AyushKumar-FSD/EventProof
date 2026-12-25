import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { UserError, validate } from './plan.js'
import { Store } from './store.js'
import { sample } from './webhook.js'
import { Engine } from './engine.js'
import { rates, type Config } from '../shared/model.js'

export async function openQueue(connectionString: string) {
  const db = new Pool({ connectionString, max: 4, connectionTimeoutMillis: 5000, statement_timeout: 10000 })
  db.on('error', (e) => console.error('Queue connection failed', e.message))
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    await client.query('SELECT pg_advisory_xact_lock(920413)')
    await client.query(`CREATE TABLE IF NOT EXISTS eventproof_jobs(
      id uuid PRIMARY KEY, created timestamptz NOT NULL DEFAULT now(), config jsonb NOT NULL,
      status text NOT NULL DEFAULT 'queued', claim uuid, worker text, lease timestamptz,
      tries integer NOT NULL DEFAULT 0, result jsonb, finished timestamptz);
      CREATE INDEX IF NOT EXISTS eventproof_pending ON eventproof_jobs(created) WHERE finished IS NULL`)
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
  return new Queue(db)
}
export class Queue {
  constructor(readonly db: Pool) {}
  async submit(input: unknown) {
    const config = validate(input, false)
    return (
      await this.db.query('INSERT INTO eventproof_jobs(id,config) VALUES ($1,$2) RETURNING id,status', [
        randomUUID(),
        config,
      ])
    ).rows[0]
  }
  async list(id: string | null) {
    if (!id)
      return (
        await this.db.query(
          'SELECT id,created,config,status,tries,worker,finished FROM eventproof_jobs ORDER BY created DESC LIMIT 100',
        )
      ).rows
    if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) throw new UserError('Invalid job ID.')
    const item = (
      await this.db.query(
        'SELECT id,created,config,status,tries,worker,finished,result FROM eventproof_jobs WHERE id=$1',
        [id],
      )
    ).rows[0]
    if (!item) throw new UserError('Unknown job.')
    return item
  }
  async work(worker: string) {
    const claim = randomUUID()
    const job = (
      await this.db.query(
        `UPDATE eventproof_jobs SET status='running',worker=$1,claim=$2,
      lease=now()+interval '30 seconds',tries=tries+1
      WHERE id=(SELECT id FROM eventproof_jobs WHERE finished IS NULL AND (status='queued' OR lease<now())
                ORDER BY created LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id,config,tries`,
        [worker, claim],
      )
    ).rows[0] as { id: string; config: Config; tries: number } | undefined
    if (!job) return false
    const store = new Store(':memory:')
    let demo: Awaited<ReturnType<typeof sample>> | undefined
    const heartbeat = setInterval(
      () =>
        this.db
          .query(
            "UPDATE eventproof_jobs SET lease=now()+interval '30 seconds' WHERE id=$1 AND claim=$2 AND finished IS NULL",
            [job.id, claim],
          )
          .catch((err) => console.error(err.message)),
      5000,
    )
    try {
      demo = await sample(store.db)
      if (job.tries > 3) throw new Error('Recovery budget exhausted')
      const engine = new Engine(store, demo, undefined)
      const run = await engine.start(job.config).done
      const report = { run, metrics: rates(run.stats), transactions: store.transactions(run.id) }
      await this.db.query(
        "UPDATE eventproof_jobs SET status='completed',finished=now(),result=$3 WHERE id=$1 AND claim=$2",
        [job.id, claim, report],
      )
    } catch (error) {
      await this.db.query(
        "UPDATE eventproof_jobs SET status='failed',finished=now() WHERE id=$1 AND claim=$2",
        [job.id, claim],
      )
      throw error
    } finally {
      clearInterval(heartbeat)
      demo?.server.close()
      store.db.close()
    }
    return true
  }
}
