# EventProof

**[Launch interactive demo](https://ayushkumar-fsd.github.io/EventProof/)** · [Try the guided comparison](https://ayushkumar-fsd.github.io/EventProof/#guide) · [![Build, Docker and deployment](https://github.com/AyushKumar-FSD/EventProof/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/AyushKumar-FSD/EventProof/actions/workflows/checks.yml)

**Can two HTTP 200 responses hide a duplicate order?** A customer pays ₹1,000 once. The gateway sends the same confirmation twice. Both requests succeed, but a shop that creates an order on every delivery now owes the customer two shipments.

EventProof lets you reproduce this bug, inspect the committed effects and run the same test against a corrected handler. It uses signed HTTP webhooks, simulated INR payments and two local receivers. You can also test one authorized sandbox you control.

[Watch the 48-second walkthrough](docs/eventproof.mp4) · [27 scenarios](docs/payment-lifecycle.md) · [Architecture](docs/architecture.md) · [Benchmark data](docs/benchmarking.md) · [API and CI](docs/integration.md) · [Interview walkthrough](docs/portfolio.md)

![EventProof dashboard with delivery, transaction consistency, critical issues and the activity chart](docs/screenshots/dashboard.jpg)

## Explore without installing

Open the [live demo](https://ayushkumar-fsd.github.io/EventProof/) and click **Compare backends**. Run any of the 27 scenarios, inspect transactions and recover a missing event. Each browser tab starts with its own temporary SQLite database. Reloading resets the session.

The Pages demo simulates HTTP responses and transport faults in the browser. Its timings measure browser execution. The load experiment charts use recorded Node.js benchmarks.

### Live HTTP and PostgreSQL

The [hosted edition](docs/hosting.md) serves the dashboard over HTTPS and gives each guest a two-hour workspace. Try **Compare backends**, download the report, then recover an outage and queue an independent worker job. The receivers handle real signed HTTP requests inside the server. PostgreSQL stores interactive history, payment effects, worker jobs and reports. No gateway account or customer data is needed.

**[Deploy to Render Free](https://render.com/deploy?repo=https://github.com/AyushKumar-FSD/EventProof)** · [Free hosting guide](docs/render.md) · [Optional VM deployment](docs/hosting.md)

The Render demo runs PostgreSQL 17 and both workers inside a single free web service. Guest history lasts up to two hours and clears whenever the instance sleeps or restarts. Export your reports before leaving. The browser demo shows **Try live HTTP** once an operator connects a verified deployment. The separate [ARM64 Docker check](https://github.com/AyushKumar-FSD/EventProof/actions/runs/51828068454/job/160230219109) verifies the VM configuration through Caddy.

## Run it locally

Use Node.js 22.15 or later with npm. The recorded runs used 22.20.0, which prints an experimental warning for built-in SQLite.

```sh
npm ci
npm run build
npm start
```

Open the [local dashboard](http://127.0.0.1:3000). The first launch runs [25 demo workloads](server/demo.ts) against loopback receivers. Wait for the runner to finish, or set `DEMO=0` before first launch for an empty workspace. Reload after rebuilding. No gateway account, Docker or external database is required for this path.

## Two-minute demo

1. Choose **Compare backends** on the dashboard. This sends two copies of one confirmation to each receiver. Both accept both deliveries.
2. Select **Play** or a delivery step. Compare event IDs within one receiver and inspect the order count after each acknowledgement. The faulty receiver records two orders. The corrected receiver records one.
3. Expand **Receiver logic** and open **Inspect transaction**. Review the expected outcome, measured state, diagnosis and correction. The corrected receiver commits the event claim and the order together.
4. Try **Server crash** in the [guided demo](https://ayushkumar-fsd.github.io/EventProof/#guide). Look for an order committed before the 500. A retry can recover delivery and still duplicate a business operation. Also try **Out-of-order events**, **Invalid signature** and **Double refund**.
5. For recovery, choose **New simulation → Endpoint outage → Corrected backend**. Run it, open the new item in **Dead letter queue**, and choose **Recover event**. Compare the failed original with the replay, then export JSON from the run report.

![Side-by-side demo showing two acknowledged deliveries, two orders on the left and one on the right](docs/screenshots/comparison.jpg)

## Measured results

The [saved experiment](benchmark-results.json) contains **210 trials, 20,000 payments and 37,900 attempted requests**, excluding warm-ups. In the four-copy experiment below, each receiver processed five 100-payment trials at full injection. The same correctness counts held in every trial.

| Per 100 payments | Faulty | Corrected |
| --- | ---: | ---: |
| HTTP 2xx responses | 400 / 400 | 400 / 400 |
| Consistent payments | 0 / 100 | 100 / 100 |
| Repeated deliveries identified | 0 / 300 | 300 / 300 |
| Issues detected | 100 | 0 |
| Median P95 response time | 55.91 ms | 47.01 ms |

A separate [PostgreSQL experiment](worker-results.json) measured eight jobs with a 300 ms delay each. Median batch time was 3.29 s with one worker and 2.02 s with two. These observations apply to this local workload. See the [methodology, ranges and limitations](docs/benchmarking.md) before citing them.

## Use it in development

```sh
npm test
npm run cli -- run suite
npm run cli -- run duplicate-payment
npm run cli -- report
npm run benchmark
```

The default [CI suite](eventproof.config.json) tests the corrected receiver. An unexpected outcome, unverified result or exceeded threshold fails the command. Reports go to `data/cli-results.json`. The benchmark writes new measurements to `benchmark-results.json`. The dashboard reads the saved benchmark separately from your live simulations.

- [Connect a sandbox and call the REST API](docs/integration.md) using the [example receiver](examples/receiver.mjs), [OpenAPI description](http://127.0.0.1:3000/openapi.json) and [Prometheus gauges](http://127.0.0.1:3000/metrics).
- [Explore the state machine and failure cases](docs/payment-lifecycle.md), then see how [the runner](server/engine.ts), [evaluator](server/plan.ts) and [findings rules](shared/findings.ts) turn receipts into evidence.
- [Run the optional worker queue](docs/architecture.md#run-postgresql-workers) with PostgreSQL 17 and [Docker Compose](compose.yaml). The [CI workflow](.github/workflows/checks.yml) exercises the CLI, application and queue, checks a real Compose job and deploys the browser demo from main.

## Boundaries

Keep the default single-operator Node server on loopback. For public access use the [Render configuration](render.yaml) or [hosted VM stack](compose.hosted.yaml) with an exact HTTPS origin, isolated guest cookies, workload limits and expiry. Public guests cannot submit arbitrary URLs. An operator-configured external sandbox requires receiver consent and explicit user authorization. The background queue is restricted to built-in receivers. Keep live transactions, personal data and real credentials out of all demos. Crash scenarios inject failures at specific processing stages.

[MIT license](LICENSE) · Copyright © 2026 EventProof contributors

## Design references

[Stripe webhook guidance](https://docs.stripe.com/webhooks) and the [Stripe CLI](https://docs.stripe.com/stripe-cli) informed retry, ordering and sandbox testing cases. [Webhook Delivery Debugger](https://github.com/Emmanuelasika/webhook-delivery-debugger) informed the distinction between an event and an attempt. [Hookdeck](https://hookdeck.com/) and its [product overview](https://www.producthunt.com/products/hookdeck) informed the queue and delivery inspection workflow. [Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks) informed signing. The server-side destination policy follows the [OWASP allowlist approach](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html). EventProof adds explicit payment effects, an expected-outcome model and paired receiver benchmarks.
