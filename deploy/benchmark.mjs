import { randomBytes } from 'node:crypto'
import { Pool } from 'pg'
import { setTimeout as sleep } from 'node:timers/promises'
import { hosted } from '../dist/server/http.js'
import { openQueue } from '../dist/server/queue.js'
import { Guests } from '../dist/server/guests.js'
import { verify } from './verify.mjs'

if (!process.env.TEST_DATABASE_URL) throw Error('Set TEST_DATABASE_URL to a disposable PostgreSQL database.')
const schema = 'ep_' + randomBytes(8).toString('hex')
const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL })
const url = new URL(process.env.TEST_DATABASE_URL)
url.searchParams.set('options', '-c search_path=' + schema)
await admin.query('CREATE SCHEMA ' + schema)
try {
  const queue = await openQueue(url.href)
  const origin = 'https://eventproof.test'
  const app = await hosted(0, new Guests(origin, queue))
  let running = true
  const workers = [1, 2].map(async (n) => {
    while (running) if (!(await queue.work('local-' + n))) await sleep(100)
  })
  try {
    process.env.RESULT_FILE = 'hosted-local-results.json'
    await verify(origin, app.url)
  } finally {
    running = false
    await Promise.all(workers)
    await app.close()
    await queue.db.end()
  }
} finally {
  await admin.query('DROP SCHEMA ' + schema + ' CASCADE')
  await admin.end()
}
