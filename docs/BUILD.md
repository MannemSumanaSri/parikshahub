# Build plan

## Run what exists
    docker compose up --build -d
    docker compose run --rm --build test                 # uses the *_test databases only
    docker compose run --rm --build scenario 1
    docker compose run --rm --build scenario 2           # add --applicants 900000 for full size
    docker compose run --rm --build scenario 4           # card worker crashes halfway
    docker compose run --rm --build scenario 7           # broken and repeated uploads
    docker compose run --rm --build scenario 10          # revised key; REPLACES scoring demo data
    docker compose up -d --scale card-worker=3
    docker compose up -d --scale sheet-worker=3
    docker compose up -d --scale allocation-worker=3     # more copies of a worker

## Services (each owns its database; events through RabbitMQ)
| Service | Owns | Workers | Publishes |
|---|---|---|---|
| application/payment | applicants, payments | reconcile, refund | fee.paid, fee.duplicate |
| allocation/admit | centres, seats, cards | allocate, pdf (urgent and bulk queues) | seat.allocated, card.issued |
| scanning/scoring | sheets, keys, scores | ingest, score | sheet.received, scoring.completed |
| results/notify | read models, deliveries | publish, notify | result.published |

RabbitMQ is chosen for per-message ack, delayed retry, dead-lettering and priority by separate queues.
It does not keep history, so rebuilds (scenario 18) need an append-only event table.

## Steps, in order (IST)
Sat 10:00-11:30  1. Repo, compose, migrations, outbox, inbox. Check `docker compose up` from a fresh clone.
Sat 11:30-13:00  2. Scenario 1: add a reconcile worker that calls GET /status for old PENDING orders and
                    calls markPaid. Applicant login and ownership check. Refund worker for fee.duplicate.
Sat 14:00-17:00  3. Scenario 2: tables centres and seats. Unique (run_id, applicant_id). Job keyed by a hash
                    of the input; compute with allocate(), bulk insert and outbox row in one transaction.
Sat 17:00-21:00  4. Scenario 4: card_jobs(run_id, applicant_id, version) unique; one queue message per chunk
                    of 500; PDF with photo and signed QR to MinIO under a deterministic key; mark done after
                    upload. A killed worker's message is redelivered and finished rows are skipped.
Sun 08:00-11:00  5. Scenario 7: sheets unique on (exam, shift, roll_no); resumable multipart upload; verify
                    checksum; same bytes = no-op; different bytes for the same sheet = review, never overwrite.
Sun 11:00-15:00  6. Scenario 10: immutable key versions; scores unique (sheet_id, key_version); normalisation
                    run starts only when scored = expected; store stats with each version; use explain().
Sun 15:00-18:00  7. Scenario runner: `npm run scenario -- <n> --seed 42`, fault switches, then invariant queries.
Sun 18:00-21:00  8. React screens (plain), OpenAPI, events.md, load test.
Sun 21:00-23:00  9. solution.md, README, fresh-clone check, submit. Stop pushing before 23:59.

## Decisions already taken in the code (confirm or change)
- Allocation: accessibility applicants first, then application time; each gets the best preference with room.
  If all three are full, any district with room. Cost: an early applicant without needs can lose a district
  to a later applicant with needs.
- The allocator assigns the shift (the one with most free seats).
- Scribe is not modelled. Decide whether it needs a room or only a flag.
- Standard deviation is the population one, over present and scored candidates.
- A shift with zero deviation stops the run for a human.
- Final merit tie-break after date of birth is application id (not in the brief).

## Allocation decisions (stage 2)
- A run is one database transaction: a killed worker leaves nothing behind and the message is redelivered.
- Capacity is checked again in the database before commit.
- Applicants and centres are seeded demo data. They should arrive as events (application, fee.paid).

## Open gaps in this code
- No authentication anywhere, including the staff and seed endpoints.
- No refunds. fee.paid and allocation.completed have no consumer; the broker drops them
  (they remain in the outbox table).
- Admit cards: placeholder photo, no applicant login, no urgent queue (scenario 5).
- Between a release and the arrival of its first batch, older cards still verify as valid.
- Allocation input is not frozen: do not change applicants or centres during a run.
  Reseeding while a run is queued sends that message to the dead-letter queue.
- No publish or "current run" step, and no rule yet that only one run is in force.
- Sheet images are a simulated format: there is no real mark recognition.
- Normalisation: any unread, review or corrupt sheet blocks it (they affect the mean).
- Present candidates are taken to be those with a sheet; attendance is not modelled.
- A conflicting second image does not block: the first stored sheet counts until someone looks.
- No publication step, so nothing yet enforces the announced minute (invariant 6).
- A run is requested by hand after scoring finishes; it is not triggered automatically.
- No hub authentication. Abandoned partial uploads and chunk objects are never cleaned up.
- sheet.flagged has no consumer, so nobody is actively notified yet.
- Secrets in compose are local demo values only.
