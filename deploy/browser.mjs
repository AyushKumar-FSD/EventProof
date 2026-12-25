import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'

// CI-only browser. The preceding Node check verifies Caddy's private test CA.
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ ignoreHTTPSErrors: true })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('response', (res) => {
    if (res.status() >= 400) errors.push(res.status() + ' ' + res.url())
  })
  page.setDefaultTimeout(15000)
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.goto('https://localhost/#guide')
  await page.getByText('Live HTTP · PostgreSQL').waitFor()
  await button('Compare backends').click()
  await page.getByText('2 orders · 0 refunds', { exact: true }).waitFor()
  await page.getByText('1 order · 0 refunds', { exact: true }).waitFor()
  await page.reload()
  await page.getByRole('link', { name: 'RUN-0002 report' }).click()
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Export JSON' }).click()
  const report = JSON.parse(await readFile(await (await download).path(), 'utf8'))
  assert.equal(report.transactions[0].actual.orders, 1)
  await button('New simulation').click()
  const selects = page.locator('form select')
  await selects.nth(0).selectOption('outage')
  await selects.nth(1).selectOption('fixed')
  await button('Run simulation').click()
  const dead = page.locator('nav a[href="#dead"]')
  await dead.locator('b').waitFor()
  await dead.click()
  await page.getByText('Review', { exact: true }).click()
  await button('Recover event').click()
  await page.getByText('Replay completed · HTTP 200').waitFor()
  await page.locator('nav a[href="#jobs"]').click()
  await button('Queue job').click()
  await page.getByText('completed', { exact: true }).waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('https://localhost/#guide')
  await button('Compare backends').waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  assert.deepEqual(errors, [])
  console.log('Passed browser comparison, refresh, download, outage, recovery, queue and mobile layout.')
} finally {
  await browser.close()
}
