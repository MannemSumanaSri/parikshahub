# Operations

## Deployed setup
The organisers said no deployment or live link is needed, so this is a **scaled-down local
setup**, started with `docker compose up --build` on one machine. It runs six PostgreSQL databases
on one server (payment, allocation, admit, scoring, results, notify), RabbitMQ, Redis, SeaweedFS,
six services, their workers, two simulator processes and a small web page (port 8080).
Everything below about production is a plan, with only the measured figures actually measured.

**Before any public deployment** (the compose file is for local demonstration only):
- Replace every `local-demo-only` secret. They are in a public repository, so anyone could forge a login.
- Replace the demo accounts, and remove `DEMO_FAULTS` unless the demo switches are intended.
- Do not expose RabbitMQ, the simulators or their fault switches. Put the APIs behind HTTPS.
- Add named volumes. Without them `docker compose down` loses database, queue and file data.
- Change `restart: on-failure` to `unless-stopped` so services return after a host restart.

## Running it
    docker compose up -d --scale card-worker=4
    docker compose ps -a
    docker compose logs -f card-worker
    docker compose exec rabbitmq rabbitmqctl list_queues name messages consumers

## Measured numbers
| What | Figure | Where measured |
|---|---|---|
| Card generation, one worker | about 20 cards/s | Laptop, Docker |
| Card generation, one worker | about 60 cards/s | Development sandbox, no containers |
| Allocation of 9 lakh | about 15 s | Development sandbox |
| Result lookups, one instance, 60 candidates | 1,851/s at 10, 2,920/s at 50, 2,993/s at 200, 3,059/s at 500 concurrent; 0 errors; p99 1,020 ms at 500 | Laptop, Docker |
| Card file size, placeholder photo | about 6 KB | Development sandbox |

Not measured: card downloads, sheet ingestion and scoring throughput, scaling with more workers.

## Admit card release (9 lakh cards)
- **Generation:** at 20/s one worker needs about 12.5 hours. Four workers would need about
  3 hours if throughput scaled evenly, which is untested. Generate well before the release.
- **What scales:** card workers (compose `--scale`). Each takes one batch of 500 at a time.
- **What breaks first (expected):** card rendering CPU, then the single PostgreSQL server
  (one update per card). Downloads pass through the admit API from the object store:
  9 lakh in 48 hours is about 5/s on average, with unknown peaks.
- **Improvement:** signed object-store links or a CDN for downloads.
- **If a worker dies:** the message returns to the queue and finished cards are skipped.
- **Not built:** an urgent queue, so one reissued card would wait behind the bulk run.

## Result day (20 lakh lookups in the first hour)
- Average about 560/s. One instance handled about 3,000/s in a 60-candidate test, which is
  almost all cache hits. With 9 lakh candidates, first lookups hit the database.
- **Before the minute:** load and complete the revision; check the clocks of all hosts (NTP).
- **What scales:** results API instances behind a load balancer. The compose file maps one fixed
  port, so a load balancer must be added first.
- **If scoring is down:** published results stay readable. **If Redis is down:** lookups use the database.
  **If the results database is down:** only cached entries are served.
- **Notifications:** 90 SMS/s means about 2.8 hours for 9 lakh. The 30-minute target is not met.

## How queues drain
Workers take one message (sheets: 10) and acknowledge after success. Backlog drains at the rate
of the running workers. Failed messages retry for about 31 s, then wait in `<queue>.dead`.
After fixing the cause, move them back by hand.

## How marks and money stay correct
- Money: one pending and one paid order per application (database indexes); success is permanent;
  reconciliation covers lost callbacks. A second capture of an exam fee is recorded as DUPLICATE but **not refunded**.
  Objection fees are refunded exactly once when upheld (scenario 9: 12,000 objections, 4,000 refunds, gateway answers lost on every 5th call).
- Marks: immutable key versions, one score per sheet and version, normalisation all-or-nothing,
  publication refused if a newer key exists or a sheet is not covered.

## Monitoring and alerts (proposed, not built)
| Alert | When |
|---|---|
| Dead queue | any message in a `*.dead` queue |
| Backlog | queue or unpublished outbox rows older than 5 minutes |
| Payments | PENDING older than 15 minutes; any DUPLICATE |
| Sheets | any REVIEW, CORRUPT or conflict before normalisation |
| Results | revision incomplete 10 minutes before publish time; 5xx rate; p99 above 500 ms |
| Notifications | any UNREACHED; delivery rate falling |
| Host | disk above 70%, memory above 85% |

Today only logs exist. Correlation ids cover requests and many events, not every job.

## Rough monthly cost
An order-of-magnitude estimate, **not** a price quotation and not checked against a provider's list.

| Item | Demo | Production, normal month | Peak weeks |
|---|---|---|---|
| Compute | 1 VM, 2 CPU, 8 to 12 GB: US$0 to 40 | 3 small VMs: US$150 to 300 | add US$200 to 600 |
| Database | on the VM | managed PostgreSQL with standby: US$150 to 400 | larger size |
| Cache, broker | on the VM | managed or own VMs: US$50 to 200 | |
| Object storage and transfer | on the VM | US$20 to 100 | downloads add transfer |
| SMS and WhatsApp | simulated | per message, excluded | dominant cost |
