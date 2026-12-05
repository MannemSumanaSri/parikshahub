# ParikshaHub

Exam platform take-home. Read `docs/solution.md` for decisions, what passes and what does not.

Live URL: not deployed yet. Video: not recorded yet.

## Run
Only a container runtime with Compose is needed.

    docker compose up --build -d

Demo applicants and centres are loaded on first start.

| Service | URL |
|---|---|
| Payment | http://localhost:3000 |
| Allocation | http://localhost:3001 |
| Admit cards | http://localhost:3002 |
| Scoring and uploads | http://localhost:3003 |
| Results and login | http://localhost:3004 |
| RabbitMQ console (guest / guest) | http://localhost:15672 |

## Demo logins
| Role | User | Password |
|---|---|---|
| Staff | staff | staff-demo |
| Scanning hub | hub1 | hub-demo |
| Candidate | their roll number, e.g. a0 | candidate-demo |

    POST http://localhost:3004/login  {"username":"staff","password":"staff-demo"}

Send the returned token as `Authorization: Bearer <token>`.
These are demo accounts with demo secrets, not real authentication.

## Tests, scenarios, load test
    docker compose run --rm --build test                # separate *_test databases
    docker compose run --rm --build scenario 1          # also 2, 4, 7, 10, 12
    docker compose run --rm --build scenario 2 --applicants 900000 --seed 7
    docker compose run --rm --build loadtest

Scenarios 2 and 4 replace allocation data. Scenarios 10, 12 and the load test replace scoring data.
Run one scenario at a time.

## Scale and break things
    docker compose up -d --scale card-worker=3
    docker compose up -d --scale sheet-worker=3
    docker compose kill card-worker
    docker compose up -d card-worker
    docker compose stop scoring sheet-worker            # published results stay readable
