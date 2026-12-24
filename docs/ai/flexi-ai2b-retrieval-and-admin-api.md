# Flexi · AI-2B: deterministic retrieval and the staff knowledge API

Status: built on a local branch, dormant, not pushed. Nothing here is reachable by a customer. No model, no embeddings, no vector database, no paid service and no network call are involved.

## 1. What AI-2B adds

| Part | File | What it does |
|---|---|---|
| Retrieval rules | `src/assistant/knowledge/retrieval-rules.mjs` | Pure functions: normalise a question, score it against approved text, decide the outcome. No database, no clock of its own. |
| Retrieval service | `src/assistant/knowledge/knowledge-retrieval.mjs` | Reads every article in force in one SQL statement, applies the rules, returns the customer reply and separate staff diagnostics. Also the FAQ tool for AI-1's orchestration. |
| Customer sentences | `src/assistant/knowledge/knowledge-copy.mjs` | One fixed sentence per situation, in English and Kiswahili. |
| Staff service | `src/assistant/knowledge/knowledge-admin-service.mjs` | Permission checks, lifecycle calls, listing, history, product inspection, simulation. |
| Staff routes | `functions/assistant-knowledge-admin.mjs` | 23 routes under `/admin/assistant/knowledge`, off unless `AI_KNOWLEDGE_ADMIN` is on. |

Changes to existing files, each called out for review:

- `src/services/portal-user-service.mjs`: six `knowledge_*` scopes added to the portal permission catalogue; `knowledge_review`, `knowledge_translation_review` and `knowledge_publish` added to the list only a super-admin can grant. No existing scope, role or default changed. Nobody is granted any of the six.
- `src/shared/feature-flags.mjs`: new switch `AI_KNOWLEDGE_ADMIN` (off), independent of every customer-assistant switch.
- `src/bootstrap/services.mjs`: builds the staff service; passes the AzamPay "live" setting to the assistant's runtime probe.
- `src/assistant/contracts.mjs`: one new fallback reason, `clarification_needed`.
- `src/assistant/assistant-service.mjs`: the FAQ reply is rendered from the knowledge base when the tool returns a knowledge reply; the mock path is unchanged.
- `src/assistant/knowledge/knowledge-store.mjs`: English text may be written only by an author and other languages only by a translator (previously either could write either).
- Two existing specs (AI-1 AC-25 and the AI-2A dormancy test) now allow exactly the staff route file and the start-up file, and check that neither reaches the customer assistant. No other existing test was changed.

No new dependency. No migration (AI-2B uses the AI-2A tables as they are). No CI or build change.

## 2. Retrieval

### 2.1 What can be searched by

Stable article key; the exact approved question; approved alternative questions; approved keywords; title; and, as filters, category, product and source reference. Language decides which approved text is used.

### 2.2 Order of work

1. **Read** every article with a version in force (published, or scheduled and now due, and not expired, suspended or withdrawn) in one statement, so a reply is built from one consistent snapshot. Nothing is cached, so a withdrawal is seen by the next question.
2. **Decide what this caller may be shown.** For each article: status and dates; language approval (see 2.5); audience and role; sensitivity; then the product's availability from the AI-2A policy: environment, runtime switches, classification, business confirmation, pilot membership, commercial availability, the business service's eligibility answer, and the capability the article needs. An article that fails any check is removed here, before anything is ranked.
3. **Score** only the showable articles against the question.
4. **Decide** the outcome from the scores (2.4).
5. Only if no showable article answers, look at what the question matches among the removed articles, and use that solely to choose which safe sentence to say (sign in, not for this account, not available, try later). Nothing from a removed article is returned to the customer: not its key, title, text, count or product name.

A published article therefore cannot override a product that is switched off, unconfirmed, in pilot or not commercially available.

### 2.3 Ranking methodology

Scores are **match points from 0 to 100**. They order candidates; they are not probabilities and are never shown as a confidence.

| Match | Points | Why |
|---|---:|---|
| Stable key given, or the question is itself a key | 100 | The caller named the article. |
| Question equals an approved question (after normalising) | 96 | Staff approved this exact wording. |
| Question equals an approved alternative question | 92 | Staff approved it as another way of asking. |
| Shares words with the question or an alternative | up to 88 | Scaled by how much of what was asked is covered and how much of the approved question is covered. |
| Shares words with approved keywords only | up to 70 | Below the answer line on purpose: a keyword can suggest an article, never assert one. |
| Shares words with the title only | up to 60 | Weakest evidence. |

Normalising lowers case, removes accents and punctuation, and drops greetings and politeness words at either end. Words are compared after removing common English plural endings. A misspelling is accepted only as one slip in a word of five or more letters (two when both words have nine or more) with the same first letter, and scores less than an exact word. Kiswahili terms from the approved terminology glossary are read as the English word the glossary pairs them with, only to find an article; nothing is translated.

