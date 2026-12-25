# Payment lifecycle and failure cases

A **payment** is the business operation. An **event** describes a change to that payment. An **attempt** is one delivery of an event. Retries and replays keep the event ID. Two different event IDs can still refer to one payment.

## Expected transitions

```mermaid
stateDiagram-v2
    [*] --> pending
    [*] --> succeeded: First confirmation
    pending --> succeeded: Confirmation
    pending --> failed: Decline
    pending --> cancelled: Cancellation
    succeeded --> succeeded: Partial refund with balance left
    succeeded --> refunded: Balance exhausted
    failed --> [*]
    cancelled --> [*]
    refunded --> [*]
```

The demo allows the first observed status to be a success. Lower versions and repeated claims cannot reopen a completed payment. A refund arriving before the confirmation is deferred in the corrected demo. Amounts are integer paise. The user enters whole rupees.

**Idempotency** means a second delivery leaves the business result unchanged. A unique event ID handles a redelivery. A payment-level rule handles a second success event with a different ID. A balance check prevents a second full refund. Each check must hold at commit time.

![One payment succeeded and created two orders. The evidence points to the missing atomic claim.](screenshots/diagnosis.jpg)

## Scenario catalogue

Use these IDs in the [CLI or API](integration.md). A dagger marks receiver-side fault injection available only on local demos. Each row describes the expected behavior of the **corrected** receiver with the default retries and 100% injection where applicable. The [automated suite](../test/engine.test.ts) also checks known failures in the faulty receiver.

| ID | Stimulus | Expected effect |
| --- | --- | --- |
| `succeeded` | Confirmation | One order |
| `pending` | Await confirmation | Pending, no order |
| `failed` | Decline after pending | Failed, no order |
| `cancelled` | Cancel after pending | Cancelled, no order |
| `refunded` | Confirm then refund | One order and one full refund |
| `duplicate` | Same confirmation twice | One order, second copy acknowledged |
| `concurrent` | Same confirmation in parallel | One order per payment |
| `distinct` | Two success IDs for one payment | One order despite two unique events |
| `delayed` | Confirmation after a delay | Pending then succeeded |
| `missing` | Withhold confirmation | Fails until manual replay |
| `stuck` | Delay then withhold confirmation | Pending beyond the configured wait, fails until replay |
| `reordered` | Success v2 then pending v1 | Remain successful |
| `refund` | Two full refunds | One refund |
| `earlyRefund` | Refund before confirmation | Reconcile and refund once |
| `partial` | Three half refunds | Apply two halves, stop at the original amount |
| `refundRace` | Two concurrent full refunds | Only one refund can consume the balance |
| `invalid` | Valid control and four invalid probes | Accept the control, reject all probes |
| `retry` † | First attempt returns 503 | Successful automatic retry |
| `network` † | Connection reset | Retry with the original ID |
| `timeout` † | Initial receiver stalls | Sender aborts at 300 ms and retries |
| `outage` † | 503 through retry exhaustion | Fails until manual recovery |
| `crash` † | Commit followed by 500 | Retry sees the existing order |
| `partialFailure` † | Fail between payment and order | Roll back and retry together |
| `rollback` † | Abort after a write | Roll back claim and write, then retry |
| `lostAck` † | Faulty receiver acknowledges before saving | Corrected receiver commits before acknowledging |
| `rateLimit` † | 429 with Retry-After | Wait at least one second before retry |
| `claimCrash` † | Stop after claiming the event | Roll back the claim so delivery can resume |

## Reading a result

- **Passed** means the expected behavior was observed. A declined payment can pass its test.
- **Failed** means evidence established a violation, such as an excess order or undelivered confirmation. A later correct receipt cannot erase an earlier excessive count.
- **Unverified** means the evidence cannot establish a result. Examples include conflicting parallel receipts with no lookup, a missing required refund amount, or a receiver denying the valid signature control. A demonstrated violation takes precedence over missing evidence.
- **Interrupted** means the process restarted before completing its evaluation.

For signature tests, the control uses a separate payment ID. The other four deliveries use a wrong key, a signature over different body bytes, a timestamp ten minutes old and a missing signature. A control needs 2xx. Each negative probe needs 400, 401 or 403. Returning 403 to all five proves nothing about verification. A passed signature test with no state lookup can establish rejection behavior without proving the absence of hidden side effects.

## Retry and recovery

Network errors, timeouts, 408, 429 and 5xx are eligible for up to three retries. **Fixed** uses the base wait every time. **Exponential** doubles it on each retry. For 429 the runner also respects a valid Retry-After in seconds or HTTP-date form. If the required wait exceeds ten seconds the runner stops automatic retries. An unacknowledged event enters the dead letter queue. Expected rejections are exempt.

Review the receiver's current state before manually replaying. The sender makes one additional attempt with the same ID and payload and signs it again. Invalid probes retain the injected fault. A successful delivery may still leave a business failure. The original run and its metrics stay available, while the live transaction and findings reflect the latest assessment.

![An outage originally failed with zero orders. A replay delivered the same event and created one order.](screenshots/recovery.jpg)

[Return to EventProof](../README.md)
