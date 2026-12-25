import { openQueue } from './queue.js'
import { mkdirSync } from 'node:fs'
import { application, hosted } from './http.js'
import { Guests } from './guests.js'
import { verifiedSandbox } from './sandbox.js'
import { endpoint } from './webhook.js'

const custom = endpoint(process.env.SANDBOX_URL, process.env.SANDBOX_SECRET, process.env.SANDBOX_VERIFY_URL)
if (process.env.PUBLIC_ORIGIN) {
  if (!process.env.DATABASE_URL) throw new Error('Hosted mode requires PostgreSQL.')
  const approved = custom ? verifiedSandbox(custom, process.env.SANDBOX_IPV4 ?? '') : undefined
  const queue = await openQueue(process.env.DATABASE_URL)
  const guests = new Guests(process.env.PUBLIC_ORIGIN, queue, approved)
  const app = await hosted(Number(process.env.PORT ?? 3000), guests)
  console.log('EventProof hosted at ' + guests.origin)
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, async () => {
      await app.close()
      await queue.db.end()
    })
} else {
  mkdirSync('data', { recursive: true })
  const app = await application(
    'data/eventproof.sqlite',
    Number(process.env.PORT ?? 3000),
    process.env.DEMO !== '0',
    custom,
    process.env.DATABASE_URL ? await openQueue(process.env.DATABASE_URL) : undefined,
  )
  console.log('EventProof listening on ' + app.url)
  await app.ready
  console.log('Ready • ' + app.engine.store.runs().length + ' simulations')
}
