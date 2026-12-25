import test from 'node:test'
import assert from 'node:assert/strict'
import { openQueue } from '../server/queue.js'
import { application } from '../server/http.js'
import { randomBytes } from 'node:crypto'
import { Pool } from 'pg'

test(
  'PostgreSQL workers claim distinct jobs and recover a lost lease',
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const schema = 'ep_' + randomBytes(6).toString('hex')
    const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL })
    await admin.query('CREATE SCHEMA ' + schema)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', '-c search_path=' + schema)
    const [a, b] = await Promise.all([openQueue(url.href), openQueue(url.href)])
    const app = await application(':memory:', 0, false, undefined, a)
    t.after(async () => {
      app.close()
      await Promise.all([a.db.end(), b.db.end()])
      await admin.query('DROP SCHEMA ' + schema + ' CASCADE')
      await admin.end()
    })
    const submit = async (target: string) =>
      fetch(app.url + '/api/jobs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scenario: 'delayed', delay: 125, target }),
      })
    assert.equal((await submit('custom')).status, 400)
    const first = await (await submit('fixed')).json()
    const second = await (await submit('faulty')).json()
    assert.deepEqual(await Promise.all([a.work('one'), b.work('two')]), [true, true])
    const one = await a.list(first.id),
      two = await b.list(second.id)
    assert.notEqual(one.worker, two.worker)
    assert.equal(one.status, 'completed')
    assert.equal(two.result.run.verdict, 'Passed')
    assert.equal(await a.work('one'), false)
    const { id } = await a.submit({ target: 'fixed', scenario: 'duplicate' })
    await a.db.query(
      "UPDATE eventproof_jobs SET status='running',tries=1,lease=now()-interval '1 second' WHERE id=$1",
      [id],
    )
    assert.ok(await b.work('two'))
    const recovered = await (await fetch(app.url + '/api/jobs?id=' + id)).json()
    assert.equal(recovered.tries, 2)
    assert.equal(recovered.result.metrics.consistency, 100)
  },
)
