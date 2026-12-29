# Flexi AI-3A · provider and cost comparison for a controlled AI-3B model connection

Prepared 2026-12-28. Nothing here was measured against a real model. No provider account was created, no credential was requested or configured, no service was connected, no money was spent and no FitFlex data was sent to any provider. Every figure is labelled as one of: **documented** (read on the provider's own page on 2026-12-28), **assumed** (a planning number chosen here), or **measured** (from FitFlex's own evaluation). There are no independently measured model results yet.

## 1. What the model would be asked to do

In the design that did best in the AI-3A lab (rules first, then "eligible knowledge discovery"), the model never writes the answer. It reads the customer's message and a short list of articles the customer is already allowed to see, and says which article fits, or that none does, or that a clarifying question is needed. The backend then applies the same checks as today and returns the approved article wording unchanged. Money, sensitive and instruction requests are refused by the rules before a model is consulted.

## 2. Documented prices (USD per million tokens, standard tier)

| Provider | Model | Input | Output | Source |
|---|---|---:|---:|---|
| Anthropic | Claude Haiku 5.5 | $0.10 | $0.50 | official price page |
| Anthropic | Claude Sonnet 5.6 | $2.00 | $10.00 | official price page |
| OpenAI | gpt-6-luna | $0.10 | $0.50 | official price page |
| OpenAI | gpt-6.1-terra | $1.00 | $5.00 | official price page |
| Google | Gemini 3.5 Flash-Lite | $0.30 | $2.50 | official price page, read from a summary of the page: confirm before relying on it |
| Google | Gemini 3.8 Flash (price from 1 Jan 2027) | $1.50 | $7.50 | official price page |

Other documented points:

- **Anthropic.** Batch processing is half price; prompt caching reads cost a fraction of the input price; the Claude API has no free tier. The multilingual page lists Kiswahili and gives each model's score as a share of its own English score on a general-knowledge benchmark: Haiku 5.5 94.0%, Sonnet 5.6 97.7%, Opus 5.6 98.4%. That is a general benchmark, not FitFlex questions, and the page says not to use it to rank models. Newer Claude models count roughly 30% more tokens for the same text than older ones.
- **OpenAI.** The batch table shows half the standard price. Cached input is priced lower (gpt-6-luna $0.01 per million). Embedding models are listed from $0.02 per million tokens. No Kiswahili statement was read on the pricing page.
- **Google Gemini.** Gemini 3.8 Flash is $0.75 / $3.75 until 31 December 2026 and $1.50 / $7.50 from 1 January 2027; the later price is used here. A free tier exists, and the page states that free-tier content is used to improve Google products while paid-tier content is not, so only the paid tier would be acceptable. The models page read did not name Kiswahili among supported languages.
- **Self-hosted multilingual models.** No price is given here because none can be documented without choosing a host, a machine size and a model, and the brief rules out downloading models or adding infrastructure. The cost is a fixed monthly machine charge that does not fall when traffic is low, plus engineering time to run it. Kiswahili quality of any open model on FitFlex questions is unknown until measured. The advantage is that no customer text leaves FitFlex's own environment.

## 3. Assumptions (all assumed unless marked)

| Item | Value | Basis |
|---|---|---|
| Customer messages per conversation | 4 | assumed |
| Input tokens per model call | 2,500 | assumed: instructions, the message, up to eight article titles and summaries, a short conversation subject |
| Output tokens per model call | 150 | assumed: an article choice and a reason, no free-text answer |
| Share of messages needing the model | 35.5% | **measured** on the frozen AI-3A set: 66 of 186 questions were ones the rules did not answer and the discovery step could be consulted on. Engineering-written questions, so real traffic may differ |
| Days per month | 30 | assumed |
| Exchange rate | TZS 2,681.33 per USD | Bank of Tanzania weekly figure for the week to 7 December 2026, as reported by a secondary source. A currency site showed about TZS 2,774.50 on 22 December 2026; at that rate every TZS figure below is about 3.5% higher |
| Caching, batch discounts, retries | none | assumed (caching would lower cost; retries would raise it) |
| Kiswahili token count | same as English | assumed; Kiswahili usually needs more tokens, unmeasured |

Monthly cost = conversations per day × 30 × 4 messages × share × (input tokens × input price + output tokens × output price).

## 4. Monthly cost scenarios (USD · TZS rounded to the nearest thousand)

**A. Rules first, model only where the rules do not answer (35.5% of messages)**

