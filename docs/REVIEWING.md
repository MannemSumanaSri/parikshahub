# How to check this project (no deployment needed)

Everything runs on one computer with Docker. Nothing is hosted, and no payment or account is needed.

## 1. Start it (about 5 minutes the first time)
Install Docker Desktop, then:

    git clone <this repository>
    cd <folder>
    docker compose up --build -d
    docker compose ps          # every service should say running or healthy

Open the web page at http://localhost:8080 and sign in with one of these demo accounts:

| Role | User name | Password | What it can do |
|---|---|---|---|
| Staff | staff | staff-demo | everything: demo data, allocation, centre cancellation, objections, reports |
| Scanning hub | hub1 | hub-demo | upload answer sheets |
| Candidate | any roll number, for example 1234 | candidate-demo | pay the fee, admit card, result, objections (own data only) |

Message queues can be watched at http://localhost:15672 (user guest, password guest).

## 2. Run the automatic tests
    docker compose run --rm --build test

Expected: all tests pass, with `# fail 0`.

## 3. Run the scenarios
Each one prints what it did and ends with `PASS`.

    docker compose run --rm --build scenario 1     # fee: gateway timeout, duplicate and late callbacks, charged once
    docker compose run --rm --build scenario 2     # seat allocation: no overfill, accessibility met, repeatable
    docker compose run --rm --build scenario 3     # a centre cancels: only its people move, cards reissued, told once
    docker compose run --rm --build scenario 4     # a card worker is killed halfway: no gaps, no duplicates
    docker compose run --rm --build scenario 7     # a sheet upload breaks and resumes; a batch sent twice
    docker compose run --rm --build scenario 9     # 12,000 objections paid; upheld ones refunded exactly once
    docker compose run --rm --build scenario 10    # revised key: re-scoring, normalisation, explanation per candidate
    docker compose run --rm --build scenario 11    # the scoring worker is killed partway through re-scoring
    docker compose run --rm --build scenario 12    # results go live at the announced minute
    docker compose run --rm --build scenario 13    # SMS vendor drops 2%: found and reached by WhatsApp

Scenarios that make admit cards (3 and 4) leave unfinished card work behind. Before running another card
scenario, clear it: `docker compose exec rabbitmq rabbitmqctl purge_queue cards.generate`.

## 4. Drive it with your own scenarios
All interfaces are in `docs/openapi.yaml` (one local address per operation), and events in `docs/events.md`.
Get a token with `POST http://localhost:3004/login`, then send `Authorization: Bearer <token>`.
To create data, a demo route is provided: `POST http://localhost:3001/demo/seed`. Routes marked Demo exist only while
`DEMO_FAULTS=1`, which the compose file sets.

## 5. Load test
    docker compose run --rm --build loadtest
