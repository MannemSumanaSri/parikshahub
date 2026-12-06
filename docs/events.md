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
| fee.paid | Payment | `{orderId, applicationId}` | none |
| fee.duplicate | Payment | `{orderId, applicationId}` | none; a refund worker is not built |
| sheet.received | Scoring | `{shift, rollNo}` | sheets.read (sheet-worker, prefetch 10) |
| sheet.flagged | Sheet worker | `{shift, rollNo, reason: "REVIEW" or "CORRUPT"}` | none; nobody is alerted |
| key.published | Scoring | `{shift, version}` | keys.score (sheet-worker) |
| normalisation.requested | Scoring | `{version}` | normalise.run (sheet-worker) |
| normalisation.completed | Sheet worker | `{version}` | none |
| results.published | Scoring | `{revision, publishAt, reason, total, rows:[{shift, rollNo, raw, normalised}]}`, up to 500 rows; raw in quarter marks, normalised in hundredths | results.apply (results-worker) and notify.results (notify-worker) |

Events with no queue are not kept by the broker. They remain in the producer's outbox table.

## Why repeats and reordering are safe
| Queue | Mechanism |
|---|---|
| allocation.run | Run row is locked; a finished run is skipped |
| cards.generate | Unique card per release and applicant; READY cards skipped; fixed file name |
| sheets.read | Only a sheet in RECEIVED state is processed |
| keys.score | Unique score per sheet and key version |
| normalise.run | Run row is locked; only REQUESTED runs execute |
| results.apply | Unique entry per revision and candidate; visible only when all rows are in |
| notify.results | Unique message per revision, candidate and channel |

## Not on the broker
- The notification sender polls its own `messages` table, which is also its work queue.
- The reconcile worker polls pending payment orders.

## Department notifications
Not built. There is no department endpoint, signature scheme or retry for departments.
