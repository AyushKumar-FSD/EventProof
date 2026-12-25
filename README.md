# EventProof

A local reliability lab for simulated payments. Run the same signed webhooks through two receivers, compare their effects on orders and refunds, then recover failed deliveries. All dashboard numbers come from recorded runs. No gateway keys or financial accounts are needed.

## Start

Install Node.js 22.15+ with npm. The recorded run used Node 22.20.0 on Windows. The built-in SQLite module prints an experimental warning on this version.

```sh
npm ci
npm run build
npm start
```

Open [EventProof on loopback](http://127.0.0.1:3000). On an empty database the runner executes [25 local workloads](server/demo.ts). Watch progress in the dashboard. The **All time** filter includes that history even after a day. Set `DEMO=0` before first start for an empty database. `npm run dev` rebuilds and starts the app. Restart after source changes.

## A three-minute walkthrough

1. Choose **New simulation** and send the default ₹1,000 duplicate payment to **Faulty backend**. Open the transaction. Both successful HTTP attempts carry the same event ID, yet the order count rises to two.
2. Return to the run report and select **Try corrected backend**. Confirm the same workload. The corrected handler recognizes the repeat and preserves one order. Compare both run IDs in **Benchmarks**. Download the evidence from **Export JSON**.
3. Run **Server crash** against each backend. The first request commits before HTTP 500. Watch the retry succeed and compare the order counts. A recovered delivery can still leave a duplicate order.
4. Run **Endpoint outage**. The demo responds with 503 through all retries. In **Dead letter queue**, open the failed payment and select **Recover event**. The injected outage ends for manual recovery. Verify the original attempts, new response, updated verdict and audit trail.
5. Try **Out-of-order events**, **Double refund**, **Invalid signature** and **Concurrent duplicates**. Increase the transaction count to enable the injection slider. The first rounded fraction gets the selected fault, with ordinary successful payments filling the remaining workload.

## Engineering model

- [Shared contracts and scenarios](shared/model.ts) define all 17 cases. [Planning and evaluation](server/plan.ts) build expected side effects independently of receiver responses. A duplicate confirmation should create exactly one order. Two full refund events with distinct IDs should yield one refund.
- [The runner](server/engine.ts) schedules bounded async transaction workers. Each worker sends real HTTP requests to a private loopback receiver or a preconfigured sandbox. Event versions and IDs survive redelivery. Timeouts, resets, 408, 429 and 5xx responses trigger up to three retries with 100, 200 and 400 ms backoff. Manual replay is a single extra attempt with a fresh signature. A deliberately invalid signature stays invalid.
- [The sample backend](server/webhook.ts) runs on its own ephemeral loopback port with a process-private token. The faulty variant intentionally ignores signatures, ordering and deduplication. The corrected one verifies the raw body, checks a five-minute timestamp window and writes a unique event claim and payment changes inside one SQLite transaction. Newer versions can move an absent or pending payment forward. A successful payment can be refunded once. Stale and invalid transitions leave the projection unchanged.
- [SQLite in WAL mode](server/store.ts) stores planned transactions before sending. Attempt history, the transaction snapshot and dead letter membership are written together. The sample payment commit is independent of acknowledgement. After restart unfinished deliveries are quarantined for manual recovery because the remote effect may already exist. The audit trail records the original run result and subsequent replay operations. Reports show current outcomes.
- [The HTTP server](server/http.ts) serves the compiled React app, JSON endpoints and server-sent events. Notifications are coalesced over 150 ms. The browser fetches updated run summaries and paginated evidence. SVG charts display run-level observations.

## Automated checks and benchmarks

```sh
npm test
npm run benchmark
```

[Integration tests](test/engine.test.ts) exercise real HTTP receivers, all scenarios, bounds, origin checks, signature verification, replay, restart recovery, and an authorized local test destination with redirects disabled. Tests and benchmarks use isolated databases. The benchmark replaces [benchmark-results.json](benchmark-results.json) with new observations. No benchmark sends requests to custom URLs.

The included measurement covers **1,600 transactions and 3,000 attempted requests** following a separate 20-payment warm-up. Each of two workloads ran at 0%, 25%, 50% and 100% injection, with 100 payments per receiver per level, four transaction workers and up to two retries. These are single samples on one machine. The sender, receiver and SQLite share a process. They measure this test harness, including disk writes, scheduling and backoff. Repeat locally before citing throughput.

| Workload at 100% injection | Receiver | 2xx / requests | Consistent | Duplicate recall | Peak in flight | Requests/s | P95 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Four concurrent copies | Faulty | 400 / 400 | 0 / 100 | 0% | 16 | 294.77 | 65.30 ms |
| Four concurrent copies | Corrected | 400 / 400 | 100 / 100 | 100% | 16 | 395.26 | 55.03 ms |
| Error after commit | Faulty | 100 / 200 | 0 / 100 | 0% | 4 | 59.56 | 22.81 ms |
| Error after commit | Corrected | 100 / 200 | 100 / 100 | 100% | 4 | 60.17 | 21.78 ms |

### How to read results

| Measurement | Definition |
| --- | --- |
| Delivery success | 2xx responses divided by attempted requests, including retries, signature rejection probes and manual replays. Withheld notifications are excluded. |
| Recovery | Unique events with a failure followed by success divided by events with a failure. Includes withheld events. Expected signature rejections are excluded. |
| Consistency | Final state, orders and refunds all equal expected values, divided by transactions with known outcomes. The donut includes only reported payment states. |
| Duplicate precision and recall | TP / (TP + FP) and TP / (TP + FN). Compare explicit duplicate flags against earlier observed receipts for the same event, including a confirmed commit before the demo 500. External responses may complete out of order, and the scorer cannot observe hidden writes. |
| Average and P95 | Time through reading the HTTP response, with nearest-rank P95. Network failures and timeouts have separate elapsed times in the logs. |
| Throughput and concurrency | Original requests divided by elapsed run seconds including backoff. Peak simultaneous sender requests is an observation at the chosen workload, not a capacity guarantee. Manual replays update delivery and latency metrics but leave initial throughput unchanged. |
| Issues | Number of findings across transactions. A single payment can have more than one finding. |

Missing denominators appear as a dash in the UI or null in JSON. Dashboard sparklines follow up to 20 recent runs. The larger chart shows the selected run window and uses run numbers on the horizontal axis.

## Connect an authorized receiver

Only use dedicated test environments you have permission to exercise. A test marker cannot prevent a misconfigured receiver from performing real operations. Keep live payment code and credentials out of this setup.

Configure an exact URL and shared test key in the server process. For example, with an existing test listener on port 4000, run these PowerShell commands before starting EventProof.

```powershell
$env:SANDBOX_URL = "http://127.0.0.1:4000/webhooks"
$env:SANDBOX_SECRET = node -e "console.log('whsec_'+require('node:crypto').randomBytes(32).toString('base64'))"
npm start
```

Provision the same secret in your receiver using a private channel. Use HTTPS outside loopback. URLs with embedded credentials, fragments or query strings are rejected. Paths appear in reports and must contain no secrets. The browser cannot choose arbitrary destinations. Redirects are never followed. Changing the configured destination disables custom replays for the previous one. Custom requests and replays require explicit authorization.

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

A bare 2xx confirms delivery only. For external endpoints, returned totals are self-reported and are not independent database verification. The invalid-signature scenario expects HTTP 400, 401 or 403. Only the whitelisted receipt fields are saved, with an 8 KiB response limit. The app generates its own sandbox events and does not require or impersonate a gateway.

## Local API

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
| POST /api/runs | Start a [validated configuration](server/plan.ts), returning 202 and run ID |
| GET /api/live | Server-sent change notifications |
| GET /api/tx, /api/log, /api/dead, /api/audit | Pages of 20 rows, with optional run, offset and q filters |
| GET /api/tx?id=… | Transaction including payloads, expected and actual effects and all attempts |
| GET /api/report?run=… | Download the full simulation report as JSON |
| POST /api/replay | Send txId and eventId from the original transaction. Custom calls also require authorized set to true. |

Local jobs allow 1–250 transactions, 1–16 workers, 2–8 copies and a peak of 16 simultaneous requests. Custom jobs allow up to 10 transactions, two workers, four copies and four simultaneous requests. A single run or replay occupies the runner. Receiver-side fault injection for resets, timeouts, outages, 503 responses and post-commit errors is restricted to the demos. Natural failures on custom endpoints use the same retry logic.

## Operating boundaries

Deploy as one trusted operator process on a private workstation. Set `PORT` if 3000 is occupied. Keep `data/` on durable local storage. Stop the process before copying the entire directory for backup. History is retained until the operator archives it. Never run multiple writers against the same workspace. Node can serve the built app without development dependencies. Keep the project root as the working directory, including `dist/`, `web/index.html`, `web/logo.svg` and `package.json`.

The listener accepts loopback hosts and validates browser origins. There is no user authentication, tenant isolation, or durable distributed scheduler. Do not expose it to the public internet. The crash scenario injects an error after commit. The restart test separately verifies persistence. No real payment provider, production traffic or remote capacity test is involved.

## Design references

[Stripe webhook guidance](https://docs.stripe.com/webhooks) and the [Stripe CLI](https://docs.stripe.com/stripe-cli) informed retry, ordering and sandbox testing cases. [Webhook Delivery Debugger](https://github.com/Emmanuelasika/webhook-delivery-debugger) informed the distinction between an event and an attempt. [Hookdeck](https://hookdeck.com/) and its [product overview](https://www.producthunt.com/products/hookdeck) informed the queue and delivery inspection workflow. [Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks) informed signing. The server-side destination policy follows the [OWASP allowlist approach](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html). EventProof adds explicit payment effects, an expected-outcome model and paired receiver benchmarks.
