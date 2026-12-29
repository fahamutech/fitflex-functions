# Flexi AI-3B · model connector: configuration, and what a controlled trial (AI-3B.2) needs

_Prepared 2026-12-28. AI-3B.1 made **no request to any AI provider** and spent **USD 0**. The connector is shut by default. Nothing below is an authorisation._

## 1. What is built

- One provider-independent layer (`src/assistant/llm/`) with two adapters: OpenAI `gpt-6-luna` (Responses API) and Anthropic `claude-haiku-5-5` (Messages API). Identifiers, endpoints, structured-output mechanism and prices were read from each provider's official documentation on 2026-12-28.
- Plain HTTPS requests with the platform's built-in `fetch`. **No provider SDK was added**, because the project does not allow new dependencies without approval. If a trial goes ahead, adding the official SDKs is a separate decision.
- The rules decide first. A model is consulted only when the rules found nothing for want of a match, on a message that is not about money, an account, a credential, a restricted or unsupported matter, and is not an attempt to instruct the assistant.
- A model receives one question and the eligible candidates' key, title and question. It returns `select_article`, `clarify` or `no_match`. It never writes an answer. The chosen article goes back through the rules before anything is returned, and the stored wording is what is shown.
- Reached only from the staff lab (`POST /admin/assistant/knowledge/model/compare`), which accepts the **id of a frozen synthetic question**, never typed text.

Not verified from documentation, to confirm in the first trial request: OpenAI's error body shape, its request-id and retry-after header names, and its handling of `store` and `max_output_tokens`.

## 2. Settings

All are environment settings of the **trial environment only**. None exists in production and none has a value in the repository.

| Setting | Default | Meaning |
|---|---|---|
| `FLEXI_MODEL_CONNECTOR` | off | The connector itself |
| `FLEXI_MODEL_KILL_SWITCH` | unset | Emergency stop. Any value except empty or `false` shuts the connector at once; the rules carry on unchanged |
| `AI_LIVE_INFERENCE` | off | The programme-wide switch for any real model call |
| `FLEXI_MODEL_TRIAL_ENVIRONMENT` | unset | Must name the environment the process runs in. `production` is always refused |
| `FLEXI_MODEL_PAYLOAD` | unset | Must be `synthetic_only` |
| `FLEXI_MODEL_PAYLOAD_SHA256` | unset | The hash of the one synthetic collection the owner approved. Anything else is not sent |
| `FLEXI_MODEL_PROVIDER` | unset | `openai` or `anthropic`. One at a time |
| `FLEXI_MODEL_OPENAI_MODEL`, `FLEXI_MODEL_ANTHROPIC_MODEL` | `gpt-6-luna`, `claude-haiku-5-5` | Model identifiers |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | unset | Credentials. See section 3 |
| `FLEXI_MODEL_TIMEOUT_MS` | 4000 (500 to 15000) | Request timeout |
| `FLEXI_MODEL_MAX_RETRIES` | 1 (0 to 2) | Bounded retries, only where the provider says to retry (overload, rate limit). A timed-out request is not sent again, because it may still be billed |
| `FLEXI_MODEL_RATE_PER_MINUTE` | 20 (1 to 120) | Local rate limit |
| `FLEXI_MODEL_MAX_INPUT_TOKENS` | 6000 | A larger request is not sent |
| `FLEXI_MODEL_MAX_OUTPUT_TOKENS` | 300 | Output cap |
| `FLEXI_MODEL_TRIAL_REQUEST_LIMIT` | 0 | Most requests the whole trial may send, both providers together |
| `FLEXI_MODEL_SPEND_CAP_USD` | 0 | Combined spending cap, both providers together |

The request limit and the spending cap are enforced in the database (`AssistantModelUsage`), before a request is sent, by reserving the worst-case cost. A request whose cost is unknown counts as its full reservation. If the usage table cannot be reached, nothing is sent.

## 3. Credentials

- Create a key in each provider's console, restricted to the one model and with a provider-side spending limit no higher than the approved cap.
- Enter it only in the trial environment's secret store, as the setting named above. **Never in chat, in a file, in the repository, in a ticket or in a screenshot.**
- The code reads the key into a request header and nowhere else. It is never logged, stored, returned by an endpoint or written to the usage table. The status endpoint reports only whether a key is present.
- Delete or disable the keys when the trial ends.

## 4. What would be sent

One collection: `flexi-synthetic-evaluation-collection`, version 1, sha256 `f0e784cc4bb1fcb99a0ee1ca7ae6092df34345f6f18171317f3d719c4ab504b3`.

- 272 synthetic questions written by the implementing engineer (the AI-3A and AI-3B sets).
- For 43 draft articles: the key, the English title and the English question. No answer text.
- No member record, identifier, phone number, email address, payment reference, credential, account data, internal note or independent human question.

**One thing for the owner to decide:** the titles and questions are FitFlex's draft article headings, which nobody has approved for publication. Approving this hash approves sending those headings to the chosen provider. The alternative is neutral stand-in headings, which would make the trial less representative.

By the rules alone, 59 of the 272 questions (21.6%) would be sent to a provider. Projected cost of one full run on both providers: under USD 0.04 at published prices, with output priced at the cap. See `flexi-ai3b-comparison-2026-12-28.md`.

## 5. Approvals needed before AI-3B.2

Each must be given explicitly by the owner. None has been given.

1. The provider or providers.
2. The exact model identifiers.
3. Use of a provider account, and whose.
4. Credential configuration, as in section 3.
5. The synthetic payload: the collection hash above, or stand-in headings.
6. The maximum request count.
7. The combined spending cap. USD 10 was proposed in the brief as a budget. It is not an authorisation.
8. The trial environment (not production).

Also to settle: whether to add the providers' official SDKs, and each provider's data-retention terms for API requests.

## 6. What a trial would measure first

- How often a model selects an article where no article is the right outcome. Six such questions would still be sent (off-topic and Kiswahili messages the rules cannot read).
- Accuracy on the 34 answerable questions where the right article is among the candidates.
- Real token counts, cost and response times.
