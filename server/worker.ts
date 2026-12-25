import { hostname } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { openQueue } from './queue.js'
if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL for the PostgreSQL job queue.')
const queue = await openQueue(process.env.DATABASE_URL)
const worker = hostname() + '-' + process.pid
let running = true
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    running = false
  })
console.log('Worker ready', worker)
try {
  while (running) {
    try {
      if (!(await queue.work(worker))) await sleep(750)
    } catch (err) {
      console.error(err)
      await sleep(2000)
    }
  }
} finally {
  await queue.db.end()
}
