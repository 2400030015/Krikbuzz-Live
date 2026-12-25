# Krikbuzz Live

A live cricket match centre: every ball on every phone in well under a second, a feed that catches up after a lost connection without missing a ball, over predictions, fan chat, and AI that can only state facts from the stored match.

**Live:** https://krikbuzz-dundi.duckdns.org (match `demo`, a new ball about every 2.5 seconds, day and night)

| Read next                                      | What it holds                                                         |
| ---------------------------------------------- | --------------------------------------------------------------------- |
| [Architecture](docs/ARCHITECTURE.md)           | How a ball travels, the data model, failure cases, limits             |
| [Requirement audit](docs/AUDIT.md)             | Every line of the problem statement with its proof and honest status  |
| [Walkthrough](docs/WALKTHROUGH.md)             | A five-minute demo and answers to the three evaluation questions      |
| [AI guardrails](docs/AI_GUARDRAILS.md)         | Why the AI cannot invent a number, and what the free Gemini plan does |
| [Deployment](docs/DEPLOYMENT.md)               | The server, step by step                                              |
| [Problem statement](docs/PROBLEM_STATEMENT.md) | The official text; a check fails if it changes                        |

## What it does

- **Opening.** A short 3D film (it can be skipped, plays once per visit, and is left out for people who asked for less motion), then log in, sign up, continue with Google, or just watch.
- **Live feed.** Each delivery is stored once with a sequence number that has no gaps. The scoreboard is calculated from legal balls only.
- **Realtime.** A WebSocket sends every ball to every fan. A client reconnects with its last `seq` and gets the missed balls first, in order.
- **Predictions.** One pick per fan for the next over, locked by its first ball. 10 points for the right range, 3 for the one next to it, with a live leaderboard.
- **Chat.** Five messages per 10 seconds, a word list in English, Hindi and Hinglish, then an AI check. Abuse gets HTTP 422 and is never shown.
- **AI.** A line for every ball, "Ask the match", and three highlights when an innings ends. The label says **AI** or **Auto**, so nobody has to guess.
- **Extras.** Installable app with an offline scorecard, wicket notifications, and asking by voice.
- **Demos without logging in.** "Demo user" makes a fresh fan account in one tap. "Demo admin" opens the admin controls on a practice match in that browser only, so the real match stays admin only.
- **Admin page.** An admin can bowl the next ball, or choose its result, at `/admin`. The server checks the role on every request.
- **Two servers.** Redis carries balls and chat between two API servers, and either can take over the match.

## Results

Measured on 25 December 2026. Nothing here is an estimate.

| Check                                                                    | Result                                                                                  |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| 50 clients on the live link, 100 balls                                   | 5,000 of 5,000 delivered in order, slowest 290.5 ms after the commit                    |
| 4,000 clients on one laptop, one server process, 8 balls                 | 32,000 of 32,000 delivered in order, slowest 153 ms                                     |
| Two servers on one laptop, 25 clients each                               | Every ball in order on both, slowest 63 ms                                              |
| The server that runs the match killed                                    | The other took over; the longest gap between two balls was 1.8 s                        |
| Tests                                                                    | 150 shared, 194 server, 54 web, 202 with a real database, all passing                   |
| Contract tests on the live link                                          | 15 passed. The admin check was skipped there; the same action was done by hand as admin |
| Contract tests against the production build, run locally                 | 16 of 16, the admin check included                                                      |
| axe-core on every tab and on sign up (phone and desktop, dark and light) | No WCAG 2.2 A or AA violations found                                                    |

Two earlier runs from a laptop on weak Wi-Fi missed the one-second limit. They are described in the [audit](docs/AUDIT.md#earlier-slow-runs), along with what has not been tried yet.

## Good to know

- **The AI runs on Gemini's free plan**: 15 requests a minute and 500 a day. It is asked about wickets, fours and sixes only; other balls get a ready-made line that is just as true. Once the day's quota is gone, everything still works and is labelled "Auto". [Details and measurements](docs/AI_GUARDRAILS.md#what-the-free-gemini-plan-means).
- **Asking by voice** uses the browser's own speech recognition. Chrome sends the audio to Google to turn it into text. The button is hidden where the browser cannot do it.
- **Wicket notifications** last 3 hours, because the demo match never ends. On an iPhone, the site has to be added to the home screen first.

## Run it

You need Node.js 22.12 or newer, pnpm 10 and Docker.

```sh
pnpm install
pnpm db:test:up        # PostgreSQL on port 5433, Redis on port 6380
pnpm --filter @krikbuzz/shared build
export DATABASE_URL=postgres://krikbuzz:krikbuzz_local_only@localhost:5433/krikbuzz_test
pnpm --filter @krikbuzz/api db:migrate && pnpm --filter @krikbuzz/api db:seed
RUN_SIMULATOR=true pnpm dev:api    # http://localhost:3000
pnpm dev:web                       # http://localhost:5173, in a second terminal
```

Everything works without an AI key. Settings are described in [`infra/env.production.example`](infra/env.production.example). Never commit a filled `.env`.

```sh
pnpm test                                        # unit tests
pnpm test:int                                    # with the real database and Redis; empties the test database
BASE_URL=https://<host> pnpm test:contract       # the official contract against any server
pnpm loadtest:fanout --base https://<host> --clients 50 --balls 100
```

| Folder            | What is in it                                                        |
| ----------------- | -------------------------------------------------------------------- |
| `apps/api`        | Fastify 5: API, WebSocket hub, ball simulator, AI, notifications     |
| `apps/web`        | React 19, Vite, Tailwind 4: the installable web app                  |
| `packages/shared` | Cricket rules and the message shapes that both sides use             |
| `infra`           | Docker Compose, Caddy (HTTPS), deploy, rollback and watchdog scripts |
| `tools`           | Load tests                                                           |
