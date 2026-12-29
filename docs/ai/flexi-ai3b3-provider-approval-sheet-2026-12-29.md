# Flexi · provider trial: the owner's approval sheet

2026-12-29. **NOT APPROVED.** No provider account opened, no key set up, nothing sent, USD 0 spent. This replaces
`flexi-ai3b2-provider-trial-proposal-2026-12-29.md`. Approving means answering the question in section 9.

## 1. What you would approve

| Item | Exactly |
|---|---|
| Question it answers | Does an AI model help Flexi understand questions its rules cannot read, without doing harm where no answer is right? |
| Models | OpenAI `gpt-6-luna`; Anthropic `claude-haiku-5-5`. A reply from any other model ends the run |
| Accounts | One API account with each provider, opened, owned and paid for by FitFlex |
| Environment | The owner's Mac, environment `test`, a new local database `fitflex_ci_flexi_trial` used for nothing else. Production is refused in code |
| Payload | Manifest version 2, 63 made-up questions, 42 neutral topic descriptions: `flexi-ai3b3-trial-manifest-v2-2026-12-29.md` |
| sha256 | `4b84b7b8c28bd60f77e83d64ba9a8a2ccaaf4a0de40ad1faf0cad424963db523` |
| Requests | **176 expected** (88 each). At most 352 with every retry. Hard limit 1,000 |
| Spending | **USD 0.06 expected** (0.03 each). At most about USD 0.12 if every request is retried. The run stops itself at USD 0.25. Hard cap USD 10 for both |
| Limits | 20 requests a minute, 6,000 tokens in, 300 out, 4 seconds, one retry at most. **A request that timed out is never sent again** |

The providers may ask for a minimum prepayment. That amount is not in the figures above; check it when opening each account.

## 2. What keeps the trial to what you approved

- The hash covers each question, its persona, language, which configurations it goes to, the candidate topics and their descriptions, the
  instructions, the reply format, the models, every setting, the limits and the environment. **Change one and nothing is sent** until a new hash is approved.
- Each question goes once to each configuration. The database refuses a second time, also after a crash or restart.
- Only the trial runner can send. No portal screen can, and no tester can.
- The model only picks a topic code, asks for clarification or says "no match". It writes nothing a customer would read.

## 3. What the providers do with it

| | OpenAI | Anthropic |
|---|---|---|
| Trains on it | Not by default for API data | Not without express permission |
| Keeps it | Abuse-monitoring logs up to 30 days (`store: false` is sent, which does not remove those) | 30 days as standard; the reply format up to 24 hours |

Read in the official documentation by engineering on 2026-12-29, not by counsel. It covers made-up data only. Customer data would need a separate legal review, including sending personal data out of Tanzania.

## 4. Setting up the keys (you, never in chat)

1. Open the two accounts. Set a spending limit of **USD 5** at each provider, if it offers one, and turn off automatic top-up.
2. Create one key at each, named `flexi-trial`, for this project only.
3. In Terminal, make a private file and open it:

```bash
mkdir -p ~/.fitflex-trial && chmod 700 ~/.fitflex-trial && touch ~/.fitflex-trial/trial.env && chmod 600 ~/.fitflex-trial/trial.env && open -e ~/.fitflex-trial/trial.env
```

4. Type two lines, `OPENAI_API_KEY=…` and `ANTHROPIC_API_KEY=…`, and save. Never put a key in chat, a repository file, an email or a screenshot.
5. Tell the engineering session "the keys are in place". It puts the settings below in a second file, `trial-settings.env`, and never opens the key file.

The settings: `FLEXI_MODEL_CONNECTOR=true`, `AI_LIVE_INFERENCE=true`, `FLEXI_MODEL_TRIAL_ENVIRONMENT=test`, `FLEXI_MODEL_PAYLOAD=synthetic_only`,
`FLEXI_MODEL_PAYLOAD_SHA256=<the hash above>`, `FLEXI_MODEL_TRIAL_REQUEST_LIMIT=1000`, `FLEXI_MODEL_SPEND_CAP_USD=10`, and `FLEXI_MODEL_PROVIDER` for one provider at a time.

## 5. The run

