# CLI, sandbox and API guide

[Quick start](../README.md) · [Scenario IDs](payment-lifecycle.md) · [Queue deployment](architecture.md) · [Metrics](benchmarking.md)

The examples below use the private server. On the [hosted demo](hosting.md), first open `GET /` over HTTPS, retain its secure guest cookie and send the exact HTTPS origin on writes. History, reports, job IDs, live updates and metrics are scoped to that guest. Guest limits apply in addition to the local schema. The CLI stays private.

## Run a reliability gate

Run `npm ci` and `npm run build` first. The CLI runs its own isolated engine. It requires no dashboard process.

```sh
npm run cli -- --help
npm run cli -- run suite
npm run cli -- run duplicate-payment
npm run cli -- run retry-failure
npm run cli -- report
npm run cli -- run all
npm run cli -- benchmark
```

- `run suite [path]` reads the scenario list from the specified JSON file or [eventproof.config.json](../eventproof.config.json). The checked-in gate runs six corrected scenarios, requiring 100% consistency, P95 at or below 500 ms and zero critical issues.
- `run <scenario> [path]` replaces the list with one [scenario ID](payment-lifecycle.md). The two aliases above map to `duplicate` and `retry`.
- `run all` selects every supported scenario. Even a corrected receiver fails `missing`, `stuck` and `outage` before manual intervention. Use this command to explore the entire catalogue and expect exit code 1.
- `report` prints the most recent completed CLI invocation from `data/cli-results.json`. It contains each run, its metrics, transactions, critical count and violations. A config error leaves the previous report in place. Store any report you need before running the next suite.
- `benchmark` always uses isolated demo receivers. See [reproduction instructions](benchmarking.md).

The package declares the `eventproof` executable. After building, local npm scripts above work without a global install. If you link this checkout with `npm link`, the equivalent command is `eventproof run suite` from a directory with a configuration file.

Exit **0** means every check passed. Exit **1** means at least one outcome failed, remained unverified or violated a threshold. A missing value fails a configured numerical threshold. Exit **2** signals an invalid command, configuration or execution error. For another project's CI, build this checkout, start a dedicated test receiver and run `node dist/server/cli.js run suite path/to/config.json`. Capture the exit code and retain the report as a private build artifact. [EventProof CI](../.github/workflows/checks.yml) includes a self-contained example using the local demo.

## Try the custom path without external traffic

The [sample adapter](../examples/receiver.mjs) handles success confirmations only, deduplicates by event and payment ID in memory and answers a separate state query. Use a fresh PowerShell terminal in the repository root after the build. This example authorizes only the bundled loopback fixture in a temporary config under the ignored data directory.

```powershell
$env:SANDBOX_URL = "http://127.0.0.1:4000/webhooks"
$env:SANDBOX_VERIFY_URL = "http://127.0.0.1:4000/state"
$env:SANDBOX_SECRET = node -e "console.log('whsec_'+require('node:crypto').randomBytes(32).toString('base64'))"
$env:PORT = "4000"
$receiver = Start-Process node -ArgumentList 'examples/receiver.mjs' -WindowStyle Hidden -PassThru
Remove-Item Env:PORT
New-Item -ItemType Directory -Force -Path data | Out-Null
$config = Get-Content -Raw examples/custom.json | ConvertFrom-Json
$config.authorized = $true
$config | ConvertTo-Json | Set-Content -Encoding ascii data/local-example.json
npm run cli -- run suite data/local-example.json
```

Start the web application in that same shell with `npm start` if desired. Choose **Endpoints → Custom endpoint** and confirm you own this test destination. Stop the fixture with `Stop-Process -Id $receiver.Id` after testing. Close the test shell to discard its environment. The automated [CLI test](../test/cli.test.ts) uses a randomly assigned loopback port and a fresh key.

## Connect your own sandbox

Only use an isolated environment you control or have permission to test. The `test` flag cannot stop a badly configured receiver from performing actual operations. Provision a dedicated shared signing key and set the exact destination server-side. Keep secrets out of paths and config files. Use HTTPS outside numeric loopback addresses. Credentials in URLs, queries and fragments are rejected. The sender disables redirects. The dashboard cannot change destinations. Custom CLI configurations must specify `"target": "custom"` and `"authorized": true` after you verify the environment. Replays require the same delivery and lookup URLs.

Each POST contains `webhook-id`, `webhook-timestamp` and `webhook-signature` headers using [Standard Webhooks v1](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md). Verify the exact body before parsing. Use the base64-decoded part of the signing secret as the HMAC-SHA256 key. The signed message joins ID, Unix timestamp and raw body with periods. The body uses EventProof's own schema, with amounts in paise. The following is an illustrative payload.

```json
{
  "id": "evt_example",
  "type": "payment.succeeded",
  "timestamp": "2026-01-01T12:00:00.000Z",
  "test": true,
  "data": {
    "transactionId": "txn_example",
    "amount": 100000,
    "currency": "INR",
    "state": "succeeded",
    "version": 1
  }
}
```