Ties are broken by article key, so the same question always gives the same order.

### 2.4 Thresholds

| Name | Value | Decision |
|---|---:|---|
| `answer` | 72 | Minimum points to state an article as the answer. |
| `lead` | 10 | The best must lead the next by this much, or it is a choice, not an answer. |
| `plausible` | 45 | Minimum points to be offered as a choice. |
| `spread` | 25 | Choices further than this behind the best are not offered. |
| `options` | 3 | Most choices offered at once. |
| `focus` | 0.6 | If the question covers less than this share of the approved question's subject words, it is a choice. |

Two further rules: a one-word question is never answered outright unless it is an exact approved question or a key; and two articles with the same exact question are reported to staff as conflicting content and offered as a choice.

The values were set so that exact and near-exact wording answers, keyword-only matches ask, and one shared word in a long unrelated question does nothing. They were checked on the synthetic benchmark (`flexi-ai2b-benchmark.md`) and should be revisited with real articles and real questions.

### 2.5 Outcomes

| Outcome | When | Customer gets |
|---|---|---|
| High confidence | One showable article clearly leads | The article, in the approved language |
| Multiple plausible | Several close candidates, a weak single one, or conflicting content | A short list of titles to choose from |
| Insufficient information | Greeting, empty text, nothing to search on | A request to say more |
| No approved match | Nothing showable or blocked matches | "I don't have information on that", with the support action |
| Unsupported | A request to do something ("cancel my pass now"), or medical advice | A fixed sentence; no article |
| Restricted | The match needs sign-in, another role, or a product that is off or unconfirmed | The fixed sentence for that case |
| Temporarily unavailable | Suspended article, switch state unknown, or the store cannot be read | "Try again later" |
| Human assistance | The customer asks for a person | The support hand-off |

### 2.6 Languages

A Kiswahili text is served only if it is approved and was written from the English text the version has now. Otherwise the approved English is served with a one-line notice that the answer is in English only (reason `translation_missing`, `translation_not_approved` or `translation_out_of_date` for staff). Unapproved Kiswahili is never shown and never used to find an article. Nothing is translated automatically. A stricter policy, refuse instead of falling back to English, is one setting (`missingTranslation: 'refuse'`) and is tested; which to use is an owner decision.

### 2.7 Customer reply and diagnostics are separate

The customer reply has only: kind, language, text, optional notice, the article (key, version, language, title, question, answer), choices (key, version, language, title) and action names. Reason codes, scores, product keys, switch names and what was removed are returned only in `diagnostics`, which only the simulator exposes, to staff.

### 2.8 Use by AI-1

`createKnowledgeFaqTool({ retrieval })` has the same name, scope and contract as AI-1's mock FAQ tool and can be injected in its place. The session it uses is the one AI-1 verified, never anything from model output. The mock tool remains for tests. An FAQ reply carries only FAQ cards and article references; it is never the source of a balance, date, price, stock or payment status. No customer route exists, and the customer-assistant switches remain off.

## 3. Staff API

All routes: `chain(requireAiKnowledgeAdmin, requireAuth('admin'), requireAcl(<any knowledge scope>))`, then a per-action permission check in the service against the account's **stored** permissions, read on every request.

| Method and path (under `/admin/assistant/knowledge`) | Purpose | Permission |
|---|---|---|
| GET `/categories` | The 20 categories and which are sensitive | any |
| GET `/articles` | List and search (text, category, status, product; paged) | any |
| GET `/articles/:articleId` | One article with all versions, languages and events | any |
| GET `/articles/:articleId/history` | Who did what, when, and why | any |
| POST `/articles` | Create an article with its first draft | author |
| POST `/articles/:articleId/versions` | New draft version; also how archived content is restored | author |
| PUT `/versions/:versionId` | Edit a draft's controls (audience, product, dates, source) | author |
| PUT `/versions/:versionId/translations/:locale` | Save one language's words | author (English), translate (others) |
| POST `/versions/:versionId/translations/:locale/approve` | Approve one language's words | translation review |
| POST `/versions/:versionId/submit` | Send for review | author |
| POST `/versions/:versionId/request-changes` | Send back with a reason | review |
| POST `/versions/:versionId/approve` | Approve the article | review |
| POST `/versions/:versionId/reopen` | Return an approved version to draft | author |
| POST `/versions/:versionId/publish` | Publish (or schedule, if the start is in the future) | publish |
| POST `/versions/:versionId/schedule` | Schedule for the reviewed start date | publish |
| POST `/versions/:versionId/unschedule` | Cancel a schedule | publish |
| POST `/versions/:versionId/suspend` | Stop serving, with a reason | publish |
| POST `/versions/:versionId/resume` | Serve again | publish |
| POST `/versions/:versionId/withdraw` | Withdraw, with a reason | publish |
| POST `/versions/:versionId/discard` | Discard a draft | author |
| POST `/versions/:versionId/archive` | Archive | publish |
| GET `/products` | The product register with today's decisions for a guest | any |
| POST `/simulate` | Simulate a retrieval | any |

