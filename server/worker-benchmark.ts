import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { Pool } from 'pg'
import { openQueue } from './queue.js'

if (!process.env.TEST_DATABASE_URL) throw Error('Set TEST_DATABASE_URL to a disposable PostgreSQL database.')
const db = new Pool({ connectionString: process.env.TEST_DATABASE_URL })
const schema = 'bench_' + randomBytes(8).toString('hex')
const url = new URL(process.env.TEST_DATABASE_URL)
url.searchParams.set('options', '-c search_path=' + schema)
const config = { target: 'fixed', scenario: 'delayed', count: 1, delay: 300 }
const results = []
await db.query('CREATE SCHEMA ' + schema)
try {
  const queue = await openQueue(url.href)
  try {
    for (const workers of [1, 2]) {
      const children = Array.from({ length: workers }, () =>
        spawn(process.execPath, ['dist/server/worker.js'], {
          env: { ...process.env, DATABASE_URL: url.href },
          windowsHide: true,
          stdio: 'inherit',
        }),
      )
      try {
        for (let trial = 0; trial <= 5; trial++) {
          const jobs = await Promise.all(Array.from({ length: 8 }, () => queue.submit(config)))
          const ids = jobs.map((j) => j.id)
          const deadline = Date.now() + 30000
          while (true) {
            const {
              rows: [row],
            } = await queue.db.query(
              `SELECT count(finished)::int AS done,count(distinct worker)::int AS workers,
              bool_and(result->'run'->>'verdict'='Passed' AND status='completed' AND tries=1) AS passed,
              extract(epoch FROM max(finished)-min(created))*1000 AS ms FROM eventproof_jobs WHERE id=ANY($1)`,
              [ids],
            )
            if (row.done === ids.length) {
              assert.equal(row.passed, true)
              assert.equal(row.workers, workers)
              if (trial) results.push({ trial, workers, ms: +Number(row.ms).toFixed(2) })
              break
            }
            if (Date.now() > deadline) throw Error('Worker benchmark timed out')
            await sleep(50)
          }
        }
      } finally {
        await Promise.all(
          children.map(async (child) => {
            if (child.exitCode !== null || child.signalCode !== null) return
            const stopped = once(child, 'exit')
            child.kill()
            await stopped
          }),
        )
      }
    }
    const postgres = (await db.query('SHOW server_version')).rows[0].server_version
    console.table(results)
    writeFileSync(
      'worker-results.json',
      JSON.stringify(
        { node: process.version, postgres, config, jobsPerBatch: 8, warmupBatchesPerSetting: 1, results },
        null,
        2,
      ) + '\n',
    )
  } finally {
    await queue.db.end()
  }
} finally {
  await db.query('DROP SCHEMA ' + schema + ' CASCADE')
  await db.end()
}