Acknowledge with 2xx and return the committed state and cumulative operation counts for the transaction. Supply a boolean duplicate decision to enable duplicate scoring.

```json
{"state":"succeeded","orders":1,"refunds":0,"duplicate":false}
```

The delivery includes `x-correlation-id` for the test transaction and `x-eventproof-run` for the run. The signed body is the source of truth. During signature controls, the valid payment carries a `_control` suffix and shares the test correlation ID. A partial refund includes `data.refundAmount` in paise. Its receipt must include cumulative `refundedAmount` in paise. EventProof accepts only known states, non-negative integer operation counts and whitelisted receipt fields. Requests and receipts are limited to 8 KiB. A bare 2xx alone confirms transport.

For independent verification set `SANDBOX_VERIFY_URL` to a distinct path on the same origin. EventProof signs a POST after delivery or replay, using ID `check_<transactionId>`, the same secret and the following body.

```json
{"test":true,"transactionId":"txn_example"}
```

Read the committed payment from your own ledger and respond with a matching identifier.

```json
{"transactionId":"txn_example","state":"succeeded","orders":1,"refunds":0,"refundedAmount":0}
```

For an absent payment use `"state":"none"` and zero counts. If the required lookup fails, times out, or returns a different ID, the run cannot pass on receipts alone. A valid lookup is only as independent as your implementation. An immediate query may see a still-pending projection when processing is asynchronous. Lookup requests do not contribute to delivery counts or response percentiles.

## Local REST API

The application serves an [OpenAPI 3.1 description](http://127.0.0.1:3000/openapi.json) from [server/openapi.ts](../server/openapi.ts), following the [OpenAPI specification](https://spec.openapis.org/oas/v3.1.0.html). The JSON examples below run against a local server once demo generation finishes.

Send JSON with `Content-Type: application/json`. The following starts a local run and retrieves its report after completion.

```powershell
$base = "http://127.0.0.1:3000/api"
$body = @{scenario="concurrent";target="fixed";count=20;copies=4;concurrency=4;injection=50} | ConvertTo-Json
$run = Invoke-RestMethod -Method Post -Uri "$base/runs" -ContentType application/json -Body $body
do {
  Start-Sleep -Milliseconds 300
  $result = Invoke-RestMethod "$base/report?run=$($run.id)"
} while ($result.run.verdict -eq "Running")
$result.metrics
```

| Route | Purpose |
| --- | --- |
| GET /api/summary | Run snapshots, queue depth, busy status and configured destination |
| POST /api/runs | Start a [validated configuration](../server/plan.ts), returning 202 and run ID |
| GET /api/live | Server-sent change notifications |
| GET /api/tx, /api/log, /api/dead, /api/audit | Pages of 20 rows, with optional run, offset and q filters |
| GET /api/tx?id=… | Transaction including payloads, expected and actual effects and all attempts |
| GET /api/report?run=… | Download the full simulation report as JSON |
| POST /api/replay | Send txId and eventId from the original transaction. Custom calls also require authorized set to true. |

| Additional route | Purpose |
| --- | --- |
| POST /api/compare | Run both local targets in sequence, returning the two completed run summaries |
| GET /api/findings | Current findings grouped by run, scenario and issue with an example transaction ID |
| GET /api/benchmarks | Recorded trial data and min, median and max summaries |
| POST /api/jobs | Enqueue a local demo in PostgreSQL, returning a UUID with 202 |
| GET /api/jobs | Latest 100 jobs, or an individual job including result with `?id=<uuid>` |
| GET /metrics | [Prometheus text exposition](https://prometheus.io/docs/instrumenting/exposition_formats/) with gauges for runs, dead letters, runner activity, completed transactions, delivery attempts and issues |

The original report lives in `run.stats`, `run.verdict`, `metrics` and `transactions`. The latest recovery summary is `run.recovery`. Each entry in `recoveries` contains a snapshot of the affected transaction and the resulting run totals. `GET /api/tx?id=…` returns current evidence plus `original` after a replay.

### Limits

| Option | Local | Custom |
| --- | --- | --- |
| `count` | 1–250 | 1–10 |
| `concurrency` | 1–16 | 1–2 |
| `copies` | 2–8 | 2–4 |
| In-flight delivery cap | 16 | 4 |
| `amount` | ₹1–1,000,000 | Same |
| `injection` | 0–100% | Same |
| `delay` | 10–5,000 ms | Same |
| `retries` | 0–3 | Same |
| `policy`, `backoff` | fixed or exponential, 10–2,000 ms | Same |

Numeric configuration fields must be integers. The first rounded fraction of payments receives the selected failure. The remaining payments receive ordinary confirmations. The sender limits worker width when a payment issues multiple requests in parallel. Most attempts time out after three seconds. Receiver-side failures are restricted to [demo cases](payment-lifecycle.md). The server accepts loopback hosts and matching browser origins. These checks do not authenticate a caller.
