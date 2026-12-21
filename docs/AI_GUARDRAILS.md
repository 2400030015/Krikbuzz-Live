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
