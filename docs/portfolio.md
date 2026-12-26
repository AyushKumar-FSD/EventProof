# Presenting EventProof

[Live HTTP demo](https://eventproof-ha8y.onrender.com/#guide) · [Browser fallback](https://ayushkumar-fsd.github.io/EventProof/#guide) · [Source and setup](../README.md)

## Two-minute interview walkthrough

**0–20 seconds.** A customer pays once. The gateway has to retry when it cannot tell if the shop processed a confirmation. Ask what a second HTTP 200 actually proves.

**20–50 seconds.** Choose **Compare backends**. Point to the two HTTP 200 responses on both sides, then the order counts. The two executions use different payment IDs for isolation. Within each execution the duplicate reuses its event ID.

**50–80 seconds.** Open **Inspect transaction**. Explain why claiming the event in one database transaction and creating the order in another can lose an order after a crash. Open **Receiver logic** or show the [actual implementation](../server/ledger.ts). Then describe the **Different IDs, one payment** case. A unique event ID alone cannot enforce one order per payment.

**80–105 seconds.** Open **Benchmarks → Consistency by injection**. Explain the four-copy test and why the delivery metric stayed at 100%. Use the [trial data](benchmarking.md) to distinguish controlled outcomes from production claims.

**105–120 seconds.** Show the [recovery example](screenshots/recovery.jpg). A failed execution remains failed in history. A separate record shows that replay recovered delivery and created exactly one order.

## Resume wording

**EventProof · TypeScript, Node.js, React, SQLite, PostgreSQL, GitHub Actions**

- Built a webhook testing platform with 27 payment scenarios, signed HTTP delivery, configurable retries, dead letter recovery and a CLI that checks reliability thresholds.
- Measured 20,000 simulated payments across 37,900 HTTP attempts in 210 local trials. Under four concurrent copies per payment, the corrected sample receiver achieved 100% transaction consistency compared with 0% for the faulty receiver.
- Implemented PostgreSQL job leases and recovery across independent worker processes. Measured a 38.7% decrease in median batch time with two workers for eight jobs containing a 300 ms delay each.

## Questions to prepare for

- **Can a 2xx prove an order exists?** It confirms an acknowledgement. For stronger evidence compare the expected effects with a committed ledger read. A custom state endpoint depends on how the receiver implements it.
- **How can concurrent responses mislead a test?** A slow response can describe an earlier state. The evaluator checks every receipt, scores duplicate flags across the batch and leaves ambiguous outcomes unverified.
- **Why keep SQLite and PostgreSQL?** SQLite makes the interactive lab easy to reproduce. PostgreSQL coordinates claims across processes. Job execution can repeat after lease expiry, so the distributed path only runs disposable demo workloads.
- **What does the public demo measure?** The Render API sends real HTTP to receivers inside the service. PostgreSQL stores guest history and payment effects until expiry or restart. Real money, third-party network latency, external capacity guarantees and exactly-once execution across independent services remain outside this experiment.

[Back to the project](../README.md)