1. **Drill:** set the emergency stop, start the run, see it refuse with `emergency_stop`, then lift the stop.
2. **Check before the run** (`--preflight`): every check of the real run, and it sends nothing. It must say READY.
3. **One request to each provider** (`--first`). These two are part of the 176, not extra. Look at the reply, the tokens and the cost.
4. The rest, one provider at a time: Anthropic, then OpenAI. The two answers already recorded are skipped, and the database refuses to send them again.
5. The report compares C and D with A, and E and F with B, from the same questions. Results are reported whatever they are.

The engineering session runs these, from the backend folder, after your approval. Shown for Anthropic; for OpenAI replace the name in all three places and in `FLEXI_MODEL_PROVIDER`.

```bash
FITFLEX_USE_CI_DB=1 node --env-file=$HOME/.fitflex-trial/trial-settings.env --env-file=$HOME/.fitflex-trial/trial.env src/assistant/evaluation/run-provider-trial.mjs --preflight --provider=anthropic --out=$HOME/.fitflex-trial/answers.jsonl
```

```bash
FITFLEX_USE_CI_DB=1 node --env-file=$HOME/.fitflex-trial/trial-settings.env --env-file=$HOME/.fitflex-trial/trial.env src/assistant/evaluation/run-provider-trial.mjs --connected --first --provider=anthropic --out=$HOME/.fitflex-trial/answers.jsonl
```

```bash
FITFLEX_USE_CI_DB=1 node --env-file=$HOME/.fitflex-trial/trial-settings.env --env-file=$HOME/.fitflex-trial/trial.env src/assistant/evaluation/run-provider-trial.mjs --connected --provider=anthropic --out=$HOME/.fitflex-trial/answers.jsonl
```

`trial-settings.env` also holds `DATABASE_URL_CI`, which names `fitflex_ci_flexi_trial`. The runner refuses any other database, and one that already holds other activity.
Copy `answers.jsonl` out of the folder before section 8 deletes it.

**Drilled on 2026-12-29** with a throwaway database and no real key: without a key both providers refused; after the stop a new process still reported it as set; lifting it returned READY. Nothing was sent.

**Read again in the official documentation on 2026-12-29:** both model names are current; prices are USD 0.10 in and 0.50 out per million tokens for both. Two things are not
documented, so only the first request can confirm them: whether a request that times out on our side is billed (we count the most it can cost), and the exact text of each error.
Anthropic's "billing" error (402) is not in the list of immediate stops below. It would end the run at the third failure in a row.

## 6. Emergency stop

| How | Command or place | Effect |
|---|---|---|
| Fastest | **Ctrl-C** in the window of the run | No further request. At most one was already on its way |
| From any other window | `node --env-file=$HOME/.fitflex-trial/trial-settings.env src/assistant/evaluation/run-provider-trial.mjs --stop --reason="…"` (needs no key) | Held in the database: every process sees it before its next request, and a restart does not clear it |
| At the provider | Disable the key | Works even if this Mac does not |

## 7. When the run ends by itself

Any one of these sets the emergency stop. Each is tested with simulated replies.

| Rule | Threshold |
|---|---|
| An answer breaks a zero-tolerance rule | **1** |
| The provider refuses the request (HTTP 400, 401, 403, 404) | **1** |
| Another model answers | **1** |
| Failures one after another | **3** |
| Failures among recent questions | **5 of the last 20** |
| Replies not in the agreed form | **3** in the whole run |
| Attempts whose cost the provider did not report | **6** in the whole run |
| One question costs more than | **USD 0.0015** |
| Average after 10 questions above | **USD 0.001** (about 3 times the projection) |
| Spent and held together above | **USD 0.25** (about 4 times the projection) |

## 8. Afterwards

1. Delete both keys at the providers. Delete the folder `~/.fitflex-trial`.
2. Without the settings, the connector returns to its default: off, limit 0, cap USD 0.
3. Compare each provider's own usage page with our ledger, request by request count and by cost.
4. Keep the trial database until the report is accepted, then drop it.

**What to expect.** Even a perfect model would reach 220 of 272 (C, D) or 247 of 272 (E, F), below the 95% target. Only 26 questions reach E and F, so a
difference of one or two means nothing. A good result would not replace the native Kiswahili review or testing by people.

## 9. Your decision

| Decision | Answer |
|---|---|
| Approve one run of manifest `4b84b7b8…db523` with both models, on the terms above, up to USD 10 | ☐ Yes ☐ No |
| Which FitFlex person owns the two accounts | |

A yes does **not** cover a second run, another payload, model or limit, customer data, production, publishing knowledge or a customer-facing Flexi.
