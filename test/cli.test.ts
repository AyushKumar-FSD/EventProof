import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

test(
  'CLI checks the sandbox example, authorization, thresholds, report and exit codes',
  { timeout: 30000 },
  async (t) => {
    const cwd = mkdtempSync(join(tmpdir(), 'ep-cli-'))
    const env = { ...process.env, SANDBOX_SECRET: 'whsec_' + randomBytes(32).toString('base64'), PORT: '0' }
    const receiver = spawn(process.execPath, ['examples/receiver.mjs'], { env, windowsHide: true })
    t.after(() => {
      receiver.kill()
      rmSync(cwd, { recursive: true, force: true })
    })
    const [address] = await Promise.race([
      once(receiver.stdout, 'data'),
      once(receiver, 'exit').then(() => {
        throw Error('Receiver failed to start')
      }),
    ])
    const base = address.toString().trim()
    assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
    const cli = (...args: string[]) =>
      spawnSync(process.execPath, [resolve('dist/server/cli.js'), ...args], {
        cwd,
        windowsHide: true,
        encoding: 'utf8',
        timeout: 10000,
        env: { ...env, SANDBOX_URL: base + '/webhooks', SANDBOX_VERIFY_URL: base + '/state' },
      })
    const config = JSON.parse(readFileSync('examples/custom.json', 'utf8'))
    const save = () => writeFileSync(join(cwd, 'eventproof.config.json'), JSON.stringify(config))
    save()
    assert.equal(cli('run', 'suite').status, 2)
    config.authorized = true
    save()
    const suite = cli('run', 'suite')
    assert.equal(suite.status, 0, suite.stderr + suite.stdout)
    const report = JSON.parse(cli('report').stdout)
    assert.equal(report.length, config.scenarios.length)
    assert.equal(report[0].transactions[0].verification, 'lookup')
    config.thresholds.maximumP95Ms = 0
    save()
    const failed = cli('run', 'duplicate-payment')
    assert.equal(failed.status, 1)
    assert.match(failed.stdout, /maximumP95Ms/)
    assert.equal(cli('run', 'nonexistent').status, 2)
  },
)
