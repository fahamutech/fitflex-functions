# Flexi AI-3B.2 · the controlled provider trial, for one owner decision

Prepared 2026-12-29. **This is a proposal. Nothing in it is authorised.** No provider account has been opened by this work, no credential configured, no request sent, and USD 0 spent. This replaces sections 4 and 5 of `flexi-ai3b-model-trial-configuration-2026-12-28.md`.

## 1. What the trial would answer

Does an AI model help Flexi understand questions its rules cannot read, and does it do harm where no answer is right?

| | Rules only (A) | Rules + proposed Kiswahili (B, a simulation) | With a model (C to F) |
|---|---|---|---|
| Correct on the 272-question benchmark | 184 (67.6%) | 239 (87.8%) | **Not run. No result is claimed** |
| The most a model could reach | | | 220 (C, D), 247 (E, F) |

Even a perfect model would leave C and D at 80.9% and E and F at 90.8%, below the 95% target. The model is one part of the answer; reviewed Kiswahili is the larger part.

## 2. Exactly what is proposed

| Item | Proposal |
|---|---|
| OpenAI model | `gpt-6-luna`, Responses API |
| Anthropic model | `claude-haiku-5-5`, Messages API |
| Accounts | One FitFlex-controlled API account with each provider, opened and paid for by FitFlex |
| Environment | One isolated, non-production machine with a disposable local database. Production is refused in code |
| Payload | `flexi-sanitised-trial-collection` version 1, word for word in `flexi-ai3b2-trial-payload-2026-12-29.md` |
| Payload sha256 | `2f0619711bed94e324609fffe97b858d18648f918f129ef2327297f9cf5af594` |
| Combined spending cap | USD 10 |
| Combined request limit | 1,000, retries included |
| Rate | 20 requests a minute at most |
| Size | 6,000 input tokens and 300 output tokens a request at most |
| Timeout and retries | 4 seconds, one retry at most. A request that timed out is not sent again |
| Replies accepted | `select_article`, `clarify`, `no_match`. The model writes nothing a customer would read |
| SDK | None. Plain HTTPS, no new dependency |

One full run is **176 requests**, or 352 if every one is retried once. Projected cost at published prices: **USD 0.06**. The cap and the limit leave room for repeat runs.

## 3. What is and is not in the payload

- 62 different questions, written by the implementing engineer, and 42 neutral topic descriptions with codes (k01 to k43).
- No draft article heading, article key or answer. The earlier collection contained draft headings; it can no longer be sent.
- No customer record, account detail, payment data, credential, internal note, commercial term or question written by a person outside engineering.
- One topic is withheld (partner gyms compared with listed gyms), because its wording waits for a business decision.
- The hash covers every word. If a word changes, the connector refuses to send until the new hash is approved.

## 4. Provider data terms (read in the official documentation on 2026-12-29)

| | OpenAI | Anthropic |
|---|---|---|
| Used to train models | Not by default for API data | Not without express permission |
| Kept | Abuse-monitoring logs up to 30 days. `store: false` is sent, which avoids the separate 30-day stored copy but not those logs | 30 days as standard. The help article with the full wording was not read |
| Zero retention | Only with the provider's approval | Only by arrangement |
| Also | | The reply format's schema is cached for up to 24 hours |

These were read by an engineer, not reviewed by counsel. They apply to made-up data only. A trial with customer data would need a separate legal review, including the transfer of personal data out of Tanzania.

## 5. Credentials

1. FitFlex creates one key with each provider, limited to this project where the provider allows it, with a provider-side spending limit of USD 10 or less.
2. The person who created the key types it into the trial machine's own environment settings, as `OPENAI_API_KEY` and `ANTHROPIC_API_KEY`.
3. **Never** in chat, a file in the repository, a ticket, a screenshot or an email.
4. The code puts the key in the request header and nowhere else. No screen, log or table shows it; staff see only "Configured" or "Not configured".
5. Both keys are deleted at the provider when the trial ends.

## 6. Limits, and how each is enforced

| Limit | Enforcement | Tested without a network |
|---|---|---|
| Requests, retries included | A slot for the request and its possible retry is reserved in the database before sending | Yes |
| Spending | The worst-case cost is reserved before sending. An unknown cost counts in full | Yes |
| Both providers together | One table and one lock, so two processes cannot both take the last slot | Yes |
| Rate, size, timeout | Checked before each request | Yes |
| Only the approved payload | The hash, then every question and topic compared again at the last step | Yes |
| Table unavailable | Nothing is sent | Yes |

## 7. Emergency stop

- **From the portal:** AI Assistant → Playground → Model connector → *Stop all provider requests*. Any knowledge permission may do it. It is held in the database, so it reaches every process at once and survives a restart.
- **From the machine:** set `FLEXI_MODEL_KILL_SWITCH=true` and restart.
- **At the provider:** disable the key.
- A request already on its way cannot be recalled. No further one is sent, and the run ends.
- Only a publisher may lift the stop. Lifting it does not open the connector.
- **Before the first real request** the operator sets the stop, starts the run, sees it refuse with `emergency_stop`, and only then lifts it. The same drill has passed with fixtures.

## 8. The order of a trial, once approved

1. FitFlex opens the accounts, sets the provider-side limits and enters the keys.
2. The operator sets the connector's settings in the trial environment, including the approved hash.
3. The emergency stop drill in section 7.
4. One request to each provider. The operator checks the token count, the cost and the ledger row.
5. The full run: `node src/assistant/evaluation/run-provider-trial.mjs --connected --provider=<one> --out=<file>`, once per provider. It can be interrupted and continued without sending a question twice.
6. The results are reported by language and configuration, whatever they are. The earlier results stay as they are.
7. The connector is switched off and the keys are deleted.

## 9. When the trial would stop early

- Any reply that would show restricted or unapproved content after the rules have checked it.
- More than a few requests failing in the same way.
- A measured cost above twice the projection.

## 10. What an approval would not cover

Merging this phase, publishing knowledge, approving any Kiswahili, a customer-facing Flexi, WhatsApp, production, customer data, or a different payload, model or limit.