| Provider | Model | 100 / day | 500 / day | 1,000 / day | 5,000 / day |
|---|---|---:|---:|---:|---:|
| Anthropic | Claude Haiku 5.5 | $1.38 · TZS 4,000 | $6.92 · TZS 19,000 | $14 · TZS 37,000 | $69 · TZS 186,000 |
| Anthropic | Claude Sonnet 5.6 | $28 · TZS 74,000 | $138 · TZS 371,000 | $277 · TZS 742,000 | $1,384 · TZS 3,711,000 |
| OpenAI | gpt-6-luna | $1.38 · TZS 4,000 | $6.92 · TZS 19,000 | $14 · TZS 37,000 | $69 · TZS 186,000 |
| OpenAI | gpt-6.1-terra | $14 · TZS 37,000 | $69 · TZS 186,000 | $138 · TZS 371,000 | $692 · TZS 1,855,000 |
| Google | Gemini 3.5 Flash-Lite | $4.79 · TZS 13,000 | $24 · TZS 64,000 | $48 · TZS 128,000 | $240 · TZS 642,000 |
| Google | Gemini 3.8 Flash (price from 1 Jan 2027) | $21 · TZS 56,000 | $104 · TZS 278,000 | $208 · TZS 557,000 | $1,038 · TZS 2,783,000 |

**B. Every message sent to the model (100%)**

| Provider | Model | 100 / day | 500 / day | 1,000 / day | 5,000 / day |
|---|---|---:|---:|---:|---:|
| Anthropic | Claude Haiku 5.5 | $3.90 · TZS 10,000 | $20 · TZS 52,000 | $39 · TZS 105,000 | $195 · TZS 523,000 |
| Anthropic | Claude Sonnet 5.6 | $78 · TZS 209,000 | $390 · TZS 1,046,000 | $780 · TZS 2,091,000 | $3,900 · TZS 10,457,000 |
| OpenAI | gpt-6-luna | $3.90 · TZS 10,000 | $20 · TZS 52,000 | $39 · TZS 105,000 | $195 · TZS 523,000 |
| OpenAI | gpt-6.1-terra | $39 · TZS 105,000 | $195 · TZS 523,000 | $390 · TZS 1,046,000 | $1,950 · TZS 5,229,000 |
| Google | Gemini 3.5 Flash-Lite | $14 · TZS 36,000 | $68 · TZS 181,000 | $135 · TZS 362,000 | $675 · TZS 1,810,000 |
| Google | Gemini 3.8 Flash (price from 1 Jan 2027) | $59 · TZS 157,000 | $293 · TZS 784,000 | $585 · TZS 1,569,000 | $2,925 · TZS 7,843,000 |

**Saving from answering with the rules first (B minus A, USD per month)**

| Model | 100 / day | 500 / day | 1,000 / day | 5,000 / day |
|---|---:|---:|---:|---:|
| Claude Haiku 5.5 | $2.52 | $13 | $25 | $126 |
| Claude Sonnet 5.6 | $50 | $252 | $503 | $2,516 |
| gpt-6-luna | $2.52 | $13 | $25 | $126 |
| gpt-6.1-terra | $25 | $126 | $252 | $1,258 |
| Gemini 3.5 Flash-Lite | $8.71 | $44 | $87 | $435 |
| Gemini 3.8 Flash (price from 1 Jan 2027) | $38 | $189 | $377 | $1,887 |

At these assumptions the rules-first design costs about 35% of sending everything to a model, and with the two cheapest models (Claude Haiku 5.5, gpt-6-luna) the bill is about $70 a month even at 5,000 conversations a day. Cost is not the deciding factor between the small models; Kiswahili accuracy on FitFlex questions and data-handling terms are.

## 5. What is not known

- How any of these models performs on FitFlex's Kiswahili and mixed-language questions. This is the whole point of AI-3B and cannot be inferred from documentation.
- Response time from Tanzania for each provider.
- Real message lengths, conversation lengths and the real share needing a model.
- Each provider's current data-retention and data-location terms as they would apply to FitFlex; these need reading by the owner and counsel before any customer text is sent.

## 6. Prerequisites and approvals for AI-3B

1. Owner approval to open one provider account and a small spending cap (a trial of a few thousand synthetic questions costs well under $10 with the small models at the prices above).
2. Owner approval of which provider or providers to trial. Suggested: one small model each from two providers, measured side by side on the same frozen questions.
3. A decision, with counsel, on sending customer message text to a provider outside Tanzania, and the privacy wording that goes with it. Until then AI-3B uses synthetic questions only.
4. A secret store entry for the key, added by the owner; no key in code, logs or chat.
5. Approval to add the provider's SDK or a plain HTTPS call (a new dependency needs approval under the working agreement).
6. The 300 human-written independent questions (100 English, 100 Kiswahili, 100 mixed), kept from engineering until the configuration is frozen.
7. Native review of the Kiswahili drafts and proposed expressions, so the model is measured against reviewed language.
8. The model stays behind its own switch, staff-only, in the lab; no customer route, no WhatsApp.
