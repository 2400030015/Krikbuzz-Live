# Krikbuzz Live

Real-time cricket match centre with AI: a live ball-by-ball feed, WebSocket fan-out with replay, over predictions with a live leaderboard, moderated fan chat, AI commentary and "Ask the match".

- Official problem statement: [`docs/PROBLEM_STATEMENT.md`](docs/PROBLEM_STATEMENT.md). This file is immutable; a check fails if it changes.
- Implementation plan: [`IMPLEMENTATION_PLAN.md`](IMPLEMENTATION_PLAN.md)
- AI provider capacity and guardrails: [`docs/AI_GUARDRAILS.md`](docs/AI_GUARDRAILS.md)

## Status

Phase 0 (repository and tooling) only. So far there is only a health endpoint, `GET /api/health` → `{"status":"ok"}`, and a placeholder web shell.

## Requirements

- Node.js ≥ 22.12
- pnpm 10 (`npm i -g pnpm@10`)

## Workspace

| Package            | Path              | Purpose                                                              |
| ------------------ | ----------------- | -------------------------------------------------------------------- |
| `@krikbuzz/api`    | `apps/api`        | Fastify 5 API (WebSocket hub, simulator and workers in later phases) |
| `@krikbuzz/web`    | `apps/web`        | React 19 + Vite + Tailwind 4 SPA                                     |
| `@krikbuzz/shared` | `packages/shared` | zod schemas and types shared by API and web                          |

## Scripts

```sh
pnpm install
pnpm dev:api          # API on http://localhost:3000
pnpm dev:web          # web on http://localhost:5173 (proxies /api and /ws)
pnpm verify:p0        # statement check, format, build, lint, typecheck, unit tests
```

Copy `.env.example` to `.env` for local settings. Never commit `.env`.
