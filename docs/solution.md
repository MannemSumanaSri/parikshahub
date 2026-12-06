# ParikshaHub: solution document

## 1. Requirements derived
- Money: one successful fee charge per application, whatever the gateway repeats or drops.
- Seats: never exceed a centre's total or ground-floor capacity per shift; same input, same output.
- Work: any worker may die or receive a message twice without losing or duplicating work.
- Sheets: one sheet per candidate and shift; a different second image is kept aside, never overwrites.
- Marks: traceable to sheet image, key version and normalisation version. Old versions stay.
- Results: invisible before the announced time; every change is a numbered revision with a reason.
- Privacy: a candidate reads only their own records.

## 2. Conflicts and open questions
| Question | Decision |
|---|---|
| 9 lakh SMS in 30 minutes, but 100 a second allows 1.8 lakh | Not possible by SMS alone. The notifier sends at 90 SMS/s (below the vendor limit), so 9 lakh takes about 2.8 hours and the 30-minute target is **not met**. WhatsApp (50/s here) is used as the fallback, not to add speed |
| Does the vendor tell us what it delivered? | Assumed yes: the notifier asks the vendor which messages arrived (SMS after 10 s, WhatsApp after 60 s). A message the vendor silently dropped is found this way and sent by WhatsApp |
| Crash between sending and recording | A message is marked SENT before the vendor is called, so a crash can lose one message (it is then found by the status check) but never sends two on the same channel |
| What does a failed objection payment mean? | Unknown, not failed: it stays FILED until the gateway confirms, and a late confirmation after an UPHELD decision still produces the refund |
| Is a refund per payment or per objection? | Per objection (100 rupees); the objection id is the refund id at the gateway, which refunds each id once |
| A centre cancels: who moves? | Only candidates seated there, placed again by the same rules into remaining room. If nobody has room the candidate stays unplaced and the old card is not withdrawn |
| Objection fee and decisions | 100 rupees per question; the experts decide each (shift, question) once; deciding the opposite way later is refused |
| District preference or application time first? | Applicants in time order, each gets the best preference with room |
| Accessibility against time order | Ground-floor applicants are placed first. An early applicant may lose a district to them |
| All three preferred districts full | Any district with room, in a fixed order |
| Are capacities per shift? | Yes |
| Who picks the shift? | The allocator, taking the shift with most free seats |
| Gateway callback and status query disagree | Success is permanent; a failure or unknown never overrides it |
| Must scoring wait for unreadable sheets? | Scoring does not. Normalisation does, because every sheet affects the mean |
| Which standard deviation? | Population, over all scored sheets. Zero deviation blocks the run |
| Who is "present"? | A candidate with a sheet. Attendance is not modelled |
| Full tie after date of birth | Application id (merit ranking itself is not published yet) |
| Scribe needs | Not modelled |
| Department notifications | Not built: there is no department endpoint, signature scheme or simulator |

## 3. Architecture

```mermaid
flowchart LR
  GW[Gateway simulator] <--> P[Payment]
  RC[Reconcile worker] --> P
  A[Allocation + worker] -- seats.released --> C[Admit + card worker]
  H[Hub simulator] --> S[Scoring + sheet worker]
  S -- results.published --> R[Results + worker]
  A -- seats.reissued, seats.moved --> C
  A -- seats.moved --> N[Notify + worker]
  S -- results.published --> N
  N <--> V[SMS / WhatsApp simulator]
  P --- RF[Refund worker]
  W[Web page] --> P
  W --> A
  C --> O[(Object store)]
  S --> O
  R --> Redis[(Redis)]
```

Services publish through RabbitMQ using a transactional outbox. Each has its own database on one
PostgreSQL server and none reads another's.

| Service | Owns | Why separate |
|---|---|---|
| Payment | fee orders, objections, refunds | Money rules and gateway failures stay isolated |
| Allocation | centres, applicants, runs | Heavy batch job with its own capacity rules |
| Admit | cards and PDFs | Download peak and slow rendering |
| Scoring | sheets, keys, scores, normalisation | One consistency boundary for marks |
| Results | published copy | Must stay up when scoring is down |
| Notify | messages and delivery state | Slow vendor and rate limits must not block anything else |

## 4. Decision records
1. **Outbox.** State and event are written in one transaction, so they cannot disagree. Delivery can repeat, so consumers must be idempotent.
2. **RabbitMQ.** Per-message acknowledgement, delayed retry and dead-letter queues. It keeps no history, so replay needs the outbox tables.
3. **Idempotency by database key.** One paid order per application, one card per release, one sheet per candidate and shift, one score per key version.
4. **Allocation in one transaction.** A killed worker leaves nothing behind. Cost: it restarts from the beginning.
5. **Cards saved one by one to fixed file names.** A killed worker resumes where it stopped.
6. **One normalisation version for all shifts.** A revised key cannot reach only some of them.
7. **Publication visible only when complete and due.** Checked on every lookup; Redis is an optional cache, the results database is the fallback.
8. **Drizzle for schema and migrations, SQL for queries.** Locks and conflict clauses are explicit.
9. **SeaweedFS** as the local S3-compatible store.
10. **Urgent queue.** Reissued cards and photo changes use `cards.urgent`, which a card worker always empties before the bulk queue, so one candidate's card waits at most for the batch in progress.
11. **A card is valid until a newer one exists for the same candidate.** This lets a centre cancellation reissue only the people who moved. A card is invalid as soon as the replacement is recorded.
12. **A centre cancellation is a re-placement run** based on the last released run, not a fresh run, so nobody else moves. Only one may be open at a time.
13. **Refunds by id.** A due refund is a database row in the same transaction as the decision or the late payment. The refund worker locks rows, asks the gateway with the objection id, and marks it done in one step; a lost answer means the same id is sent again, which the gateway refunds once.
14. **A move notification is stored as revision minus the release number**, reusing the result-notification table, rate limits and fallback, without clashing with result revisions.

