# AI guardrails and provider capacity

Status: **Phase 0 record (P0-T11), 2026-12-21.** Guardrail design is in `IMPLEMENTATION_PLAN.md` §11–§12. This file records the real provider and account facts the budgets depend on. It is updated in P9 with measured usage.

## 1. Provider facts from public documentation (read 2026-12-21)

Source pages: `ai.google.dev/gemini-api/docs/{pricing,rate-limits,billing}` now redirect to `aistudio.google.com/docs/{pricing,rate-limits,billing}`. None of the pages shows a "last updated" date.

| Fact                                          | Value                                                                                                                                                                | Confidence                                       |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Rate-limit dimensions                         | RPM, input TPM, RPD; **applied per project, not per API key**; RPD resets at midnight Pacific                                                                        | quoted from the rate-limits page                 |
| Per-model RPM/TPM/RPD for Flash / Flash-Lite  | **Not published on the page**; shown only in the AI Studio rate-limit dashboard for the project                                                                      | quoted                                           |
| Usage tiers                                   | Free; Tier 1 = billing set up + minimum prepay (usually $5); Tier 2 = $100 prepaid; Tier 3 = $1,000 prepaid                                                          | quoted                                           |
| Spend-based rate limit (rolling 10 min)       | Free n/a · Tier 1 $10 · Tier 2 $200 · Tier 3 $200                                                                                                                    | quoted                                           |
| Billing-account monthly caps (not self-serve) | Tier 1 $250 · Tier 2 $2,000 · Tier 3 $20,000–100,000                                                                                                                 | quoted                                           |
| Project spend cap                             | Available ("Experimental"): AI Studio, Spend, Monthly spend cap. Needs editor, owner or admin role. Billing pipeline latency is about 10 min, so overage is possible | quoted                                           |
| Free tier                                     | Covers "certain models", with free input and output tokens; rate limits lower than paid                                                                              | quoted                                           |
| `gemini-2.5-flash-lite` paid price            | $0.10 / 1M input (text), $0.40 / 1M output                                                                                                                           | from a truncated page; **not verified verbatim** |
| `gemini-3.1-flash-lite` paid price            | $0.25 / 1M input (text), $1.50 / 1M output                                                                                                                           | from a truncated page; **not verified verbatim** |
| `gemini-3.5-flash-lite` paid price            | $0.30 / 1M input, $2.50 / 1M output                                                                                                                                  | from a truncated page; **not verified verbatim** |
| `gemini-3.6-flash`, `gemini-3.8-flash`        | $0.75 input / $3.75 output until 2026-12-31; **$1.50 / $7.50 from 2027-01-01**                                                                                       | quoted                                           |

## 2. Worst-case daily demand (plan §12.7, average commentary batch b = 1)

| Class                                      | Requests/day | Input tokens/day | Output tokens/day |
| ------------------------------------------ | ------------ | ---------------- | ----------------- |
| Commentary (34,560 deliveries)             | 34,560       | ≈ 12.1 M         | ≈ 1.4 M           |
| Ask (2,000 questions × up to 2 calls)      | 4,000        | ≈ 1.2 M          | ≈ 0.1 M           |
| Moderation (2,000 messages)                | 2,000        | ≈ 0.3 M          | ≈ 0.05 M          |
| Summaries                                  | ~270         | ≈ 0.2 M          | ≈ 0.02 M          |
| **Total (incl. 20% headroom on requests)** | **≈ 49,000** | **≈ 14 M**       | **≈ 1.6 M**       |

Peak rate is about 35–40 requests per minute: 24/min for commentary plus bursts of Ask and moderation.

**Estimated cost.** These figures are not verified prices. Use them only to choose a model.

- `gemini-2.5-flash-lite`: ≈ $1.40 + $0.64 ≈ **$2/day, about $62/month**.
- `gemini-3.1-flash-lite`: ≈ $3.50 + $2.40 ≈ **$6/day, about $180/month**. This is close to the Tier 1 monthly cap of $250.

Measured batching (b > 1) lowers the commentary request count proportionally; token counts barely change.

## 3. Open blockers (need the account owner)

