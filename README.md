<div align="center">

<a href="https://krikbuzz-dundi.duckdns.org"><img src="docs/images/intro.webp" width="800" alt="The opening film: floodlights come on, a ball runs down the pitch, the stumps shatter, and a scoreboard spells Krikbuzz"></a>

# Krikbuzz Live

**A cricket match that never ends, and a match centre that never misses a ball.**

[![Checks](https://github.com/2400030015/Krikbuzz-Live/actions/workflows/ci.yml/badge.svg)](https://github.com/2400030015/Krikbuzz-Live/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-0f4335)
![Tests](https://img.shields.io/badge/tests-600_passing-0f4335)
![Slowest ball](https://img.shields.io/badge/slowest_ball,_50_fans-290.5_ms-f9ac2b)

### [▶ Walk into the stadium](https://krikbuzz-dundi.duckdns.org)

No sign-up needed. There is a new ball every 2.5 seconds, day and night.

[Play](#-the-toss-play-with-it-now) · [Look](#-the-highlights-reel) · [How it works](#-behind-the-stumps-how-it-works) · [Be the evaluator](#-the-third-umpire-you-ask-we-answer) · [Results](#-the-scorecard-measured-not-promised) · [Honest gaps](#-the-replay-screen-what-is-not-perfect) · [Run it](#-net-practice-run-it-yourself)

</div>

---

## 🪙 The toss: play with it now

You won the toss. What do you want to be?

<table>
<tr>
<td width="50%" valign="top">

### 🏏 A fan

1. Open the [live site](https://krikbuzz-dundi.duckdns.org) and tap **Demo user**. You get your own fan account in one tap.
2. Guess the runs in the next over.
3. Say something in the chat.
4. Ask the match: _"Who is the top scorer?"_

</td>
<td width="50%" valign="top">

### 🧢 The one who bowls

1. Open the [demo admin](https://krikbuzz-dundi.duckdns.org/demo/admin).
2. Tap **Six**. Then **Wicket**.
3. Watch the plates turn.

It is a practice match in your browser. The real match listens only to a real admin.

</td>
</tr>
</table>

### Five dares

Open one, try it on the live site, and see if we keep our word.

<details>
<summary><b>🚇 Dare 1: go into a tunnel</b></summary>
<br>

Turn on airplane mode for 20 seconds, then turn it off.

**You should see:** the saved score with "Offline, last updated at…", then "Catching up", then every ball you missed, in order.

</details>

<details>
<summary><b>🔮 Dare 2: make the AI guess</b></summary>
<br>

Ask: _"Who will win?"_

**You should see:** a polite no. The match knows only the balls already bowled, and it says so.

</details>

<details>
<summary><b>🗳️ Dare 3: vote twice</b></summary>
<br>

Pick a range for the next over, then try to pick again.

**You should see:** no second pick. The database itself refuses it, even if 20 requests arrive at the same moment.

</details>

<details>
<summary><b>📣 Dare 4: shout in the chat</b></summary>
<br>

Send six messages in ten seconds.

**You should see:** the sixth one waits, with a countdown. Try an abusive word too: it is refused before anyone else can see it.

</details>

<details>
<summary><b>🕵️ Dare 5: listen to the wire</b></summary>
<br>

On the live site, open the browser console (F12) and paste this. It joins the match five balls in the past:

```js
const { matches } = await (await fetch('/api/matches')).json();
const ws = new WebSocket(`wss://${location.host}/ws?matchId=demo&since=${matches[0].lastSeq - 5}`);
ws.onmessage = (m) => {
  const ball = JSON.parse(m.data);
  if (ball.type === 'ball') console.log(ball.seq, ball.description);
};
```

**You should see:** the five old balls at once, then live ones, and never a gap in the numbers.

```text
7369 K. Routray to A. Velankar, no run. MNK 22/0.
7370 K. Routray to A. Velankar, no run. MNK 22/0.
7371 K. Routray to A. Velankar, six. MNK 28/0.
```

</details>

---

## 🎬 The highlights reel

<table>
<tr>
<td align="center" width="25%"><img src="docs/images/live.webp" width="200" alt="Live scoreboard: Highland Hawks 100 for 5, need 53 from 37 balls"><br><b>Live</b><br>Plates turn like a ground's own board</td>
<td align="center" width="25%"><img src="docs/images/demo-admin.webp" width="200" alt="Moving picture: an admin bowls a six, a wicket and a four, and the scoreboard answers each time"><br><b>Demo admin</b><br>Six, wicket, four</td>
<td align="center" width="25%"><img src="docs/images/scorecard.webp" width="200" alt="Scorecard with batters, dismissals, extras and bowlers"><br><b>Scorecard</b><br>Opens without network too</td>
<td align="center" width="25%"><img src="docs/images/ask.webp" width="200" alt="Ask the match answers: D. Negiwal is the top scorer with 41 runs from 24 balls"><br><b>Ask the match</b><br>With the proof under the answer</td>
</tr>
</table>

<details>
<summary><b>The full squad: every feature</b></summary>

| Player                 | What it does                                                                                         |
| ---------------------- | ---------------------------------------------------------------------------------------------------- |
| 🎥 **Opening film**    | A 3D film that plays once a visit. Skip it any time. People who ask for less motion never see it     |
| 🔴 **Live feed**       | Each ball is stored once, with a number that has no gaps. Overs count legal balls only               |
| ⚡ **Realtime**        | A WebSocket brings every ball to every fan. After a lost connection, the missed ones come first      |
| 🎯 **Predictions**     | One pick per over, locked by its first ball. 10 points for the right range, 3 for the one next to it |
| 🏆 **Leaderboard**     | Moves by itself when an over ends                                                                    |
| 💬 **Chat**            | Five messages per 10 seconds. A word list in English, Hindi and Hinglish, then an AI check           |
| 🤖 **Commentary**      | One line for every ball, labelled **AI** or **Auto**, so nobody has to guess                         |
| ❓ **Ask the match**   | By typing or by voice. Answers come from the stored balls, or it says it cannot know                 |
| ✨ **Innings summary** | Three highlights when an innings ends, each linked to the balls that prove it                        |
| 🔔 **Wicket alerts**   | Reach you with the tab closed. They last 3 hours, because this match never ends                      |
| 📴 **Offline**         | Install it like an app. The scorecard opens with no network                                          |
| 🧢 **Admin**           | Bowls the next ball, or chooses its result, at `/admin`. The server checks the role on every request |
| 👯 **Two servers**     | Redis links them. If the one running the match dies, the other takes over                            |

</details>

---

## 🧤 Behind the stumps: how it works

### The one idea

Every ball gets a number, and no number is ever skipped. So a phone only has to remember **one number** to know exactly what it missed.

<div align="center">
<img src="docs/images/catch-up.svg" width="800" alt="Moving picture: the server bowls numbered balls, the phone loses network after ball 6900, comes back, receives 6901 to 6905 in order, and continues live">
</div>

### One ball, start to finish

```mermaid
flowchart LR
  S([🎲 Simulator<br>every 2.5 s]) --> T[(One transaction<br>ball, score, figures,<br>prediction lock)]
  T -->|saved first| H{{WebSocket hub}}
  H --> F1[📱 Fans here]
  H -->|Redis| H2{{Other server}} --> F2[📱 Fans there]
  T -.->|later, never waited for| A[🤖 Commentary]
  T -.-> N[🔔 Wicket alerts]
  T -.-> I[✨ Highlights]
```

A ball is **saved, then sent**. If the AI is slow, asleep or gone, the ball has already landed on your phone.

### Out of the tunnel, step by step

```mermaid
sequenceDiagram
  participant P as 📱 Your phone
  participant S as Server
  participant D as Stored balls
  P->>S: Connect. My last ball was 6900
  Note over S: First: put new balls aside for this fan
  S->>D: What came after 6900?
  D-->>S: 6901 to 6905
  S-->>P: 6901, 6902, 6903, 6904, 6905
  S-->>P: 6906 (put aside meanwhile, no repeats)
  Note over P,S: Live again
```

Why put balls aside **before** reading the old ones? Otherwise, a ball bowled in between would be in neither pile. Code: [`hub.ts`](apps/api/src/modules/realtime/hub.ts), [`connection.ts`](apps/web/src/live/connection.ts).

### The life of a prediction

| When                                   | The pick for that over is | What it means                          |
| -------------------------------------- | ------------------------- | -------------------------------------- |
| The over before it starts              | 🟢 **Open**               | One pick per fan                       |
| Its first ball is bowled               | 🔒 **Locked**             | Too late, for everyone at once         |
| The over ends, or the innings does     | 🏁 **Settled**            | 10, 3 or 0 points, and the board moves |
| The innings ends before the over began | ⚪ **Void**               | No points, no harm                     |

A pick and the first ball lock the same row in the database, so one of them is always clearly first.

<details>
<summary><b>How the AI is kept on a lead</b></summary>
<br>

**The AI never writes a number or a sentence. It only chooses.**

|            | Our code                                                  | The AI                           |
| ---------- | --------------------------------------------------------- | -------------------------------- |
| Commentary | Prepares lines that are all true for this ball            | Returns the id of one            |
| Ask        | Gets the numbers with SQL and writes the sentence         | Says what kind of question it is |
| Highlights | Works out up to ten facts, with the balls that prove them | Returns three ids                |

An id we did not offer is thrown away. The worst a trick question can get is a true answer to a different question. More: [AI guardrails](docs/AI_GUARDRAILS.md).

</details>

<details>
<summary><b>Tech stack, and why</b></summary>

| Part            | Choice                                              | Reason                                                      |
| --------------- | --------------------------------------------------- | ----------------------------------------------------------- |
| Web             | React 19, Vite, Tailwind 4, Zustand, TanStack Query | Small, fast, and works offline                              |
| 3D film         | three.js, loaded only when the film plays           | Nobody downloads it when it does not play                   |
| API             | Node 22, Fastify 5, plain WebSockets                | Any client can read the messages, also the official tests   |
| Data            | PostgreSQL holds the truth                          | One transaction per ball: all of it is saved, or none of it |
| Between servers | Redis                                               | Speed only. Losing it loses no ball                         |
| AI              | Gemini                                              | Optional. Everything works without a key                    |
| Shared rules    | One TypeScript cricket engine                       | The server and the demo admin use the same rules            |

</details>

---

## 🙋 The third umpire: you ask, we answer

Think of your own answer first. Then open ours.

<details>
<summary><b>What breaks first at 100,000 fans?</b></summary>
<br>

Sending. One process sends to its fans one after another, so the last fan waits for all the others.

- **Measured:** 4,000 fans on one process, slowest ball 153 ms.
- **Estimate, not measured:** one process passes one second somewhere around 30,000 fans. So 100,000 need at least four, better eight, on several machines. The Redis link is already built for that.
- **Not the problem:** storing balls. That is one small transaction every 2.5 seconds, however many fans there are.

</details>

<details>
<summary><b>Can a fan make themselves admin?</b></summary>
<br>

No. A `role` in the sign-up body is ignored. The server reads the role from the database on every request, not from the token.

</details>

<details>
<summary><b>Two servers: who bowls?</b></summary>
<br>

Whoever holds a lock in PostgreSQL. When that server was killed in a test, the other one took over, and the longest gap between two balls was 1.8 seconds.

</details>

<details>
<summary><b>What if Redis dies in the middle of an over?</b></summary>
<br>

Balls still arrive in under a second. PostgreSQL's own `NOTIFY` carries them, and a check every 250 ms fetches anything that was missed. Chat reaches the other server's fans when they reload or reconnect.

</details>

<details>
<summary><b>What if the AI quota runs out?</b></summary>
<br>

Nothing stops. Ready-made lines and rule-based answers take over, and the label changes from **AI** to **Auto**.

</details>

More questions and a five-minute demo: [Walkthrough](docs/WALKTHROUGH.md).

---

## 📊 The scorecard: measured, not promised

Measured on 25 December 2026.

| Test                                                | Balls delivered, in order | Slowest      |
| --------------------------------------------------- | ------------------------- | ------------ |
| **50 fans on the live link, 100 balls**             | **5,000 of 5,000**        | **290.5 ms** |
| 4,000 fans, one server process on a laptop, 8 balls | 32,000 of 32,000          | 153 ms       |
| Two servers on a laptop, 25 fans each               | All, on both              | 63 ms        |

```text
The limit in the problem statement   ████████████████████████████████████████  1000 ms
Slowest ball, 50 fans, live link     ████████████                               290 ms
Slowest ball, 4,000 fans, laptop     ██████                                     153 ms
```

| Quality                  | Result                                                                                  |
| ------------------------ | --------------------------------------------------------------------------------------- |
| Tests                    | 600 passing: 150 shared, 194 server, 54 web, 202 with a real database                   |
| Official contract, live  | 15 passed. The admin check was skipped there; the same action was done by hand as admin |
| Official contract, local | 16 of 16                                                                                |
| Accessibility (axe-core) | No WCAG 2.2 A or AA violations found on any tab, phone and desktop, dark and light      |

<details>
<summary><b>The problem statement, line by line</b></summary>

| Area                        | Points | Status                                                                      |
| --------------------------- | ------ | --------------------------------------------------------------------------- |
| Auth and roles              | 10     | ✅ Live                                                                     |
| Live feed and data model    | 12     | ✅ Live                                                                     |
| Realtime                    | 20     | ✅ Live                                                                     |
| Predictions and leaderboard | 15     | ✅ Live                                                                     |
| Fan chat                    | 10     | ✅ Live                                                                     |
| AI features                 | 18     | 🟡 Live. On the free plan, the AI chooses only some of the commentary lines |
| Engineering                 | 15     | ✅ Tests, documents, automatic checks on every push                         |
| Bonus                       | +30    | ✅ Wicket alerts, offline scorecard and voice are live                      |

The proof for each line, and what has not been tried, is in the [requirement audit](docs/AUDIT.md).

</details>

---

## 📺 The replay screen: what is not perfect

We would rather tell you than have you find out.

- 🟡 **Not every line is chosen by AI.** Gemini's free plan allows 500 requests a day, and a day has about 34,000 balls. So the AI is asked only about wickets, fours and sixes while somebody is watching. The rest get a ready-made line that is just as true.
- 🟡 **Not tried yet:** a real phone, a real microphone and a real screen reader.
- 🟡 **Without the AI, chat has only its word list.** Abuse without a listed word can get through until the quota is back.
- 🟡 **One machine.** Two servers run on it, which covers a crash of the app but not of the machine.
- 🟡 **Two early test runs were too slow.** They ran over weak Wi-Fi. Every run since the move to India has passed. [The full story](docs/AUDIT.md#earlier-slow-runs).

---

## 🥅 Net practice: run it yourself

You need Node.js 22.12 or newer, pnpm 10 and Docker. No AI key is needed.

```bash
pnpm install
pnpm db:test:up                              # PostgreSQL and Redis in Docker
pnpm --filter @krikbuzz/shared build
export DATABASE_URL=postgres://krikbuzz:krikbuzz_local_only@localhost:5433/krikbuzz_test
pnpm --filter @krikbuzz/api db:migrate && pnpm --filter @krikbuzz/api db:seed
RUN_SIMULATOR=true pnpm dev:api              # the API, on port 3000
pnpm dev:web                                 # in a second terminal: http://localhost:5173
```

<details>
<summary><b>Run the tests</b></summary>

```bash
pnpm test                                    # unit tests
pnpm test:int                                # with a real database; empties the test database
BASE_URL=https://<host> pnpm test:contract   # the official contract, against any server
pnpm loadtest:fanout --base https://<host> --clients 50 --balls 100
```

</details>

<details>
<summary><b>Talk to the API</b></summary>

```bash
curl https://krikbuzz-dundi.duckdns.org/api/health
curl https://krikbuzz-dundi.duckdns.org/api/matches
curl -X POST https://krikbuzz-dundi.duckdns.org/api/matches/demo/ask \
  -H 'content-type: application/json' -d '{"question":"who is the top scorer?"}'
```

| Request                                    | Who    | What                            |
| ------------------------------------------ | ------ | ------------------------------- |
| `POST /api/auth/signup`, `/api/auth/login` | Anyone | A token and the user            |
| `GET /api/matches`                         | Anyone | The match and its score         |
| `GET /api/matches/:id/balls?since=<seq>`   | Anyone | Every ball after that number    |
| `WS /ws?matchId=<id>&since=<seq>`          | Anyone | Missed balls, then live ones    |
| `POST /api/matches/:id/ask`                | Anyone | An answer from the stored match |
| `GET /api/matches/:id/leaderboard`         | Anyone | Points in this match            |
| `POST /api/matches/:id/predictions`        | Fans   | One pick for the next over      |
| `POST /api/matches/:id/chat`               | Fans   | A message                       |
| `POST /api/matches/:id/simulate`           | Admins | Bowls a ball                    |

</details>

<details>
<summary><b>Find your way around the code</b></summary>

```text
apps/api          The API, WebSocket hub, ball simulator, AI and alerts
apps/web          The web app, with the opening film in src/intro
packages/shared   The laws of cricket, and the message shapes both sides use
infra             Docker Compose, HTTPS, deploy, rollback and watchdog scripts
tools             Load tests
```

Settings are described in [`infra/env.production.example`](infra/env.production.example). Never commit a filled `.env`.

</details>

---

## 📚 The pavilion library

| Read                                           | If you want to know                                   |
| ---------------------------------------------- | ----------------------------------------------------- |
| [Architecture](docs/ARCHITECTURE.md)           | How a ball travels, and what happens when things fail |
| [Requirement audit](docs/AUDIT.md)             | The proof for every line of the problem statement     |
| [Walkthrough](docs/WALKTHROUGH.md)             | A five-minute demo, and the hard questions            |
| [AI guardrails](docs/AI_GUARDRAILS.md)         | Why the AI cannot invent a number                     |
| [Deployment](docs/DEPLOYMENT.md)               | How to put it on a server, step by step               |
| [Problem statement](docs/PROBLEM_STATEMENT.md) | What we were asked to build                           |

<div align="center">
<br>

**While you were reading, about a hundred balls were bowled.**

### [▶ Go and see the score](https://krikbuzz-dundi.duckdns.org)

<sub>Teams and players are made up. The numbers are not.</sub>

</div>
