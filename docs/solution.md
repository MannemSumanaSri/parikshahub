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
| 9 lakh SMS in 30 minutes, but 100 a second allows 1.8 lakh | Notifications are not built. A design must use other channels for most candidates |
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

## 3. Architecture

```mermaid
flowchart LR
  GW[Gateway simulator] <--> P[Payment]
  RC[Reconcile worker] --> P
  A[Allocation + worker] -- seats.released --> C[Admit + card worker]
  H[Hub simulator] --> S[Scoring + sheet worker]
  S -- results.published --> R[Results + worker]
  C --> O[(Object store)]
  S --> O
  R --> Redis[(Redis)]
```

Services publish through RabbitMQ using a transactional outbox. Each has its own database on one
PostgreSQL server and none reads another's.

| Service | Owns | Why separate |
|---|---|---|
| Payment | orders | Money rules and gateway failures stay isolated |
| Allocation | centres, applicants, runs | Heavy batch job with its own capacity rules |
| Admit | cards and PDFs | Download peak and slow rendering |
| Scoring | sheets, keys, scores, normalisation | One consistency boundary for marks |
| Results | published copy | Must stay up when scoring is down |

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

## 5. Scenarios
| # | State | Evidence and limits |
|---|---|---|
| 1 | Passes | The "hour late" callback is replayed immediately, not after an hour |
| 2 | Passes | Default run uses 20,000. 9 lakh passed outside Compose, about 15 s per run |
| 4 | Passes | Injected process crash; runner default is 1,000 cards |
| 7 | Passes | Sheet images are a simulated format; no real mark recognition |
| 10 | Passes | Runner uses 60 sheets and recomputes marks independently |
| 12 | Partly | Publish time and access are checked with a demo clock. Stopping scoring is a manual step; peak load not reached in a full-size test |
| 3, 5, 6, 8, 9, 11, 13 to 18 | Not passing | Some groundwork exists for 6, 8, 11 and 16, but no scenario proves it |

Invariants: 1 covers the fee only (no objections or refunds). 2 to 5 are enforced as above; allocation
is tested with random inputs, not random action sequences. 6 and 7 cover results visibility and
revisions, with no department notice. 8 covers cards from newer releases. 9 is not built.
10 is limited by the demo logins. The scenario runner checks each scenario's own conditions,
not all invariants after every scenario.

## 6. Load test
Development sandbox, 2 CPUs, one results instance, load generator on the same machine, 60 candidates
(so almost all cache hits), 8 s per step, not in containers:

| Concurrency | Requests/s | p50 ms | p95 ms | p99 ms | Errors |
|---|---|---|---|---|---|
| 10 | 4340 | 1 | 7 | 10 | 0 |
| 50 | 6064 | 7 | 15 | 22 | 0 |
| 200 | 6496 | 29 | 47 | 56 | 0 |
| 500 | 6569 | 72 | 111 | 127 | 0 |

Throughput levels off near 6,500 a second and extra concurrency only adds delay. 20 lakh lookups an
hour averages about 560 a second. These figures say nothing about cold cache at 9 lakh candidates.

## 7. Known limitations and bugs
- Logins are demo accounts sharing one password per role. This is not real authentication.
- Fee payment does not feed allocation: applicants are seeded, so payment status is not checked.
- Admit cards have a placeholder photo.
- Between a new card release and its first batch, older cards still verify as valid.
- A conflicting second sheet image does not block normalisation.
- Normalisation and publication are started by staff, not automatically.
- If result batches arrive after the announced time, results appear late.
- The demo clock lives in Redis; if Redis is down it falls back to real time.
- Correlation ids are not carried through every event and job.
- No React screens, department simulator, objections, notifications, OpenAPI file or event catalogue yet.
- No rate limiting, and abandoned partial uploads are not cleaned up.


Checks made: type check, automated tests and the scenario runner against real PostgreSQL, a message
broker and an object store.

concurrency  requests/s     p50 ms    p95 ms      p99 ms     errors
       10       1851          4         10         17          0
       50       2920         16         27         33          0
      200       2993         60         86        105          0
      500       3059        114        164       1020          0
20 lakh lookups in one hour is about 560 per second on average; peaks are higher.