1. **No API key or AI Studio access in this environment.** The per-model RPM/RPD for the project are visible only in AI Studio. Before P9, the account owner must record those numbers here.
2. Choose the model. Verify its price verbatim on the pricing page, and record the date.
3. Set the project monthly spend cap. Suggested: worst-case monthly cost + 25%.
4. Confirm the tier. Tier 1 is the minimum for paid limits; check that the RPM and RPD shown cover ~40 RPM and ~49,000 RPD. If they don't, apply the degradation order in plan §12.7.

These blockers do not affect P1–P8. P9-T01 re-checks everything and replaces the estimates with measured batch size and token usage.

## AI commentary as built

- The AI never writes text. The server offers the lines from `apps/api/src/modules/commentary/templates.ts` whose conditions hold for the ball, already filled from stored values. The AI returns ids, and the server checks them again before use. Anything else is replaced by the rule-based choice and labelled `fallback` ("Auto" on screen).
- The AI is called only while at least one person is connected to the match, with one request in flight and at most 3 balls per request. Every ball has a line within 8 s of its commit, with or without the AI.
- Limits: commentary may use half of `AI_DAILY_REQUEST_BUDGET` and `AI_DAILY_TOKEN_BUDGET`. The counters are kept in memory and restart with the server, so the spend cap in Google's console is the real protection. After 5 failures in a row the AI is paused for 30 s.
- `AI_COMMENTARY_BALLS=key` (the default, for the free plan) asks the AI only about wickets, fours and sixes; every other ball gets its ready-made line at once. `all` asks about every ball.
- `AI_REQUESTS_PER_MINUTE` is the project's limit in Google AI Studio (15 on the free plan, measured 2026-12-25). Commentary may use half of it, so Ask and chat checks keep room. An HTTP 429 rests commentary for 30 s and never pauses Ask or chat.
- The Gemini call is the stateless `generateContent` API. Only match facts are sent for commentary, no user data. The key is sent in a header and is never logged.
- `GET /api/admin/diagnostics` (admin only) shows the model, requests, failures, p95 latency, budget and the AI/fallback counts of the last 30 minutes.
- First look on the India server, free plan (2026-12-25): small requests took about 0.8 s (median of 13), 3 of 14 took over 2.5 s, and some calls never answered, so deadlines matter. Tokens per request and cost are not measured yet (P9-T01).

## Ask the match as built

- The AI only sorts a question into a fixed list of types (`apps/api/src/modules/ask/intents.ts`) and may name an innings, an over or a player of this match. The server checks each value.
- Every number and name in an answer comes from our SQL, read in one database snapshot, and every sentence is written in `apps/api/src/modules/ask/answer.ts`. Text from the question or the AI is never copied into an answer, so a trick question can at worst get a true answer to a different question.
- Ties name everyone who shares the lead. Predictions and topics outside the match are refused with a list of what can be asked.
- Without the AI, or when it fails or takes over 5 s, keyword rules (English and Hinglish) understand the common questions and the answer is labelled "Auto".
- The provider receives the question text, team names and player names. It receives no account data. Limits: 5 questions a minute per address for visitors, 15 for signed-in fans.
- Not measured yet: how often the real model picks the right type (P11-T08).

## Chat moderation as built

- Order: 5 messages per 10 s per fan (one PostgreSQL counter for all servers), then the word list, then the AI, then save, then broadcast. A message is never shown before it has passed and been saved.
- The word list (`apps/api/src/modules/chat/lexicon.ts`) covers English, Hindi and Hinglish, including spellings such as `f.u.c.k`, `sh1t`, `ch*tiya` and look-alike letters. It compares whole words, so "mishit" and "killer yorker" pass. The AI cannot overrule it.
- The AI blocks, or allows with a confidence of at least 0.7. An unsure "allow" is refused. Its answer is waited for at most 2.5 s.
- Without the AI, a message that passes the word list and has no link is published and recorded as `fallback`. This keeps normal chat working, and it means that new or indirect abuse without a listed word can get through while the AI is down.
- Refused messages return 422, are stored as `blocked` for review and are never listed or broadcast.
- The provider receives the message text only, not the sender. Display names are not moderated.
- Not measured yet: accuracy and speed of the real model.