### 3.1 Permission matrix

| Action | view | author | translate | translation review | review | publish |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| See categories, articles, history, products; simulate | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Create, edit, submit, reopen, discard, new version | | ✓ | | | | |
| Write English text | | ✓ | | | | |
| Write a translation | | | ✓ | | | |
| Approve a language's words (not one's own) | | | | ✓ | | |
| Approve or return an article (not one's own) | | | | | ✓ | |
| Publish, schedule, suspend, resume, withdraw, archive | | | | | | ✓ |

- Nobody holds any of these by default, including existing administrators and super-admins. A super-admin passes the route guard, and is then refused by the service until a grant is stored.
- `knowledge_translation_review`, `knowledge_review` and `knowledge_publish` can be granted only by a super-admin.
- An author cannot review or approve their own article; a translator cannot approve their own translation; holding every permission does not change that.
- Standard content: a reviewer who has also been given publish may publish what they reviewed. Sensitive content (KB-06, KB-15, KB-16, KB-19, KB-20, or any article marked commercial, partner or internal): needs a verified source and a publisher who neither wrote nor reviewed it. Both rules are also database constraints.

## 4. Simulation

`POST /simulate` takes a question or key, a caller type (`guest`, `member`, `gym_owner`, `trainer`, `vendor`), a language, and assumptions: environment, runtime switches, a product's classification or confirmation, pilot membership, eligibility, and commercial availability. It returns the matched article, version and language, the match reason and points, restrictions with their reasons, the availability decision, reason codes, the proposed customer reply and whether it could be displayed.

Isolation, each tested:

- The caller is invented for the call. No account is looked up except the staff member's own permission grant; no token, session or id is produced.
- Only the three knowledge tables are read.
- Assumptions live for one call. Environment variables, the product register, runtime switches and business eligibility are unchanged afterwards; the register object is frozen.
- An assumption can only be used through the simulator, by staff with a knowledge permission.

No portal screen was built.

## 5. Customer fallbacks

| Situation | Reply kind | Sentence |
|---|---|---|
| No approved knowledge; unknown product; confidential content; expired | `no_answer` | AI-1 "no information" + support |
| Missing translation; translation awaiting approval | `answer` with notice | Approved English + "English only" notice |
| Disabled feature; unconfirmed commercial availability; pilot only | `not_available` | AI-1 "unavailable" |
| Restricted role | `not_for_role` | AI-1 "not for this account" |
| Authentication required | `sign_in_required` | AI-1 "sign in" + sign-in action |
| Ambiguous | `clarify` | New: one or several choices |
| Too little to go on | `say_more` | New |
| Service unavailable; suspended | `unavailable_now` | AI-1 "cannot answer now" |
| Request to act; medical | `unsupported` | AI-1 "unsupported" |
| Human assistance requested | `handoff` | AI-1 support hand-off |

Four sentences are new (clarify one, clarify many, say more, English only). Their English is an engineering draft for the owner to accept, and their Kiswahili is a marked placeholder `[SW PENDING NATIVE REVIEW]`, listed in `flexi-kiswahili-review-inventory.md`. The others reuse AI-1 wording, itself still pending native review.

## 6. Tests

- `specs/assistant-ai2b-retrieval.specs.mjs`: 17 tests (rules, availability, thresholds, retrieval against the database, ranking, restricted exclusion, languages, fallbacks, dates and scheduled replacement, withdrawal during retrieval, store outage, AI-1 integration, benchmark, latency).
- `specs/assistant-ai2b-admin.specs.mjs`: 13 tests (switch and guards, permission catalogue, nobody granted by default, each permission, maker-checker and sensitive approval, lifecycle, scheduling, concurrent publication, listing, product inspection, simulation, simulation isolation, the wired service).

## 7. Limits

- English matching only handles simple plurals and one-slip misspellings; it has no synonyms beyond approved alternative questions and keywords. The remedy is content (alternative questions), not a smarter matcher.
- Kiswahili retrieval quality is unmeasured (see the benchmark).
- Every question reads all articles in force. Measured at about 13 ms for a thousand; fine now, to be revisited in the thousands.
- The four new sentences and the 25 glossary equivalents await review.
- Product confirmation is recorded in code, not in a screen.
