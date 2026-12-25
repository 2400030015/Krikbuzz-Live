# Architecture

```mermaid
flowchart LR
  F[Fans: web app] -->|HTTPS and WSS| C[Caddy]
  C --> A1[API server 1]
  C --> A2[API server 2]
  A1 <-->|pub/sub| R[(Redis)]
  A2 <-->|pub/sub| R
  A1 --> P[(PostgreSQL)]
  A2 --> P
  A1 -.-> G[Gemini]
  A1 -.-> W[Browser push services]
  A2 -.-> G
  A2 -.-> W
```

Both API servers run the same program. One of them bowls the balls: whichever holds a lock in PostgreSQL. The app also runs as a single server without Redis; the mandatory features do not depend on the second one. Dotted lines are optional: when Gemini or a push service is slow or gone, balls are not affected.

## How a ball travels

1. The simulator picks the outcome of the next delivery, using the cricket rules in `packages/shared/src/engine`.
2. **One database transaction** stores the ball with `seq = last seq + 1`, the new score, the batting and bowling figures, the state of the prediction window, and a job for the commentary. Either all of it exists or none of it.
3. After the commit, the server sends the ball to its own fans and publishes it on Redis for the other server's fans.
4. If Redis is down, PostgreSQL's `NOTIFY` delivers it. If that is lost too, a check every 250 ms compares the last `seq` and fetches what is missing. A ball is only ever sent on when every ball before it has been.
5. Commentary, notifications and highlights follow on their own time. Nothing waits for them.

Code: `modules/sim/commit.ts`, `modules/realtime/hub.ts`, `room.ts`, `bus.ts`.

## How a fan catches up

The client connects to `/ws?matchId=demo&since=<last seq>`.

1. The server first adds the connection to the match, so new balls are kept aside for it from that instant.
2. Then it notes the newest ball already sent, and sends everything between `since` and that ball. The last 2,000 balls come from memory, older ones from the database in pages of 500.
3. Then it sends the balls kept aside, dropping any `seq` already sent.

Registering before reading is what closes the gap: a ball bowled during the catch-up is either in the replay or in the kept-aside list, never in neither. The client checks too: it ignores repeats, and asks over HTTP if a number is ever missing (`apps/web/src/live/connection.ts`).

## Data

| Table                                       | Why it matters                                                                              |
| ------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `balls`                                     | One row per delivery. `(stream_id, seq)` is unique, and rows cannot be changed or deleted   |
| `innings`, `batting_stats`, `bowling_stats` | The scorecard, updated in the same transaction. Tests rebuild it from the balls and compare |
| `overs`                                     | Each over's prediction window: open, locked, settled or void                                |
| `predictions`                               | Unique per fan and over, so a double pick is refused by the database itself                 |
| `chat_messages`, `moderation_results`       | Every message with the decision about it, also refused ones                                 |
| `outbox_events`, `ai_commentary`            | Commentary jobs and their results, with where each line came from                           |
| `innings_summaries`                         | Three highlights per innings, each with the balls that prove it                             |
| `push_subscriptions`                        | Browser addresses for alerts, without an account                                            |

## Choices, and what they cost

| Choice                                              | Reason                                                | Cost                                                                                                   |
| --------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| PostgreSQL holds the truth, Redis only speeds it up | Losing Redis loses nothing that is stored             | While Redis is down, a chat message reaches the other server's fans only when they reload or reconnect |
| The AI picks from true options instead of writing   | It cannot state a wrong number, however it is tricked | Lines are less varied than free text                                                                   |
| Rate limits are counted in PostgreSQL               | One count for all servers                             | One short transaction per message                                                                      |
| Plain WebSocket messages                            | The official tests and any client can read them       | We wrote reconnecting ourselves                                                                        |
| One virtual machine                                 | Enough for the measured load, and simple to run       | If the machine fails, the site is down. Two servers on it cover a crash of the app, not of the machine |

## When something fails

| What fails                      | What fans see                                                                |
| ------------------------------- | ---------------------------------------------------------------------------- |
| Their network                   | The saved score with "Offline, last updated at", then every missed ball      |
| The server that runs the match  | A pause of about two seconds, then the other one continues (measured: 1.8 s) |
| Redis                           | Balls still arrive in under a second (tested)                                |
| Gemini, or its daily quota ends | Ready-made lines and rule-based answers, labelled "Auto"                     |
| The feed stops                  | A watchdog on the machine restarts the servers                               |
| PostgreSQL                      | No new balls until it is back. Docker restarts it                            |

## Security

- Passwords are hashed with argon2id. The role is read from the database on each request, never from the token or the request body.
- Google sign-in: the server checks Google's signature, that it was issued for this site, that it is still valid and that the email is verified. An account made with a password is never joined to a Google one, because sign-up does not check who owns an address.
- Sign up, log in, chat, Ask and alerts have rate limits. WebSocket connections are limited per address and checked for their origin.
- SQL always uses parameters. Chat and names are shown as text, never as HTML.
- Only Caddy is reachable from the internet. The alert address a browser sends must belong to a known push service, so it cannot be used to reach something inside our network.
- Secrets live only in the server's `.env`. CI scans each push for secrets.
