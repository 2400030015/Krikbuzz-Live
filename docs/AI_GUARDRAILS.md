# AI guardrails

The rule everywhere: **the AI chooses, the server writes.** It never writes a sentence or a number that a fan sees.

## What the free Gemini plan means

The site uses `gemini-3.1-flash-lite` on Google's free plan. Its limits, read in Google AI Studio on 2026-12-25: **15 requests a minute and 500 a day** for the whole project. The match bowls about 34,500 balls a day, so an AI choice for each ball is not possible on this plan.

| Question                         | Answer                                                                                                                                                                                 |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Which balls get an AI line?      | Wickets, fours and sixes, while somebody is watching. All others get a ready-made line, chosen by rule from the same true options                                                      |
| How do fans know?                | Each line, answer and highlight is labelled **AI** or **Auto**                                                                                                                         |
| What happens after 500 requests? | Everything continues with rules until the quota starts again at midnight Pacific time                                                                                                  |
| What does that mean for M6(a)?   | Each ball has one line from its own data, and it never blocks the feed. Only some lines are chosen by the AI. With a paid plan, `AI_COMMENTARY_BALLS=all` asks the AI about every ball |
| Who gets the quota first?        | People. Commentary may use half of the day and of each minute, highlights a fifth, so Ask and chat checks keep room                                                                    |

**Measured with the real model on 2026-12-25 (small samples):**

- Typical answer time about 0.8 s, but some calls stall and never answer.
- Ask: the answers were right, but about one in three was understood by the rules instead of the AI, because Google took more than 5 s.
- Commentary: 3 of 6 big moments got an AI line. With `all`, it was 13 of 21 balls, then 7 of 24.
- Moderation: 4 of 4 test messages were judged correctly.

On the evening of 2026-12-25 testing had used up the day's quota, and Google answered HTTP 429. Ask still answered correctly by rule, chat worked, and every ball got its line. All of it was labelled "Auto".

The counters are kept in memory and start again when a server restarts. With two servers, each uses half of the limits (`API_INSTANCES=2`).

## AI commentary as built

- The AI never writes text. The server offers the lines from `apps/api/src/modules/commentary/templates.ts` whose conditions hold for the ball, already filled from stored values. The AI returns ids, and the server checks them again before use. Anything else is replaced by the rule-based choice and labelled `fallback` ("Auto" on screen).
- The AI is called only while at least one person is connected to the match, with one request in flight and at most 3 balls per request. Every ball has a line within 8 s of its commit, with or without the AI.
- Limits: commentary may use half of `AI_DAILY_REQUEST_BUDGET` and `AI_DAILY_TOKEN_BUDGET`. On a paid plan, set a spend cap in Google's console as well. After 5 failures in a row the AI is paused for 30 s.
- `AI_COMMENTARY_BALLS=key` (the default, for the free plan) asks the AI only about wickets, fours and sixes; every other ball gets its ready-made line at once. `all` asks about every ball.
- `AI_REQUESTS_PER_MINUTE` is the project's limit in Google AI Studio (15 on the free plan). Commentary may use half of it, so Ask and chat checks keep room. An HTTP 429 rests commentary for 30 s and never pauses Ask or chat.
- The Gemini call is the stateless `generateContent` API. Only match facts are sent for commentary, no user data. The key is sent in a header and is never logged.
- `GET /api/admin/diagnostics` (admin only) shows the model, requests, failures, p95 latency, budget and the AI/fallback counts of the last 30 minutes.

## Innings highlights as built

- When an innings ends, the server works out up to ten facts (top scorer, best bowler, biggest over, a collapse, the result) and writes each as a sentence, with the balls that prove it (`apps/api/src/modules/summary/facts.ts`).
- The AI returns three ids. Anything other than three different ids from the list is dropped, and the rules pick by importance instead.
- The AI is asked only if somebody is watching, and has 8 s.

## Ask the match as built

- The AI only sorts a question into a fixed list of types (`apps/api/src/modules/ask/intents.ts`) and may name an innings, an over or a player of this match. The server checks each value.
- Every number and name in an answer comes from our SQL, read in one database snapshot, and every sentence is written in `apps/api/src/modules/ask/answer.ts`. Text from the question or the AI is never copied into an answer, so a trick question can at worst get a true answer to a different question.
- Ties name everyone who shares the lead. Predictions and topics outside the match are refused with a list of what can be asked.
- Without the AI, or when it fails or takes over 5 s, keyword rules (English and Hinglish) understand the common questions and the answer is labelled "Auto".
- The provider receives the question text, team names and player names. It receives no account data. Limits: 5 questions a minute per address for visitors, 15 for signed-in fans.
- Voice: the browser turns speech into text and shows it before anything is sent. In Chrome the audio goes to Google for that. Our server only ever receives the text.
- Not measured yet: how often the real model picks the right type, over a large set of questions.

## Chat moderation as built

- Order: 5 messages per 10 s per fan (one PostgreSQL counter for all servers), then the word list, then the AI, then save, then broadcast. A message is never shown before it has passed and been saved.
- The word list (`apps/api/src/modules/chat/lexicon.ts`) covers English, Hindi and Hinglish, including spellings such as `f.u.c.k`, `sh1t`, `ch*tiya` and look-alike letters. It compares whole words, so "mishit" and "killer yorker" pass. The AI cannot overrule it.
- The AI blocks, or allows with a confidence of at least 0.7. An unsure "allow" is refused. Its answer is waited for at most 2.5 s.
- Without the AI, a message that passes the word list and has no link is published and recorded as `fallback`. This keeps normal chat working, and it means that new or indirect abuse without a listed word can get through while the AI is down.
- Refused messages return 422, are stored as `blocked` for review and are never listed or broadcast.
- The provider receives the message text only, not the sender. Display names are not moderated.
- Not measured yet: accuracy of the real model over a large set of messages.
