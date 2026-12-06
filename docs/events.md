# Events and queues

## Delivery
- Producers write the event to their `outbox` table in the same transaction as the state change.
  The service's API process relays unpublished rows to the RabbitMQ topic exchange `events`
  with publisher confirms. So if that API process is stopped, its events wait in the table.
- Messages are persistent and queues durable. Delivery is **at least once**; order is not guaranteed.
- Every queue is declared by every publisher and consumer, so nothing is lost before a worker starts.
- A failed handler is retried after 1, 2, 4, 8 and 16 seconds through `<queue>.retry.<ms>`,
  then moved to `<queue>.dead`. Nothing consumes or alerts on dead queues yet.

Envelope:

    { "id": "uuid", "type": "string", "version": 1, "correlationId": "string", "payload": {} }

All events are version 1. Consumers do not yet branch on the version (scenario 17 is not built).

## Events
| Type | Producer | Payload | Queue (consumer) |
|---|---|---|---|
| allocation.requested | Allocation | `{runId}` | allocation.run (allocation-worker) |
| allocation.completed | Allocation worker | `{runId, unplaced}` | none |
| seats.released | Allocation | `{releaseNo, total, seats:[{applicantId, centreId, shift}]}`, up to 500 seats | cards.generate (card-worker) |
| seats.reissued | Allocation, after a centre cancels | same shape; only the people who moved | cards.urgent (card-worker, always taken before cards.generate) |
| seats.moved | Allocation, with seats.reissued | `{releaseNo, total, moves:[{applicantId, fromCentreId, centreId, shift}]}`, up to 500 | notify.moves (notify-worker) |
| card.regenerate | Admit, when a candidate changes their photo | `{releaseNo, applicantId, version}` | cards.urgent (card-worker) |
| fee.paid | Payment | `{orderId, applicationId}` | none |
| fee.duplicate | Payment | `{orderId, applicationId}` | none; a duplicate exam fee is recorded but not refunded |
| refund.issued | Payment refund worker | `{objectionId, amountPaise}` | none |
| sheet.received | Scoring | `{shift, rollNo}` | sheets.read (sheet-worker, prefetch 10) |
| sheet.flagged | Sheet worker | `{shift, rollNo, reason: "REVIEW" or "CORRUPT"}` | none; nobody is alerted |
| key.published | Scoring | `{shift, version}` | keys.score (sheet-worker) |
| normalisation.requested | Scoring | `{version}` | normalise.run (sheet-worker) |
| normalisation.completed | Sheet worker | `{version}` | none |
| results.published | Scoring | `{revision, publishAt, reason, total, rows:[{shift, rollNo, raw, normalised}]}`, up to 500 rows; raw in quarter marks, normalised in hundredths | results.apply (results-worker) and notify.results (notify-worker) |

Events with no queue are not kept by the broker. They remain in the producer's outbox table.

## Urgent work
A card worker takes a message from `cards.urgent` whenever it has one, and from `cards.generate` only when
the urgent queue is empty. A reissued card therefore waits for the batch in progress (up to 500 cards),
never for the bulk backlog. In scenario 3 the reissued cards were all ready while the bulk run was at 507 of 27,000.

## Card validity
A card is valid while no newer card (higher release, or same release and higher photo version) exists for
the same applicant. The QR token names the release, applicant and photo version. A card is invalid as soon as the
replacement is recorded, even before it is ready. If a centre cancels and there is no room elsewhere,
that candidate stays unplaced and their old card is not withdrawn (a known gap).

## Why repeats and reordering are safe
| Queue | Mechanism |
|---|---|
| allocation.run | Run row is locked; a finished run is skipped |
| cards.generate, cards.urgent | Unique card per release, applicant and photo version; READY cards skipped; fixed file name |
| notify.moves | Unique message per release, candidate and channel; a change of centre is stored as revision minus the release number, so it never collides with a result revision |
| sheets.read | Only a sheet in RECEIVED state is processed |
| keys.score | Unique score per sheet and key version |
| normalise.run | Run row is locked; only REQUESTED runs execute |
| results.apply | Unique entry per revision and candidate; visible only when all rows are in |
| notify.results | Unique message per revision, candidate and channel |

## Objections and refunds
Not on the broker either. A paid objection to an upheld question gets a row in `refunds` in the same
transaction as the decision (or the late payment), so the refund is never lost. The refund worker locks due rows
(`FOR UPDATE SKIP LOCKED`) and asks the gateway to refund with the objection id as the refund id; the gateway
refunds each id once, so asking again after a lost answer is safe. The row is marked REFUNDED, and `refund.issued`
is written to the outbox, in one transaction.

## Not on the broker
- The notification sender polls its own `messages` table, which is also its work queue.
- The reconcile worker polls pending payment orders.

## Department notifications
Not built. There is no department endpoint, signature scheme or retry for departments.
