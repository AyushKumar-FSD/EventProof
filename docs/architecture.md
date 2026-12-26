# How EventProof works

[Start here](../README.md) · [Payment rules](payment-lifecycle.md) · [Integration](integration.md) · [Experiments](benchmarking.md)

## Public interactive demo

[GitHub Pages](https://ayushkumar-fsd.github.io/EventProof/) hosts static files from `dist/pages`. The [build](../site/build.mjs) bundles the React interface, [shared scheduler](../server/runner.ts), planner, evaluator, [payment ledger](../server/ledger.ts) and history store. A small [SQLite adapter](../site/sqlite.ts) uses [sql.js](https://github.com/sql-js/sql.js) in WebAssembly. A fresh in-memory database and temporary Web Crypto signing key belong to each page instance.

The [browser receiver](../site/demo.ts) simulates transport and HTTP statuses. It has no outbound delivery capability. The production-style HTTP adapter, external sandbox configuration, database credentials and durable worker processes stay on the local server. In the public demo, only the load experiment charts use recorded Node.js results. All session metrics come from browser execution.

Use `npm run build:demo` to build the site and run its scenario checks. Serve `dist/pages` over HTTPS or localhost, with the correct MIME type for WebAssembly. The [Actions workflow](../.github/workflows/checks.yml) runs the application and Compose tests before uploading this directory. Only main in the original repository deploys. See [GitHub Pages custom workflows](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages).

## Hosted HTTP demo

The [Render configuration](render.md) runs the Node API, two worker processes and a temporary PostgreSQL 17 cluster in a single Docker container. Only the API listens on all interfaces. The receiver stays on loopback and PostgreSQL uses a private Unix socket. Render terminates HTTPS. The public origin and revision come from Render's environment. The launcher stops the service if a child exits, and each container start creates a fresh database. The alternative VM configuration below uses persistent volumes.

The [hosted Compose stack](../compose.hosted.yaml) runs one Node API, Caddy, PostgreSQL 17 and two worker containers. The [deployment guide](hosting.md) covers the Oracle VM and certificate setup. The browser uses the same origin for HTML, REST and server-sent events. Caddy overwrites the client IP header. The app checks the host, POST origin and guest cookie. [Guest management](../server/guests.ts) stores only a digest of the random session token in PostgreSQL. Separate guest runners, loopback HTTP listeners and live streams prevent data mixing. Each browser profile shares its guest workspace across tabs.

The [PostgreSQL adapter](../server/postgres.ts) scopes every interactive query by guest. It persists the plan before returning 202. Each ledger update holds a transaction-scoped advisory lock for the payment, including first delivery. The event claim and business effects commit together in the corrected receiver. Both adapters use the [same transition rules](../server/ledger.ts). A replay saves the first original, latest state, audit entry, attempt and recovery together. The next session access after a restart marks incomplete work interrupted. Expiry removes the workspace and its queued results.

Single-API operation is intentional. Admission counters, the per-guest run sequence and live event subscriptions are local to that process. Scale the dedicated queue workers independently. Their isolated per-job scratch ledgers are temporary and completed reports persist in PostgreSQL. Do not horizontally replicate the API without distributed runner ownership and shared quotas.

## Local execution paths

```mermaid
flowchart TD
  UI[React dashboard] -->|JSON| API[Node HTTP server]
  API -->|Server-sent updates| UI
  API -->|Interactive run or replay| Engine[Bounded delivery engine]
  CLI[CLI and CI] -->|Isolated run| Engine
  Engine -->|Signed POST| Demo[Faulty or corrected receiver]
  Engine -->|Signed POST| Custom[Authorized sandbox]
  Demo --> Ledger[(Payment ledger)]
  Ledger --> Verify[Outcome verification]
  Custom -->|Receipt or state lookup| Verify
  Verify --> Engine
  Engine --> Store[(SQLite history or isolated CLI database)]
  Store --> API
  API -->|Demo jobs only| Queue[(PostgreSQL queue and results)]
  Queue --> W1[Worker process 1]
  Queue --> W2[Worker process 2]
  W1 -->|Isolated demo report| Queue
  W2 -->|Isolated demo report| Queue
```

The interactive API uses one [engine](../server/engine.ts) and one SQLite workspace. A run may have multiple async transaction workers, each with independent delivery attempts. Live events tell the browser to refresh its summary and the open evidence page. The CLI creates a separate in-memory workspace. Only interactive runs appear in the dashboard totals. Benchmark charts use the saved trial file.

The optional [PostgreSQL queue](../server/queue.ts) distributes entire demo jobs to independent processes. Each job runs the same engine and receiver in isolated memory. PostgreSQL holds the config, ownership, attempts to claim the job and the completed JSON report. Job IDs are UUIDs. Run IDs inside these reports are local to each job.

## The acknowledgement gap

```mermaid
sequenceDiagram
    participant E as EventProof
    participant R as Corrected receiver
    participant D as SQLite
    E->>R: Signed event A for payment P
    R->>D: Begin, claim A, record order for P, commit
    R-->>E: Injected HTTP 500
    E->>E: Wait for retry backoff
    E->>R: Same event A, fresh delivery signature
    R->>D: Claim already exists, read P
    R-->>E: 200, duplicate true, orders 1
    E->>D: Independently read committed effects
    E->>E: Compare with expected state, orders and refunds
```

The [receiver](../server/webhook.ts) runs on an ephemeral loopback port with a private token. Its payment commit is separate from recording the sender's attempt. The faulty handler ignores ordinary duplicate claims and transitions. The corrected handler verifies the signature before parsing, claims each event ID once, checks payment version and balance, and commits the changes together. Side effects in the demo are database counters. For an external fulfilment service, use a durable outbox and an idempotent consumer as well.

The [planner](../server/plan.ts) decides expected results before delivery. Attempts have an increasing submission sequence. The UI orders them by that sequence. The remote processing order is generally unknown. For a parallel batch with complete flags, scoring uses the number of repeated submissions and duplicate flags across the batch. Every reported order and refund count is checked for excess, even if a different response arrives last. Final effects come from the demo ledger, an optional signed state query, or usable receipts. Contradictory concurrent receipts alone cannot certify the final outcome.

## Persistence and failure boundaries

- [Store](../server/store.ts) uses SQLite WAL mode. A transaction saves the plan before sending. A second atomic write records each attempt, the transaction snapshot and dead letter membership.
- On restart, unfinished runs become **Interrupted**. The store quarantines unfinished events for review because the receiver might already have committed them.
- On the first manual replay, the store preserves the original transaction before replacing its live snapshot. Each replay appends a recovery entry and an audit record. Original run metrics remain fixed. Earlier workspaces retain their prior recorded totals. An original snapshot overwritten by a pre-upgrade replay cannot be reconstructed.
- Demo comparisons use the same settings and fault schedule, fresh transaction and event IDs, and sequential runs to avoid contaminating the second ledger. Use the benchmark for comparisons across repeated trials.
- Only one interactive simulation or replay can own the runner. Do not point two web processes at the same SQLite workspace. Stop the app before backing up the whole `data/` directory. Back up PostgreSQL separately. History has no automatic expiry.

## Run PostgreSQL workers

With Docker Compose, set `POSTGRES_PASSWORD` to a private random hex value and retain it for the life of the database volume. Run from the repository root. In PowerShell a first launch looks like this.

```powershell
$env:POSTGRES_PASSWORD = node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
docker compose config --quiet
docker compose up --build --detach --wait
docker compose ps
```

Stop a native server using port 3000 before starting the stack. [Compose](../compose.yaml) publishes the app on 127.0.0.1 only. It starts PostgreSQL 17 with a [health check](https://docs.docker.com/compose/how-tos/startup-order/) and two worker replicas. Visit [Background jobs](http://127.0.0.1:3000/#jobs), queue a duplicate workload and inspect the JSON once it completes. `docker compose down` keeps the named volumes. Do not set `EVENTPROOF_CONTAINER=1` on a normal host. That flag binds all container interfaces.

For a native stack, set `DATABASE_URL` to a dedicated PostgreSQL database in each process, start `npm start` once and run `npm run worker` in one or more additional terminals. The database role needs permission to create the queue table and index. Without the URL the queue routes are disabled. Without workers submitted jobs remain queued.

Workers claim the oldest available job using an atomic update with [FOR UPDATE SKIP LOCKED](https://www.postgresql.org/docs/17/sql-select.html). An idle worker polls every 750 ms. A five-second heartbeat extends a 30-second lease. An expired claim can be replaced, and only the current claim token can finish a job. Three executions are allowed before an expired job is marked failed. An explicit worker error can fail a job immediately. A completed job may contain a failed reliability test.

Lease recovery can repeat a workload. Restricting the queue to disposable demo receivers prevents external side effects on reassignment. Jobs do not add entries to the interactive dead letter queue. Use an interactive run for manual replay.

## Verification

`npm test` uses temporary databases. To include PostgreSQL tests, set `TEST_DATABASE_URL` to a dedicated test database with permission to create schemas. The [integration test](../test/queue.test.ts) creates a random private schema, races two consumers and simulates a lost lease. The [worker benchmark](../server/worker-benchmark.ts) starts actual child processes. Both remove their own temporary schemas. Never point these tools at a production database.
