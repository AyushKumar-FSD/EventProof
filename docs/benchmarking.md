# Benchmark report

[Raw HTTP trials](../benchmark-results.json) · [Process trials](../worker-results.json) · [Reproduction code](../server/benchmark.ts) · [Dashboard](http://127.0.0.1:3000/#benchmarks)

## What delivery success missed

Under four simultaneous copies per payment, every request returned 2xx. The faulty receiver recorded four orders for each payment. The corrected receiver recognized the three extra copies. A second test simulated an HTTP 500 **after** a durable commit. Both receivers recovered delivery on retry, but only the corrected one kept the original order count.

| 100 payments at full injection | 2xx / attempts | Consistent | Duplicate precision | Recall | Recovery | Issues | Peak |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Four copies, faulty | 400 / 400 | 0% | — | 0% | — | 100 | 16 |
| Four copies, corrected | 400 / 400 | 100% | 100% | 100% | — | 0 | 16 |
| Error after commit, faulty | 100 / 200 | 0% | — | 0% | 100% | 100 | 4 |
| Error after commit, corrected | 100 / 200 | 100% | 100% | 100% | 100% | 0 | 4 |

Each row summarizes five trials. Correctness counts were identical across repeats. The faulty receiver raised no duplicate flags, so its precision has no denominator. At 0%, 10%, 25%, 50% and 100% injection the faulty receiver's consistency was 100%, 90%, 75%, 50% and 0% in both workloads. The corrected receiver maintained 100% throughout.

![The dashboard compares median consistency as the share of injected failures increases](screenshots/experiments.jpg)

## Latency and throughput

Times below are milliseconds. Every cell is the median of five per-trial statistics unless a range is shown. The handler mean measures instrumented time in the sample receiver. The sender also measures transport, response reading and scheduling.

| Workload | Requests/s | Min–max requests/s | Mean | P50 | P95 | P99 | Handler mean |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Four copies, faulty | 338.98 | 321.03–360.04 | 42.32 | 41.70 | 55.91 | 64.39 | 0.961 |
| Four copies, corrected | 411.95 | 407.33–436.68 | 34.05 | 32.17 | 47.01 | 51.97 | 0.396 |
| Error after commit, faulty | 225.99 | 192.49–271.00 | 8.44 | 7.97 | 16.60 | 21.82 | 1.048 |
| Error after commit, corrected | 256.41 | 239.23–295.86 | 6.96 | 6.76 | 13.29 | 18.68 | 0.623 |

The corrected handler skips repeated writes. This workload favors that path. Results cannot predict the speed of a different receiver.

### Concurrency sweep

Each trial below sent one ordinary confirmation for each of 100 payments to the corrected receiver. Four concurrent copies would have saturated the 16-request limit at four transaction workers, so this sweep uses single deliveries.

| Transaction workers | Median requests/s | Min–max requests/s | Median P95, ms |
| ---: | ---: | ---: | ---: |
| 1 | 235.29 | 228.31–268.82 | 2.48 |
| 2 | 251.26 | 227.79–261.78 | 8.91 |
| 4 | 256.41 | 245.10–266.67 | 17.91 |
| 8 | 236.41 | 219.78–255.10 | 51.56 |
| 16 | 245.10 | 238.10–261.10 | 89.21 |

Throughput ranges overlap. Increasing concurrency raised tail latency substantially without a clear throughput gain beyond four workers. The separate retry sweep injected one 503 per payment. Recovery was 0% without retries and 100% with any positive budget tested. Budgets of two and three exercised the same actual retry count as a budget of one.

## Reproduce the HTTP trials

Run `npm ci`, then `npm run benchmark` and `npm test`. The runner creates a temporary on-disk SQLite workspace, starts a local HTTP receiver and atomically replaces the result file when complete. It never selects a custom URL. The [regression check](../test/benchmark.test.ts) recomputes rates and summary statistics from the published rows. Reload the Benchmarks page after regenerating. The tables in this document describe the committed snapshot.

- The recorded run used Node v22.20.0 on Windows 10.0.26300, with 16 logical processors. The sender, demo receiver and SQLite shared one process. The sender's elapsed time includes scheduling, backoff and persistence.
- The runner warms up with 20 ordinary payments per receiver. The 40 warm-ups are excluded. For each configuration the receiver that runs first alternates between trials. Injection is deterministic. Every trial uses fresh IDs. Retry backoff starts at 10 ms.
- Ten configurations cover two fault types at five injection levels. Five more vary single-delivery concurrency. Two add payment counts of 50 and 250 to the 100-payment duplicate experiment. Four more vary retry budgets from zero to three with 50 payments and 16 transaction workers.
- The 21 workloads × 2 receivers × 5 trials yielded **210 trials, 20,000 payments, 20,000 unique event IDs, 37,900 HTTP attempts and 34,050 acknowledgements**. The 3,850 issue records include deliberate test faults. These are simulated observations on one host. Five samples provide descriptive ranges only.

## PostgreSQL process comparison

Set `TEST_DATABASE_URL` to a dedicated test database and run `npm run benchmark:workers`. The [process benchmark](../server/worker-benchmark.ts) creates a private schema, spawns one then two worker processes, and saves [worker-results.json](../worker-results.json). It verifies that the expected number of workers participated, each job completed on a single claim and each reliability test passed. The database was PostgreSQL 17.12 on the same host.

Each batch queues eight independent jobs. Each job sends a pending event and waits 300 ms before confirmation. Timing runs from the earliest PostgreSQL creation time to the last completion, including idle polling of up to 750 ms. Each setting excludes one warm-up batch.

| Worker processes | Timed batches | Median batch time | Min–max |
| ---: | ---: | ---: | ---: |
| 1 | 5 | 3,287.44 ms | 3,252.80–3,301.74 ms |
| 2 | 5 | 2,015.14 ms | 1,972.76–2,045.07 ms |

The median fell by **38.7%** for this wait-heavy workload. These 80 measured jobs are separate from the HTTP trials. The result measures overlapping waits, polling and queue overhead. It does not establish CPU scaling, maximum capacity or production performance.

## Metric definitions

| Metric | Calculation |
| --- | --- |
| Delivery success | 2xx / attempts, including retries and intentional signature rejections. Withheld events have no HTTP attempt. |
| Consistency | Known final outcomes matching expected state, orders, refunds and applicable refund amount / known outcomes. A verified absence can be a known outcome. The payment status chart only includes actual payment states. |
| Recovery | Unique events with a failure followed by success / events with a failure. Withheld deliveries count. Expected signature rejections do not. |
| Precision and recall | TP / (TP + FP) and TP / (TP + FN). For sequential delivery the evidence includes prior receipts and demo orders committed before an error. For parallel batches with complete duplicate flags, at most one acceptance is original and the rest are repeats. This measures flag counts without assuming response order. Hidden writes and missing flags limit inference. |
| Sender latency | Time through response reading, including HTTP errors. Nearest rank for P50, P95 and P99. Timeouts and resets retain elapsed time in logs but have no HTTP response sample. |
| Handler time | Mean reported by instrumented local handler paths. Early transport and rejection paths may have no sample. |
| Requests/s and peak | Original HTTP attempts / elapsed run seconds. Peak counts simultaneous delivery requests. State queries are separate. |
| Issues | Evaluator violations across transactions. One payment may produce multiple issues. Findings can also flag unverified evidence or HTTP responses over 500 ms. |

A dash or JSON null means no eligible denominator. Manual replays have a separate cumulative recovery snapshot and leave the original throughput, verdict and metrics intact.

## Hosted guest workload on a local test database

[Raw observations](../hosted-local-results.json) cover three paired trials with eight payments, four simultaneous copies per payment and four parallel payments. All 192 HTTP deliveries succeeded. The faulty receiver produced 0/24 consistent payments. The corrected receiver produced 24/24 and identified 72/72 repeats with zero false positives. Both reached 16 in-flight requests. The median of the corrected receiver's three per-run P95s was 67.95 ms. The first trial includes startup costs. These are small local samples, unsuitable for predicting cloud throughput.

Use `npm run benchmark:hosted` with a disposable `TEST_DATABASE_URL` for the local version. The [harness](../deploy/benchmark.mjs) creates a temporary schema, two worker loops and the real guest API on loopback. The local test exercises PostgreSQL 17 and HTTP directly. [The deployment check](../deploy/verify.mjs) repeats the workload over HTTPS on ARM with two separate worker containers. It also verifies guest separation and outage recovery. Those checks are outside the 192 deliveries.

## Render Free deployment

The [saved cloud run](../render-results.json) used revision [4f4e088](https://github.com/AyushKumar-FSD/EventProof/commit/4f4e088394d37ae0854de86a1e9d753d52b810e8) on one Singapore instance with 0.1 CPU and 512 MB RAM. The test client called the public API over HTTPS. Delivery timings measure signed HTTP on loopback within that instance. They exclude visitor network latency and cold starts.

Each of three paired trials used eight payments per receiver, four simultaneous copies per payment and four payments in parallel. All 192 deliveries received a successful response.

| Across three trials | Faulty | Corrected |
| --- | ---: | ---: |
| Consistent payments | 0/24 | 24/24 |
| Repeats flagged correctly | 0/72 | 72/72 |
| Peak simultaneous attempts | 16 | 16 |
| Median requests per second | 28.09 | 26.82 |
| Median of trial P95s | 398.65 ms | 299.10 ms |

The same verification recovered an outage, checked cross-session isolation and saw both worker processes complete jobs. These are short demonstration trials. Hosted performance varies with shared CPU availability. To reproduce on your own service, run `npm run verify:hosted -- https://YOUR-SERVICE.onrender.com`. The live workflow also records its revision and observations in the GitHub Actions summary.

[Return to EventProof](../README.md)
