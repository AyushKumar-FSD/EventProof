import { mkdirSync } from 'node:fs'
import { application } from './http.js'
import { endpoint } from './webhook.js'

mkdirSync('data', { recursive: true })
const custom = endpoint(process.env.SANDBOX_URL, process.env.SANDBOX_SECRET,process.env.SANDBOX_VERIFY_URL)
const app = await application(
  'data/eventproof.sqlite',
  Number(process.env.PORT ?? 3000),
  process.env.DEMO !== '0',
  custom,
)
console.log('EventProof listening on ' + app.url)
await app.ready
console.log('Ready • ' + app.engine.store.runs().length + ' simulations')