## 5. Scenarios
| # | State | Evidence and limits |
|---|---|---|
| 1 | Passes | The "hour late" callback is replayed immediately, not after an hour |
| 2 | Passes | Default run uses 20,000. 9 lakh passed outside Compose, about 15 s per run |
| 3 | Passes | Run in Docker with 27,000 applicants: 897 moved from one centre, new cards ready while the bulk run was at 507 of 27,000, old cards invalid, each told once by SMS. The centre has about 900 candidates because of the data size |
| 4 | Passes | Injected process crash; runner default is 1,000 cards |
| 7 | Passes | Sheet images are a simulated format; no real mark recognition |
| 9 | Passes | 12,000 objections, 4,000 upheld. The gateway repeats every payment confirmation and loses every 5th refund answer. The gateway moved money exactly once per refund. Checked locally; REPORT_DOCKER_RESULT |
| 10 | Passes | Runner uses 60 sheets and recomputes marks independently |
| 11 | Passes | Scaled down to 3,000 sheets, not 3 lakh. The worker is killed inside a scoring transaction after 700 rows and restarts; every sheet has exactly one score per key version and all numbers match an independent calculation. Checked locally; REPORT_DOCKER_RESULT |
| 12 | Partly | Publish time and access are checked with a demo clock. Stopping scoring is a manual step; peak load not reached in a full-size test |
| 13 | Passes | 1,000 candidates, not 9 lakh. 23 silent drops found and reached by WhatsApp, no duplicates (Docker) |
| 5 | Built, no scenario | A candidate can replace their photo; only that card is made again, ahead of the bulk run, and the old one is invalid. Covered by unit tests; the runner scenario was removed after a test-data problem and has not been repaired |
| 6, 8 | Groundwork only | Card status is shown while cards are being made (6) and unreadable sheets go to a review queue that does not stop scoring (8), but there is no scenario or load test for either |
| 14, 15, 16, 17 | Not built | No department endpoint, attendance data, corrupt-sheet alert or event versioning test |

Invariants:
1. The exam fee is charged once (scenario 1). An upheld objection is refunded exactly once (scenario 9: wrongRefunds is always 0 and the gateway's own count matches). A second capture of an exam fee is recorded as DUPLICATE but **not refunded**.
2 and 3. Enforced and tested with random inputs (not random action sequences), including after a centre cancels.
4. One sheet per candidate and shift; repeated uploads change nothing (scenario 7).
5. Scores store the sheet hash, key version and normalisation version; the explanation endpoint shows them.
6. Results become visible only when complete and due (scenario 12).
7. Corrections are numbered revisions with a reason, visible to the candidate. Departments are not notified (not built).
8. Replaced cards are invalid, also by QR code (scenario 3).
9. Every candidate is notified and never twice on a channel (scenario 13). Speed does not meet the 30-minute target.
10. A candidate can read only their own records (auth tests).

The scenario runner checks each scenario's own conditions, not all invariants after every scenario.

## 6. Load test
Development sandbox, 2 CPUs, one results instance, load generator on the same machine, 60 candidates
(so almost all cache hits), 8 s per step, not in containers:

| Concurrency | Requests/s | p50 ms | p95 ms | p99 ms | Errors |
|---|---|---|---|---|---|
| 10 | 4340 | 1 | 7 | 10 | 0 |
| 50 | 6064 | 7 | 15 | 22 | 0 |
| 200 | 6496 | 29 | 47 | 56 | 0 |
| 500 | 6569 | 72 | 111 | 127 | 0 |

Measured on a laptop in Docker (60 candidates, no errors): 1,851 requests/s at 10 concurrent (p99 17 ms), 2,920 at 50, 2,993 at 200, 3,059 at 500 (p99 1,020 ms). Card generation: about 20 cards/s per worker in Docker.

Throughput in the sandbox run levels off near 6,500 a second and extra concurrency only adds delay. 20 lakh lookups an
hour averages about 560 a second. These figures say nothing about cold cache at 9 lakh candidates.

## 7. Known limitations and bugs
- Logins are demo accounts sharing one password per role. This is not real authentication.
- Fee payment does not feed allocation: applicants are seeded, so payment status is not checked.
- Admit cards show a placeholder photo unless the candidate uploaded one.
- If a cancelled centre's candidates cannot be placed elsewhere, they stay unplaced and their old card stays valid.
- Only one centre cancellation can be open at a time: release it before cancelling the next.
- A move notification is sent when the seat changes, not when the new card is ready.
- A bulk card batch in progress must finish before an urgent card is taken (up to 500 cards).
- A duplicate exam-fee payment is recorded but not refunded.
- A conflicting second sheet image does not block normalisation.
- Normalisation and publication are started by staff, not automatically.
- If result batches arrive after the announced time, results appear late.
- The demo clock lives in Redis; if Redis is down it falls back to real time.
- Correlation ids are not carried through every event and job.
- No departments (endpoints, signed notifications, simulator), attendance, event versioning, monitoring or alerts.
- Sheet and download throughput are not measured; 9 lakh cards would need about 12 hours with one worker in Docker.
- No rate limiting, and abandoned partial uploads are not cleaned up.
- The web page is minimal and does not cover every API.

## 8. Use of AI
An AI coding assistant wrote most of the code, the tests and the first draft of this document.

Checks made: type check, automated tests and the scenario runner against real PostgreSQL, a message
broker and an object store.

TODO before submitting: describe your own checks here (what you ran on your machine, which files you
read, what you changed).
