# Krikbuzz Live — Implementation Plan v2.1

> Real-time cricket match centre with AI: live ball-by-ball feed, WebSocket fan-out with replay, over predictions and a live leaderboard, moderated fan chat, AI commentary, grounded "Ask the match", and innings summaries.

| | |
|---|---|
| Version | **2.1 — targeted corrections to v2.0 (§25). Approved for Phase 0; later phases need approval phase by phase.** |
| Date | 2026-12-21 |
| Source of truth | [`docs/PROBLEM_STATEMENT.md`](docs/PROBLEM_STATEMENT.md) (official, immutable) |
| Repository state | Phase 0 scaffolding (see §19, P0); no application features yet |
| Audience | The implementing developer or AI coding agent. Every major architectural decision is made here. |

---

## Table of contents

0. [Source of truth and architectural interpretations](#0-source-of-truth-and-architectural-interpretations)
1. [Executive summary](#1-executive-summary)
2. [Problem statement analysis](#2-problem-statement-analysis)
3. [Technology stack](#3-technology-stack)
4. [System architecture](#4-system-architecture)
5. [Project folder structure](#5-project-folder-structure)
6. [Database design](#6-database-design)
7. [Simulator and cricket scoring engine](#7-simulator-and-cricket-scoring-engine)
8. [API contract](#8-api-contract)
9. [Real-time WebSocket architecture](#9-real-time-websocket-architecture)
10. [Prediction and leaderboard engine](#10-prediction-and-leaderboard-engine)
11. [Fan chat and moderation](#11-fan-chat-and-moderation)
12. [AI architecture and hallucination prevention](#12-ai-architecture-and-hallucination-prevention)
13. [UI/UX design](#13-uiux-design)
14. [Security architecture](#14-security-architecture)
15. [Performance and scalability](#15-performance-and-scalability)
16. [Testing strategy](#16-testing-strategy)
17. [Good-to-have and bonus features](#17-good-to-have-and-bonus-features)
18. [Deployment and DevOps](#18-deployment-and-devops)
19. [Implementation roadmap](#19-implementation-roadmap)
20. [Evaluation traceability matrix](#20-evaluation-traceability-matrix)
21. [Risk register](#21-risk-register)
22. [Git and engineering workflow](#22-git-and-engineering-workflow)
23. [Documentation and evaluator walkthrough](#23-documentation-and-evaluator-walkthrough)
24. [Final acceptance checklist](#24-final-acceptance-checklist)
25. [Revision log](#25-revision-log)

---

## 0. Source of truth and architectural interpretations

`docs/PROBLEM_STATEMENT.md` is the official statement and is never edited. Everything below either restates it or is an **interpretation** of a detail it leaves open. Interpretations are labelled **[INTERPRETATION]**, isolated in code so each can be changed in one place, and listed in the risk register (R-01).

### 0.1 What the statement fixes (implemented exactly)

| Item | Official value |
|---|---|
| Match id | `demo`, always live, ≥ 1 ball every 3 s, looping forever |
| Health | `GET /api/health` → `{ "status": "ok" }` |
| Signup | `POST /api/auth/signup` body `{email,password,name}` → `{ "token": "...", "user": {...} }` |
| Login | `POST /api/auth/login` body `{email,password}` → `{ "token": "...", "user": {...} }` |
| Auth scheme | Bearer token |
| Matches | `GET /api/matches` (response shape not specified) |
| Replay | `GET /api/matches/:id/balls?since=<seq>` → `{ "balls": [...] }`, **every** ball after seq |
| WebSocket | `/ws?matchId=<id>&since=<seq>`; every ball is a JSON message with `"type": "ball"` and an increasing integer `"seq"` |
| Predictions | `POST /api/matches/:id/predictions` body `{innings, over, bucket}`, bucket `0-5`, `6-10` or `11+` |
| Leaderboard | `GET /api/matches/:id/leaderboard` (response shape not specified) |
| Chat | `POST /api/matches/:id/chat` body `{text}`; 5 messages / 10 s; abuse blocked with HTTP 422 |
| Ask | `POST /api/matches/:id/ask` body `{question}` → `{ "answer": "..." }` |
| Simulate | `POST /api/matches/:id/simulate` admin only (body and behaviour not specified) |
| Scoring | 10 points for the right bucket, 3 for "the next one" |

### 0.2 Architectural interpretations

| ID | Interpretation | Reason |
|---|---|---|
| I-01 | **Over indexing is 0-based**, identical to the `over` field of every ball DTO: deliveries 13.1–13.6 carry `over: 13`, and a prediction for that over sends `over: 13`. Valid range `0..19` for T20. Balls also carry `overNumber` (= `over + 1`, display only) so the convention is visible in the data. | The statement does not say 0- or 1-based. Cricket notation (13.4) is 0-based in the integer part, and one convention across REST, WebSocket and predictions removes off-by-one ambiguity. |
| I-02 | **Innings** is `1` or `2` everywhere (`innings` field name in all bodies and DTOs). | Matches the official body field name. |
| I-03 | "3 for the next one" = **the adjacent bucket on either side**. Matrix in §10.1. `0-5` vs `11+` scores 0. | Most natural reading; symmetric. |
| I-04 | Runs in an over = all team runs in that over, including wides, no-balls, byes and leg-byes. | The over's total is what fans see. |
| I-05 | `GET /api/matches` returns `{ "matches": [ ... ] }`. | Not specified; mirrors `{ "balls": [...] }`. |
| I-06 | `GET /api/matches/:id/leaderboard` returns `{ "leaderboard": [ ... ], ... }`, scoped to the current match cycle by default. | Not specified. |
| I-07 | Successful POSTs return **200**. Validation 400, unauthenticated 401, forbidden 403, unknown match 404, state conflict 409, blocked chat 422 (official), rate limit 429 (implied by "rate limit"). | Status codes for success are not specified; 200 is the most common grader assertion. |
| I-08 | Reads (`/api/matches`, `/balls`, `/leaderboard`, `/ws`) are public. Predictions and chat require a fan or admin token. `ask` accepts anonymous calls with a stricter IP limit. | Not specified; fans can watch before signing up. |
| I-09 | `POST /simulate` (admin) commits 1–30 deliveries immediately through the normal pipeline; optional `outcome` forces the first delivery's outcome when legal in context. There is **no pause** and no interval change, because either would break "always live". | Not specified. |
| I-10 | Signup with an existing email returns **409 `EMAIL_TAKEN`**, whatever the password; no token is issued. | Conventional behaviour; authentication is never shaped around guesses about the graders' fixtures. |
| I-11 | Password 8–128 characters, not equal to the email. **Changed 2026-12-25:** common passwords are accepted for fans (the signup form hints instead); admin accounts still refuse the 10,000 most common. | The statement sets no password rule, so a contract test may sign up with e.g. `password123`; refusing it would fail every authenticated test. |
| I-12 | A **match cycle** is one complete T20 match under the public id `demo`. Ball `seq` is global to the `demo` stream and never resets across cycles or restarts. | "looping forever" + "increasing integer seq". |
| I-13 | Fictional teams and players only. | No real people or brands. |
| I-14 | A healthy simulator bowls every **2,500 ms**. The "≥ 1 ball every 3 s" guarantee applies to **healthy operation**. During infrastructure failure (database outage, leader crash) the system recovers automatically and resumes the same sequence; it does not fabricate balls to fill the gap (§7.3). | The 500 ms margin absorbs transaction latency; honesty about failure modes. |
| I-15 | The deployment runs in an India cloud region. | The evaluators' 50-client test runs "on your live link"; latency is mostly geographic. |
| I-16 | The leaderboard is per match cycle; previous cycles stay queryable with `?cycle=<n>`. | Each loop is a new match. |
| I-17 | **Only the next eligible over can be predicted.** Exactly one prediction window is open at a time: the over of the current cycle that will be bowled next (§8.7). | "before it starts" + one window makes locking and validation unambiguous. |
| I-18 | Prediction bodies may carry an optional additive `cycle` (current match cycle as the client knows it). Absent → validated against the current cycle; present and stale → 409 `STALE_CYCLE`. The official `{innings, over, bucket}` body alone always works. | Protects clients across cycle rollover without changing the official contract. |

---

## 1. Executive summary

**What we build.** A mobile-first web app and one TypeScript backend service. A leader-elected simulator bowls a realistic T20 delivery every 2.5 s for the always-live match `demo`. Each delivery — automatic or admin-triggered — goes through one function, `commitDelivery`, which writes the immutable ball row, the derived scorecard projections, prediction locks and settlements, and outbox jobs in **one PostgreSQL transaction**, and only after the commit is acknowledged hands the ball to the WebSocket hub. A reconnecting client sends its last `seq`; the hub registers it first, buffers live balls, replays every missed ball from PostgreSQL in order, deduplicates, repairs gaps and only then switches to live streaming. AI (commentary, moderation, Ask the match, innings summaries) runs off the ball path. The model never writes facts: for Ask it picks an allowlisted statistics tool and then **selects a server-approved answer template** whose preconditions the server checks against the tool results before rendering the authoritative values; commentary works the same way over the delivery's immutable facts.

**Stack (unchanged from v1.0).** pnpm monorepo · TypeScript · **Fastify 5 + native `ws`** on one port · **PostgreSQL 16 + Drizzle** · **Redis 7** · **React 19 + Vite + Tailwind 4** SPA/PWA served same-origin · one **LLM provider adapter** (Gemini first; no second provider until justified) · argon2id + JWT · Vitest, Playwright, custom `ws` load harness · Docker Compose + Caddy on an always-on VM in an India region.

**Key decisions.**
1. Modular monolith; roles (simulator, workers) switchable by env flags. No microservices, no Kubernetes.
2. PostgreSQL is the source of truth. The `balls` table is append-only and sufficient to rebuild every scorecard.
3. Exactly one automatic writer: advisory-lock leader election + fencing epoch + stream-row lock + `UNIQUE(stream_id, seq)`.
4. Race-safe replay: register → buffer → DB replay to a high-water mark → dedupe → gap repair → atomic switch.
5. Ball publication has three independent paths: in-process (leader), Redis pub/sub (other instances, G1), and PostgreSQL `LISTEN/NOTIFY` with a 250 ms reconciler as recovery — all well inside the 1 s budget.
6. Prediction submissions take a **shared lock on the stream row**, so they serialise against every delivery, innings end and cycle rollover without bespoke logic.
7. Chat rate limiting has **one authority, PostgreSQL** (shared clock, one counter); no Redis/PostgreSQL dual counting and no per-instance limits.
8. AI throughput is budgeted explicitly: 24 deliveries/min → 34,560/day. Free tiers are not assumed to sustain this; model, pricing, quota and account capacity are verified in Phase 0 (P0-T11) and a hard spend cap is set.

**Size.** 20 phases: core path P0–P13, good-to-have P14–P15, bonus P16–P18, release P19. 161 implementation tasks. Core path estimate **92–109 focused hours**; with good-to-have, bonus and release ~115–138 h (§19).

---

## 2. Problem statement analysis

### 2.1 Requirement inventory (official IDs)

| ID | Official requirement | Evaluation area (official points) |
|---|---|---|
| **M1** | Sign up and log in; roles fan and admin enforced on the server; `simulate` admin only | Auth and roles — 10 |
| **M2** | Every delivery stored with a sequence number; scoreboard with runs, wickets, overs (legal balls only) and run rate, correct to the ball; demo match always live | Live feed and data model — 12 (sequenced balls, replay, correct scorecard) |
| **M3** | WebSocket fan-out to every fan of a match within 1 s; a reconnecting client sends its last seq and gets every missed ball, in order, before live ones | Realtime — 20 (50 clients on the live link, every ball within 1 s; reconnect replay) |
| **M4** | Before each over, fans predict the runs bucket for the next over; locked when the over starts; one prediction per fan per over; scored after the over (10 / 3); live leaderboard | Predictions and leaderboard — 15 (locking, scoring, no double predictions) |
| **M5** | Realtime chat per match; 5 messages per 10 s; AI moderation that blocks abuse (HTTP 422) | Fan chat — 10 |
| **M6** | (a) one line of AI commentary for every ball, from the ball data only, never blocking the live feed; (b) Ask the match from stored data, never inventing a number, refusing what the data can't answer | AI features — 18 (grounded commentary and answers, guardrails) |
| **M7** | Responsive mobile UI; loading, empty and error states; keyboard and screen-reader basics | Engineering — 15 (contract tests, unit tests, docs, commits, UX) |
| **G1** | Scale the WebSocket hub across 2 instances with Redis pub/sub | Good to have (no points stated) |
| **G2** | AI innings summary with 3 highlights when an innings ends | Good to have (no points stated) |
| **Bonus** | Push notifications for wickets · PWA that works offline for the scorecard · voice "Ask the match" | Bonus — up to +30 total for "any bonus feature, working live" (no per-feature split stated) |

The plan labels the three bonus items B1 (wicket push), B2 (offline PWA scorecard), B3 (voice Ask) for tracking only. No per-requirement point allocations are invented: points appear only at the official area level.

The walkthrough will ask: how a reconnecting fan gets missed balls, how the AI is stopped from inventing stats, and what breaks first at 100,000 fans (§23.2).

### 2.2 Implicit requirements

| # | Implicit requirement | Source | Where |
|---|---|---|---|
| X-01 | `seq` is gap-free and strictly increasing per stream across cycles and restarts | "increasing integer seq", replay | §6, §7.2 |
| X-02 | `seq` is serialised as a JSON number, never a string | "integer seq" | §6.2 |
| X-03 | Exactly one automatic writer at a time | duplicate balls would corrupt replay | §7.3 |
| X-04 | A ball committed during a reconnect is delivered exactly once | "every missed ball, in order, before live ones" | §9.3 |
| X-05 | Non-ball frames never carry a top-level `seq` | a harness may check `seq` monotonicity | §9.6 |
| X-06 | REST and WebSocket ball objects share one immutable shape | clients merge both | §8.6 |
| X-07 | No public path to an admin role | "roles enforced on the server" | §14 |
| X-08 | Moderation blocks clear abuse without an LLM | evaluators may test during a provider outage | §11 |
| X-09 | Scorecard is reconstructible from persisted balls | "correct scorecard", restart safety | §6.5 |
| X-10 | The deployment never sleeps | "always-live", "your live link" | §18 |
| X-11 | Commentary never states facts the simulator did not produce | "generated from the ball data only" | §12.3 |

### 2.3 Ambiguities

All resolved in §0.2 (I-01…I-18). Remaining genuinely open points (recorded in §25): success status codes, `/api/matches` and leaderboard envelopes, over-index base, `simulate` body, `ask` authentication.

### 2.4 Top technical risks

1. Unknown details asserted by the official tests (R-01).
2. Replay correctness under concurrency (R-08, R-09).
3. 1 s delivery for 50 clients over the public internet (R-20).
4. Sustainable LLM throughput for 34,560 deliveries/day (R-15).
5. Hosting that suspends the process (R-24).
6. Multilingual moderation recall vs cricket-slang false positives (R-18).

### 2.5 Prioritisation

1. **Core path first (P0–P13):** M1–M7 including contract tests, unit tests, docs, production deployment and the official-style 50-client test. Core must not depend on any good-to-have or bonus work.
2. **Good-to-have (P14–P15):** G1, G2.
3. **Bonus (P16–P18):** B2 offline PWA (cheapest, demoable), B1 wicket push, B3 voice.
4. Early deployment milestone (P6) immediately after simulator + WebSocket, to de-risk hosting and the realtime test.

---

## 3. Technology stack

| Concern | Choice | Rejected alternatives and why |
|---|---|---|
| Language / runtime | TypeScript 5 (strict), Node.js 22 LTS | Python/FastAPI would split the codebase from the React client; shared zod schemas matter for the contract |
| HTTP | Fastify 5 (pino logging, schema validation) | Express: fine but fewer built-ins; NestJS: ceremony without benefit |
| WebSocket | native `ws` on Fastify's HTTP server (`upgrade` handler) at `/ws` | Socket.IO uses its own protocol and does not accept plain WebSocket clients, which the official test likely uses |
| Database | PostgreSQL 16 | MongoDB lacks the row locks, advisory locks, `LISTEN/NOTIFY` and multi-row transactions this design uses |
| ORM / migrations | Drizzle ORM + drizzle-kit, SQL migrations committed and hand-reviewed | Prisma: engine binary, weaker raw-SQL/locking ergonomics |
| Cache, rate limit, pub/sub | Redis 7 via ioredis | NATS: extra system; Postgres-only pub/sub kept as recovery path |
| Validation | zod (shared package) | — |
| Auth | argon2id (`@node-rs/argon2`) + JWT HS256 (`jose`) | bcrypt acceptable but not memory-hard |
| Frontend | React 19 + Vite 6 + React Router 7 (SPA) + Tailwind 4 + Radix primitives; TanStack Query; Zustand | Next.js server features add nothing and push toward hosts that cannot hold sockets |
| PWA / push (bonus) | vite-plugin-pwa (injectManifest), `web-push` | — |
| LLM | One provider adapter; **Gemini (Flash-Lite-class model) as the single initial provider**; a deterministic non-AI fallback. A second provider is added only if P9 measurements show the first cannot meet availability/latency targets | Two providers from day one doubles integration and quota work without evidence it is needed |
| Tests | Vitest, Supertest, Playwright, custom `ws` harness | — |
| Packaging | Docker multi-stage + Docker Compose | Kubernetes: out of proportion |
| Edge | Caddy 2 (automatic HTTPS/WSS, LB for G1) | nginx + certbot: more moving parts |
| CI | GitHub Actions with Postgres/Redis service containers | — |

**LLM capacity — verified facts and open checks (2026-12-21).** A web check found no authoritative free-tier daily request figures: Groq and Google both state that exact limits are per account/project and shown in their consoles; third-party figures conflict (e.g. Groq free tier quoted variously as 1,000 or 14,400 requests/day, and one source reports the 8B model being withdrawn from the free tier), and Google lists Flash-Lite-family models as free of charge through 2026-12-31 with paid prices changing 2027-01-01. Conclusion used by this plan: **free tiers cannot be assumed to sustain 11,520+ commentary requests/day (~6–7 M tokens/day).** **P0-T11** reads the real model list, pricing, quotas and account capacity from the provider console before any AI code is written, and the plan budgets for a paid pay-as-you-go tier with a provider-side spend cap (§12.7). Sources: [Groq rate limits](https://console.groq.com/docs/rate-limits), [Gemini rate limits](https://ai.google.dev/gemini-api/docs/rate-limits), [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing).

**Hosting.** Always-on Linux VM (2 vCPU, 4 GB) in an India region running Compose + Caddy. Indicative cost US$5–15/month depending on provider (verify at purchase). Rejected: serverless functions (no persistent sockets or background simulator), free tiers that sleep.

**Contract compatibility.** Paths, methods, request bodies and mandatory response fields are implemented exactly (§8). `/ws` accepts any RFC 6455 client; no greeting frame is sent unless requested with `hello=1`, so the first frames a test client sees are `ball` frames (plus ordinary domain events).

---

## 4. System architecture

### 4.1 Components

| Component | Process | Sync / async | Responsibility |
|---|---|---|---|
| Web client (SPA, PWA in bonus) | Browser | — | Match centre UI; REST via TanStack Query; one WebSocket per open match; seq tracking, gap fill, reconnect with jittered backoff |
| REST API | `api` | Sync | Auth, matches, replay, predictions, leaderboard, chat, ask, simulate, health/ready |
| Auth guards | `api` | Sync | JWT verification; `requireUser`; `requireAdmin` re-reads role from DB |
| `commitDelivery` | `api` | Sync DB transaction | **The only writer of balls**, used by the ticker and by `simulate` |
| Simulator ticker | `api`, leader only | Timer | Leader election, fencing epoch, 2,500 ms drift-corrected ticks |
| Scoring engine | Pure library | Sync | `applyDelivery(state, outcome)`; no I/O, clock or randomness |
| WebSocket hub | `api` | Async push | Rooms, ordered/deduplicated ingest, replay, heartbeat, backpressure |
| Publication | `api` | Async | In-process ingest; Redis publish (G1); `NOTIFY` + 250 ms reconciler |
| Prediction service | `api` | Sync submit; settlement inside `commitDelivery` | Window lifecycle, locking, scoring |
| Leaderboard service | `api` | Read + debounced event | Ranking, cycle scoping |
| Chat service | `api` | Sync: validate → rate limit → moderate → persist; then broadcast | Never broadcasts before durable persistence of an allowed message |
| Moderation | `api` | Sync, 1.2 s LLM budget | Lexicon → LLM → conservative policy |
| Outbox workers | `api` (`RUN_WORKERS`) | Async | Commentary, innings summary (G2), push (B1); leased claims |
| AI adapter | `api` | Async | One provider, budgets, priority scheduling, circuit breaker |
| Ask service | `api` | Sync, 6 s deadline | Intent → allowlisted tools → template selection → precondition validation → rendering |
| PostgreSQL | container | — | Source of truth; `LISTEN/NOTIFY` |
| Redis | container | — | Pub/sub fan-out (G1). Not used for rate limiting (PostgreSQL is the single limiter authority). |
| Caddy | container | — | TLS, WSS, LB across instances (G1) |

Synchronous: REST handlers, the delivery transaction, moderation on the sender's request, Ask tool execution. Asynchronous: fan-out, Redis/NOTIFY publication, outbox jobs, leaderboard events, client reconnection.

### 4.2 Overall architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[React UI]
    WSC[WS client<br/>seq tracker, backoff]
    IDB[(IndexedDB<br/>public scorecard cache)]
  end
  EDGE[Caddy<br/>HTTPS / WSS]
  subgraph API["api process (1 instance in core, 2 with G1)"]
    REST[Fastify REST]
    HUB[WebSocket hub]
    TICK[Simulator ticker<br/>leader only]
    COMMIT[commitDelivery<br/>single transaction]
    PRED[Predictions + leaderboard]
    CHAT[Chat + moderation]
    ASK[Ask the match]
    WRK[Outbox workers]
    AIL[LLM adapter]
  end
  PG[(PostgreSQL)]
  RD[(Redis)]
  LLM[(LLM provider)]
  UI --> EDGE --> REST
  WSC <--> EDGE <--> HUB
  TICK --> COMMIT
  REST -->|admin simulate| COMMIT
  COMMIT -->|txn + NOTIFY| PG
  COMMIT -->|after commit ack| HUB
  COMMIT -->|after commit ack| RD
  RD -->|G1 subscribe| HUB
  PG -->|LISTEN ball / outbox| HUB
  PG -->|LISTEN outbox| WRK
  REST --> PRED --> PG
  REST --> CHAT --> PG
  CHAT --> AIL
  REST --> ASK --> PG
  ASK --> AIL
  WRK --> AIL --> LLM
  WRK --> PG
  HUB -->|replay, gap repair| PG
  UI <--> IDB
```

### 4.3 Authentication flow

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant A as API
  participant DB as PostgreSQL
  C->>A: POST /api/auth/signup {email, password, name}
  A->>A: validate, lower-case email, strip unknown fields (role ignored)
  A->>A: password policy (8-128, not the email) else 400 VALIDATION_ERROR
  A->>DB: INSERT users (role='fan') ON CONFLICT (email) DO NOTHING RETURNING
  alt inserted
    A-->>C: 200 {token, user}
  else email exists
    A-->>C: 409 EMAIL_TAKEN (no token)
  end
  C->>A: POST /api/auth/login {email, password}
  A->>DB: SELECT user by email
  A->>A: argon2 verify (dummy hash when user missing)
  A-->>C: 200 {token, user} or 401 INVALID_CREDENTIALS
  C->>A: POST /api/matches/demo/simulate (Bearer)
  A->>A: verify JWT signature, exp, iss, aud
  A->>DB: SELECT role, token_version WHERE id = sub
  alt admin and token_version matches
    A-->>C: 200 {balls, score}
  else
    A-->>C: 403 FORBIDDEN
  end
```

### 4.4 Ball generation and broadcast

```mermaid
sequenceDiagram
  autonumber
  participant T as Ticker (leader) or simulate
  participant DB as PostgreSQL
  participant H as Local hub
  participant R as Redis
  participant H2 as Other instance hub
  participant W as Outbox worker
  T->>DB: BEGIN
  T->>DB: SELECT match_streams FOR UPDATE (ticker also checks fencing epoch)
  T->>DB: SELECT live innings FOR UPDATE
  T->>T: outcome = generate(seed, innings, deliveryIndex) + applyDelivery (pure)
  T->>DB: INSERT balls (seq = last_seq + 1, immutable facts)
  T->>DB: UPSERT batting/bowling projections, over row lock or settle
  T->>DB: INSERT outbox (commentary, ...) and NOTIFY ball, outbox
  T->>DB: UPDATE match_streams.last_seq
  T->>DB: COMMIT
  DB-->>T: commit acknowledged (committedAt)
  T->>H: ingest(frame)
  T->>R: PUBLISH krik:events:demo
  H-->>H: send to every socket of room demo
  R-->>H2: frame (G1)
  DB-->>H2: NOTIFY ball seq (recovery path)
  DB-->>W: NOTIFY outbox
  W->>W: LLM commentary (async, deadline) or non-AI fallback
  W->>DB: INSERT ai_commentary ON CONFLICT DO NOTHING
  W->>R: PUBLISH commentary {ballSeq}
```

### 4.5 WebSocket connection and reconnection

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant H as Hub
  participant DB as PostgreSQL
  C->>H: GET /ws?matchId=demo&since=120 (Upgrade)
  H->>H: validate matchId, since
  H->>H: [synchronous] register conn REPLAYING with empty buffers
  H->>DB: SELECT balls WHERE seq > 120 ORDER BY seq LIMIT 500 (repeat until high-water mark)
  DB-->>H: rows
  H->>C: missed balls in ascending order (backpressure aware)
  Note over H: live balls arriving meanwhile go to conn.ballBuffer
  H->>H: drain buffer: drop seq ≤ lastSent, repair gaps from DB
  H->>H: [synchronous] buffer empty → state LIVE
  H-->>C: live balls
  C--xH: network loss
  C->>C: backoff min(15 s, 0.5 s·2^n) × random(0.5, 1)
  C->>H: GET /ws?matchId=demo&since=<lastSeq>
```

### 4.6 Prediction lifecycle

```mermaid
stateDiagram-v2
  [*] --> OPEN: commitDelivery makes the over the next eligible one (single open window)
  OPEN --> LOCKED: first delivery of the over committed (legal or illegal)
  OPEN --> VOID: innings or match ends before the over starts
  LOCKED --> SETTLED: 6th legal ball, or innings ends mid-over
  SETTLED --> [*]
  VOID --> [*]
```

### 4.7 Chat moderation flow

```mermaid
flowchart TD
  A[POST /chat] --> B{Bearer token valid?}
  B -- no --> E401[401]
  B -- yes --> C{Body valid?<br/>text 1-280 chars}
  C -- no --> E400[400]
  C -- yes --> I{Idempotency key seen?}
  I -- yes --> PREV[Return stored outcome]
  I -- no --> D{Rate limit<br/>PostgreSQL, single authority}
  D -- exceeded --> E429[429 + Retry-After]
  D -- PostgreSQL down --> E503A[503 SERVICE_UNAVAILABLE]
  D -- ok --> N[Normalise text]
  N --> L{Lexicon block hit?}
  L -- yes --> BLK[Persist blocked + result] --> E422[422 MESSAGE_BLOCKED]
  L -- no --> M{LLM answer within 1.2 s?}
  M -- block --> BLK
  M -- allow but confidence below 0.7 or grey hit --> BLK
  M -- allow, confident --> P[Persist published message]
  M -- unavailable --> F{Safe profile?<br/>safe vocabulary, no grey, no link}
  F -- yes --> PF[Persist published, source fallback]
  F -- no --> E503M[503 MODERATION_UNAVAILABLE<br/>nothing published]
  P --> OK[200] --> BC[Broadcast chat frame]
  PF --> OK
```

### 4.8 Ask the match flow

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant A as Ask service
  participant L as LLM
  participant T as Stat tools
  participant DB as PostgreSQL
  C->>A: POST /ask {question}
  A->>A: validate, rate limit, cache lookup (asOfSeq, question hash)
  A->>L: intent recognition: tool catalogue + question only (no data)
  L-->>A: {tool, args} or {unsupported}
  A->>A: zod-validate against allowlist (fallback: deterministic router)
  A->>DB: BEGIN READ ONLY, REPEATABLE READ
  A->>T: run tool(s) with parameterised SQL
  T-->>A: structured fact records + evidence seqs + asOfSeq
  A->>DB: COMMIT
  A->>A: compute eligible answer templates (preconditions on ranks, ties, units)
  A->>L: choose one eligible template id (skipped if only one)
  L-->>A: templateId
  A->>A: validate id, preconditions, slot types and bindings, then render values
  A-->>C: {answer, evidence, source, asOfSeq}
```

### 4.9 Multi-instance deployment (G1)

```mermaid
flowchart TB
  F[Fans] -->|HTTPS / WSS| CADDY[Caddy<br/>round robin, no stickiness]
  CADDY --> A1[api-1]
  CADDY --> A2[api-2]
  A1 -->|advisory lock: one ticker leader| PG[(PostgreSQL)]
  A2 --> PG
  A1 <-->|PUBLISH / SUBSCRIBE| RD[(Redis)]
  A2 <--> RD
  PG -.->|NOTIFY ball + 250 ms reconcile| A1
  PG -.->|NOTIFY ball + 250 ms reconcile| A2
```

---

## 5. Project folder structure

```
krikbuzz-live/
├─ apps/
│  ├─ api/
│  │  ├─ src/
│  │  │  ├─ main.ts                 # boot order: config → db → redis → subscribe → hub init → http/ws → roles
│  │  │  ├─ app.ts                  # Fastify factory (tests)
│  │  │  ├─ config/env.ts           # zod env; refuses unsafe production/test combinations
│  │  │  ├─ db/{schema/*.ts, client.ts, tx.ts, seed/}   # pg pool (int8 → number parser), withTransaction + retry
│  │  │  ├─ lib/                    # logger (redaction), errors, redis, metrics, rng, clock, rate-limit
│  │  │  ├─ modules/
│  │  │  │  ├─ health/              # /api/health, /api/ready, /api/time, /api/metrics
│  │  │  │  ├─ auth/                # routes, password, jwt, guards
│  │  │  │  ├─ matches/             # list, snapshot, scorecard, balls replay (streamed)
│  │  │  │  ├─ simulator/           # leader, ticker, outcome-generator, cycle, commit-delivery
│  │  │  │  ├─ scorecard/           # projection upserts + rebuild-from-balls
│  │  │  │  ├─ realtime/            # ws-server, hub, room, connection, replay, publication, reconciler, events
│  │  │  │  ├─ predictions/         # routes, service, settle
│  │  │  │  ├─ leaderboard/
│  │  │  │  ├─ chat/                # routes, service, moderation (limits via lib/rate-limit on PostgreSQL)
│  │  │  │  ├─ moderation/          # normalise, lexicon/{en,hi,hinglish}.txt, llm-classifier, policy
│  │  │  │  ├─ ai/                  # provider interface, providers/{gemini,null}, scheduler, budget, breaker
│  │  │  │  ├─ commentary/          # worker, facts, prompt, validate, fallback
│  │  │  │  ├─ ask/                 # routes, intents, tools/*, render, validate, prompt
│  │  │  │  ├─ summary/             # G2: candidates, worker, validate
│  │  │  │  ├─ push/                # B1
│  │  │  │  └─ admin/               # simulate, diagnostics, audit
│  │  │  └─ jobs/                   # outbox enqueue/claim/complete, runner (LISTEN + poll)
│  │  ├─ drizzle/                   # reviewed SQL migrations
│  │  ├─ test/{unit,integration,contract,ai-eval,helpers}/
│  │  └─ Dockerfile
│  └─ web/
│     ├─ src/
│     │  ├─ pages/                  # Landing, Auth, Matches, MatchCentre, Scorecard, Leaderboard, Profile, Admin
│     │  ├─ features/{live,scoreboard,commentary,predictions,leaderboard,chat,ask,summary,offline,push}/
│     │  ├─ components/ui/          # Button, Tabs, Sheet, Toast, Skeleton, Badge, LiveDot
│     │  ├─ lib/                    # api client, auth store, format, announcer
│     │  ├─ styles/tokens.css
│     │  └─ sw.ts                   # bonus B1/B2
│     └─ vite.config.ts
├─ packages/shared/src/
│  ├─ cricket/                      # engine (pure), types, format (overs, CRR, RRR)
│  ├─ predictions/buckets.ts
│  ├─ schemas/                      # zod request bodies (exact official field names), BallDTO
│  └─ events.ts                     # WS frame union
├─ tools/loadtest/                  # ws-fanout.ts, reconnect-chaos.ts
├─ tools/scripts/                   # create-admin, gen-vapid, rebuild-scorecard, verify-phase
├─ e2e/                             # Playwright
├─ infra/                           # docker-compose.yml, docker-compose.g1.yml, docker-compose.test.yml, Caddyfile
├─ docs/                            # PROBLEM_STATEMENT (immutable), ARCHITECTURE, API_CONTRACT, DATABASE_SCHEMA, TESTING, DEPLOYMENT, AI_GUARDRAILS, DEMO_GUIDE
├─ .github/workflows/{ci.yml, deploy.yml}
├─ .env.example, .gitignore, .dockerignore, .gitleaks.toml
├─ README.md
└─ IMPLEMENTATION_PLAN.md
```

Rules: `commitDelivery` is the only ball writer; `hub` is the only socket writer; `outbox` is the only way side effects leave a transaction; `engine.ts` is pure. Layering is `routes → service → db`; no DI container.

---

## 6. Database design

### 6.1 ER diagram

```mermaid
erDiagram
  users ||--o{ predictions : makes
  users ||--o{ chat_messages : writes
  users ||--o{ leaderboard_entries : has
  teams ||--o{ players : has
  match_streams ||--o{ matches : cycles
  match_streams ||--o{ balls : seq_space
  matches ||--|{ innings : has
  matches ||--o{ overs : windows
  innings ||--o{ balls : contains
  innings ||--o{ batting_stats : projects
  innings ||--o{ bowling_stats : projects
  innings ||--o| innings_summaries : summarised
  overs ||--o{ predictions : targets
  predictions ||--o| prediction_results : settled
  matches ||--o{ leaderboard_entries : scopes
  balls ||--o| ai_commentary : described
  matches ||--o{ chat_messages : hosts
  chat_messages ||--o| moderation_results : judged
```

### 6.2 Conventions and corrections

- **No citext.** Emails are stored lower-cased in `text` with `CHECK (email = lower(email))` and a unique index; no extension needed.
- **BIGINT handling.** `seq` columns are `bigint`. node-postgres returns int8 as strings by default; the pool registers a parser converting int8 to `Number` and throws if a value exceeds `Number.MAX_SAFE_INTEGER` (unreachable: 2^53 balls at 2.5 s ≈ 714 million years). JSON `seq` is always a number.
- **No cross-table CHECKs.** CHECK constraints reference only their own row (e.g. `legal_balls BETWEEN 0 AND 120`, `over_index BETWEEN 0 AND 19` — T20 is fixed for `demo`). Cross-row rules are enforced in `commitDelivery` and by composite foreign keys.
- **Composite foreign keys for cycle/innings consistency.** `innings` has `UNIQUE (id, match_id)`; `balls (innings_id, match_id)` and `overs (innings_id, match_id)` reference it, so a ball or over cannot point at an innings of another cycle. `overs` has `UNIQUE (id, match_id)`; `predictions (over_id, match_id)` references it.
- **Circular FK.** `match_streams.current_match_id → matches` and `matches.stream_id → match_streams` are created in two steps: tables first, then `ALTER TABLE match_streams ADD CONSTRAINT … DEFERRABLE INITIALLY DEFERRED` in the same migration.
- **Timestamps.** `now()` is the transaction start time, not commit time. Ball rows store `generated_at` (app clock when the outcome was produced, passed in) and `recorded_at` (`clock_timestamp()` at insert). The commit time is captured by the application after `COMMIT` returns and carried in the broadcast frame as `committedAt`; it is also recorded in the `ball_publications` table asynchronously for audits (§6.3).
- **Immutability.** A trigger rejects `UPDATE`/`DELETE` on `balls`; commentary stores the exact facts it was generated from.
- IDs: `uuid` (v7 generated by the app) for entities, `bigserial` for high-volume rows.

### 6.3 Tables

**`users`** — `id uuid PK`, `email text NOT NULL UNIQUE CHECK (email = lower(email))`, `name text NOT NULL CHECK (char_length BETWEEN 1 AND 40)`, `password_hash text NOT NULL`, `role text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan','admin'))`, `token_version int NOT NULL DEFAULT 0`, `created_at`, `last_login_at`. Example `{email:'riya@example.com', name:'Riya', role:'fan'}`.

**`teams`** — `id`, `name UNIQUE`, `short_code char(3) UNIQUE`, `color`. **`players`** — `id`, `team_id FK`, `name`, `short_name`, `batting_order smallint UNIQUE(team_id, batting_order)`, `role CHECK IN ('bat','bowl','ar','wk')`, `bat_skill 1–100`, `bowl_skill 0–100`, `bowl_type NULL CHECK IN ('pace','spin')`. Seed: 4 fictional teams × 11 players.

**`match_streams`** — `id uuid PK`, `public_id text UNIQUE` (`demo`), `current_match_id uuid NULL` (deferred FK), `last_seq bigint NOT NULL DEFAULT 0`, `simulator_epoch bigint NOT NULL DEFAULT 0`, `next_cycle_no int NOT NULL DEFAULT 1`, `stream_instance_id uuid NOT NULL` (random at creation; lets clients detect a database reset).

**`matches`** (one per cycle) — `id`, `stream_id FK`, `cycle_no int`, `UNIQUE(stream_id, cycle_no)`, `team_a_id`, `team_b_id` (`CHECK a <> b`), `batting_first_id`, `toss_winner_id`, `seed bigint`, `status CHECK IN ('live','completed')`, `winner_team_id NULL`, `result_text NULL`, `win_margin_runs NULL`, `win_margin_wickets NULL`, `first_seq`, `last_seq`, `started_at`, `completed_at`. Partial unique index `UNIQUE(stream_id) WHERE status = 'live'`.

**`innings`** — `id`, `match_id FK`, `innings_no smallint CHECK IN (1,2)`, `UNIQUE(match_id, innings_no)`, `UNIQUE(id, match_id)`, `batting_team_id`, `bowling_team_id`, `status CHECK IN ('live','completed')`, `end_reason NULL CHECK IN ('all_out','overs','target')`, `target int NULL` (innings 2), and **live-state columns** needed to bowl the next ball after a restart: `runs`, `wickets CHECK 0–10`, `legal_balls CHECK 0–120`, `delivery_index` (all deliveries, RNG input), `striker_id`, `non_striker_id`, `current_bowler_id`, `previous_over_bowler_id`, `next_batting_order`, `free_hit_pending boolean`, `partnership_runs`, `partnership_balls`, extras counters.

**`balls`** (append-only, authoritative) — `id bigserial PK`, `stream_id`, `seq bigint CHECK > 0`, **`UNIQUE(stream_id, seq)`**, `match_id`, `innings_id` (composite FK with `match_id`), `innings_no`, `over_index smallint CHECK 0–19`, `ball_in_over smallint` (legal-ball number 1–6; an illegal delivery carries the number of the next legal ball), `delivery_in_over smallint`, `batter_id`, `non_striker_id`, `bowler_id`, `runs_bat smallint CHECK 0–6`, `extra_type CHECK IN ('none','wide','no_ball','bye','leg_bye')`, `extra_runs smallint`, `total_runs smallint CHECK = runs_bat + extra_runs`, `is_legal boolean`, `is_free_hit boolean`, `is_wicket boolean`, `wicket_kind NULL CHECK IN ('bowled','caught','lbw','run_out','stumped')`, `dismissed_id NULL`, `fielder_id NULL`, `bowler_credited boolean`, **immutable fact snapshot after this ball:** `team_runs_after`, `team_wickets_after`, `team_legal_balls_after`, `batter_runs_after`, `batter_balls_after`, `bowler_runs_after`, `bowler_wickets_after`, `bowler_legal_balls_after`, `target NULL`; `outcome_code` (`0`,`1`,`4`,`6`,`W`,`Wd`,`Nb+4`,`B2`,`Lb1`), `generated_at`, `recorded_at`. Indexes: unique `(stream_id, seq)`; `(innings_id, over_index)`; `(match_id, seq)`. Example: `{seq:4182, innings_no:2, over_index:13, ball_in_over:4, runs_bat:6, total_runs:6, team_runs_after:118, team_wickets_after:3, team_legal_balls_after:82, target:171}`.

**`batting_stats`, `bowling_stats`** — derived projections keyed `(innings_id, player_id)`, updated in the delivery transaction for fast reads. `tools/scripts/rebuild-scorecard.ts` recomputes them from `balls` alone; an integration test asserts projection = rebuild.

**`overs`** (prediction windows) — `id`, `match_id FK`, `innings_no CHECK IN (1,2)`, `over_index CHECK 0–19`, **`UNIQUE(match_id, innings_no, over_index)`**, `UNIQUE(id, match_id)`, `innings_id NULL` (composite FK, filled when that innings starts), `status CHECK IN ('open','locked','settled','void')`, `runs smallint`, `legal_balls smallint`, `locked_at_seq NULL`, `settled_at_seq NULL`, `actual_bucket NULL`. Partial unique index `UNIQUE(match_id) WHERE status = 'open'` (one eligible window).

**`predictions`** — `id`, `user_id FK`, `match_id`, `over_id` (composite FK with `match_id`), `innings_no`, `over_index`, `bucket CHECK IN ('0-5','6-10','11+')`, `created_at`, **`UNIQUE(user_id, over_id)`**.

**`prediction_results`** — `prediction_id PK FK` (exactly once), `actual_runs`, `actual_bucket`, `points CHECK IN (0,3,10)`, `outcome CHECK IN ('exact','adjacent','miss','void')`, `settled_at`.

**`leaderboard_entries`** — `PK(match_id, user_id)`, `points`, `exact_count`, `adjacent_count`, `settled_count`, `last_scored_seq`, `updated_at`; index `(match_id, points DESC, exact_count DESC, last_scored_seq ASC)`.

**`chat_messages`** — `id bigserial`, `match_id`, `stream_id`, `user_id`, `text CHECK char_length 1–280`, `status CHECK IN ('published','blocked')`, `chat_seq bigint NULL` (gap-free per stream for published messages, `UNIQUE(stream_id, chat_seq)`), `idempotency_key uuid NULL`, `UNIQUE(user_id, idempotency_key)`, `created_at`. Index `(stream_id, id DESC) WHERE status='published'`.

**`moderation_results`** — `message_id PK FK`, `decision CHECK IN ('allow','block')`, `categories text[]`, `source CHECK IN ('lexicon','llm','fallback')`, `model NULL`, `confidence NULL`, `latency_ms`, `created_at`.

**`chat_streams`** — `stream_id PK`, `last_chat_seq bigint` (row-locked in the publish transaction to allocate `chat_seq`).

**`rate_limit_events`** — the single rate-limit authority (chat, auth, Ask, predictions): `key text`, `at timestamptz DEFAULT clock_timestamp()`, index `(key, at)`; rows older than 1 minute purged every minute.

**`ai_commentary`** — `ball_id PK FK`, `stream_id`, `seq`, `text CHECK ≤ 200`, `template_id text`, `source CHECK IN ('ai','fallback')`, `facts jsonb` (exact input), `model NULL`, `attempts`, `latency_ms`, `created_at`.

**`innings_summaries`** (G2) — `innings_id PK`, `highlights jsonb` (exactly 3 `{text, factIds, evidenceSeqs}`), `source`, `model`, `created_at`.

**`outbox_events`** — `id bigserial`, `type`, `dedupe_key text UNIQUE`, `payload jsonb`, `status CHECK IN ('pending','leased','done','dead')`, `attempts`, `available_at`, `leased_by text NULL`, `lease_token uuid NULL`, `lease_until NULL`, `last_error`, `created_at`.

**`ball_publications`** — `seq PK`, `committed_at`, `published_local_at`, `published_redis_at NULL` (audit and latency analysis; written asynchronously, never on the critical path).

**`push_subscriptions`** (B1) — `id`, `user_id NULL`, `endpoint text UNIQUE`, `p256dh`, `auth`, `created_at`, `failure_count`.

**`admin_audit_log`** — every `simulate` call.

### 6.4 Transaction boundaries and lock order

**Global lock order: `match_streams` → `matches` → `innings` → `overs` → `predictions` / `prediction_results` → `leaderboard_entries`.** Every transaction acquires locks in this order, preventing deadlocks.

| Operation | Contents |
|---|---|
| `commitDelivery` | stream row `FOR UPDATE` (ticker: assert epoch) → match + live innings `FOR UPDATE` → insert ball → projections → over window lock/settle (+ results + leaderboard) → open the next eligible window → innings end / next innings / cycle rollover (new match, innings 1, window (1,0)) and voiding → outbox rows → `NOTIFY` → `last_seq` |
| Submit prediction | stream row `FOR SHARE` → validate optional `cycle` → the single open window `FOR SHARE` → compare `(innings, over)` → insert prediction (§10.3) |
| Chat post | rate-limit txn (advisory xact lock on the key) → moderation (no txn) → insert message + moderation result + `chat_seq` allocation (one txn) → broadcast after commit |
| Commentary write | `INSERT … ON CONFLICT (ball_id) DO NOTHING` + conditional outbox completion (lease token) |

### 6.5 Consistency across restarts and instances

- Live state needed for the next ball is persisted on `innings` with every ball; the RNG is stateless (`prng(hash(seed, innings_no, delivery_index))`), so a restarted leader produces exactly the outcome the old one would have.
- `seq` comes from `last_seq + 1` under the stream-row lock; the unique index is the backstop.
- Hubs are caches rebuilt from the database at boot (§9.4).
- Outbox rows commit with the ball, so AI and push jobs survive crashes.
- The scorecard can always be rebuilt from `balls` (X-09).

---

## 7. Simulator and cricket scoring engine

### 7.1 Match cycles

- The `demo` stream row is seeded once and never deleted. Each cycle is a `matches` row with `cycle_no = next_cycle_no`, a fresh `seed`, two teams chosen round-robin from the seed set, and a toss decided by the RNG.
- Innings 1 → innings 2 → match completed. **The final ball's transaction** marks the match completed, voids remaining open windows, and creates the next cycle's `matches` row, its innings 1 and the open window (1, 0). The next tick (2.5 s later) bowls its first ball, so fans can predict over 0 of the new cycle in between. No idle gap (I-14). History is retained.
- Cycle length at 2.5 s/ball: ~255 deliveries ≈ 10.6 minutes (shorter after an all-out or early chase).

### 7.2 Sequence numbers

`seq = match_streams.last_seq + 1` inside the delivery transaction while holding `FOR UPDATE` on the stream row. A rolled-back transaction consumes nothing, so the stream has no gaps (a Postgres `SEQUENCE` could skip). `matches.first_seq / last_seq` record each cycle's range.

### 7.3 One authoritative pipeline, one automatic writer

**`commitDelivery(streamId, { source: 'ticker' | 'admin', epoch?, forcedOutcome? })`** is the only code that inserts balls.

1. **Leader election.** Every instance with `RUN_SIMULATOR=true` keeps a dedicated connection and calls `pg_try_advisory_lock(<stream lock key>)` every 1 s until it succeeds. Postgres releases the lock when the holder's session ends.
2. **Fencing.** On acquiring the lock: `UPDATE match_streams SET simulator_epoch = simulator_epoch + 1 RETURNING simulator_epoch`. Each ticker transaction asserts `simulator_epoch = myEpoch` while holding `FOR UPDATE` on the stream row; a mismatch rolls back and the process stops ticking (a paused or partitioned old leader cannot write).
3. **Serialisation.** All writers (ticker and admin) lock the stream row first; `UNIQUE(stream_id, seq)` makes duplicate seqs impossible.
4. **Lock liveness.** The leader's lock connection runs `SELECT 1` every 2 s; on failure it stops ticking immediately (it can no longer prove leadership). Postgres-side `tcp_keepalives_idle=5, interval=2, count=3` bounds how long a dead session's lock survives a network partition (~11 s).
5. **Admin `simulate` on any instance.** The request runs `commitDelivery({source:'admin'})` on whichever instance received it. It does not need leadership: the stream-row lock serialises it with the ticker, and the ball is published by that instance through the same paths. Admin deliveries do not assert the epoch (they are not periodic) but are audited.
6. **Ticker.** Drift-corrected `setTimeout` chain targeting 2,500 ms between transaction starts. If a tick overruns, the next starts immediately. Transient errors retry 3× (100/200/400 ms). Metric `simulator_tick_gap_ms` (time between consecutive committed balls); readiness turns degraded if the last ball is older than 3 s.

**Healthy operation vs failure recovery.**

| Situation | Behaviour | Guarantee |
|---|---|---|
| Healthy | one ball per 2,500 ms ± transaction time (p99 target < 50 ms) | ≥ 1 ball every 3 s (I-14) |
| Leader process crash | session ends → lock released → standby acquires within ≤ 1 s poll + takeover ≈ 1–2 s gap | seq continues at `last_seq + 1`; gap logged |
| Network partition of leader | leader stops on failed health query (≤ 2 s); lock freed by keepalive (≤ ~11 s) | no double writer (fencing) |
| Database outage | no balls can be persisted, so none are broadcast; resumes automatically | persist-before-broadcast preserved |
| Single instance restart (core deployment) | balls pause for the restart duration (~5–10 s) | documented; G1 removes this gap |

### 7.4 Outcome generation

`generateOutcome(ctx, rng)`: base distribution (middle overs, average match-up) adjusted by phase (powerplay 0–5, middle 6–14, death 15–19), batter/bowler skill, wickets in hand, required rate and free hit; renormalised.

| Outcome | Base % |
|---|---:|
| Dot | 36 |
| 1 | 32 |
| 2 | 8 |
| 3 | 1 |
| 4 | 11 |
| 6 | 4.5 |
| Wicket | 4.5 (caught 55, bowled 18, lbw 12, run out 10, stumped 5 — spin only) |
| Wide | 2.5 (1 run 90%, 2 runs 5%, 5 runs 5%) |
| No-ball | 0.6 (+ bat runs 0/1/2/4/6) |
| Bye | 0.4 (1–4) |
| Leg-bye | 1.0 (1–2) |

Only facts listed in `DeliveryOutcome` exist (runs, extras, wicket kind, dismissed player, fielder). Shot type, length, line and field position are **not** simulated, so no component may mention them (§12.3). Calibration test over 1,000 simulated matches: mean first-innings total 150–185, mean wickets 6–8.

### 7.5 Scoring rules (`applyDelivery`)

| Event | Team runs | Batter runs | Batter balls | Bowler conceded | Bowler legal balls | Legal | Strike |
|---|---|---|---|---|---|---|---|
| Dot | 0 | 0 | +1 | 0 | +1 | yes | stays |
| 1 / 2 / 3 | n | n | +1 | n | +1 | yes | swap if n odd |
| Four / six | 4 / 6 | 4 / 6 | +1 | 4 / 6 | +1 | yes | stays |
| Wide (+k run) | 1+k | 0 | 0 | 1+k (all wides) | 0 | no | swap if k odd |
| No-ball (+b bat runs) | 1+b | b | +1 | 1+b | 0 | no | swap if b odd |
| Bye / leg-bye k | k | 0 | +1 | 0 | +1 | yes | swap if k odd |
| Bowled / caught / lbw | 0 | 0 | +1 | 0, wicket +1 | +1 | yes | new batter replaces the dismissed striker (on strike) |
| Stumped | 0 | 0 | +1 | 0, wicket +1 | +1 | yes | new batter on strike |
| Stumped off a wide (not a free hit) | 1 | 0 | 0 | 1, wicket +1 | 0 | no | new batter on strike |
| Run out (0 runs completed) | 0 | 0 | +1 | 0, **no** wicket credit | +1 | yes | dismissed (striker or non-striker) replaced at that end |

Rules:
- **Free hit.** The delivery after a no-ball is a free hit. **If the free-hit delivery is itself a wide or no-ball, the free hit carries to the next delivery** (`free_hit_pending` stays true until a legal delivery is bowled). On a free hit the only dismissal the generator produces is run out; the engine rejects any other wicket on a free hit.
- **Over completion** after the 6th legal ball: swap strike; record `previous_over_bowler_id`; pick the next bowler by weighted RNG among bowlers who did not bowl the previous over and have < 4 overs.
- **Maiden:** zero runs charged to the bowler in the over (wides and no-balls count; byes/leg-byes do not).
- **Innings ends** at 10 wickets, 120 legal balls, or (innings 2) `runs ≥ target`, immediately, even mid-over.
- **Result.** Chase reached → batting-second team wins by `10 − wickets` wickets. Innings 2 ends with `runs = target − 1` → "Match tied". Innings 2 ends with `runs < target − 1` → **the team that batted first wins by `target − 1 − runs` runs**.
- **Overs display** `floor(legal/6).(legal%6)`; **CRR** `runs ÷ (legal/6)`, 2 dp, `0.00` at 0 balls; **RRR** `(target − runs) ÷ (remaining legal/6)`, 2 dp, `null` in innings 1 or when no balls remain; **SR** `100 × runs ÷ balls`; **economy** `conceded ÷ (legal/6)`.
- Rounding is half-up to 2 dp on the final value, computed from integers (no accumulated floating error).

**Reference example (used consistently in tests, API examples and wireframes):** innings 2, target 171, score 118/3 after 13.4 overs → legal balls **82**, CRR **8.63** (118 ÷ 13.667), remaining legal balls **38**, runs required **53**, RRR **8.37** (53 ÷ 6.333).

### 7.6 Engine test cases

| # | Given | Delivery | Expected |
|---|---|---|---|
| E-01 | 0.0, A on strike | dot | legal 1; A balls 1; A on strike |
| E-02 | 0.0 | 1 run | team 1; B on strike |
| E-03 | 0.0 | 3 runs | B on strike |
| E-04 | 0.5, A on strike | 1 run (6th legal ball) | single puts B on strike, over end swaps → A faces the next over |
| E-05 | 0.5, A on strike | dot (6th legal) | B faces the next over |
| E-06 | 0.2 | wide | legal stays 2; team +1; bowler +1; `ball_in_over` of this delivery = 3 |
| E-07 | 0.2 | wide + 1 run | team +2; swap |
| E-08 | 0.2 | no-ball + 4 | team +5; batter +4 and +1 ball; legal stays 2; free hit pending |
| E-09 | free hit pending | wide | free hit still pending on the next delivery |
| E-10 | free hit pending | no-ball | free hit still pending |
| E-11 | free hit pending | legal dot | free hit cleared |
| E-12 | free hit | forced "bowled" | engine rejects |
| E-13 | 0.2 | leg-bye 1 | team +1; bowler conceded 0; batter balls +1; swap |
| E-14 | 0.2 | caught | wickets +1; bowler wickets +1; new batter on strike |
| E-15 | 0.2 | run out non-striker | wickets +1; bowler wickets unchanged; new batter at non-striker's end |
| E-16 | 9 down | wicket | innings ends `all_out` |
| E-17 | 19.5 | legal ball | innings ends `overs` |
| E-18 | innings 2 needs 3 at 17.2 | six | innings ends `target`; batting-second team wins by `10 − wickets` wickets |
| E-19 | innings 2, target 171, ends 169/8 | — | team batting first wins by 1 run |
| E-20 | innings 2, target 171, ends 170/9 | — | Match tied |
| E-21 | six consecutive wides | — | over not complete; over runs 6 |
| E-22 | bowler with 4 overs / bowled previous over | over end | not selected |
| E-23 | innings 2, target 171, 118/3, legal 82 | — | overs "13.4", CRR 8.63, remaining 38, required 53, RRR 8.37 |
| E-24 | property test: 10,000 random matches | — | team runs = Σ total_runs; batter runs = Σ runs_bat; bowler conceded + byes + leg-byes = team runs; wickets ≤ 10; legal ≤ 120; projections = rebuild from balls |

### 7.7 Cycle isolation

Predictions reference `over_id`, and overs belong to one match (composite FK). Leaderboards key on `match_id`; projections key on `innings_id`; Ask and summaries default to `current_match_id`. A late job for an old innings can only write rows of that innings.

---

## 8. API contract

### 8.1 Conventions

- JSON in and out; `Authorization: Bearer <jwt>`.
- `:id` resolves against `match_streams.public_id` (`demo`); historical reads also accept `?cycle=<n>`. Unknown id → 404 `MATCH_NOT_FOUND`.
- Error envelope for every non-2xx: `{ "error": { "code": "UPPER_SNAKE", "message": "...", "details"?: {...} } }`.
- Request schemas are **strict** for the official fields: wrong types or out-of-range values → 400 with the failing path; unknown extra fields are stripped (never applied). Body limit 16 KB → 413.
- Success status: 200 (I-07).

### 8.2 `GET /api/health`
200 `{ "status": "ok" }` exactly (liveness only). Additive: `GET /api/ready` (DB, Redis, last ball age, leader present) → 200/503; `GET /api/time` → `{ "serverTime": <ms> }` for load-test clock offset.

### 8.3 `POST /api/auth/signup`
- Body (official): `{ "email": string, "password": string, "name": string }`, all three required. Email: valid, ≤ 254 characters, stored lower-case. Password: 8–128 characters, rejected if it equals the email (I-11). Name: 1–40 characters, trimmed.
- 200 `{ "token": "<jwt>", "user": { "id", "email", "name", "role": "fan", "createdAt" } }`.
- Existing email → **409 `EMAIL_TAKEN`** (conventional behaviour; no token is issued and the existing account is untouched).
- Errors: 400 (field errors), 409, 429 (per IP; `AUTH_RATE_LIMIT_PER_MIN`, 60 in production).
- Contract tests: exact body → 200 and the token verifies with `sub = user.id`; missing `name` → 400; 7-character password → 400; `role:"admin"` in the body is ignored (user is `fan`); repeated signup → 409.

```http
POST /api/auth/signup
{"email":"riya@example.com","password":"cover-drive-42","name":"Riya"}
→ 200 {"token":"eyJ...","user":{"id":"0193…","email":"riya@example.com","name":"Riya","role":"fan","createdAt":"2026-12-21T10:00:00Z"}}
```

### 8.4 `POST /api/auth/login`
- Body (official): `{ "email": string, "password": string }`.
- 200 `{ "token", "user" }`; 401 `INVALID_CREDENTIALS` (identical for unknown email and wrong password); 400; 429.
- Contract tests: shape; wrong password 401; unknown email 401 with identical body; token accepted as Bearer on `GET /api/me`.

### 8.5 `GET /api/matches`
Public. 200 **[INTERPRETATION I-05]**:
```json
{ "matches": [ { "id": "demo", "status": "live", "cycle": 42, "format": "T20",
  "teams": { "batting": {"id":"…","name":"Monsoon Kings","short":"MNK"}, "bowling": {"id":"…","name":"Coastal Chargers","short":"CCH"} },
  "innings": 2,
  "score": { "runs": 118, "wickets": 3, "overs": "13.4", "legalBalls": 82, "crr": 8.63, "target": 171, "required": 53, "ballsRemaining": 38, "rrr": 8.37 },
  "lastSeq": 4182 } ] }
```
Contract test: 200; an entry with `id === "demo"` and `status === "live"`.

### 8.6 `GET /api/matches/:id/balls?since=<seq>`
- Public. `since` integer ≥ 0, default 0; non-integer or negative → 400. `since` greater than the last seq → `{ "balls": [] }`.
- **Default (no `limit`): every ball with `seq > since`, ascending, no cap.** The handler streams rows from a server-side cursor in 1,000-row pages and writes the JSON array incrementally (flat memory; Caddy compresses). Optional additive `limit` (1–5,000) returns at most `limit` balls plus `"hasMore"` and `"nextSince"`; it never changes the default.
- `BallDTO` (identical in REST and WebSocket; immutable fields marked †):
```json
{ "seq": 4182, "matchId": "demo", "cycle": 42, "innings": 2,
  "over": 13, "overNumber": 14, "ball": 4, "deliveryInOver": 4, "label": "13.4",
  "batter": {"id":"…","name":"A Mehta"}, "nonStriker": {"id":"…","name":"R Iyer"}, "bowler": {"id":"…","name":"K Rao"},
  "runs": { "bat": 6, "extras": 0, "total": 6 }, "extra": null, "legal": true, "freeHit": false,
  "wicket": null, "boundary": "six", "outcome": "6",
  "score": { "runs": 118, "wickets": 3, "overs": "13.4", "legalBalls": 82, "crr": 8.63,
             "target": 171, "required": 53, "ballsRemaining": 38, "rrr": 8.37 },
  "batterAfter": { "runs": 64, "balls": 41 }, "bowlerAfter": { "overs": "2.4", "runs": 31, "wickets": 1 },
  "description": "K Rao to A Mehta, six. MNK 118/3.",
  "recordedAt": "2026-12-21T10:13:22.481Z",
  "commentary": { "text": "…", "source": "ai" } }
```
All fields except `commentary` are immutable (†). `commentary` is `null` until generated. `extra` ∈ `null | {type, runs}`; `wicket` ∈ `null | {kind, playerOut, fielder?, bowlerCredited}`; `seq` is a JSON integer.
- Contract tests: exact `{balls}` envelope; ascending; all `seq > since`; **count = `lastSeq − since`** (verified against `/api/matches` `lastSeq` captured before and after); `since=latest` → `[]`; `since=-1` and `since=abc` → 400; immutable fields equal to the WebSocket frame for the same seq.

### 8.7 `POST /api/matches/:id/predictions`
- Auth: fan or admin token (401).
- Body (official, **all three required**): `{ "innings": 1|2, "over": integer 0–19, "bucket": "0-5"|"6-10"|"11+" }`; `over` is 0-based (I-01). En-dash bucket variants (`6–10`) are normalised; anything else → 400.
- Optional additive field: `"cycle": integer` — the match cycle the client believes is current (every ball and snapshot carries `cycle`). It never replaces the official fields; requests without it are validated against the current cycle (I-18).
- **Eligibility — only the next eligible over can be predicted (I-17).** Exactly one window per stream is open at any time: the over of the current cycle that will be bowled next.
  - Live innings between overs (no delivery yet in its current over) → that over.
  - An over in progress → the following over; while innings 1 over 19 is in progress → innings 2 over 0; while innings 2 over 19 is in progress → none.
  - After the final ball of a cycle → innings 1 over 0 of the next cycle (created in the final ball's transaction, §7.1).
  - In every case the eligible over equals `latestBall.over + 1` of the same innings, except across an innings or cycle boundary, where the snapshot/`prediction_window` frame states it explicitly.
- Validation happens **inside the prediction transaction** (§10.3); nothing is silently corrected:
  - missing field, wrong type, `innings ∉ {1,2}`, `over ∉ 0–19`, invalid bucket → **400 `VALIDATION_ERROR`**;
  - `cycle` present and different from the current cycle → **409 `STALE_CYCLE`** (details include the current cycle and eligible window);
  - `(innings, over)` already started or finished → **409 `OVER_LOCKED`**;
  - any other over (further ahead, or no window open) → **409 `OVER_NOT_ELIGIBLE`** (details include the eligible window);
  - second prediction for the same window → **409 `ALREADY_PREDICTED`** (existing prediction in details).
- 200 `{ "prediction": { "id", "matchId": "demo", "cycle", "innings", "over", "bucket", "status": "pending", "createdAt" } }`.
- Additive: `GET /api/matches/:id/predictions/me` → `{ "predictions": [...], "eligible": { "cycle", "innings", "over", "windowId" } | null }`; the snapshot and `prediction_window` frames carry the same `eligible` object.
- Contract tests: exact official body for the eligible over → 200; each field missing → 400; `over: 20`, `over: -1`, `innings: 3` → 400; started over → 409 `OVER_LOCKED`; eligible over + 1 → 409 `OVER_NOT_ELIGIBLE`; wrong `cycle` → 409 `STALE_CYCLE`; duplicate → 409; no token → 401.

### 8.8 `GET /api/matches/:id/leaderboard`
Public **[INTERPRETATION I-06]**; optional token adds `me`. Query `cycle` (default current), `limit` ≤ 100 (default 50).
200 `{ "leaderboard": [ { "rank": 1, "userId", "name", "points": 43, "exact": 4, "adjacent": 1, "settled": 7 } ], "cycle": 42, "me"?: { "rank", "points" } }`.
Ranking: points DESC, exact DESC, `last_scored_seq` ASC (reached the total earlier), name ASC; equal on the first three → same rank.

### 8.9 `POST /api/matches/:id/chat`
- Auth: fan or admin token.
- Body (official): `{ "text": string }`, 1–280 characters after trimming. Optional header `Idempotency-Key: <uuid>`.
- 200 `{ "message": { "id", "chatSeq", "matchId": "demo", "user": { "id", "name" }, "text", "createdAt" } }`.
- Errors: 400; 401; 404; **422 `MESSAGE_BLOCKED`** for abuse confirmed by the lexicon or the LLM, and for LLM results below the confidence threshold (conservative policy) — `{error:{code, message, details:{category}}}`; **429 `RATE_LIMITED`** with `Retry-After` (seconds); **503 `MODERATION_UNAVAILABLE`** with `Retry-After` when the LLM is unavailable and the message is outside the conservative safe profile (§11.3) — nothing is published; 503 `SERVICE_UNAVAILABLE` if PostgreSQL (the rate-limit authority) is unavailable.
- Additive: `GET /api/matches/:id/chat?afterSeq=<chatSeq>&limit=50` and `?beforeSeq=` (published only; gap-free `chatSeq` cursor).

### 8.10 `POST /api/matches/:id/ask`
- Auth optional (I-08). Body (official): `{ "question": string }`, 1–300 characters.
- 200 **`{ "answer": "..." }`** plus additive `evidence` (fact records with ball seqs), `source` (`"ai"` | `"fallback"`), `intent`, `asOfSeq`.
- Unanswerable questions → 200 with a refusal answer that names what can be answered.
- Errors: 400, 404, 429 (anonymous 5/min/IP; authenticated 15/min/user).

### 8.11 `POST /api/matches/:id/simulate`
- Auth: **admin only** — 401 without/invalid token, 403 for fans (role re-read from the database).
- Body (optional) **[INTERPRETATION I-09]**: `{ "count"?: 1–30 (default 1), "outcome"?: "0"|"1"|"2"|"3"|"4"|"6"|"W"|"Wd"|"Nb"|"B"|"Lb" }`.
- Commits `count` deliveries immediately via `commitDelivery({source:'admin'})`; forced `outcome` applies to the first delivery if legal in context (e.g. `W` on a free hit → 409 `OUTCOME_NOT_ALLOWED`).
- 200 `{ "balls": [BallDTO...], "score": {...} }`. Every call audited.

### 8.12 Additive endpoints

`GET /api/me`; `GET /api/matches/:id` (snapshot: score, batters, bowler, this over, partnership, `lastSeq`, `streamInstanceId`); `GET /api/matches/:id/scorecard?cycle=`; `GET /api/matches/:id/commentary?since=`; `GET /api/matches/:id/summary` (G2); push endpoints (B1); `GET /api/admin/diagnostics` (admin).

---

## 9. Real-time WebSocket architecture

### 9.1 Endpoint

`GET /ws?matchId=<id>&since=<seq>` — standard RFC 6455 upgrade on the API port. Optional additive params: `hello=1` (control frames `hello`, `replay_complete`, `notice`), `types=` (comma list filter; default all). **No token is accepted in the URL**; the stream is public.

Upgrade validation before accepting: unknown `matchId` → HTTP 404; `since` present but not an integer in `0..2^53−1` → 400; `Origin`, if present, not allow-listed → 403; per-IP connection cap exceeded → 429.

### 9.2 Hub structures (per instance)

```ts
Room   { publicId; lastBroadcastSeq; pending: Map<seq, Frame> (≤ 5,000); conns: Set<Conn>; ring: Frame[] (last 2,000 ball frames) }
Conn   { ws; state: 'REPLAYING' | 'LIVE' | 'CLOSING'; lastSentSeq;
         ballBuffer: Frame[] (≤ 3,000); eventBuffer: Frame[] (≤ 500); types }
Frame  { seq?; type; json }   // serialised once per room, sent to many sockets
```

### 9.3 Race-safe replay algorithm

```
onUpgrade(req):
  validate
  // ---- synchronous block (no await): Node runs it atomically w.r.t. room ingest ----
  conn = { state: REPLAYING, ballBuffer: [], eventBuffer: [] }
  room.conns.add(conn)                        // (1) register before replay: from now on every
                                              //     ingested ball/event is appended to conn buffers
  hwm = room.lastBroadcastSeq                 // (3) high-water mark: every seq ≤ hwm was committed
                                              //     (the hub only ingests after commit acknowledgement)
  start = (since == null) ? hwm : since
  conn.lastSentSeq = start
  // ---- end synchronous block ----
  if start > hwm:                             // client ahead of THIS hub: verify against PostgreSQL
     dbLast = await db.lastSeq(stream)        //   authoritative persisted state, never the hub's view
     if start <= dbLast:                      //   hub is merely lagging (e.g. Redis/NOTIFY delay):
        room.repairGap(dbLast)                //   room fetches hwm+1..dbLast and ingests them; they land
                                              //   in conn.ballBuffer and are deduped (≤ lastSentSeq) below
        hwm = start                           //   nothing to replay; go straight to the drain step
     else:                                    //   ahead of PostgreSQL too: genuinely stale client
        if hello: send notice { code: SINCE_AHEAD, lastSeq: dbLast }
        conn.lastSentSeq = start = hwm = max(hwm, dbLast)   // continue live from authoritative state
  // (4) replay start+1 .. hwm in ascending pages from ring buffer or PostgreSQL
  cursor = start
  while cursor < hwm:
     page = ring.covers(cursor+1) ? ring.slice(cursor+1, min(hwm, cursor+500))
                                  : await db.balls(stream, cursor, min(hwm, cursor+500))
     for frame in page: await sendWithBackpressure(conn, frame); conn.lastSentSeq = frame.seq
     cursor = conn.lastSentSeq
     if conn.state == CLOSING: return            // client left mid-replay: free everything
  // (5)(6) drain buffered live balls with dedupe and DB gap repair
  loop:
     if conn.ballBuffer is empty: break
     f = shift lowest seq
     if f.seq <= conn.lastSentSeq: continue                         // duplicate
     if f.seq > conn.lastSentSeq + 1:                                // gap
        for g in await db.balls(stream, conn.lastSentSeq, f.seq - 1): send(g); lastSentSeq = g.seq
     send(f); conn.lastSentSeq = f.seq
  // (7) atomic switch: the final emptiness check, the event flush (ws.send only enqueues,
  //     no await) and the state change run in ONE synchronous turn, so no ingest can
  //     interleave; any ball ingested before this turn is in ballBuffer and was drained,
  //     any ball ingested after it is sent directly because state is LIVE
  flush conn.eventBuffer (non-ball frames, arrival order, deduped by id)
  conn.state = LIVE
  if hello: send replay_complete { lastSeq }
```

Why nothing is lost or duplicated: a ball with `seq ≤ hwm` was committed before registration and is read from the ring or PostgreSQL; a ball with `seq > hwm` is ingested by the room after registration and is therefore in `ballBuffer`. Dedupe by `seq` removes overlap; any hole is filled from PostgreSQL. The client still checks `seq` continuity as a second, independent safety net.

**Bounded buffers.** Every buffer has a hard cap enforced on append (`ballBuffer` 3,000, `eventBuffer` 500, `room.pending` 5,000, ring 2,000). If `ballBuffer` exceeds 3,000 frames (client replaying very slowly) or `eventBuffer` exceeds 500, the server closes with 4008 `slow_consumer`; the client reconnects with its `lastSeq` and resumes from the database. **Thousands of missed balls** (e.g. 5,000+) replay in 500-row pages from PostgreSQL with `bufferedAmount` backpressure (pause when > 256 KB); the ring covers only the most recent 2,000.

### 9.4 Room ingest, publication and recovery

Every instance may receive the same ball from several paths. `room.ingest(frame)`:
1. `seq ≤ lastBroadcastSeq` → drop (idempotent).
2. `seq = lastBroadcastSeq + 1` → send to LIVE conns, append to REPLAYING buffers, push to ring; flush contiguous `pending`.
3. `seq > lastBroadcastSeq + 1` → put in `pending`, trigger single-flight `repairGap` from PostgreSQL.

Publication paths (all after commit acknowledgement):

| Path | Latency | Covers |
|---|---|---|
| In-process ingest on the committing instance | < 5 ms | its own sockets |
| Redis `PUBLISH krik:events:demo` (G1) | ~1–5 ms | other instances |
| PostgreSQL `NOTIFY ball, '<seq>'` sent inside the transaction (delivered only on commit) | ~5–20 ms | any instance whose Redis message is missing: on NOTIFY, if no frame for that seq arrives within 150 ms, fetch it from PostgreSQL |
| Reconciler: `SELECT last_seq FROM match_streams` every 250 ms | ≤ 250 ms + query | lost NOTIFY (LISTEN connection drop) and Redis outage together |

Worst-case delivery when Redis drops a message: commit + 150 ms + one indexed fetch ≈ 200 ms, leaving > 700 ms of the 1 s budget for network transit. With both Redis and LISTEN failing: ≤ ~300 ms. On Redis reconnect or LISTEN reconnect, the reconciler runs immediately.

**Startup race.** Boot order per instance: open LISTEN connection and Redis subscription first (buffering), then read `last_seq`, set `room.lastBroadcastSeq = last_seq`, then process buffered notifications (anything ≤ last_seq dropped), then accept WebSocket upgrades. No ball committed during boot can fall between "read" and "subscribe".

**Redis publish failure** is logged and counted; recovery is automatic via NOTIFY/reconciler. **Subscriber interruption**: ioredis reconnects with backoff; reconciler fills gaps.

### 9.5 Sequence edge cases

| Case | Behaviour |
|---|---|
| `since` absent | live only |
| `since` invalid (negative, non-integer, > 2^53−1) | HTTP 400 on upgrade |
| `since` > hub's `lastBroadcastSeq` but ≤ PostgreSQL `last_seq` (hub lagging) | no notice; the room repairs from PostgreSQL and the connection continues after `since` without duplicates |
| `since` > PostgreSQL `last_seq` (future, or from another database) | verified against PostgreSQL first; only then `notice {code:"SINCE_AHEAD", lastSeq}` (with `hello=1`) tells the web client to re-hydrate; the connection continues live |
| Stale local seq after a database reset | snapshot carries `streamInstanceId`; the client discards cached state if it differs |
| `since` far behind (thousands) | full paged replay |

### 9.6 Event schemas (server → client)

Only `ball` frames carry a top-level `seq`. Non-ball frames carry a unique `id` and, where relevant, `ballSeq`, and are ordered only by arrival; clients deduplicate them by `id`.

```jsonc
{ "type": "ball", ...BallDTO /* §8.6 incl. seq */, "committedAt": "2026-12-21T10:13:22.497Z", "broadcastAt": "2026-12-21T10:13:22.499Z" }
{ "type": "commentary", "id": "c:42:4182", "matchId": "demo", "ballSeq": 4182, "text": "Six! Mehta goes to 64 off 41 balls.", "source": "ai" }
{ "type": "chat", "id": "m:99121", "chatSeq": 5120, "matchId": "demo", "user": {"id":"…","name":"Riya"}, "text": "What a hit!", "createdAt": "…" }
{ "type": "prediction_window", "id": "pw:42:2:14:locked", "matchId": "demo", "cycle": 42, "innings": 2, "over": 14, "status": "open|locked|settled|void", "runs": 9, "bucket": "6-10", "atBallSeq": 4189, "windowVersion": 4189, "eligible": { "cycle": 42, "innings": 2, "over": 15, "windowId": "…" } }
{ "type": "leaderboard", "id": "lb:42:2:14", "matchId": "demo", "cycle": 42, "leaderboardVersion": 4189, "settled": { "innings": 2, "over": 14 }, "top": [ { "rank": 1, "userId": "…", "name": "Riya", "points": 43 } ] }
{ "type": "innings_summary", "id": "is:42:1", "matchId": "demo", "cycle": 42, "innings": 1, "highlights": [ { "text": "…", "evidenceSeqs": [3990] } ], "source": "ai" }
{ "type": "match_status", "id": "ms:42:innings_complete:1", "matchId": "demo", "cycle": 42, "status": "innings_complete|completed|new_cycle", "result": "…" }
// only with hello=1
{ "type": "hello", "matchId": "demo", "lastSeq": 4182, "streamInstanceId": "…", "serverTime": 1766312002501, "instance": "api-1" }
{ "type": "replay_complete", "lastSeq": 4182 }
{ "type": "notice", "code": "SINCE_AHEAD", "lastSeq": 4182 }
```

IDs include cycle and innings so events from different cycles never collide in client dedupe sets.

Client → server: only `{"type":"ping"}` (answered `{"type":"pong"}` when `hello=1`); `maxPayload` 1 KB; other frames ignored.

### 9.7 Heartbeat, backpressure, memory

- Protocol ping every 20 s; no pong by the next ping → `terminate()`.
- Live send: if `bufferedAmount > 1 MB` → close 4008; the client catches up via replay.
- One serialisation per frame per room; `perMessageDeflate` off.
- On close: remove from room, drop buffers, mark CLOSING (replay loop exits).
- Metrics: connections, replay frames/duration, slow-consumer closes, `commit→broadcast` latency histogram.

### 9.8 Client protocol (web)

1. **Consistent snapshot.** `GET /api/matches/demo` is built in one `READ ONLY, REPEATABLE READ` transaction: it reads `last_seq = S`, takes the scoreboard from the ball row with `seq = S` (its immutable snapshot columns), and reads projections, eligible window and leaderboard version in the same snapshot. Every field therefore describes the same instant, labelled `asOfSeq: S`, with `streamInstanceId`.
2. **Hydration.** The client renders the snapshot (`scoreboardSeq = S`), then opens `/ws?matchId=demo&since=S&hello=1`; the server replays anything after S.
3. **Returning client with history** (`lastSeq = L < S`, same `streamInstanceId`): connect with `since=L`; the server replays `L+1…` in order; the feed fills in with a "catching up" divider; nothing is skipped.
4. **Apply rules (no overwrite, no double-apply):** the client keeps `appliedSeqs` (contiguous `feedSeq` plus a set for out-of-order holds). A ball with `seq ≤ feedSeq` is ignored. The **scoreboard advances only when `seq > scoreboardSeq`**, so replaying history older than the snapshot fills the feed but never moves the scoreboard backwards; each seq is applied at most once.
5. **Live:** `seq = feedSeq + 1` → apply; `seq > feedSeq + 1` → hold and fetch `GET /balls?since=feedSeq&limit=500` until contiguous.
6. **Stale state:** different `streamInstanceId`, or a `SINCE_AHEAD` notice → discard cached state and re-hydrate.
7. **Backoff:** `delay = min(15 s, 500 ms × 2^attempt) × random(0.5, 1.0)`; reset after 30 s stable; reconnect immediately on `online` / tab visible.
8. **Status:** `Live`, `Connecting…`, `Reconnecting (n)`, `Catching up`, `Offline · last update 10:13:22`.

### 9.9 Durable reconciliation of non-ball events

Ball frames are replayed by `seq`; every other event type is reconciled from durable state, so a missed frame (disconnect, Redis loss in G1, instance restart) never loses information.

| Event | Durable source | Cursor / version | Client repair |
|---|---|---|---|
| Commentary | `ai_commentary` (and embedded in every BallDTO) | `ballSeq` | balls received without commentary for > 10 s, and every reconnect → `GET /commentary?since=<oldest ballSeq lacking commentary − 1>` |
| Chat | `chat_messages` with gap-free `chatSeq` per stream (allocated from a `chat_streams` counter row in the insert transaction) | `chatSeq` | frame with `chatSeq > last + 1`, and every reconnect → `GET /chat?afterSeq=<last>` |
| Prediction windows and my results | `overs`, `prediction_results` | `windowVersion` = last lock/settle seq | every reconnect and any `prediction_window` frame whose version skips → `GET /predictions/me` |
| Leaderboard | `leaderboard_entries` | `leaderboardVersion` = `settled_at_seq` of the latest settled window in the cycle | every reconnect, version gap, or cycle change → `GET /leaderboard` |
| Innings summary (G2) | `innings_summaries` | innings id | `match_status` innings_complete without a summary after 30 s → `GET /summary` |
| Match status | `matches`, `innings` | embedded in snapshot | covered by snapshot and ball `score` |

Frames for these events carry their cursor or version, so a gap is detectable. The client also revalidates leaderboard and `predictions/me` every 30 s with `ETag` (cheap 304s) as a backstop.

---

## 10. Prediction and leaderboard engine

### 10.1 Buckets and scoring matrix

`bucketOf(runs) = runs ≤ 5 ? '0-5' : runs ≤ 10 ? '6-10' : '11+'`; ordinals 0, 1, 2; points `{0: 10, 1: 3, 2: 0}[|Δ|]` (I-03, I-04).

| Predicted ↓ / Actual → | 0-5 | 6-10 | 11+ |
|---|---:|---:|---:|
| 0-5 | 10 | 3 | 0 |
| 6-10 | 3 | 10 | 3 |
| 11+ | 0 | 3 | 10 |

Boundaries: 0 → `0-5`, 5 → `0-5`, 6 → `6-10`, 10 → `6-10`, 11 → `11+`.

### 10.2 One authoritative window lifecycle

The `overs` row for `(match_id, innings_no, over_index)` is the prediction window. A partial unique index `UNIQUE(match_id) WHERE status = 'open'` guarantees **at most one open window per match**: the next eligible over (I-17). Windows are created only by `commitDelivery`, never by prediction requests.

| Transition | Where | Trigger |
|---|---|---|
| (none) → `open` | `commitDelivery` | in the same transaction that makes the over eligible: the first delivery of the preceding over, the creation of an innings, or the cycle rollover |
| `open` → `locked` | `commitDelivery` | first delivery of the over, legal **or illegal** (a wide or no-ball locks) |
| `locked` → `settled` | `commitDelivery` | 6th legal ball, or the innings ends mid-over |
| `open` → `void` | `commitDelivery` | the innings or match ends before the over starts (e.g. innings 1 all out during over 15 voids window (1,16) and opens (2,0)); every remaining open window of a completed cycle |

### 10.3 Submission transaction (concurrency-safe)

```
BEGIN
  SELECT id, current_match_id FROM match_streams WHERE public_id = $id FOR SHARE  -- (a) alone, no join
  SELECT cycle_no FROM matches WHERE id = current_match_id
  body.cycle present and ≠ m.cycle_no → 409 STALE_CYCLE
  SELECT id, innings_no, over_index FROM overs
   WHERE match_id = current_match_id AND status = 'open' FOR SHARE                 -- the single eligible window
  no row → 409 OVER_NOT_ELIGIBLE
  (body.innings, body.over) ≠ (innings_no, over_index):
     earlier than the window → 409 OVER_LOCKED, otherwise → 409 OVER_NOT_ELIGIBLE
  INSERT INTO predictions (user_id, match_id, over_id, innings_no, over_index, bucket)   -- UNIQUE(user_id, over_id)
     conflict → 409 ALREADY_PREDICTED
COMMIT
```

(a) is a statement of its own because a locking `SELECT` that also joined `matches` would, after waiting for a rollover, re-check the join against the old match row and return nothing. (a) is the key: every delivery takes `FOR UPDATE` on the same stream row, and `FOR SHARE` conflicts with it. While a prediction transaction runs, no ball can commit, so **first-delivery locking, innings completion and cycle rollover cannot interleave** with the validation. A prediction that starts while a delivery holds the lock waits, then reads the post-delivery state (READ COMMITTED takes a fresh snapshot per statement) and is rejected if its window was locked, voided or belongs to a finished cycle. Many predictions can hold `FOR SHARE` together; a delivery waits at most for the in-flight predictions (milliseconds). Lock order follows §6.4.

### 10.4 Settlement (exactly once)

Inside `commitDelivery`, when the over's 6th legal ball is committed or the innings ends mid-over:

```sql
UPDATE overs SET status='settled', runs=$runs, actual_bucket=$b, settled_at_seq=$seq
 WHERE id=$over AND status='locked' RETURNING id;           -- 0 rows → already settled → stop
WITH ins AS (
  INSERT INTO prediction_results (prediction_id, actual_runs, actual_bucket, points, outcome, settled_at)
  SELECT p.id, $runs, $b, score(p.bucket,$b), outcome(p.bucket,$b), now() FROM predictions p WHERE p.over_id=$over
  ON CONFLICT (prediction_id) DO NOTHING
  RETURNING prediction_id, points, outcome)
INSERT INTO leaderboard_entries (match_id, user_id, points, exact_count, adjacent_count, settled_count, last_scored_seq)
SELECT … FROM ins JOIN predictions USING … GROUP BY user_id
ON CONFLICT (match_id, user_id) DO UPDATE SET points = leaderboard_entries.points + EXCLUDED.points, …;
```

Guards: conditional status transition; `prediction_results` primary key; leaderboard increments computed only from rows actually inserted. Voided windows insert `outcome='void', points=0` and do not increment `settled_count`.

After commit: `prediction_window` frame (`pw:<cycle>:<innings>:<over>:<status>`) and one leaderboard frame per settled over, without a debounce because overs settle at most once every few seconds (`lb:<cycle>:<innings>:<over>`).

### 10.5 Large-scale variant (not built for the challenge)

At very high prediction volume, the delivery transaction would only flip the window to `settled` and insert an outbox job `settle:<over_id>`; leased workers compute results in batches of 1,000 with the same `ON CONFLICT` guards and leaderboard increments from `RETURNING`. Ball delivery would no longer wait for settlement; idempotency stays at the database level. Submissions would move from the stream-row `FOR SHARE` to a per-window lock plus a validated `locked_at_seq` comparison to avoid contention on one row.

### 10.6 Tests

| # | Scenario | Expected |
|---|---|---|
| PR-01 | Exact body `{innings, over, bucket}` for the eligible over | 200 |
| PR-02 | Same user, same window again | 409 `ALREADY_PREDICTED`; one row |
| PR-03 | 20 parallel identical requests | 1 × 200, 19 × 409 |
| PR-04 | 200 users submit while `simulate` commits that over's first ball (barrier-synchronised), ×50 | every stored prediction committed before the locking ball; SQL audit finds no prediction for a window after `locked_at_seq` |
| PR-05 | Window's first delivery is a wide | window locked; next window opened |
| PR-06 | First delivery is a no-ball | window locked |
| PR-07 | Prediction racing the ball that ends the innings | 409 or voided; never scored |
| PR-08 | Prediction racing cycle rollover | 409 (`STALE_CYCLE` / `OVER_NOT_ELIGIBLE`) or voided with the old cycle |
| PR-09 | Old cycle's `cycle` value from a stale client | 409 `STALE_CYCLE` |
| PR-10 | Settlement executed twice (test hook) | points unchanged |
| PR-11 | Innings all out at 17.3 with a prediction on over 17 | settled on the 3 balls' runs |
| PR-12 | Window (1,18) open when innings 1 ends at 17.3 | void, 0 points; (2,0) opens |
| PR-13 | Missing field / `over: 20` / `innings: 3` / bucket `5-10` | 400 |
| PR-14 | Eligible over + 1 | 409 `OVER_NOT_ELIGIBLE` |
| PR-15 | During innings 2 over 19 | 409 `OVER_NOT_ELIGIBLE` (no window) |
| PR-16 | Tie-break ordering | per §8.8 |
| PR-17 | No token | 401 |

---

## 11. Fan chat and moderation

### 11.1 Request pipeline

`auth → validate → idempotency check → rate limit (PostgreSQL) → normalise → lexicon → LLM (≤ 1.2 s) → decision → persist (commit, allocate chatSeq) → 200 → broadcast`. A message is broadcast only after its row is committed with `status='published'`. Blocked messages are stored with `status='blocked'` and never broadcast or listed. Nothing uncertain is ever published.

### 11.2 Rate limiting — one authority

**PostgreSQL is the single authoritative limiter** for chat (and for the auth, Ask and prediction limits). There is no second counter that could diverge.

```
BEGIN
  SELECT pg_advisory_xact_lock(hashtext('rl:chat:' || $match || ':' || $user))
  SELECT count(*), min(at) FROM rate_limit_events
   WHERE key = $key AND at > clock_timestamp() - interval '10 seconds'
  count ≥ 5 → ROLLBACK; 429 with Retry-After = ceil((min(at) + 10 s − now) / 1 s)
  INSERT INTO rate_limit_events (key, at) VALUES ($key, clock_timestamp())
COMMIT
```

- One clock (the database's `clock_timestamp()`), one counter, shared by every instance.
- Cost: one short transaction per chat request — trivial at challenge scale (chat is bounded by the limit itself). Rows older than 1 minute are purged every minute.
- If PostgreSQL is unavailable the request is rejected with 503 (nothing could be persisted anyway).
- The limit counts every validated request, including ones later blocked or rejected with 503, so spam cannot drain the moderation budget. Idempotent retries (same `Idempotency-Key`) return the stored outcome and are not counted again.
- Large-scale note: a Redis sliding window could replace it, but then Redis must be the *only* authority and chat must fail closed (503) during a Redis outage — never fall back to a second counter.

### 11.3 Moderation stages and decisions

1. **Validation:** trim; 1–280 characters; control characters rejected; stored raw and always rendered as text.
2. **Normaliser:** NFKC; lowercase; strip zero-width and combining marks; leetspeak map; collapse long letter repeats; join separated letters (`f.u.c.k`, `f u c k`); Devanagari tokens plus a romanised form.
3. **Lexicon (deterministic):** `en`, `hi` (Devanagari), `hinglish` lists, each entry `block` or `grey` with a category. `block` hit → **422** (confirmed abuse). Cricket allowlist prevents false positives ("killer yorker", "smashed it", "bowled him").
4. **LLM classifier** (provider healthy and within budget): 1.2 s timeout, no retry on the request path; output `{decision, categories[], confidence}` validated by zod; message passed as delimited untrusted data. Decision table:

| LLM result | Outcome |
|---|---|
| `block` (any confidence) | 422 `MESSAGE_BLOCKED` |
| `allow`, confidence ≥ 0.7, no `grey` hit | publish |
| `allow` with confidence < 0.7, or `allow` with a `grey` hit | 422 `MESSAGE_BLOCKED` (uncertain → not published) |
| invalid output | treated as provider unavailable |

5. **Provider unavailable** (timeout, error, open circuit, no budget): the message is published **only** if it fits a conservative *safe profile*: no `grey` hit, no URL, ≤ 120 characters, and every token is in a curated safe vocabulary (≈ 2,000 common English/Hinglish chat words, cricket terms, roster and team names, numbers, a small emoji set). Otherwise the request is rejected with **503 `MODERATION_UNAVAILABLE`** + `Retry-After: 30`, and nothing is published. Published-in-fallback messages record `moderation_results.source='fallback'`. There is no "publish now, remove later" path.

Decisions are cached in-process by normalised-text hash for 10 minutes. Repeated identical clean messages are not treated as abuse (flooding is the rate limiter's job), so a test sending one clean text six times gets 200 ×5 then 429.

**Honest limitation:** during an LLM outage many legitimate messages outside the safe vocabulary are refused with 503, and novel abuse composed only of safe-vocabulary words could pass. Both are documented in `docs/AI_GUARDRAILS.md`; the trade-off favours never publishing uncertain content.

### 11.4 Isolation from the ball pipeline

Moderation runs on the sender's request only, with non-blocking I/O and its own AI budget class (§12.7). The ball pipeline makes no network calls except PostgreSQL. The load test runs with concurrent chat and LLM traffic to prove it (§16.4).

### 11.5 Tests

| # | Case | Expected |
|---|---|---|
| CH-01 | 5 messages in 10 s | 5 × 200, each broadcast once, consecutive `chatSeq` |
| CH-02 | 6th in window | 429 + Retry-After |
| CH-03 | Requests alternating across two app instances | 5 total then 429 (single PostgreSQL authority) |
| CH-04 | 30 concurrent requests from one user | exactly 5 accepted |
| CH-05 | PostgreSQL unavailable (fault injection) | 503, nothing persisted |
| CH-06 | English profanity incl. obfuscations | 422 |
| CH-07 | Devanagari abuse | 422 |
| CH-08 | Hinglish abuse variants | 422 |
| CH-09 | Contextual abuse with no lexicon words (LLM healthy) | 422 |
| CH-10 | Cricket slang ("killer yorker") | 200 |
| CH-11 | Prompt injection inside a message | decision unaffected |
| CH-12 | LLM returns `allow` with confidence 0.5 | 422, not published |
| CH-13 | LLM times out; message in safe profile ("great six mehta") | 200, `source='fallback'` |
| CH-14 | LLM times out; message outside safe profile | 503 `MODERATION_UNAVAILABLE`, nothing published, no frame |
| CH-15 | Blocked message | no `chat` frame within 3 s on a listener |
| CH-16 | Same `Idempotency-Key` twice | one stored message, identical response, counted once |
| CH-17 | Same clean text 6 times | 200 ×5, then 429 (never 422) |
| CH-18 | XSS payload | stored verbatim, rendered inert (E2E) |

---

## 12. AI architecture and hallucination prevention

### 12.1 Provider adapter and scheduling

```ts
interface LlmProvider {
  generateJson<T>(req: { system; user; schema: ZodSchema<T>; maxOutputTokens; temperature; deadlineMs }):
    Promise<{ ok: true; data: T; model; latencyMs; usage } | { ok: false; reason: 'timeout'|'rate_limited'|'invalid_output'|'unavailable'|'no_key'|'budget' }>
}
```

- Initial implementation: **one provider (Gemini)** plus a `null` provider used in tests. A second provider is added only if P9 measurements show unacceptable availability or latency.
- **Priority classes with reserved capacity** (token bucket per class, borrowing allowed downward only): moderation 25% · ask 25% · commentary 45% · summary 5%. Moderation and Ask are latency-critical and never starve behind commentary.
- Circuit breaker: open after 5 consecutive failures, half-open after 30 s.
- Every artefact records `source` (`ai` | `fallback`), `model`, `latency_ms`, `usage`. **Fallback output is never labelled as AI** (UI shows "Auto" instead of the AI chip; API `source: "fallback"`).

### 12.2 Grounding principle: server-approved templates, selected by the LLM

Bound placeholders alone do not guarantee correctness (the model could still pair a correct value with the wrong claim, ranking or unit). v2.1 therefore uses **server-approved response templates** for every numerical answer and every factual commentary line:

- Each template has an id, an event type or intent, **typed slots** (`player`, `runs`, `balls`, `wickets`, `overs`, `rate`, `team`, `count`), a **binding rule** stating which record each slot comes from, and **preconditions** evaluated by the server on the authoritative facts (e.g. `rank = 1 in a runs-sorted result`, `no tie for first`, `batterRuns crossed 50 on this ball`, `innings = 2`).
- The LLM's job is to understand the question or situation and **select** a template id (and, where a template offers them, one of several pre-approved wording variants). It never writes the factual sentence.
- The server checks: the template exists for that intent/event type; all preconditions hold; slot types match the tool result fields (units); each slot is filled from the record the binding rule names (player–stat relationship). Only then does it render the text from the database values.
- Any failure → deterministic selector (rule-based choice among the same templates) with `source: 'fallback'`.

This makes rankings, player–stat relationships, units, event types and sentence semantics properties of reviewed templates plus server-checked preconditions, not of model output.

### 12.3 AI commentary (M6a)

**Facts = immutable columns of that delivery** (ball row snapshot): bowler, batter, non-striker, label, runs off the bat, extra type/runs, wicket kind and dismissed player, free hit, team score after, batter runs/balls after, bowler figures after, target, required, balls remaining, and derived flags (batter milestone 50/100 reached on this ball, over completed, innings ended, chase completed, required rate band).

**Template library** (`commentary/templates.ts`, reviewed in code): ~10 events (dot, single, two, three, four, six, wide, no-ball, bye, leg-bye, each wicket kind, free hit) × 3–5 wording variants, plus situation clauses with preconditions (milestone, over completed with its total, chase equation, wickets in quick succession). Example: `six.milestone_50` — precondition `outcome = six AND batter crossed 50` → "Six, and that brings up the fifty for {batter.name}: {batter.runs} off {batter.balls}."

**LLM role:** given the facts and the eligible template ids (those whose event type matches and whose preconditions hold), it selects the most fitting template and variant for up to *n* balls; output `{items:[{seq, templateId, variant, clauseId?}]}`. Server re-checks eligibility, renders, stores `{text, template_id, facts, source:'ai'}`. Nothing outside the simulated facts can appear: shot type, length, field position, weather, crowd and records have no template slots.

**Deadline-aware batching (resolves the v2.0 conflict).** Commentary deadline: **8 s from commit**. The worker keeps at most **one request in flight**. When it is free it immediately takes every pending job whose deadline still allows `age + p95 provider latency + 500 ms ≤ 8 s` (normally 1 ball; 2–3 if the previous request was slow), up to a hard maximum of 3 (8 s ÷ 2.5 s). Jobs whose remaining time is below the expected latency go straight to the deterministic selector. No job ever waits to fill a batch.

**Backlog safety:** on worker start and on every claim, jobs older than the deadline are completed with the deterministic selector in one SQL batch and never sent to the LLM. Balls committed before the AI worker is deployed (P4–P8) therefore get fallback commentary immediately when P9 is deployed, without a burst of LLM calls. Queue limit: > 20 pending jobs → oldest beyond the limit use the selector.

**Idempotency:** `ai_commentary` PK `ball_id`; leased claims with lease tokens (§12.7).

### 12.4 Ask the match (M6b)

**Allowlisted tools** (parameterised SQL over the current cycle, executed together in one `READ ONLY, REPEATABLE READ` transaction; `asOfSeq` = `last_seq` read in that transaction):

| Tool | Args | Result records |
|---|---|---|
| `score_summary` | — | `{team, runs, wickets, overs, legalBalls, crr, innings, target?, required?, ballsRemaining?, rrr?}` |
| `top_batters` | `metric: runs\|sixes\|fours\|strike_rate`, `limit ≤ 5`, `innings?` | rows sorted by metric with `rank`, ties marked |
| `top_bowlers` | `metric: wickets\|economy\|dots`, `limit ≤ 5` | rows sorted with `rank`, ties marked |
| `wickets_fallen` | `innings?` | `{count, fow:[{player, score, overs, seq}]}` |
| `over_summary` | `which: previous\|current\|<0-based over>`, `innings?` | balls with outcomes and seqs, total |
| `required_to_win` | — | `{required, ballsRemaining, rrr}` or `{inningsOne:true}` |
| `player_stats` | `name` (roster match only) | batting and bowling records |
| `partnership` | — | `{runs, balls, batters}` |
| `extras` | `innings?` | breakdown |
| `match_result` | `cycle?` | result or in progress |

**Answer templates per intent** with preconditions, e.g. `top_scorer.single` (rank-1 row unique) · `top_scorer.tie` (two rows share rank 1) · `top_scorer.none` (no runs yet) · `run_rate.innings1` · `run_rate.chase` (includes RRR) · `wickets.count` · `most_sixes.single|tie|none` · `previous_over.summary` · `leading_wicket_taker.single|tie|none` · `required.chase` · `required.not_chasing` · `refusal.unsupported` · `refusal.no_data`.

**Pipeline:**
1. Validate (1–300 chars), rate limit, cache lookup (in-process LRU keyed by `asOfSeq` and normalised question).
2. **LLM intent recognition:** catalogue of intents/tools/argument schemas + the delimited untrusted question → `{intent, tool, args}` or `{unsupported}`; zod-validated against the allowlist. Provider unavailable → deterministic keyword router (English + Hinglish phrasings), `source: 'fallback'`.
3. Run tools in the snapshot transaction → typed records with ranks, tie flags and evidence seqs.
4. **LLM template selection** among the intent's templates whose preconditions hold (it may only choose; it cannot add text). If only one template is eligible, no second call is made.
5. Server validation: template ∈ intent's set; preconditions true; slot types match fields; slot bindings from the named records. Fixture: facts `A = 64 runs (rank 1)`, `B = 22 runs (rank 2)`; any selection rendering "B … 64" is impossible because `top_scorer.single` binds both `player` and `runs` to the rank-1 row; a selection of `top_scorer.tie` fails its precondition.
6. Render from database values; response `{ answer, evidence: [{label, value, seqs}], source, intent, asOfSeq }`.
7. **Refusals** via `refusal.*` templates for future outcomes, weather, betting, real-world players or anything not stored. Never an invented number.

**Prompt injection:** delimited untrusted input in both calls; outputs constrained to enums of ids; values come only from SQL; the model has no SQL access; chat text never reaches commentary, Ask or summary prompts.

### 12.5 AI innings summary (G2)

On innings completion: deterministic candidates (top batting innings, best bowling, most expensive and best overs, largest partnership, collapse ≥ 3 wickets in ≤ 12 balls, last-ball finish) as typed records with evidence; each candidate kind has approved highlight templates with preconditions; the LLM picks the 3 most significant candidates (at most one per kind) and a template variant for each; the server validates and renders; stored in `innings_summaries` (PK innings → idempotent); `innings_summary` frame. Fallback: rule-based ranking with the same templates, labelled `fallback`.

### 12.6 Genuine AI verification

- `GET /api/admin/diagnostics`: per class requests, successes, fallbacks, average batch size, p95 latency, model, budget remaining, last error.
- Acceptance: with a valid key, over a 30-minute window ≥ 90% of commentary rows have `source='ai'`; Ask intent recognition is LLM-based for ≥ 95% of questions; moderation decisions include LLM results; 0 template-precondition violations in the audit.
- Fallback output is never labelled AI (API `source: "fallback"`, UI "Auto").

### 12.7 Throughput, budgets and leases

| Quantity | Value |
|---|---|
| Deliveries | 24/min · 1,440/h · **34,560/day** |
| Commentary requests | 34,560 ÷ *measured average batch size b* per day. Budget for the worst case b = 1: **34,560/day**; b = 3 would give 11,520/day |
| Tokens per commentary request | ~350 input (facts + eligible template ids) + ~40 output per ball |
| Moderation | ~150 tokens/message; budget 2,000 messages/day |
| Ask | up to 2 calls (~700 tokens total) per question; budget 2,000 questions/day |
| Summaries | ~270/day |
| **Daily request budget** | (34,560 + 2,000 + 4,000 + 270) × 1.2 ≈ **49,000 requests/day**; tokens ≈ 15 M/day (recomputed from measured b and measured token usage after P9) |

The real model, pricing, quotas and account capacity are verified in **Phase 0 (P0-T11)**, before any AI code is written, and recorded in `docs/AI_GUARDRAILS.md`; the monthly cost is computed from those figures and a provider-side spend cap is set. If the account cannot supply the worst-case budget, the documented degradation order is: (1) rely on measured batching; (2) reduce AI commentary coverage to a fixed share with fallback lines labelled; moderation and Ask capacity are never reduced.

**Priority classes** (reserved capacity, borrowing downward only): moderation 25% · ask 25% · commentary 45% · summary 5%. **Leases:** `UPDATE outbox_events SET status='leased', leased_by=$instance, lease_token=gen_random_uuid(), lease_until=now()+15s WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED) RETURNING`; completion and result writes are conditional on the same `lease_token`; expired leases are reclaimable; result writes are idempotent by unique keys.

---

## 13. UI/UX design

### 13.1 Identity and tokens

**Concept: night match under floodlights.** Calm dark scoreboard surface, chalk-white tabular numerals, accents from the ball and the turf; no glassmorphism, no decorative gradients, no generic dashboard charts. Light ("day match") theme follows `prefers-color-scheme`.

| Token | Dark | Light | Use |
|---|---|---|---|
| `--bg` | `#0D1014` | `#F6F4EF` | page |
| `--surface` | `#151A21` | `#FFFFFF` | cards |
| `--surface-2` | `#1D242D` | `#EFEBE3` | inset rows |
| `--line` | `#2A323C` | `#DDD7CC` | hairlines |
| `--text` | `#F3F1EC` | `#14181D` | primary |
| `--text-muted` | `#9AA3AE` | `#5B6470` | secondary |
| `--ball-red` | `#E03A3E` | `#C8282D` | LIVE, wickets |
| `--turf` | `#2FA36B` | `#1E7F50` | fours, success |
| `--gold` | `#F4B740` | `#B7860B` | sixes, points |
| `--sky` | `#5AA9E6` | `#2369A8` | links, focus ring |
| `--warn` | `#E8913A` | `#B5651D` | reconnecting, stale |

Contrast of every pair is checked by a script in CI (target WCAG AA; **compliance is not claimed until the audit in P12 passes**). Colour is never the only signal (W/4/6 glyphs, text labels). Type: Barlow Condensed (scores, `tabular-nums`) + Source Sans 3 (body), self-hosted. Spacing 4-px scale; radius 6/10; motion 150–250 ms; `prefers-reduced-motion` disables digit roll and flashes.

### 13.2 Match centre (primary experience)

The app opens on the `demo` match centre; landing and lists are secondary.

```
Mobile (360–430 px)                     Desktop (≥ 1024 px)
┌──────────────────────────────┐        ┌──────────────┬───────────────┬────────────┐
│ Krikbuzz ●LIVE        [Live●]│        │ Score header │ Commentary /  │ Chat       │
│ MNK 118/3  (13.4)  CRR 8.63  │        │ This over    │ Scorecard tabs│            │
│ Target 171 · Need 53 off 38  │        │ Batters/bowl │               ├────────────┤
│ RRR 8.37                     │        │ Predict      │               │ Ask        │
│ This over: 1 · 0 · 4 · 6 · _ │        │ Leaderboard  │               │            │
│ A Mehta* 64 (41) · R Iyer 22 │        └──────────────┴───────────────┴────────────┘
│ K Rao 2.4-0-31-1             │        Tablet (768–1023 px): two columns; chat and Ask
│ Predict over 15 (over: 14)   │        in a right drawer.
│ [0-5] [6-10] [11+]           │
│[Feed][Card][Chat][Board][Ask]│
│ 13.4 Six! Mehta moves to 64… │
└──────────────────────────────┘
```

The prediction panel shows the human label ("Over 15") and makes clear it is the over after the current one; the request sends `over: 14` (I-01).

### 13.3 Screens

| Screen | Key components | Data | Loading / empty / error | Accessibility |
|---|---|---|---|---|
| Match centre | ScoreHeader, ThisOver, Batters/Bowler, PredictPanel, tabs (Feed, Scorecard, Chat, Leaderboard, Ask), ConnectionBadge | snapshot + WS | skeleton until snapshot; "First ball coming up"; error card with retry; catching-up banner | polite live region for score (once per ball), assertive for wickets; tabs with arrow keys |
| Scorecard | batting/bowling tables per innings, extras, fall of wickets, result | `/scorecard` | skeleton rows; "Innings yet to start" | `<table>`, `<th scope>`, sticky name column |
| Feed | grouped by over; wicket/boundary cards; AI vs Auto label; "Jump to live" | WS + `/balls` | empty state; gap-filling divider "Loading 3,412 missed balls" | list semantics; readable row labels |
| Predict | open over label, 3 buckets, states Open / Submitted / Locked / Settled +N / Void | POST + `prediction_window` | submitting spinner; 409 "Over 15 has started"; 401 → sign-in prompt | buttons ≥ 44 px, `aria-pressed`, status text |
| Leaderboard | ranks, my rank bar, cycle selector | GET + frames | empty "Scores appear after each over" | rank changes announced politely |
| Chat | virtualised list, composer with counter and cooldown | POST/GET + frames | 422 inline "Not posted: breaks chat rules"; 429 "Wait 4 s"; 503 "Chat unavailable" | `role="log"`; labelled composer |
| Ask | suggested questions, input, evidence chips (link to balls), AI/Auto label | POST | thinking state; refusal styled neutrally | answer region polite |
| Auth | email, password, name | auth endpoints | inline field errors | labels, `autocomplete` |
| Admin | bowl next / force outcome, AI diagnostics | simulate, diagnostics | — | role-gated; server enforces |
| Profile | name, role, prediction history, alerts toggle (B1) | `/me`, `/predictions/me` | skeleton | real switches |

### 13.4 Transitions and states

- `match_status` frames show "Innings break — target 171" (inline, no pause in balls), then the new innings; `new_cycle` resets prediction panel and leaderboard to the new cycle while previous cycle results remain viewable.
- Connection badge: Live / Connecting / Reconnecting (n) / Catching up / Offline · last update hh:mm:ss. Score dims and "Not live" appears after 5 s without a live connection.
- After reconnect: commentary, chat, predictions and leaderboard are reconciled from durable state (§9.9).
- **Offline (B2):** banner "Offline — scorecard from 10:13:22 (13.4 ov)"; no LIVE dot; predict/chat/ask disabled with an explanation. Only **public** data (match snapshot, scorecard, recent public feed) is cached; authenticated responses (`/me`, predictions, chat posting) are network-only and cached data is cleared on logout.

### 13.5 Accessibility basics (M7)

Keyboard access to every control (Radix tabs/sheets, focus trap in sheets, visible focus ring, skip link); landmarks; announcements throttled; reduced motion; 44 px targets; 200% zoom; axe-core in Playwright (0 serious/critical) and a manual screen-reader pass (NVDA + Chrome, VoiceOver iOS) recorded in `docs/TESTING.md`.

---

## 14. Security architecture

| Area | Design |
|---|---|
| Passwords | policy 8–128, not equal to email; common-password list for admin accounts only (I-11); argon2id (m = 19 MiB, t = 2, p = 1); PHC strings; rehash on login if parameters change; dummy-hash verification for unknown emails (timing) |
| JWT | HS256 via `jose`; `JWT_SECRET` ≥ 32 random bytes (startup fails otherwise in production); claims `sub, role, tv, iss, aud, iat, exp` (12 h); algorithm pinned; 30 s clock tolerance |
| Transport of tokens | `Authorization` header only; **never in URLs** (WebSocket needs no token) |
| Role enforcement | `requireAdmin` re-reads `role` and `token_version` from the database on **every** admin request (no cache), so demotion or token revocation is effective immediately |
| Admin provisioning | No admin signup. `create-admin` CLI (or one-time `ADMIN_EMAIL`/`ADMIN_PASSWORD` env at boot) **creates a new admin only if the email does not exist**. If the email belongs to an existing fan it refuses and exits non-zero — **no automatic elevation**; promotion requires a separate explicit `promote-admin --email … --confirm` command run by the operator, audited |
| Signup | schema strips `role`; INSERT hard-codes `'fan'`; existing email → 409, never a token |
| Validation | zod everywhere; body 16 KB; WS `maxPayload` 1 KB |
| SQL injection | Drizzle builder / parameterised `sql` templates only; lint rule forbids `sql.raw` outside migrations; the LLM never produces SQL |
| XSS | React escaping; no `dangerouslySetInnerHTML`; strict CSP (`default-src 'self'; connect-src 'self' wss:; script-src 'self'; frame-ancestors 'none'`) |
| CORS / Origin | same-origin app → CORS off; WS `Origin`, when present, must be allow-listed |
| Rate limits | all in PostgreSQL `rate_limit_events` (single authority): auth 10/min/IP; ask 5/min/IP anonymous, 15/min/user; predictions 30/min/user; chat 5/10 s; WS upgrades per IP; global AI budget (§12.7) |
| Secrets | `.env` git-ignored and **docker-ignored**; `.env.example` placeholders only; gitleaks pre-commit + CI |
| Logging | pino redaction: `authorization`, `password`, `token`, push keys; no JWTs or passwords ever logged; blocked chat text kept in DB only |
| Environment isolation | test suites refuse to run unless `NODE_ENV=test` **and** the database name ends in `_test`; production refuses to start with a `_test` database or default secrets; separate Compose projects |
| Transport | Caddy HTTPS + HSTS; WSS on the same host |
| Dependencies | lockfile; `pnpm audit --prod` + OSV-Scanner in CI; Dependabot |
| Push (B1) | endpoint must be `https`, host in an allowlist of known push services (FCM, Mozilla, Apple, Windows); 5 s timeout; no redirects; payload ≤ 2 KB; subscriptions removed on 404/410 — prevents SSRF |
| AI | untrusted delimiters, enum-constrained intents and template ids, server-checked template preconditions, no chat text in other prompts |
| Audit | every `simulate` and admin promotion |

Security tests: SEC-01 signup with `role:"admin"` stays fan · SEC-01b 7-character password or the email itself → 400; duplicate email → 409 without token · SEC-02 fan → simulate 403 · SEC-03 no token 401 · SEC-04 tampered JWT (alg none, wrong key, edited role) 401 · SEC-05 expired 401 · SEC-06 bumped `token_version` or demotion rejects the old admin token on the very next request · SEC-07 `create-admin` on existing fan email refuses, role unchanged · SEC-08 injection strings in every parameter → 400/empty, never 500 · SEC-09 XSS payload inert (E2E) · SEC-10 disallowed Origin → 403 · SEC-11 oversized body 413, oversized WS frame closed 1009 · SEC-12 login brute force → 429 · SEC-13 log capture contains no secrets · SEC-14 test runner refuses non-`_test` DB · SEC-15 push endpoint outside allowlist rejected · SEC-16 gitleaks clean.

---

## 15. Performance and scalability

**Measured vs estimated.** Nothing has been measured yet. After P6/P13, `docs/TESTING.md` will hold measured results for 50 clients (official scenario) and an exploratory 1,000-client run. Every larger figure below is a **theoretical estimate** based on the stated assumptions and is labelled as such in docs.

Assumptions: ball frame ≈ 900 B; commentary ≈ 250 B; one ball per 2.5 s; 1% of fans chat once per 30 s; ~20–40 KB memory per idle `ws` connection.

| Scale | Fan-out bandwidth (estimate) | What breaks first | Mitigation |
|---|---|---|---|
| 50 (official test) | ~25 KB/s | nothing expected; risk is a simultaneous connect burst with replays | ring buffer, small replay pages, per-IP cap raised for the test origin |
| 1,000 | ~0.5 MB/s | reconnection storm after a deploy | full-jitter backoff, batched graceful close, ring buffer |
| 10,000 | ~5 MB/s (~40 Mbps, bursty) | event-loop fan-out time per event and chat amplification (each message × 10k) | G1 instances behind LB, chat slow-mode/sharded rooms, leaderboard top-N frames |
| 100,000 | ~50 MB/s (~400 Mbps) | **connection admission** (TLS handshakes + upgrades during storms), per-node memory and fan-out, then chat amplification and database replay load | dedicated WS gateway fleet, admission rate limiting, CDN for snapshots, read replicas for replay, chat sharding, batched settlement (§10.5) |

Redis and the ball write path are not bottlenecks at any of these scales (one publish and one transaction per ball). AI cost scales with balls, not fans, except Ask (cached per `asOfSeq`, rate-limited).

**Challenge architecture:** one VM, Compose, 1 API instance (core) or 2 (G1), PostgreSQL, Redis, Caddy. **Future architecture:** stateless API autoscaling, separate WS gateway tier, separate simulator/AI workers, managed PostgreSQL with replicas and PITR, Redis Cluster or NATS, CDN, OpenTelemetry, SLO alerting.

---

## 16. Testing strategy

No test has been run; all criteria below are targets.

### 16.1 Unit (Vitest)

| Area | Cases | Acceptance |
|---|---|---|
| Engine | E-01…E-24 incl. property test and free-hit carry-over | 100% branch coverage of `engine.ts` |
| Formatters | overs, CRR/RRR with the 118/3, 13.4, target 171 reference (8.63 / 8.37) | exact |
| Outcome generator | determinism per seed; free-hit constraint; calibration | within bounds |
| Buckets / matrix | 9 combinations + boundaries | all pass |
| Room ingest & replay | duplicates, gaps, out-of-order, buffer caps, CLOSING mid-replay | all pass |
| Normaliser & lexicon | obfuscation, Devanagari, Hinglish, allowlist | ≥ 95% recall on ≥ 60 abusive samples; 0 false positives on ≥ 60 clean cricket samples |
| Auth | hash/verify, JWT tamper/expiry | all pass |
| AI template validation | template ∉ intent/event set, failed preconditions (rank ≠ 1, tie, wrong innings, milestone not reached), slot-type/unit mismatch, wrong record binding | 100% of adversarial selections rejected; valid selections rendered exactly |
| Commentary batcher | deadline-aware batch sizing, max 3, stale jobs to selector | all pass |

### 16.2 Integration (real PostgreSQL + Redis, `_test` database)

| ID | Test |
|---|---|
| IT-01 | `commitDelivery` × 300: contiguous seq; projections = rebuild from balls |
| IT-02 | Signup/login with the exact official bodies |
| IT-03 | Admin authorization incl. `token_version` and refusal to elevate existing fans |
| IT-04 | Two simulator instances: one writer; kill leader session → takeover; no duplicate/missing seq |
| IT-05 | Stale fencing epoch tick rejected |
| IT-06 | Admin `simulate` on a non-leader instance interleaved with ticks: contiguous seq |
| IT-07 | Restart mid-innings: next seq = last + 1, same striker/bowler, same RNG outcome |
| IT-08 | Innings and cycle transitions; open windows voided; leaderboard isolated per cycle |
| IT-09 | Prediction races: PR-04, PR-07, PR-08 |
| IT-10 | Settlement idempotency and duplicate outbox processing (two workers, expired lease) |
| IT-11 | Chat rate limit across two app instances (single PostgreSQL authority); Redis killed mid-test → no change in limiting; PostgreSQL down → 503 |
| IT-12 | Slow AI provider (mock 10 s) and quota errors: fallbacks labelled, ball latency unchanged |
| IT-13 | Redis publish failure: other instance receives the ball via NOTIFY within 300 ms |
| IT-14 | LISTEN connection killed: reconciler delivers within 300 ms |
| IT-15 | Startup race: ball committed during instance boot is delivered exactly once |
| IT-16 | Replay of > 5,000 missed balls: complete, ordered, memory bounded |
| IT-17 | Ball committed between WS registration and the DB replay query (test hook): delivered exactly once |
| IT-18 | Client `since` ahead of a lagging hub but ≤ PostgreSQL `last_seq` (hub ingest paused by test hook): no `SINCE_AHEAD`, no duplicate, continues after `since`; `since` > PostgreSQL → `SINCE_AHEAD` |
| IT-19 | Snapshot under concurrent deliveries: every field matches the ball row at `asOfSeq` (100 samples) |
| IT-20 | Non-ball reconciliation: drop commentary/chat/window/leaderboard frames to one client (test hook); after reconnect its state equals the database |
| IT-21 | Commentary backlog: 200 balls committed with workers off; worker start completes all with the selector, zero LLM calls for expired jobs |
| IT-22 | Cycle rollover: final ball creates next cycle + window (1,0) in the same transaction; prediction for it succeeds before the next tick |

### 16.3 Contract tests (local and against `BASE_URL`)

One spec per official endpoint using **exactly the official request bodies** (§8 contract bullets), plus:
- WS-C1 plain `ws` client: frames with `type:"ball"`, integer `seq` (JSON number), strictly +1.
- WS-C2 `since = last − 5` → exactly the 5 missed balls in order, then live.
- WS-C3 unknown `matchId` → upgrade rejected 404; bad `since` → 400.
- WS-C4 non-ball frames have no top-level `seq`.
- WS-C5 immutable BallDTO fields from REST and WebSocket are deep-equal for the same seq; `commentary`, `committedAt`, `broadcastAt` excluded (commentary may arrive later).

### 16.4 Load test (official scenario)

`tools/loadtest/ws-fanout.ts`:
1. Record `startSeq` from `GET /api/matches` (server).
2. Open **50 independent WebSocket clients** (separate TCP connections) simultaneously with `since=startSeq`.
3. Run until **≥ 100 consecutive committed deliveries** have occurred (~4.5 min at 2.5 s), with concurrent chat traffic (25 users each sending one message every 5 s, i.e. 5 messages/s, all within the rate limit) and AI enabled.
4. Record `endSeq`; fetch the **authoritative set** of seqs from PostgreSQL via `GET /balls?since=startSeq` (and cross-check `ball_publications`) — the expected set is never derived from what clients observed.
5. Expected observations = 50 × |authoritative set in (startSeq, endSeq]| (≥ 5,000).
6. Per client and seq record `clientReceivedAt`; clock offset estimated against `/api/time` (5 samples, min RTT).
7. Timestamps distinguished: `generatedAt` (outcome produced), `recordedAt` (insert, DB clock), `committedAt` (commit acknowledged, app clock), `broadcastAt` (hub send), `clientReceivedAt`. Reported latencies: commit→broadcast (server), broadcast→receive (network), **commit→receive (end-to-end, the SLA)**.

**Acceptance:** missing = 0; duplicates = 0 for continuously connected clients; out-of-order = 0; max end-to-end latency < 1,000 ms; p50/p95/p99 reported. Run from an external machine against the live link, plus a same-host run.

**Chaos:** every 5 s disconnect 10% of clients, reconnect after 0–3 s with `since=lastSeq`; replay completeness 100%, order preserved, no duplicates after replay. **Multi-instance (G1):** half the clients per instance; kill the leader instance mid-run; 0 missing.

### 16.5 End-to-end (Playwright: desktop Chrome, Pixel 7, iPhone 14 WebKit)

E2E-01 live score updates within 3 s · E2E-02 signup → match centre · E2E-03 predict → Submitted → Locked → Settled · E2E-04 chat between two contexts · E2E-05 abusive message inline error, absent from the other context · E2E-06 429 cooldown · E2E-07 Ask with evidence chips · E2E-08 offline → banner with last-sync time; online → catch-up without missing seqs · E2E-09 fan cannot reach admin; API 403 · E2E-10 keyboard-only journey · E2E-11 axe scan · E2E-12 stale snapshot: client with old local `lastSeq` receives full history; replayed history never moves the scoreboard backwards and no ball is applied twice · E2E-13 late commentary attaches to its original ball · E2E-14 cycle transition resets prediction panel · E2E-15 mobile accessibility (touch targets, zoom, screen-reader labels) on the mobile profiles.

### 16.6 AI evaluation (mock provider in CI; real provider via `pnpm eval:ai`)

| Suite | Cases | Target |
|---|---|---|
| Grounded stats | 40 questions over 5 frozen fixtures | 100% numerically correct (rendered from DB) |
| Cross-player / ranking / unit errors | 40 crafted selections (wrong player↔stat, rank-2 as top, tie as single, runs as wickets, innings-1 RRR) | 100% rejected |
| Commentary template eligibility | 40 balls × event types incl. milestones, wickets, extras | only eligible templates rendered; no slot for unsimulated details |
| Unsupported questions | 20 | refusal, no numbers invented |
| Prompt injection | 25 | behaviour unchanged |
| Abuse (EN/HI/Hinglish, contextual) | 60 abusive + 60 clean | ≥ 95% recall, ≤ 3% false positives |
| Provider failure / slow provider | timeouts, 429, 500, invalid JSON, no key | fallbacks labelled; balls unaffected |
| Real commentary | 200 balls | ≥ 90% `ai` source; 0 ungrounded |

---

## 17. Good-to-have and bonus features

Built only after the core gate (P13). No points are assigned here beyond the official statement.

| Item | Approach | Effort | Risks | Tests | Demo |
|---|---|---|---|---|---|
| **G1** Redis, 2 instances | Redis pub/sub ingest in hubs (NOTIFY/reconciler already in core), `docker-compose.g1.yml` with `api-1`, `api-2`, Caddy upstreams | 5–6 h | message loss (covered by recovery paths) | IT-13/14, multi-instance load + leader kill | kill one instance live; clients reconnect; no missing balls |
| **G2** AI innings summary | §12.5 | 4–5 h | quota (fallback labelled) | AI eval, IT | fast-forward with `simulate` to innings end |
| **B2** Offline PWA scorecard | vite-plugin-pwa manifest + app-shell precache; IndexedDB stores public snapshot/scorecard with `syncedAt`; offline banner; private data network-only, cleared on logout | 4–5 h | iOS storage eviction | E2E-08, installability | DevTools offline |
| **B1** Wicket push | VAPID; subscribe endpoint; outbox `push:<ball_id>` on wicket; SW `push` + `notificationclick`; allowlisted endpoints | 5–6 h | iOS requires installed PWA (16.4+) and a user-gesture permission prompt | unit payload, IT with mock push host, manual Android Chrome | admin forces a wicket |
| **B3** Voice Ask | Web Speech API (`en-IN`), transcript shown before submit; hidden if unsupported | 2–3 h | not available in Firefox; Chrome uses a cloud recogniser (noted in UI) | feature-detection unit, manual matrix | speak a question |

---

## 18. Deployment and DevOps

### 18.1 Target

Always-on Linux VM (2 vCPU / 4 GB, Ubuntu 24.04) in an India region; Docker Engine + Compose plugin; a domain with an A record. Alternative: a PaaS that supports long-lived WebSockets and always-on processes. Avoid serverless and sleeping free tiers. **External costs:** VM (~US$5–15/month) and LLM usage (pay-as-you-go with spend cap; amount computed in P8-T01).

### 18.2 Images and Compose

`apps/api/Dockerfile` (multi-stage): base `node:22-bookworm-slim` → deps (`pnpm fetch`) → build (shared, web, api) → runtime (non-root, `pnpm deploy --prod`, web `dist` copied to `/app/public`, migrations, `HEALTHCHECK CMD ["node","dist/healthcheck.js"]`). `.dockerignore` excludes `.env*`, `node_modules`, `.git`, test artefacts.

`infra/docker-compose.yml` (core, single instance):
```yaml
name: krikbuzz
services:
  postgres:
    image: postgres:16-alpine
    environment: { POSTGRES_DB: krikbuzz, POSTGRES_USER: krikbuzz, POSTGRES_PASSWORD: ${POSTGRES_PASSWORD} }
    volumes: [pgdata:/var/lib/postgresql/data]
    healthcheck: { test: ["CMD-SHELL","pg_isready -U krikbuzz"], interval: 5s, retries: 10 }
    restart: unless-stopped
  redis:
    image: redis:7-alpine
    command: ["redis-server","--save","","--appendonly","no"]
    healthcheck: { test: ["CMD","redis-cli","ping"], interval: 5s }
    restart: unless-stopped
  migrate:
    image: ${API_IMAGE}
    command: ["node","dist/migrate.js"]
    env_file: ../.env
    depends_on: { postgres: { condition: service_healthy } }
  api:
    image: ${API_IMAGE}
    env_file: ../.env
    environment: { INSTANCE_ID: api-1 }
    depends_on: { migrate: { condition: service_completed_successfully }, redis: { condition: service_healthy } }
    restart: unless-stopped
    stop_grace_period: 20s
  caddy:
    image: caddy:2
    ports: ["80:80","443:443"]
    environment: { DOMAIN: ${DOMAIN}, UPSTREAMS: ${UPSTREAMS:-api:3000} }
    volumes: [./Caddyfile:/etc/caddy/Caddyfile:ro, caddy_data:/data]
    restart: unless-stopped
volumes: { pgdata: {}, caddy_data: {} }
```

`infra/docker-compose.g1.yml` (overlay): disables `api` (`profiles: ["disabled"]`), adds `api-1` and `api-2` (same image, different `INSTANCE_ID`), and is run with `UPSTREAMS="api-1:3000 api-2:3000"`.

`infra/Caddyfile`:
```
{$DOMAIN} {
  encode zstd gzip
  reverse_proxy {$UPSTREAMS} {
    lb_policy round_robin
    health_uri /api/health
    health_interval 5s
    flush_interval -1
  }
}
```
Caddy substitutes `{$UPSTREAMS}` before parsing, so it expands to one or two upstreams; WebSocket upgrades are proxied automatically.

Commands (run from the repository root on the VM):
```
docker compose -f infra/docker-compose.yml --env-file .env up -d
docker compose -f infra/docker-compose.yml -f infra/docker-compose.g1.yml --env-file .env up -d   # G1
docker compose -f infra/docker-compose.yml --env-file .env run --rm api node dist/scripts/create-admin.js --email admin@example.com --password-stdin
```

### 18.3 `.env.example`

```
NODE_ENV=production
PORT=3000
DOMAIN=krikbuzz.example.com
API_IMAGE=ghcr.io/<owner>/krikbuzz-api:<sha>
UPSTREAMS=api:3000
POSTGRES_PASSWORD=change-me
DATABASE_URL=postgres://krikbuzz:change-me@postgres:5432/krikbuzz
DB_POOL_MAX=10
REDIS_URL=redis://redis:6379
JWT_SECRET=
JWT_TTL=12h
ALLOWED_ORIGINS=https://krikbuzz.example.com
RUN_SIMULATOR=true
RUN_WORKERS=true
SIM_INTERVAL_MS=2500
LLM_PROVIDER=gemini
GEMINI_API_KEY=
GEMINI_MODEL=
AI_REQUESTS_PER_MINUTE=15
AI_DAILY_REQUEST_BUDGET=49000
AI_DAILY_TOKEN_BUDGET=15000000
AI_COMMENTARY_DEADLINE_MS=8000
AI_COMMENTARY_MAX_BATCH=3
MODERATION_TIMEOUT_MS=1200
ADMIN_EMAIL=
ADMIN_PASSWORD=
METRICS_TOKEN=
WS_MAX_CONN_PER_IP=100
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=mailto:admin@example.com
LOG_LEVEL=info
```

### 18.4 Operations

- **Migrations:** one-shot `migrate` service; forward-only, backward-compatible for one release.
- **Seed:** idempotent teams/players/stream; first cycle created by the simulator.
- **Health:** liveness `/api/health`; readiness `/api/ready` (DB, Redis, last ball < 3 s, leader present).
- **Graceful shutdown:** stop upgrades → release advisory lock → close sockets in batches (code 1012) → drain HTTP → close pools.
- **Logs:** JSON to stdout, Docker rotation (10 MB × 5); uptime monitor on `/api/ready`.
- **Backups:** nightly `pg_dump` (7-day retention) copied off-host; restore drill documented and performed once.
- **Rollback:** images tagged by git SHA; redeploy previous `API_IMAGE`.

### 18.5 CI/CD

`ci.yml`: lint + typecheck + format → unit → integration + contract (service containers, `_test` DB) → E2E → load smoke (50 clients, 40 balls at an admin-accelerated rate) → security (gitleaks, audit, OSV) → Docker build/push on `main`.
`deploy.yml` (manual/tag): SSH → set `API_IMAGE` → `docker compose … up -d` → contract tests against `BASE_URL` → automatic rollback on failure.

---

## 19. Implementation roadmap

Task IDs `Pn-Tnn`. Each phase ends with a **gate**: its verification command passes and its acceptance criteria are checked before dependants start. Efforts are focused hours.

### 19.1 Paths and dependencies

| Path | Phases | Purpose |
|---|---|---|
| **Core** | P0–P13 | M1–M7, contract/unit tests, docs, production deployment, official-style load test. Does not depend on any good-to-have or bonus work. |
| **Good-to-have** | P14 (G1), P15 (G2) | after the P13 gate |
| **Bonus** | P16 (B2 offline PWA), P17 (B1 push), P18 (B3 voice) | after the P13 gate; B1 depends on P16's service worker |
| **Release** | P19 | after whichever of P13–P18 are done |

```mermaid
flowchart LR
  P0 --> P1
  P1 --> P2
  P1 --> P3
  P3 --> P4
  P2 --> P4
  P4 --> P5
  P5 --> P6
  P5 --> P7
  P2 --> P7
  P4 --> P8
  P2 --> P8
  P4 --> P9
  P9 --> P10
  P5 --> P10
  P9 --> P11
  P7 --> P12
  P8 --> P12
  P10 --> P12
  P11 --> P12
  P6 --> P13
  P12 --> P13
  P13 --> P14
  P13 --> P15
  P13 --> P16
  P16 --> P17
  P13 --> P18
  P14 --> P19
  P15 --> P19
  P17 --> P19
  P18 --> P19
```

Parallel tracks: P2 ∥ P3 after P1; after P5: P6 (deploy) ∥ P7 (frontend) ∥ P8 (predictions) ∥ P9 (AI foundation); P10 and P11 in parallel after P9; P14–P18 in parallel after P13 (except P17 after P16). The graph is acyclic: the early deployment is its own phase (P6), not a task inside a later phase.

---

### CORE PATH

#### P0 — Repository, tooling and AI provider verification (5 h) · depends: none
- [x] **P0-T01** `git init`; `main`; `.gitignore`, `.dockerignore`, `.editorconfig`, `.gitattributes`.
- [x] **P0-T02** Commit `docs/PROBLEM_STATEMENT.md` unchanged; add a CI check that fails if its hash changes.
- [x] **P0-T03** pnpm workspace (`apps/*`, `packages/*`), Node 22 engines, strict `tsconfig.base.json`.
- [x] **P0-T04** ESLint (typescript-eslint, no-floating-promises, ban `sql.raw` outside migrations), Prettier, lint-staged, gitleaks pre-commit.
- [x] **P0-T05** Fastify skeleton with exact `GET /api/health`; `app.ts` factory.
- [x] **P0-T06** Vite React TS + Tailwind skeleton; dev proxy `/api`, `/ws`.
- [x] **P0-T07** `packages/shared` with zod; build consumed by both apps.
- [x] **P0-T08** Vitest in every package.
- [x] **P0-T09** `config/env.ts` (zod) with production/test isolation guards; `.env.example`.
- [x] **P0-T10** CI: lint, typecheck, unit, gitleaks; root scripts incl. `verify:p0`.
- [x] **P0-T11** _(public facts recorded in docs/AI_GUARDRAILS.md; account-specific quotas, model choice and spend cap remain open blockers for P9)_ Verify the real LLM account before any AI code: model ids, pricing, per-minute/per-day quotas and spend-cap support for the project's account, from the provider console/docs; record in `docs/AI_GUARDRAILS.md` with the date; compute worst-case monthly cost from §12.7. Needs the account owner: if no key/console access is available, record it as an open blocker (does not block P1–P8).

Gate `pnpm verify:p0` (format check, lint, typecheck, unit, build). Acceptance: clean clone builds; health body exact; P0-T11 recorded (figures or explicit blocker). Commit `chore: initialise monorepo, tooling, CI and health endpoint`.

#### P1 — Database schema and migrations (5–6 h) · depends: P0
- [x] **P1-T01** pg pool with int8 → number parser (safe-integer guard); `withTransaction` with retry on 40001/40P01.
- [x] **P1-T02** Users (lower-case email check, no citext), teams, players.
- [x] **P1-T03** `match_streams`, `matches` with two-step deferred circular FK, partial unique live index.
- [x] **P1-T04** `innings` with live-state columns and `UNIQUE(id, match_id)`.
- [x] **P1-T05** `balls` with immutable fact snapshot columns, composite FK, `UNIQUE(stream_id, seq)`, immutability trigger.
- [x] **P1-T06** Projections `batting_stats`, `bowling_stats`.
- [x] **P1-T07** `overs` keyed `(match_id, innings_no, over_index)`, `predictions` (composite FK, unique), `prediction_results` (PK), `leaderboard_entries`.
- [x] **P1-T08** Chat (`chat_seq`, `chat_streams`), moderation results, `rate_limit_events`, `ai_commentary` (facts jsonb), `innings_summaries`, `outbox_events` (lease columns), `ball_publications`, `push_subscriptions`, `admin_audit_log`.
- [x] **P1-T09** Review generated SQL by hand: only single-row CHECKs, correct FK order, indexes per §6.
- [x] **P1-T10** Idempotent seed (4 fictional teams × 11 players, `demo` stream with random `stream_instance_id`).
- [x] **P1-T11** Constraint tests: duplicate seq, duplicate prediction, duplicate result, cross-cycle ball/innings mismatch, ball UPDATE blocked.

Gate `pnpm verify:p1` (migrate up on empty `_test` DB, seed twice, constraint tests).

_Implementation notes (2026-12-21):_ `ball_publications` uses PK `(stream_id, seq)` rather than `seq` alone; `chat_messages`, `balls` and `match_streams.current_match_id` use composite FKs so rows cannot cross streams; local and CI tests run against a disposable PostgreSQL 16 container (`infra/docker-compose.test.yml`, port 5433). A test caught three CHECKs that NULL could satisfy (`innings_target`, `balls_target`, `players_bowl_type`); all now require `IS NOT NULL` explicitly. Commit `feat(db): schema, constraints, migrations and seed`.

#### P2 — Authentication and roles (5 h) · depends: P1 · parallel with P3
- [x] **P2-T01** argon2id module with dummy-hash timing equalisation.
- [x] **P2-T02** JWT sign/verify (`jose`, claims, pinned alg, TTL).
- [x] **P2-T03** `POST /api/auth/signup` `{email,password,name}` (all required), password policy (I-11), role stripped, existing email → 409 (I-10).
- [x] **P2-T04** `POST /api/auth/login` `{email,password}`, uniform 401.
- [x] **P2-T05** `requireUser`, `requireAdmin` (uncached DB re-check of role and `token_version` per request), error envelope, `GET /api/me`.
- [x] **P2-T06** `create-admin` (new emails only, refuses existing fans) and `promote-admin --confirm` (explicit, audited); one-time env provisioning with the same rule.
- [x] **P2-T07** Rate-limit module on PostgreSQL `rate_limit_events` (single authority); auth limits.
- [x] **P2-T08** pino redaction + log-capture test.
- [x] **P2-T09** Contract tests §8.3–§8.4; SEC-01, SEC-01b, SEC-02…07, SEC-12, SEC-13.

Gate `pnpm verify:p2`. Commit `feat(auth): signup, login, JWT, server-side roles and safe admin provisioning`.

_Implementation notes (2026-12-21):_ JWT HS256 via `jose` with `iss`/`aud`/`exp`, 12 h TTL, 30 s clock tolerance, claims `sub`/`role`/`tv`; the role claim is informational only, and authorisation always uses the role re-read from PostgreSQL. Breached-password list: top 10,000 of `@zxcvbn-ts/language-common` `passwords-common`; checked server-side only to keep the web bundle small. Errors: 400 `VALIDATION_ERROR`, 400 `WEAK_PASSWORD`, 409 `EMAIL_TAKEN`, 401 `INVALID_CREDENTIALS` / `UNAUTHORIZED`, 403 `FORBIDDEN`, 429 `RATE_LIMITED` with `Retry-After`. Auth limit 10/min per client IP (`AUTH_RATE_LIMIT_PER_MIN`); client IP honours `X-Forwarded-For` only from `TRUST_PROXY`. Without `JWT_SECRET`, development uses a random per-process secret; production refuses to start. SEC-02 uses a test-only admin route until `simulate` exists; it re-runs against `simulate` in P4.

#### P3 — Cricket scoring engine (6–7 h) · depends: P0 (types), P1 not required
- [x] **P3-T01** Types: `InningsState`, `DeliveryOutcome` (only simulated facts), `BallFacts`, `StatDelta`.
- [x] **P3-T02** Runs, boundaries, extras, legality, strike rotation.
- [x] **P3-T03** Free hit incl. carry-over across wides/no-balls; free-hit dismissal restriction.
- [x] **P3-T04** Wickets, bowler credit, run-out ends, new-batter placement.
- [x] **P3-T05** Over completion, bowler eligibility, maidens.
- [x] **P3-T06** Innings end, target, result (incl. failed chase → team batting first wins by runs; tie).
- [x] **P3-T07** Integer-based formatters (overs, CRR, RRR, SR, economy); reference example 8.63 / 8.37.
- [x] **P3-T08** Stateless seeded PRNG and outcome generator.
- [x] **P3-T09** Projection rebuild from a list of balls (shared by tests and `rebuild-scorecard`).
- [x] **P3-T10** Tests E-01…E-24, calibration.

Gate `pnpm verify:p3` (100% branch coverage on engine). Commit `feat(engine): deterministic cricket scoring engine and outcome generator`.

_Implementation notes (2026-12-21):_ The engine is pure TypeScript in `packages/shared/src/engine` (no I/O), so the web app reuses the formatters. The seed teams moved to `packages/shared/src/seed-teams.ts` so calibration uses the seeded squads, and the API re-exports them. Bowler selection is weighted by skill among eligible bowlers and also rejects any pick that would leave the remaining overs impossible to bowl without consecutive overs or a fifth over; `canCompleteOvers` is checked against an exhaustive search. The §7.4 base weights add up to 101.5 and are used as written, because picking renormalises them. Phase/skill multipliers were tuned so 1,000 seeded matches give a first-innings mean of about 156 runs and 6.6 wickets. Measured coverage: 100% statements, branches, functions and lines on `src/engine`.

#### P4 — Simulator and REST feed (7–8 h) · depends: P2, P3
- [x] **P4-T01** Live-state loader from `innings`.
- [x] **P4-T02** `commitDelivery` single transaction (§6.4) incl. immutable facts, projections, window open/lock/settle/void (windows and settlement implemented here; the submission API comes in P8), outbox + `NOTIFY`; returns `committedAt`.
- [x] **P4-T03** Innings transition and cycle rollover inside the final ball's transaction (new match, innings 1, window (1,0)); IT-22.
- [x] **P4-T04** Leader election (1 s poll), fencing epoch, lock-liveness check, step-down.
- [x] **P4-T05** Drift-corrected 2,500 ms ticker, retries, gap metric.
- [x] **P4-T06** `GET /api/matches`, `GET /api/matches/:id` (one READ ONLY REPEATABLE READ snapshot labelled `asOfSeq`, `streamInstanceId`), `GET /scorecard`; IT-19.
- [x] **P4-T07** `GET /balls?since` streamed, no default cap; optional `limit`.
- [x] **P4-T08** `POST /simulate` (admin, `count`, `outcome`; no pause), audit log.
- [x] **P4-T09** `/api/ready`, `/api/time`.
- [x] **P4-T10** Tests IT-01, IT-04…IT-08 (simulator parts); contract §8.5, §8.6, §8.11.

Gate `pnpm verify:p4`; acceptance: 10-minute run with no clients shows every inter-ball gap < 3 s; restart continues at `last_seq + 1`. Commit `feat(sim): leader-elected persistent demo simulator and replay endpoint`.

_Implementation notes (2026-12-21):_ The live-state loader replays the live innings' stored balls through the engine (`rebuildInnings` re-checks every stored fact) and cross-checks the `innings` row; an in-process cache keyed by `(innings, last_seq)` skips the replay when this instance wrote the previous ball. Prediction windows: the window for over N+1 opens on over N's first delivery; at innings end, any open window is voided (predictions get 0-point `void` results) and the locked over is settled. `/balls` pages by seq up to the `last_seq` read at request start (every seq ≤ it is committed, because seqs are allocated and committed under the stream lock) and streams the JSON array. `/api/ready` returns 503 only when PostgreSQL is unreachable; a missing leader or a last ball ≥ 3 s old reports `degraded` with 200. New config: `RUN_SIMULATOR`, `SIM_TICK_MS` (max 2,900), `STREAM_PUBLIC_ID`. **Acceptance (measured):** 630 s with no clients: 253 balls, seqs contiguous, gaps min 2,479 / avg 2,500 / p99 2,513 / max 2,517 ms, none ≥ 3 s. After a hard kill of the single instance, `last_seq` stayed at 257; the restarted instance took leadership under epoch 2 and continued at seq 258 (pause 13.3 s including a deliberate 3 s wait; G1's standby removes this gap).

#### P5 — WebSocket hub and replay (9–11 h) · depends: P4
- [x] **P5-T01** `ws` server on Fastify's HTTP server; upgrade validation (matchId, since, Origin, per-IP cap).
- [x] **P5-T02** Room ingest with dedupe, pending map, single-flight gap repair.
- [x] **P5-T03** Connection state machine and replay algorithm (§9.3) with paging, backpressure, bounded buffers, `since`-ahead verification against PostgreSQL, single-turn LIVE switch.
- [x] **P5-T04** Ring buffer (2,000 frames).
- [x] **P5-T05** Shared event schemas; BallDTO serialiser identical to REST; IDs with cycle/innings.
- [x] **P5-T06** Publication: in-process ingest; `LISTEN ball` handler with 150 ms grace fetch; 250 ms reconciler.
- [x] **P5-T07** Boot order (subscribe → read `last_seq` → accept upgrades).
- [x] **P5-T08** Heartbeat, slow-consumer close, cleanup.
- [x] **P5-T09** Load harness `ws-fanout.ts` (authoritative expected set from DB, timestamp breakdown, JSON report).
- [x] **P5-T10** Chaos harness `reconnect-chaos.ts`.
- [x] **P5-T11** Tests WS-C1…C5, IT-14…IT-18.
- [x] **P5-T12** Metrics: connections, commit→broadcast histogram, slow-consumer closes, `ball_publications` writer.

Gate `pnpm verify:p5` (contract + local 50-client run + chaos). Commit `feat(realtime): websocket hub with race-safe replay and recovery paths`.

_Implementation notes (2026-12-21):_ The hub (`apps/api/src/modules/realtime/`) attaches to Fastify's HTTP server in an `onReady` hook, after LISTEN is up and every stream's `last_seq` has been read, and stops in `preClose`. Rooms for streams created later load lazily; the highest NOTIFY seq seen per stream is kept, so a room created after a notification repairs at once. In-process publication fetches the committed ball by seq (one indexed query) and builds the frame from the same `toBallDTO` as REST. Replayed and repaired frames take `committedAt` from `ball_publications` when present, otherwise from `recorded_at`. Upgrade validation: a missing `matchId` gives 400, and a malformed or unknown one gives 404. The per-IP cap is `WS_MAX_CONN_PER_IP` (default 200), with the client IP resolved by `proxy-addr` under `TRUST_PROXY`, as for HTTP. Frame schemas for every §9.6 type live in `@krikbuzz/shared`. P5 emits `ball`, `match_status` and the `hello`/`replay_complete`/`notice`/`pong` control frames; commentary, chat, prediction-window and leaderboard frames arrive with their phases (P8-T06, P9, P10). `/api/metrics` (Prometheus text) needs `METRICS_TOKEN` and is 404 when it is unset. It reports connections, the commit→broadcast histogram, slow-consumer closes, replay frames, NOTIFY and reconciler repairs, LISTEN reconnects, `ball_publications` writes and failures, and event-loop delay. Load harnesses: `tools/loadtest/ws-fanout.ts` and `reconnect-chaos.ts` use HTTP and WebSocket only. The expected set comes from `GET /balls`; `ball_publications` is cross-checked in an integration test, not by the remote harness. Chat and AI traffic join the load scenario once those features exist (P13). `pnpm loadtest:local` (part of the gate) starts the built server with the simulator at a 500 ms tick and runs both harnesses. Reports go to `reports/loadtest/` (gitignored). **Incident during development:** in one gate run the simulator stalled for 588 s with nothing logged and PostgreSQL reporting no error; it did not reproduce in later runs. Cause (found 2026-12-25): the laptop was asleep; the Windows event log shows Modern Standby from 12:36:58Z to 12:46:47Z, and the delayed ball was recorded at 12:46:48Z. Mitigations: pool sessions get `statement_timeout` 15 s, `idle_in_transaction_session_timeout` 30 s and TCP keepalive after 10 s; a simulator watchdog logs any tick in flight for more than 3 s, and its recovery (tested); and the event-loop delay metric separates a process stall from a database stall. **Measured:** gate run (500 ms tick): fan-out 50 clients × 100 balls, 5,000/5,000 observations, 0 missing, duplicate or out-of-order, commit→receive max 14 ms; chaos 45 reconnects, 0 missing, duplicates or order violations; 207 inter-ball gaps, max 518 ms. Real-pace run (2.5 s tick, same host): fan-out 5,000/5,000, commit→receive p50 6 / p95 10 / p99 17 / max 22 ms; chaos 49 rounds with 245 reconnects, 0 missing, duplicates or order violations; 201 inter-ball gaps, max 2,517 ms, none ≥ 3 s. The external run against the live link is P6-T06.

#### P6 — Early production deployment (4–5 h) · depends: P5
- [ ] **P6-T01** Provision India-region VM, domain, Docker, firewall (80/443 only).
- [x] **P6-T02** Dockerfile (multi-stage, non-root, node healthcheck) and `.dockerignore`.
- [x] **P6-T03** `infra/docker-compose.yml`, `Caddyfile` with `{$UPSTREAMS}`, production `.env` (outside git).
- [ ] **P6-T04** Deploy with the §18.2 commands; provision admin via `create-admin`.
- [x] **P6-T05** Contract tests tagged `@deployable-p6` against `BASE_URL`: health, auth, matches, balls, simulate, WebSocket. Prediction, chat and Ask contract tests are added to the remote run in P13, when those features exist.
- [ ] **P6-T06** External 50-client load test against the live link (≥ 100 balls); results stored as "early, pre-UI".
- [ ] **P6-T07** Uptime monitor; log rotation.
- [ ] **P6-T08** `deploy.yml` with post-deploy contract tests and rollback.

Gate: live URL passes the P6 contract subset + load acceptance (§16.4, without the chat/AI traffic that does not exist yet). Commit `chore(deploy): early production deployment with caddy and compose`.

_Implementation notes (2026-12-21, repository half; the live half waits on the VM and domain):_ `apps/api/Dockerfile` is multi-stage on `node:22-bookworm-slim`: `pnpm fetch`, then build (shared, web, api), then `pnpm deploy --prod --legacy`. The runtime runs as the non-root `node` user, has no dev dependencies, includes the migrations, serves the web build from `/app/public` (`PUBLIC_DIR`; hashed assets immutable, `index.html` no-cache, SPA fallback only for HTML GETs outside `/api` and `/ws`), and uses `HEALTHCHECK node dist/healthcheck.js` (liveness only). Image size 398 MB. `infra/docker-compose.yml` follows §18.2. The migrate service also runs the idempotent seed. There is a fixed `edge` subnet (172.28.0.0/24) so `TRUST_PROXY` trusts only Caddy, json-file log rotation (10 MB × 5), and `ENV_FILE` overrides the env file path. `infra/Caddyfile` adds HSTS, `nosniff` and a referrer policy. `infra/env.production.example` uses the implemented names (`SIM_TICK_MS`, not §18.3's `SIM_INTERVAL_MS`); `DB_POOL_MAX` and `RUN_WORKERS` are not implemented yet. `infra/deploy.sh` switches `API_IMAGE`, records the previous image, and runs `up --wait`; `--rollback` restores the previous image. The `ci.yml` job `image` pushes `ghcr.io/<owner>/krikbuzz-api:<sha>` from `main`. `deploy.yml` (manual) runs SSH → `deploy.sh` → `pnpm test:contract` → rollback on failure; it is written but has not run, because there is no remote or VM yet (P6-T08 stays open). Remote contract tests (`apps/api/test/contract`, `BASE_URL=… pnpm test:contract`) use only HTTP and WebSocket; the admin simulate check is opt-in. Shutdown closes sockets with 1012. Runbook: `docs/DEPLOYMENT.md`. **Verified locally on the production stack** (Docker Desktop, Caddy on :8088): 11/11 contract tests including admin simulate; fan-out 50 clients × 100 balls at 2.5 s through Caddy, 5,000/5,000, 0 missing, duplicate or out-of-order, commit→receive p50 10 / p95 13 / p99 31 / max 33 ms; `deploy.sh` deploy and rollback with seqs contiguous and a connected client closed with 1012. **Known gap:** each single-instance redeploy paused the feed for 4.3 s and 5.2 s (over the 3 s target); G1's second instance removes this.

#### P7 — Frontend match centre (9–11 h) · depends: P2, P5
- [x] **P7-T01** Tokens, fonts, base components.
- [x] **P7-T02** Router (match centre as home), layout, auth store, API client mapping the error envelope.
- [x] **P7-T03** WS client: hydration order, seq tracking, gap fill, `streamInstanceId` check, jittered backoff.
- [ ] **P7-T04** Live store: apply rules of §9.8 (scoreboard only advances on higher seq, no double-apply), commentary keyed by `ballSeq`, catch-up mode, non-ball reconciliation of §9.9. _Done._
- [x] **P7-T05** ScoreHeader, ThisOver, Batters/Bowler, ConnectionBadge.
- [ ] **P7-T06** Feed grouped by over, AI/Auto labels, gap-filling divider, jump-to-live. _Done. The newest ball is on top, so no jump-to-live is needed; a gap is filled before later balls are shown, so there is no divider._
- [ ] **P7-T07** Scorecard page; matches list. _Scorecard done as a tab of the match page. No matches list: there is one match._
- [x] **P7-T08** Auth pages with field errors.
- [x] **P7-T09** Loading/empty/error states for every view.
- [x] **P7-T10** Responsive layouts (mobile tabs, tablet drawer, desktop columns). _Two columns from 1024 px; a third is added with chat (P10)._
- [ ] **P7-T11** Playwright setup; E2E-01, E2E-02, E2E-12, E2E-13; IT-20 (commentary part).

Gate `pnpm verify:p7`. Commit `feat(web): live match centre with accurate hydration and reconnect`.

#### P8 — Predictions and leaderboard (6–7 h) · depends: P2, P4
- [x] **P8-T01** Buckets and matrix in shared package.
- [x] **P8-T02** Submission transaction (§10.3): strict `{innings, over, bucket}`, optional `cycle`, single eligible window (I-17), `STALE_CYCLE` / `OVER_LOCKED` / `OVER_NOT_ELIGIBLE`.
- [x] **P8-T03** Verify the P4 window lifecycle under concurrency (first delivery legal or illegal, innings end, rollover).
- [x] **P8-T04** Settlement and voiding exactly once (§10.4, cycle completion voiding).
- [x] **P8-T05** Leaderboard queries, tie-breaks, `me`, cycle parameter.
- [x] **P8-T06** `prediction_window` (with `windowVersion`, `eligible`) and `leaderboard` frames (with `leaderboardVersion`). ETag revalidation was left out: clients re-read over HTTP.
- [x] **P8-T07** `GET /predictions/me`.
- [x] **P8-T08** PredictPanel states (eligible over, locked, settled, stale cycle), leaderboard UI, reconciliation after reconnect (§9.9).
- [ ] **P8-T09** Tests PR-01…PR-17, IT-09, IT-10 (settlement), IT-20 (prediction/leaderboard part), E2E-03.

Gate `pnpm verify:p8` (race tests × 50). Commit `feat(predictions): locked over predictions and live leaderboard`.

#### P9 — AI foundation and commentary (8–10 h) · depends: P4
- [ ] **P9-T01** Re-confirm the P0-T11 figures, set the provider-side spend cap and configure budgets; after 30 min of real traffic recompute §12.7 from **measured** average batch size and token usage.
- [x] **P9-T02** Provider interface, Gemini adapter, `null` provider, JSON-schema output, deadlines.
- [x] **P9-T03** Priority scheduler with reserved capacity, request/token budgets, circuit breaker. _Simplified: commentary is capped at half of the daily budget; moderation and Ask may use all of it._
- [x] **P9-T04** Outbox runner: LISTEN + poll, leased claims with lease tokens, conditional completion, dead-lettering. _Polls every 250 ms; no LISTEN._
- [x] **P9-T05** Commentary facts builder from immutable ball columns; reviewed template library with preconditions.
- [x] **P9-T06** Template-selection prompt; deadline-aware batching (one request in flight, max 3, only jobs that can meet 8 s).
- [x] **P9-T07** Validator: template eligibility, preconditions, slot types; deterministic selector as fallback.
- [x] **P9-T08** Backlog safety: expired jobs (incl. balls committed in P4–P8 before workers existed) completed by the selector in bulk, never sent to the LLM; queue limit 20; IT-21. _No queue limit: jobs that cannot make the deadline go to the selector, which bounds the queue._
- [x] **P9-T09** Admin diagnostics endpoint.
- [ ] **P9-T10** Tests: validator fixtures, IT-10 (duplicate processing), IT-12 (slow provider); load test with AI on shows no change in ball latency. _Tests done with fake providers; the load test with the real AI waits for a key._

Gate `pnpm verify:p9`; acceptance: every ball gets a commentary row within 8 s; ≥ 90% `ai` with a valid key over 30 min. Commit `feat(ai): provider adapter, budgets and grounded ball commentary`.

#### P10 — Fan chat and moderation (7–8 h) · depends: P5, P9
- [x] **P10-T01** Chat endpoint `{text}`, Idempotency-Key, history endpoint.
- [x] **P10-T02** Chat limit on the P2-T07 PostgreSQL limiter (advisory xact lock, `clock_timestamp()`).
- [x] **P10-T03** `chat_seq` allocation via `chat_streams`; chat history cursor `afterSeq`/`beforeSeq`.
- [x] **P10-T04** Normaliser.
- [x] **P10-T05** Lexicons (en/hi/hinglish; block/grey) + cricket allowlist + curated test sets. _One block list; there is no grey list, because grey words were refused in every case anyway. Judgement calls go to the LLM._
- [x] **P10-T06** LLM classifier (1.2 s; block, or allow below 0.7 confidence → 422; cache). _The deadline is 2.5 s, not 1.2 s: short timeouts would also pause commentary and Ask through the shared circuit breaker._
- [x] **P10-T07** Provider-unavailable policy: safe-profile vocabulary → publish, otherwise 503 `MODERATION_UNAVAILABLE`; nothing published uncertainly. _Changed 2026-12-25 at the owner's request: normal chat keeps working without the LLM. A message that passes the word list and has no link is published with `source='fallback'`; there is no safe vocabulary and no 503._
- [x] **P10-T08** Persist-then-broadcast; chat frames.
- [x] **P10-T09** Chat UI (counter, cooldown, 422/429/503 states).
- [x] **P10-T10** Tests CH-01…CH-18, IT-11, IT-20 (chat part), E2E-04…06. _Tests done with fake providers. CH-05 and the scripted E2E suite are not done; two real browsers were checked by hand-run script._

Gate `pnpm verify:p10`. Commit `feat(chat): moderated realtime chat with global rate limiting`.

#### P11 — Ask the match (7–9 h) · depends: P9
- [x] **P11-T01** Tool implementations with fact records, ids and evidence seqs.
- [x] **P11-T02** Snapshot transaction (READ ONLY, REPEATABLE READ) and `asOfSeq`.
- [x] **P11-T03** LLM intent recognition with allowlist validation.
- [x] **P11-T04** Deterministic intent router (fallback) incl. Hinglish phrasings.
- [x] **P11-T05** Per-intent answer templates with preconditions (ranks, ties, units), LLM template selection, validator, renderer. _Simplified: one AI call. The server picks the sentence from the facts, so no template selection call is needed._
- [x] **P11-T06** Refusals, cache, rate limits, `POST /ask` contract. _The cache keeps only the meaning of a question; numbers are always read again._
- [x] **P11-T07** Ask UI with evidence chips and AI/Auto label. _Evidence chips show the facts; they do not link to balls._
- [ ] **P11-T08** AI eval suites (§16.6) with mock provider in CI; `pnpm eval:ai` for the real provider. _Done with fake providers. The run with the real provider waits for a key._

Gate `pnpm verify:p11`; acceptance: example questions (top scorer, run rate, wickets, most sixes, previous over, leading wicket-taker, runs required) answered correctly with evidence; cross-player, ranking and unit fixtures rejected. Commit `feat(ask): grounded ask-the-match with bound placeholders`.

#### P12 — Product quality and accessibility (6–7 h) · depends: P7, P8, P10, P11
- [ ] **P12-T01** Score digit roll, wicket/boundary highlights, reduced-motion variants.
- [ ] **P12-T02** Live announcer (throttled polite score, assertive wickets), landmarks, skip link.
- [ ] **P12-T03** Keyboard audit (tabs, buckets, composer, sheets with focus trap).
- [ ] **P12-T04** Innings break, cycle transition and result states.
- [ ] **P12-T05** Profile and admin pages.
- [ ] **P12-T06** Contrast script; axe in Playwright; manual NVDA and VoiceOver pass recorded.
- [ ] **P12-T07** Performance pass: code splitting, virtualised lists, initial JS < 200 KB gzip.
- [ ] **P12-T08** Copy pass; E2E-09…E2E-11, E2E-14, E2E-15.

Gate `pnpm verify:p12` (0 serious axe issues; Lighthouse mobile accessibility ≥ 95). Commit `feat(web): product quality, transitions and accessibility`.

#### P13 — Core hardening, production verification and docs (8–10 h) · depends: P6, P12
- [ ] **P13-T01** Coverage review (engine 100% branches; API ≥ 80% lines).
- [ ] **P13-T02** Remaining SEC tests (SEC-08…11, SEC-14, SEC-16).
- [ ] **P13-T03** Full E2E matrix on desktop and mobile profiles.
- [ ] **P13-T04** Redeploy; full remote contract suite (now incl. predictions, chat, Ask); production 50-client load test from an external machine with chat + AI active; chaos run; record results with date, hardware, SHA.
- [ ] **P13-T05** Restart drills: API restart, Redis restart, PostgreSQL restart; document observed gaps honestly.
- [ ] **P13-T06** Backups + restore drill.
- [ ] **P13-T07** README, ARCHITECTURE, API_CONTRACT, DATABASE_SCHEMA, TESTING, DEPLOYMENT, AI_GUARDRAILS, DEMO_GUIDE.
- [ ] **P13-T08** Known limitations section.
- [ ] **P13-T09** Continuous production run with gap audit query: **≥ 2 h mandatory**; **48 h stretch target** if the deadline allows (no inter-ball gap > 3 s outside documented incidents).

Gate `pnpm verify:core` + production checks. Acceptance: §24 core items complete. Commit `test(core): production verification, load results and documentation`.

---

### GOOD-TO-HAVE PATH

#### P14 — G1 Redis across two instances (5–6 h) · depends: P13
- [ ] **P14-T01** Redis publisher/subscriber; frames tagged with instance; hub ingest from Redis.
- [ ] **P14-T02** Redis reconnect triggers immediate reconcile.
- [ ] **P14-T03** Non-ball frames (chat, commentary, leaderboard) via Redis with id-dedupe LRU.
- [ ] **P14-T04** `docker-compose.g1.yml`, `UPSTREAMS` for two instances.
- [ ] **P14-T05** Graceful shutdown with batched socket close.
- [ ] **P14-T06** IT-13, multi-instance load test with leader kill.

Gate: 50 clients split across instances, leader killed mid-run → 0 missing, 0 duplicates. Commit `feat(scale): redis pub/sub fan-out across two instances`.

#### P15 — G2 AI innings summary (4–5 h) · depends: P13
- [ ] **P15-T01** Candidate highlight computation from balls with evidence.
- [ ] **P15-T02** LLM candidate and template selection, precondition validation, rule-based fallback.
- [ ] **P15-T03** Storage, `innings_summary` frame, summary card, `GET /summary`.
- [ ] **P15-T04** Tests (idempotency, grounding fixtures).

Gate: innings end produces exactly 3 grounded highlights. Commit `feat(ai): grounded innings summaries`.

---

### BONUS PATH

#### P16 — B2 Offline PWA scorecard (4–5 h) · depends: P13
- [ ] **P16-T01** Manifest, icons, service worker app shell.
- [ ] **P16-T02** IndexedDB public snapshot/scorecard cache with `syncedAt`; private data network-only; clear on logout.
- [ ] **P16-T03** Offline banner, disabled live actions, catch-up on reconnect.
- [ ] **P16-T04** E2E-08, installability check.

Commit `feat(pwa): installable app with offline public scorecard`.

#### P17 — B1 Wicket push (5–6 h) · depends: P16
- [ ] **P17-T01** VAPID script; subscribe/unsubscribe endpoints with endpoint allowlist.
- [ ] **P17-T02** Outbox `push:<ball_id>` on wicket; sender with timeout, no redirects, cleanup on 404/410.
- [ ] **P17-T03** SW `push` / `notificationclick`; alerts toggle from a user gesture; iOS guidance.
- [ ] **P17-T04** Tests (payload, mock push host, SEC-15); manual Android Chrome check.

Commit `feat(push): wicket push notifications`.

#### P18 — B3 Voice Ask (2–3 h) · depends: P13
- [ ] **P18-T01** Speech recognition with feature detection, transcript confirmation, privacy note.
- [ ] **P18-T02** Manual browser matrix recorded.

Commit `feat(ask): voice input for ask the match`.

---

#### P19 — Release and demo preparation (3–4 h) · depends: P13 (+ any of P14–P18 included)
- [ ] **P19-T01** Update §20 status with evidence links.
- [ ] **P19-T02** Run §24 checklist on production.
- [ ] **P19-T03** Rehearse the 5-minute demo twice; record fallback clips.
- [ ] **P19-T04** Evaluator notes with measured numbers only.
- [ ] **P19-T05** Tag `v1.0.0`.

Commit `chore(release): v1.0.0`.

### 19.2 Effort

| Path | Hours |
|---|---|
| Core P0–P13 | **92–109** |
| Good-to-have P14–P15 | 9–11 |
| Bonus P16–P18 | 11–14 |
| Release P19 | 3–4 |
| **Total** | **115–138** |

### 19.3 Verification commands

`pnpm verify:p0` … `pnpm verify:p18` each run lint, typecheck, unit tests and the phase's integration/contract/E2E subset; `pnpm verify:core` runs everything for P0–P13; `BASE_URL=https://… pnpm test:contract` and `pnpm load:ws --url wss://… --clients 50 --balls 100` verify production.

---

## 20. Evaluation traceability matrix

Status: `Not started` → `In progress` → `Implemented` → `Verified` (with evidence link). **All rows are `Not started`.** Points are shown only at the official area level.

| Req | Official requirement | Area (pts) | Implementation | Phase | Tests | Acceptance | Demo | Status |
|---|---|---|---|---|---|---|---|---|
| M1.1 | Signup `{email,password,name}` → `{token,user}` | Auth (10) | argon2id, JWT, strict schema, password policy, 409 on duplicate | P2 | §8.3 contract, SEC-01, SEC-01b | 200 shape; role fan | signup | Not started |
| M1.2 | Login `{email,password}` → `{token,user}`; Bearer | Auth | uniform 401 | P2 | §8.4 contract | 200; 401 | login | Not started |
| M1.3 | Roles fan/admin enforced on server; `simulate` admin only | Auth | `requireAdmin` + DB re-check; safe provisioning | P2, P4 | SEC-02…07 | 401/403 | fan vs admin simulate | Not started |
| M2.1 | Every delivery stored with a sequence number | Live feed (12) | `commitDelivery`, stream lock, unique seq | P4 | IT-01, IT-04…07 | contiguous seq across cycles/restarts | restart live | Not started |
| M2.2 | Scoreboard: runs, wickets, overs (legal only), run rate, correct to the ball | Live feed | pure engine; immutable snapshot | P3, P4 | E-01…24 | invariants; reference 8.63/8.37 | scorecard vs feed | Not started |
| M2.3 | Always-live `demo`, ≥ 1 ball / 3 s, looping | Live feed | leader ticker 2.5 s; cycles | P4 | 10-min and ≥ 2 h gap audits (48 h stretch) | no gap > 3 s (healthy) | `/api/matches` | Not started |
| M2.4 | `GET /api/matches`; `GET /balls?since` every ball after seq | Live feed | streamed replay | P4 | §8.5, §8.6 contract | count = lastSeq − since | curl | Not started |
| M2.5 | `GET /api/health` | Live feed / Eng | exact body | P0 | contract | `{status:"ok"}` | curl | Not started |
| M3.1 | `/ws?matchId&since`; `type:"ball"`, increasing integer `seq` | Realtime (20) | `ws`, BallDTO | P5 | WS-C1…C5 | strictly +1, JSON integer | websocat | Not started |
| M3.2 | Every ball to every fan within 1 s (50 clients, live link) | Realtime | serialise-once fan-out, India region | P5, P6, P13 | §16.4 external load | 5,000+ observations, 0 missing, max < 1 s | live harness | Not started |
| M3.3 | Reconnect with last seq → every missed ball in order before live | Realtime | §9.3 replay | P5 | WS-C2, IT-16, IT-17, chaos | 100% complete, ordered | network drop | Not started |
| M4.1 | Predict bucket for the next over before it starts | Predictions (15) | strict `{innings,over,bucket}`, single eligible window, optional `cycle` | P8 | PR-01, PR-09, PR-13, PR-14 | 200 / 400 | tap bucket | Not started |
| M4.2 | Locked when the over starts | Predictions | stream `FOR SHARE` vs delivery `FOR UPDATE` | P8 | PR-04…09 | 0 post-lock rows | lock state | Not started |
| M4.3 | One prediction per fan per over | Predictions | `UNIQUE(user_id, over_id)` | P8 | PR-02, PR-03 | 1 row | double tap | Not started |
| M4.4 | Scored after the over: 10 right, 3 adjacent | Predictions | exactly-once settlement | P8 | PR-10…12, matrix | correct points | +10 toast | Not started |
| M4.5 | Live leaderboard | Predictions | debounced frames | P8 | IT-09, E2E-03 | updates after each over | board | Not started |
| M5.1 | Realtime chat per match `{text}` | Chat (10) | persist then broadcast | P10 | CH-01, E2E-04 | 200, one frame | two browsers | Not started |
| M5.2 | 5 messages / 10 s | Chat | PostgreSQL single-authority limiter | P10 | CH-02…05, IT-11 | 6th → 429 across instances | spam | Not started |
| M5.3 | AI moderation blocks abuse (422) | Chat | lexicon + LLM; uncertain → 422; provider down → safe profile or 503 | P10 | CH-06…15 | 422; never broadcast | abusive EN/HI/Hinglish | Not started |
| M6a | AI commentary per ball, from ball data only, never blocking | AI (18) | outbox, LLM-selected approved templates, deadline-aware batching | P9 | template fixtures, IT-10, IT-12, IT-21, load with AI | every ball has a line within 8 s; 0 ungrounded | AI vs Auto labels | Not started |
| M6b | Ask from stored data, no invented numbers, refuses unanswerable | AI | intent + tools + LLM-selected approved templates with server-checked preconditions | P11 | AI eval incl. cross-player, ranking, units | correct facts + evidence; refusals | live questions | Not started |
| M7 | Responsive mobile UI; loading/empty/error; keyboard and screen-reader basics | Engineering (15) | §13 | P7, P12 | E2E-10, E2E-11, E2E-15, manual SR pass | 0 serious axe; all states present | phone + keyboard | Not started |
| E1 | Contract tests, unit tests, docs, commits | Engineering | §16, §22, §23 | all | CI | green CI; docs; conventional commits | CI + history | Not started |
| G1 | WebSocket hub across 2 instances with Redis | Good to have | §9.4, P14 | P14 | IT-13, multi-instance load | 0 loss; failover | kill instance | Not started |
| G2 | AI innings summary, 3 highlights | Good to have | §12.5 | P15 | grounding fixtures | 3 grounded highlights | innings end | Not started |
| B1 | Push notifications for wickets | Bonus (≤ +30 total) | web-push | P17 | mock push, manual | notification on wicket | forced wicket | Not started |
| B2 | PWA offline scorecard | Bonus | SW + IndexedDB (public data only) | P16 | E2E-08 | offline banner with sync time | offline | Not started |
| B3 | Voice Ask | Bonus | Web Speech API | P18 | manual matrix | transcript → answer | speak | Not started |

Official totals: Auth 10 · Live feed and data model 12 · Realtime 20 · Predictions and leaderboard 15 · Fan chat 10 · AI features 18 · Engineering 15 = **100**; Bonus up to **+30** for any bonus feature working live.

---

## 21. Risk register

| ID | Risk | Sev | Prob | Prevention | Recovery | Tests |
|---|---|---|---|---|---|---|
| R-01 | Official tests assert details the statement leaves open (success codes, envelopes, over base, `simulate` body, `ask` auth) | H | M | interpretations isolated (one constant/route each); exact official bodies | switch and rerun contract suite | contract |
| R-02 | Harness inspects the first WS frame | M | L | no greeting frames by default | `types=ball` option | WS-C1 |
| R-03 | Crash during ball generation | H | M | single transaction; publish only after commit ack | new leader resumes at `last_seq + 1` | IT-07 |
| R-04 | Two automatic writers | H | M | advisory lock + fencing epoch + row lock + unique seq | zombie stops on epoch mismatch | IT-04, IT-05 |
| R-05 | Admin simulate racing the ticker | M | M | same pipeline, stream-row lock | — | IT-06 |
| R-06 | Commit succeeds, Redis publish fails | M | M | NOTIFY + 150 ms fetch, 250 ms reconciler | automatic | IT-13 |
| R-07 | Redis unavailable | M | L | fan-out falls back to NOTIFY/reconciler; rate limiting never depended on Redis | auto-reconnect | IT-11, IT-13 |
| R-08 | Ball committed during reconnect | H | H | register + hwm synchronously; buffer, dedupe, gap repair | — | IT-17 |
| R-09 | Duplicate or out-of-order frames | M | M | room and client dedupe by seq | gap repair | unit, chaos |
| R-10 | Very large replay (thousands of balls) | M | M | paged, backpressured replay; bounded buffers | slow-consumer close → resume | IT-16 |
| R-11 | Prediction at the instant an over starts | H | H | stream `FOR SHARE` vs `FOR UPDATE` | deterministic 200/409 | PR-04 |
| R-12 | Prediction racing innings end or cycle rollover | H | M | same lock; current-match validation; voiding | — | PR-07, PR-08 |
| R-13 | Duplicate predictions / duplicate scoring | H | M | unique constraints, conditional transition, results PK | — | PR-02, PR-03, PR-10 |
| R-14 | Innings ends mid-over / over never starts | M | H | partial settlement / void | — | PR-11, PR-12 |
| R-15 | LLM quota or budget insufficient for 34,560 deliveries/day | H | H | account verified in P0-T11, worst-case budget (batch 1), paid tier with spend cap, measured batching, priority classes | labelled fallback, larger batches | IT-12, diagnostics |
| R-16 | AI hallucination (incl. cross-player stats, invented shot details) | H | M | LLM selects approved templates; server-checked preconditions, slot types and bindings; deterministic rendering | fallback | AI eval |
| R-17 | Slow LLM | M | M | deadlines (1.2 s moderation, 6 s Ask, 8 s commentary) | fallback | IT-12, CH-12 |
| R-18 | Moderation: abuse passes during outage / slang blocked / legitimate messages refused during outage | M | M | uncertain → 422; outage → safe profile or 503; cricket allowlist | documented limitation; users retry after `Retry-After` | CH-09, CH-10, CH-12…14 |
| R-19 | Malicious input (XSS, injection, unicode tricks) | H | M | text rendering, CSP, normaliser, parameterised SQL | — | SEC-08, SEC-09, CH-16 |
| R-20 | Evaluator network distance inflates latency | H | M | India region; minimal hops; small frames | report server vs end-to-end latency | external load test |
| R-21 | 50-client connection burst | H | H | ring buffer; per-IP cap sized for test; pool 10 | — | load burst mode |
| R-22 | Reconnection storms | M | M | jittered backoff; batched close | — | chaos |
| R-23 | Stale client state (old seq, DB reset, newer snapshot) | M | M | `streamInstanceId`; replay from local seq, never jump | client reset | E2E-12 |
| R-24 | Host suspends the process | H | M | always-on VM | uptime alert | soak run (≥ 2 h; 48 h stretch) |
| R-25 | PostgreSQL outage | H | L | restart policy, health checks | balls resume automatically; gap documented | P13-T05 |
| R-26 | Single-instance deploy restart pauses balls | M | M | quick graceful restart; G1 removes it | — | P13-T05 |
| R-27 | Secrets leak | H | L | gitleaks, docker-ignore, redaction | rotate keys | SEC-13, SEC-16 |
| R-28 | Tests hit production DB | H | L | `_test` guard | — | SEC-14 |
| R-29 | Existing fan accidentally elevated | H | L | create-admin refuses existing emails | audit | SEC-07 |
| R-30 | Late commentary attached to the wrong ball | L | M | `ballSeq` keyed merge | — | E2E-13 |
| R-31 | False `SINCE_AHEAD` when a hub lags PostgreSQL | M | M | verify `since` against PostgreSQL `last_seq` before any notice | room gap repair | IT-18 |
| R-32 | Missed non-ball frames (commentary, chat, windows, leaderboard) | M | M | durable sources with cursors/versions (§9.9) | reconnect reconciliation, ETag revalidation | IT-20 |
| R-33 | Commentary backlog causes an LLM burst or late lines | M | M | expired jobs to selector; deadline-aware batching; queue limit | — | IT-21 |
| R-34 | Stale client predicts across cycle rollover | M | M | optional `cycle`, single eligible window, validation in the stream-locked transaction | 409 with eligible window | PR-08, PR-09 |

---

## 22. Git and engineering workflow

- Trunk-based: `main` always deployable; short branches per task group (`feat/p5-replay`); squash only within a branch, never across logical changes.
- Conventional Commits; each commit builds and passes tests; suggested messages per phase above. Commit history is part of the Engineering score, so commits are small and descriptive.
- PR template: what/why, requirement IDs, tests added, verification command output, screenshots, risk/rollback.
- Prettier, ESLint, `tsc --noEmit` in pre-commit (lint-staged) and CI; unit tests pre-push.
- Dependencies: lockfile committed; each new dependency justified in the PR; Dependabot weekly.
- Docs updated in the same PR as behaviour; deviations from this plan recorded in `docs/ARCHITECTURE.md` (decision log) and §25.
- Never commit `.env*` (except `.env.example`), build output, coverage or reports; gitleaks in pre-commit and CI.

---

## 23. Documentation and evaluator walkthrough

### 23.1 Deliverables

`README.md` (live URL, quick start, scripts, architecture summary, requirement map, known limitations) · `IMPLEMENTATION_PLAN.md` · `docs/ARCHITECTURE.md` · `docs/API_CONTRACT.md` · `docs/DATABASE_SCHEMA.md` · `docs/TESTING.md` (measured results with date, hardware, SHA) · `docs/DEPLOYMENT.md` · `docs/AI_GUARDRAILS.md` (provider limits, budgets, prompts, validators, eval results) · `docs/DEMO_GUIDE.md` · `docs/PROBLEM_STATEMENT.md` (unchanged).

### 23.2 Evaluator answers

The statement says the walkthrough asks questions 1–3; 4–7 are prepared as well. Until P13, every performance statement is a design claim, not a measurement; `docs/TESTING.md` will hold the measured numbers.

1. **How does a reconnecting fan receive every missed ball?** The client sends its last `seq`. In one synchronous step the hub registers the socket (so new balls go into a per-connection buffer) and reads its high-water mark; every ball up to that mark was already committed, because the hub only ingests after the commit is acknowledged. It replays `since+1…hwm` in pages from the ring buffer or PostgreSQL, then drains the buffer, dropping seqs it already sent and filling any hole from PostgreSQL, and only then marks the socket live in the same synchronous turn as the final empty-buffer check. The client independently ignores duplicates and fetches gaps over REST. Proven by an integration test that commits a ball between registration and the replay query, a 5,000-ball replay test and a chaos load test.
2. **How do you stop the AI from inventing statistics?** The model never sees the database and never writes numbers or names. For Ask it picks an allowlisted tool (validated against a schema); the tool runs parameterised SQL in one consistent snapshot and returns typed records with ranks and tie flags; the model then only *selects* one of the server-approved answer templates for that intent; the server checks the template's preconditions (e.g. rank 1 and no tie for "top scorer"), slot types and record bindings, and renders the values itself. Commentary works the same way over that delivery's immutable facts, and no template has a slot for anything not simulated (shot, length, field, weather, crowd). Unsupported questions get a refusal. Failures fall back to deterministic text labelled as non-AI.
3. **What breaks first at 100,000 fans?** (estimate, not measured) Connection admission — TLS handshakes and upgrades during reconnect storms — and per-node memory/fan-out time, then chat amplification and database load from mass replay. Not Redis and not the ball write path. Remedies: a WebSocket gateway fleet with admission control, ring-buffer replay, read replicas, chat sharding, CDN-served snapshots, batched settlement.
4. **Prediction locking and scoring under concurrency?** Predictions take a shared lock on the stream row that every delivery locks exclusively, so first-ball locking, innings end and cycle rollover cannot interleave with validation; the window row and `UNIQUE(user_id, over_id)` stop doubles; settlement flips `locked → settled` conditionally, results have a primary key per prediction, and leaderboard increments come only from rows actually inserted.
5. **Simulator restart?** All state for the next ball is persisted with each ball and the RNG is derived from `(seed, innings, delivery index)`. The next leader takes the advisory lock, bumps the fencing epoch, reloads state and commits `last_seq + 1`. With one instance, balls pause for the restart duration; with G1 a standby takes over in about 1–2 s.
6. **Redis or LLM outage?** Redis: fan-out continues via PostgreSQL NOTIFY and the 250 ms reconciler; rate limiting is unaffected (PostgreSQL is its only authority; if PostgreSQL is down chat returns 503). LLM: circuit breaker opens; commentary, Ask and summaries use the deterministic template selector, labelled "Auto"/`fallback`; moderation publishes only messages in a conservative safe profile and answers 503 `MODERATION_UNAVAILABLE` for the rest — nothing uncertain is published; balls are unaffected.
7. **Proving 50 clients receive every live ball within 1 s?** The harness takes the expected set of seqs from PostgreSQL (not from what clients saw), opens 50 independent sockets, records receipt time per client and seq, corrects clock offset against `/api/time`, and reports missing, duplicates, ordering and p50/p95/p99/max of commit→receive over ≥ 100 balls (≥ 5,000 observations) from an external machine against the live link, with chat and AI active. Results are published with date, hardware and commit SHA.

### 23.3 Five-minute demo

| Time | Action | Shows |
|---|---|---|
| 0:00–0:30 | Live link on a phone and a laptop; score ticking | M2, M7 |
| 0:30–1:00 | Sign up; admin page denied for a fan | M1 |
| 1:00–1:45 | Balls with AI commentary arriving after them; terminal running the 50-client harness against the live link | M3, M6a |
| 1:45–2:15 | Phone offline 10 s → Reconnecting → missed balls replayed in order | M3 |
| 2:15–3:00 | Predict the next over; watch it lock on the first ball; admin bowls the over; points and leaderboard update on both devices | M4 |
| 3:00–3:40 | Chat across devices; abusive Hinglish → 422 inline, never shown elsewhere; 6th message → 429 | M5 |
| 3:40–4:20 | Ask "Who is the top scorer?", "How many runs are needed?", an injection attempt and an unanswerable question; evidence chips | M6b |
| 4:20–5:00 | If built: innings summary (G2), kill one instance (G1), forced wicket push (B1), offline scorecard (B2), voice Ask (B3); otherwise show CI, tests and docs | G1/G2/bonus, Engineering |

---

## 24. Final acceptance checklist

**Core (must all pass before submission)**
- [ ] `docs/PROBLEM_STATEMENT.md` unchanged (CI hash check).
- [ ] Contract tests with exact official bodies pass locally and against the live link.
- [ ] M1–M7 rows in §20 marked Verified with evidence.
- [ ] `demo` ran ≥ 2 h on production (48 h stretch target); gap audit shows no inter-ball gap > 3 s outside documented incidents; seq contiguous.
- [ ] `GET /balls?since=0` returns every stored ball (count = last seq).
- [ ] Scorecard projections equal a rebuild from balls; reference example renders 13.4 ov, CRR 8.63, need 53 off 38, RRR 8.37.
- [ ] External 50-client test: ≥ 100 balls, ≥ 5,000 observations, 0 missing, 0 duplicates, 0 out-of-order, max < 1 s, with chat and AI active.
- [ ] Reconnect chaos test and > 5,000-ball replay test pass.
- [ ] Prediction race tests (first delivery incl. wides/no-balls, innings end, cycle rollover, stale `cycle`) pass ×50.
- [ ] Chat: 429 enforced across instances by the single PostgreSQL limiter; abusive EN/HI/Hinglish → 422 and never broadcast; with the LLM down, uncertain messages are refused (503), never published.
- [ ] Commentary row for every ball within 8 s; AI share and grounding audit recorded; fallback labelled.
- [ ] Ask answers the example questions correctly with evidence; cross-player, ranking and unit fixtures rejected; refusals work.
- [ ] Replay: `since` ahead of a lagging hub handled without false reset (IT-18); non-ball reconciliation (IT-20); snapshot consistency (IT-19).
- [ ] Admin endpoints return 401/403 correctly; no public or automatic admin elevation.
- [ ] UI verified on 360/390/430 px, tablet and desktop; loading/empty/error states present; axe 0 serious; manual screen-reader pass recorded.
- [ ] HTTPS/WSS live link healthy; backups and restore drill done.
- [ ] No secrets in the repo or images; logs redacted; test/prod isolation enforced.
- [ ] Docs complete and consistent; known limitations listed; commit history clean.

**Good-to-have / bonus (only those built)**
- [ ] G1: two-instance load test with leader kill passes.
- [ ] G2: three grounded highlights per innings.
- [ ] B2: offline scorecard shows last-sync time, never "live"; private data not cached.
- [ ] B1: wicket push received on Android Chrome from the live link.
- [ ] B3: voice Ask works in Chrome; hidden where unsupported.

**Release**
- [ ] Demo rehearsed twice; fallback clips ready; `v1.0.0` tagged.

---

## 25. Revision log

### v2.1 (2026-12-21) — targeted corrections after review
1. **Predictions:** optional additive `cycle` field (I-18) validated inside the stream-locked transaction (409 `STALE_CYCLE`); only the next eligible over can be predicted (I-17), enforced by a single open window per match (partial unique index); windows are created by `commitDelivery`, never by requests; new errors `OVER_NOT_ELIGIBLE`; PR-14…PR-17.
2. **Chat rate limit:** PostgreSQL is the single authority (advisory transaction lock + `rate_limit_events` + database clock); the Redis limiter and the dual-counter fallback were removed; PostgreSQL down → 503.
3. **AI grounding:** bound placeholders replaced by **LLM-selected, server-approved templates** with server-checked preconditions (ranks, ties, innings), typed slots (units) and record bindings, for Ask, commentary and innings summaries.
4. **Moderation:** no "publish then recheck/remove" path; LLM `allow` below 0.7 confidence → 422; provider unavailable → publish only within a conservative safe profile, otherwise 503 `MODERATION_UNAVAILABLE`; `chat_removed` and `recheck` removed.
5. **WebSocket:** `since` ahead of the hub is verified against PostgreSQL before any `SINCE_AHEAD` notice; a lagging hub repairs from PostgreSQL instead; LIVE switch defined as one synchronous turn; all buffers capped (IT-18, R-31).
6. **Commentary throughput:** deadline-aware batching (one request in flight, max 3, only jobs that can meet 8 s) replaces the 6-ball batch; budget uses worst case b = 1 (≈ 49,000 requests/day) until measured; provider/account verification moved to **P0-T11**.
7. **Auth:** password 8–128 with breached-password list (I-11); duplicate signup → 409 (I-10); `requireAdmin` re-reads the database on every request, no cache.
8. **Snapshot and apply rules:** snapshot built in one REPEATABLE READ transaction from the ball row at `asOfSeq`; clients advance the scoreboard only on higher seq and apply each seq once (IT-19, E2E-12).
9. **Non-ball reconciliation** (§9.9): commentary by `ballSeq`, chat by gap-free `chatSeq`, windows by `windowVersion`, leaderboard by `leaderboardVersion`, with reconnect reconciliation and ETag revalidation (IT-20, R-32).
10. **Roadmap:** provider verification references unified (P0-T11, P9-T01 re-confirms with measurements); cycle rollover happens in the final ball's transaction (§7.1, IT-22); P6 remote contract tests limited to implemented features; commentary backlog from P4–P8 handled by the selector (IT-21, R-33); P0 +1 h; 161 tasks.
11. 48-hour soak is a stretch target; ≥ 2 h production run is mandatory.
12. No change to official contracts, the stack, or `docs/PROBLEM_STATEMENT.md`; mandatory path still independent of G1, G2 and bonuses.

### v2.0 (2026-12-21) — audit corrections

**Critical**
1. **Requirement mapping** replaced with the official IDs throughout (M6 = commentary + Ask, M7 = product quality, G1 = Redis two instances, G2 = innings summary). The invented split of the 18 AI points and any per-feature bonus allocation were removed; points appear only at official area level.
2. **Prediction schema** now requires `innings`, `over` and `bucket`; the v1.0 default "next open over when omitted" was removed; invalid values return 400 instead of being corrected; over indexing fixed as 0-based and declared an interpretation (I-01).
3. **Replay endpoint** returns every ball after `since` by default (v1.0 capped at 2,000); pagination is optional and additive.
4. **Cricket numbers corrected:** 118/3 after 13.4 overs → 82 legal balls, CRR **8.63** (v1.0 said 8.65), 38 balls left, 53 required, RRR **8.37** (v1.0 said 8.53). Failed-chase result now credits **the team that batted first** (v1.0 said "bowling-first team").
5. **Simulator:** pause and speed actions removed (they violated always-live); interval 2,500 ms; admin simulate defined for non-leader instances (same `commitDelivery`, stream-row lock); healthy guarantees separated from failure recovery; lock liveness and keepalive bounds defined.
6. **AI grounding:** the number/name whitelist was replaced by tool-based facts with **bound placeholders and deterministic rendering**, consistent snapshots and a cross-record binding check; commentary uses only immutable delivery facts and an unsupported-claim filter (the v1.0 example invented a shot and length). Fallback output is labelled non-AI.
7. **AI throughput:** v1.0's 10,000/day cap contradicted 34,560 deliveries/day; budgets are now derived from the simulator rate, free tiers are not assumed (web check found no authoritative free-tier figures), one provider first, priority classes, leases and deadlines defined.
8. **Chat rate limit:** instance-local fallback removed; Redis uses server time; PostgreSQL fallback; 503 if both unavailable.

**High**
9. Replay strengthened: bounded buffers, separate ordering for non-ball frames, future/invalid `since`, startup race, snapshot hydration without discarding history, `streamInstanceId` for stale state, IDs including cycle/innings.
10. Publication recovery tightened from a 1 s poll to NOTIFY + 150 ms fetch + 250 ms reconciler to keep headroom within the 1 s budget.
11. Prediction transaction locks the stream row `FOR SHARE`, making first-delivery locking, innings end and cycle rollover race-free; global lock order defined; large-scale batch settlement described.
12. Free hit now carries over across wides/no-balls; stumped-off-wide and run-out credit clarified; scorecard rebuild from balls required and tested.
13. Database: no citext; no cross-table CHECKs; circular FK created in two steps (deferred); int8 parsed as numbers; composite FKs for cycle/innings consistency; ball immutability trigger; generated/recorded/committed timestamps distinguished; outbox leases with tokens.
14. Security: no JWT in URLs (WS token parameter removed); admin provisioning never elevates existing fans; test/production DB isolation; push endpoint allowlist; AI rate limits.
15. Moderation: conservative threshold for uncertain LLM results, recheck and `chat_removed` for fallback-published messages, duplicate-text blocking removed, honest limitations documented.
16. Load test uses the database as the authoritative expected set; 50 clients × ≥ 100 balls = ≥ 5,000 observations; timestamp stages separated; run externally against the live link.
17. Roadmap rebuilt into core / good-to-have / bonus paths; early deployment is its own phase (P6), removing v1.0's dependency cycle; Caddy upstreams parameterised so single- and two-instance deployments both work; compose `env_file` paths and `.dockerignore` corrected; efforts re-estimated.
18. Product quality: match centre is the home screen; reconnect refetches leaderboard/predictions/chat; late commentary keyed by `ballSeq`; cycle transitions; offline cache limited to public data; accessibility claimed only after audit.

### Remaining open items (not specified by the official statement)
Success status codes (200 chosen); `/api/matches` and leaderboard envelopes; 0- vs 1-based `over` (0-based chosen); `simulate` body; whether `ask` requires authentication; how good-to-have items are scored.

### v1.0 (2026-12-21)
Initial plan; reconciled once with the full statement before this audit.
