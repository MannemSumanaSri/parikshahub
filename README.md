# ParikshaHub

A scaled-down exam platform for a national entrance exam: fee payment, seat allocation, admit cards,
answer-sheet scoring, results, objections with refunds, and SMS / WhatsApp notifications.
It runs on one computer with Docker; no deployment, account or payment is needed.

- **Live URL:** none. The organisers said no deployment is needed. See `docs/REVIEWING.md` for how to run and check it.
- **Video:** VIDEO_LINK_HERE
- **Resume:** uploaded in the submission form.

## Documents
| File | What it is |
|---|---|
| `docs/solution.md` | Decisions, assumptions, what passes and what does not, load test, limits, use of AI |
| `docs/openapi.yaml` | Every public and department-facing API route (and the demo helper routes) |
| `docs/events.md` | Every event and queue: shapes, producers, consumers, retry rules |
| `docs/operations.md` | Setup, admit-card release and result-day plan with measured numbers, alerts, rough cost |
| `docs/REVIEWING.md` | Step-by-step guide for checking the project |

## Run it
Only Docker with Compose is needed.

    docker compose up --build -d
    docker compose ps

Open the web page at http://localhost:8080. Demo applicants and centres can be created from the staff screen.
Creating new demo data replaces the existing demo allocation data.

| What | URL |
|---|---|
| Web page (React) | http://localhost:8080 |
| Payment, objections and refunds | http://localhost:3000 |
| Allocation | http://localhost:3001 |
| Admit cards | http://localhost:3002 |
| Scoring and uploads | http://localhost:3003 |
| Results and login | http://localhost:3004 |
| Notifications | http://localhost:3005 |
| Payment gateway simulator | http://localhost:4000 |
| SMS / WhatsApp vendor simulator | http://localhost:4001 |
| RabbitMQ console (guest / guest) | http://localhost:15672 |

## Demo logins
| Role | User | Password |
|---|---|---|
| Staff | staff | staff-demo |
| Scanning hub | hub1 | hub-demo |
| Candidate | their roll number, e.g. 1234 | candidate-demo |

    POST http://localhost:3004/login  {"username":"staff","password":"staff-demo"}

Send the returned token as `Authorization: Bearer <token>`. These are demo accounts with demo secrets,
not real authentication. A candidate can only read and change their own data.

## Tests, scenarios, load test
    docker compose run --rm --build test               # automated tests, separate *_test databases
    docker compose run --rm --build scenario 1         # also 2, 3, 4, 7, 9, 10, 11, 12, 13
    docker compose run --rm --build scenario 2 --applicants 900000 --seed 7
    docker compose run --rm --build loadtest

| Scenario | What it shows |
|---|---|
| 1 | Gateway timeout, then duplicate and late callbacks: charged once |
| 2 | Allocation: no overfill, needs met, repeatable |
| 3 | A centre cancels: only its candidates move, cards reissued, old cards invalid, each told once |
| 4 | A card worker is killed halfway: no gaps, no duplicates |
| 7 | A sheet upload breaks and resumes; the same batch sent twice |
| 9 | 12,000 objections paid; upheld ones refunded exactly once, even when refund answers are lost |
| 10 | Revised key: re-scoring, normalisation, an explanation per candidate |
| 11 | The scoring worker is killed partway through re-scoring |
| 12 | Results appear only at the announced minute; lookups work with scoring stopped |
| 13 | The SMS vendor silently drops 2%: found and reached by WhatsApp, no duplicates |

Scenarios replace the demo data of the service they use, so run one at a time. Scenarios 3 and 4 leave
unfinished card work behind; before running another card scenario clear it with
`docker compose exec rabbitmq rabbitmqctl purge_queue cards.generate`.
The scenarios are scaled down from the brief (for example 12,000 objections is full size, but scenario 11 uses
3,000 sheets, not 3 lakh); `docs/solution.md` lists each limit.

## Scale and break things
    docker compose up -d --scale card-worker=3
    docker compose up -d --scale sheet-worker=3
    docker compose kill card-worker
    docker compose up -d card-worker
    docker compose stop scoring sheet-worker            # published results stay readable
