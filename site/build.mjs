import { build } from 'esbuild'
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { spec } from '../dist/server/openapi.js'

const outdir = 'dist/pages'
const common = { bundle: true, format: 'esm', target: 'es2022', alias: { 'node:sqlite': './site/sqlite.ts' } }
await build({
  ...common,
  entryPoints: ['site/main.ts'],
  outdir,
  loader: { '.woff2': 'file' },
  minify: true,
  platform: 'browser',
})
for (const [from, to] of [
  ['web/logo.svg', 'logo.svg'],
  ['benchmark-results.json', 'benchmark-results.json'],
  ['node_modules/sql.js/dist/sql-wasm-browser.wasm', 'sql-wasm-browser.wasm'],
  ['node_modules/sql.js/LICENSE', 'sql-js-LICENSE.txt'],
])
  copyFileSync(from, outdir + '/' + to)
writeFileSync(outdir + '/openapi.json', JSON.stringify(spec, null, 2))
const live = process.env.EVENTPROOF_LIVE_URL
if (live && !/^https:\/\/[a-z0-9.-]+\/?$/.test(live)) throw Error('Expected an HTTPS demo origin')
writeFileSync(
  outdir + '/index.html',
  readFileSync('web/index.html', 'utf8')
    .replace('<head>', live ? '<head><meta name="eventproof-live" content="' + live + '">' : '<head>')
    .replace(
      '<title>',
      `<meta name="description" content="Test duplicate payments, delayed webhooks and recovery in a private interactive sandbox. No installation required.">
    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'">
    <title>`,
    )
    .replace(
      '<div id="root"></div>',
      '<div id="root"><p style="font:16px system-ui;padding:32px">Starting your EventProof sandbox…</p></div>',
    ),
)
// Exercise the browser runner and SQLite adapter in CI without a DOM.
await build({
  ...common,
  entryPoints: ['site/demo.ts'],
  outfile: 'dist/demo-test.mjs',
  platform: 'node',
  external: ['sql.js'],
})
