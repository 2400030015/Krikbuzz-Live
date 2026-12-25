# Requirement audit

Checked on 25 December 2026 against every line of [the problem statement](PROBLEM_STATEMENT.md).

- **Tested** means an automated test or a recorded measurement covers it, and passed on that day.
- **Live** means it is on https://krikbuzz-dundi.duckdns.org, version `0e8d771`, with two API servers on one machine.

**Added later:** the demo user and demo admin buttons are live. The demo admin runs a practice match in the browser and sends nothing to the server; a demo user is a normal fan and is refused `/simulate` (403). The opening film and the login-first start are live (`apps/web/test/App.test.tsx`, and played on the live site in Chrome at phone and desktop size). Google sign-in is built and tested with a stand-in for Google's keys (`google.int.test.ts`), but **switched off until a client id is set, and not yet tried with a real Google account**.

Tests named below are in `apps/api/test/integration` unless another path is given. "Contract" is `apps/api/test/contract/remote.contract.test.ts`.

## Contract

| Line                                                        | Tested | Live | Proof                                                                                                                                        |
| ----------------------------------------------------------- | ------ | ---- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/health` → `{"status":"ok"}`                       | Done   | Done | Contract, exact match                                                                                                                        |
| `POST /api/auth/signup`, `/login` → `{token, user}`, Bearer | Done   | Done | Contract, `auth.int.test.ts`                                                                                                                 |
| `GET /api/matches`                                          | Done   | Done | Contract                                                                                                                                     |
| `GET /api/matches/:id/balls?since=` → every ball after seq  | Done   | Done | Contract, `matches-api.int.test.ts`                                                                                                          |
| `/ws?matchId=&since=`, `"type":"ball"`, increasing `"seq"`  | Done   | Done | Contract, `ws.int.test.ts` WS-C1 to C5                                                                                                       |
| `POST /predictions {innings, over, bucket}`                 | Done   | Done | `predictions.int.test.ts` PR-01. Contract, also on the live link                                                                             |
| `GET /leaderboard`                                          | Done   | Done | As above                                                                                                                                     |
| `POST /chat {text}`                                         | Done   | Done | `chat.int.test.ts`. Contract, also on the live link                                                                                          |
| `POST /ask {question}` → `{"answer"}`                       | Done   | Done | `ask.int.test.ts`. Contract, also on the live link                                                                                           |
| `POST /simulate`, admin only                                | Done   | Done | No login gives 401 and a fan 403, also live. A real admin bowled four chosen balls on the live site: each is stored, and in the admin record |

## Mandatory

| Requirement                                        | Tested     | Live       | Proof                                                                                                                                                                                                       |
| -------------------------------------------------- | ---------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Demo match, a ball at least every 3 s, forever     | Done       | Done       | Contract "at least one new ball within 3 s". A new match starts by itself                                                                                                                                   |
| **M1** Sign up, log in, roles on the server        | Done       | Done       | SEC-01 to SEC-13. Fan and admin roles both used on the live site                                                                                                                                            |
| **M2** Stored balls with seq, correct scoreboard   | Done       | Done       | IT-19: 100 snapshots during play each equal the stored ball. Cricket rules: `packages/shared` tests                                                                                                         |
| **M3** Every fan within 1 second                   | Done       | Done       | Live link, 50 clients, 100 balls: 5,000 of 5,000 in order, slowest 290.5 ms. See "Earlier slow runs" below                                                                                                  |
| **M3** Replay in order before live balls           | Done       | Done       | IT-14 to IT-18, one with more than 5,000 missed balls; contract WS-C2                                                                                                                                       |
| **M4** Locking, one pick per over, 10 and 3 points | Done       | Done       | PR-02 to PR-04 and PR-08 (races), "awards 10, 3 and 0"                                                                                                                                                      |
| **M4** Live leaderboard                            | Done       | Done       | "sends window and leaderboard frames after the ball that caused them"                                                                                                                                       |
| **M5** Realtime chat, 5 per 10 s                   | Done       | Done       | "counts one limit for all servers, even for 30 requests at once"                                                                                                                                            |
| **M5** AI moderation, 422                          | Done       | Done       | `chat.int.test.ts`; the real model judged 4 of 4 test messages correctly (small sample)                                                                                                                     |
| **M6a** One AI line for every ball, never blocking | **Partly** | **Partly** | Every ball gets one line from its own data, and nothing waits for it. On the free Gemini plan the AI chooses only some lines, for wickets, fours and sixes. The rest are chosen by rule and labelled "Auto" |
| **M6b** Ask: from stored data, refuses the rest    | Done       | Done       | `ask.int.test.ts`: totals compared with the raw balls, hostile AI replies, refusals                                                                                                                         |
| **M7** Responsive mobile interface                 | Done       | Done       | No sideways scrolling at 320, 375 and 1280 px. Seen on the live site at phone width                                                                                                                         |
| **M7** Loading, empty and error states             | Done       | Done       | `apps/web/test/screens.test.tsx`                                                                                                                                                                            |
| **M7** Keyboard and screen-reader basics           | Done       | Done       | axe-core: no WCAG 2.2 A or AA violations on any tab. Keyboard: skip link, arrow keys on the tabs, Ask. **Not tried with a real screen reader**                                                              |

## Good to have

| Requirement                          | Tested | Live | Proof                                                                                                                                                                                                                                                                                 |
| ------------------------------------ | ------ | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **G1** Two servers with Redis        | Done   | Done | `extras.int.test.ts`. Two local servers with 25 clients each: every ball in order, slowest 63 ms. One killed: 1.8 s longest gap. Live: of 50 connected clients, 25 were on each server. Stopping a server was tried locally only                                                      |
| **G2** Innings summary, 3 highlights | Done   | Done | `extras.int.test.ts` compares them with the scorecard. Live highlights appeared at the end of an innings, and the top scorer matched the scorecard. They were chosen by rule, because the day's free Gemini quota was used up. **The real model choosing them has not been seen yet** |

## Bonus

| Requirement                        | Tested | Live   | Proof                                                                                                                                            |
| ---------------------------------- | ------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Push notifications for wickets     | Done   | Done   | `extras.int.test.ts`. Live: a real wicket ("N. Fernandes run out, CCH 182/6") was shown by Chrome on Windows. **Not tried on a phone**           |
| Installable app, offline scorecard | Done   | Done   | Live site in real Chrome: opened with the network off, showing the score, the scorecard and "Offline, last updated at". **Not tried on a phone** |
| Voice "Ask the match"              | Partly | Partly | `apps/web/test` with a simulated microphone. **Not tried with a real microphone**                                                                |

## Earlier slow runs

Two runs of 100 balls on the live address, on the morning of 25 December and with the old server in Hong Kong, delivered all 5,000 messages but **missed the one-second limit**: the slowest took 12.1 s and 5.4 s. The server had sent each ball within 16 ms. The laptop running the test was losing about 4% of its packets on the way to its own Wi-Fi router, so that is the likely cause, not a proven one. After the move to India, every run passed: 100, 25 and 15 balls on the earlier version (135.5, 130 and 77.5 ms), 12 and 100 balls on `6f8f685` (61 and 290.5 ms), 20 balls on `7af0f41` (245.5 ms), 12 balls on `615bfb0` (295 ms), and 12 balls on `0e8d771` (360.5 ms).

## Still open

1. Run the admin contract check on the live link. The other 15 checks passed there, and the same admin action was done by hand on the admin page.
2. Try voice, installing, offline use and alerts on a real phone.
3. See the real Gemini model choose innings highlights, once the daily quota starts again.
4. A paid Gemini plan would close M6a fully. Until then it stays "Partly" by choice.
