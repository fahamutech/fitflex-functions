# Flexi · AI-2A knowledge foundation

Status: built on branch `feat/flexi-ai2a-knowledge-1224`, dormant. Nothing here is reachable by a customer, a route
or a job. Authorised by "AI-1 Conditional Acceptance, Closure and AI-2A Authorisation" (24 December 2026).
Builds on AI-1 (`docs/ai/flexi-ai1-foundation.md`).

## 1. What AI-2A adds

| Part | File | What it is |
|---|---|---|
| Knowledge tables | `db/migrations/20270503100000-assistant-knowledge.cjs` | Four new tables. No existing table is altered. |
| Knowledge rules | `src/assistant/knowledge/knowledge-rules.mjs` | Categories, lifecycle, maker-checker, when content may be shown. Pure. |
| Knowledge store | `src/assistant/knowledge/knowledge-store.mjs` | Create, version, translate, move through the lifecycle, read for one caller. Not wired at start-up. |
| Product availability policy | `src/assistant/product-availability.mjs` | The one place that decides what Flexi may say or do about a product, for whom. Pure. |
| Runtime controls | `src/assistant/runtime-controls.mjs` | Reads the existing switches by name. Adds none. |
| Specs | `specs/assistant-ai2a-policy.specs.mjs`, `specs/assistant-ai2a-knowledge-db.specs.mjs` | 20 pure tests, 13 database tests. |

Not built, by instruction: retrieval and search (AI-2B), any endpoint, any portal screen (AI-2C), any real article
(AI-2D), any model call.

## 2. What already exists and how it was used

| Existing thing | Where | Decision |
|---|---|---|
| Runtime flags | `src/shared/feature-flags.mjs` | **Reused.** The policy reads them through `runtime-controls.mjs`; it never copies a rule. |
| Gym commercial state | `src/shared/gym-state.mjs` (`isDirectoryOnly`, `COMMERCIAL`), `src/shared/gym-eligibility.mjs` | **Reused** as the authoritative answer about a gym. The policy takes that answer as input. |
| Session roles | `src/assistant/capability-policy.mjs` `KNOWN_ROLES` (JWT `userType`) | **Reused** for article audiences. |
| Audit log | `AuditLog` table, `src/services/audit-log-service.mjs`, `src/shared/audit-redact.mjs` | **Not used for article history.** `AuditLog` is a general `actor/action/target/before/after` log with free-text targets; approval history needs to be queryable per article and version and must survive with the article. A small `AssistantArticleEvent` table does that. AI-2C should also write a one-line `AuditLog` row per publish and withdraw, so the admin audit viewer shows them. |
| Role approval queue | `src/services/admin-approval-service.mjs` | **Not reusable.** It approves partner accounts; it has no versions and no second-person rule. |
| Two-person money approvals | `MONEY_SECOND_APPROVER` flows | **Pattern reused** (the maker and the checker are different people; the database refuses the same id), not the code, which is tied to payments. |
| Message templates | `CommunicationTemplate`, `src/services/template-service.mjs`, `src/shared/communication-templates.mjs` | **Not reusable.** They are outbound campaign messages with variables, bilingual by column, with no review states, sources or audiences. The bilingual idea (one row of words per language) was kept. |
| Moderation | `src/services/moderation-service.mjs` | **Not reusable.** It reviews user-generated content after the fact. |
| Portal permissions | `requireAcl('<scope>')` with scopes held on portal users | **To be extended in AI-2C** with six knowledge scopes (§9). None is created in AI-2A. |
| Translation mechanisms | Mobile `lib/shared/i18n.dart`, portal `src/lib/i18n-*.ts`, website `src/i18n/sw.json`, glossary `docs/localization/fitflex-terminology-glossary.md` (parent repo) | These are compiled UI strings, not content a non-engineer can edit and approve. **The glossary is reused** as the term source for reviewers. |
| FAQ and support content | Website FAQ blocks (15 questions on 4 pages), `/support` static page (`functions/health.mjs`), partner help (`fitflex-portal/src/components/partner-centre/help.tsx`, `fitflexmobile/lib/screens/partner/centre/centre_help.dart`) | **Sources for AI-2D**, listed in §8. Not copied. |
| Settings | `src/services/settings-service.mjs` | Not used: product classification is reviewed code in AI-2A (§5.3). |

## 3. Schema

Four tables. The split follows what changes together: an article's identity never changes; its controls change per
version; its words change per version and per language; its history only grows.

```
AssistantArticle 1 ──< AssistantArticleVersion 1 ──< AssistantArticleTranslation
        │                        │
        └────────< AssistantArticleEvent >┘   (append-only)
```

| Brief's field | Where it lives |
|---|---|
| Article ID | `AssistantArticle.id` |
| Stable article key | `AssistantArticle.articleKey` (unique, lower-case words joined by hyphens) |
| Category | `AssistantArticle.categoryKey` (`KB-01` … `KB-20`; the list is in `knowledge-rules.mjs`) |
| Title, question, answer | `AssistantArticleTranslation.title / question / answer` |
| Alternative questions, search keywords | `AssistantArticleTranslation.alternativeQuestions / keywords` (JSON arrays, per language) |
| Language | `AssistantArticleTranslation.locale` (`en`, `sw`), one row per version and language |
| Intended audience | `AssistantArticleVersion.audience` (`public`, `signed_in`, `roles`) |
| Authorised roles | `AssistantArticleVersion.authorisedRoles` |
| Applicable product | `AssistantArticleVersion.productKey` (a key of the product register, §5) |
| Required feature flags | `AssistantArticleVersion.requiredFlags` (names from `runtime-controls.mjs`) |
| Source reference, version, verification date | `sourceRef`, `sourceVersion`, `sourceVerifiedAt` |
| Author, reviewer | `authorId`, `reviewerId` (+ `reviewedAt`, `reviewNote`) |
| Approval status | `AssistantArticleVersion.status`; per language `AssistantArticleTranslation.reviewStatus` |
| Effective date, expiry date | `effectiveAt`, `expiresAt` |
| Version number | `AssistantArticleVersion.version` (unique per article) |
| Created and modified timestamps | `createdAt`, `updatedAt` on article, version and translation |
| Withdrawal reason | `withdrawalReason` (+ `withdrawnBy`, `withdrawnAt`) |
| Publication history, approval history, audit events | `AssistantArticleEvent` (who, what, from, to, when, why, in order) |

Entities the brief asked to evaluate and that were **folded in rather than given a table**:

- *Categories*: a fixed list of twenty in code. A table adds nothing until Operations wants to add one without a release.
- *Source references*: three columns on the version. One article has one source in every example found; a table can come
  later if an article needs several.
- *Audience restrictions, feature dependencies*: columns on the version (they are reviewed with the text).
- *Approval history, publication history, audit events*: one append-only table instead of three.

Rules the database holds whatever code runs (each has a test that writes straight to the table):

- an article key is unique; a version number is unique per article;
- one version at most is being served (`published` or `suspended`) and one at most is in preparation;
- the reviewer is never the author; a translation is never approved by the person who wrote it;
- no `approved` without a reviewer, no `published` without a publisher, no `withdrawn` without a reason;
- an expiry is after its start; a role audience names at least one role.

Every row is synthetic until AI-2D. The migration's `down` refuses to run while any row exists.

## 4. Lifecycle

Eight states are stored. **Expired** and **scheduled** are worked out from the dates when the article is read, so no
job has to run for an article to stop being served at its expiry.

```
draft ──submit──> pending_review ──approve──> approved ──publish──> published ──suspend──> suspended
  ^                   │                          │                   │  ^                     │
  │            request_changes                 reopen             withdraw └──────resume───────┘
  │                   v                          │                   v
  └──submit── changes_requested                  └──> draft      withdrawn ──archive──> archived
                                                                (a newer published version archives the old one: "supersede")
```

| Step | Who (permission) | Rule |
|---|---|---|
| submit | author | English text must exist |
| request changes | reviewer | not the author; reason required |
| approve | reviewer | **not the author** |
| reopen | author | reason required; clears the approval |
| publish | publisher | a separate permission from review; at least one language approved; not already expired |
| suspend / resume | publisher | suspend needs a reason |
| withdraw | publisher | reason required and kept |
| discard, archive | author / publisher | |
| supersede | the system only | happens inside the publish of a newer version |

**Changing published words** means a new version: it is copied as a draft, reviewed again, and replaces the old one
only when it is published. The old version is kept, archived, with a pointer to what replaced it.
**Restoring** a withdrawn or archived version is the same thing: a new draft copied from it. Nothing is ever restored
straight to published.

**Translations.** Each language has its own state: `draft`, `pending_native_review`, `approved`. A Kiswahili text can
arrive after the English is live. Approved words are locked; changing them needs a new version. If the language asked
for is missing or not approved, the answer is a reason code (`translation_missing`, `translation_not_approved`), never
the other language and never generated text. What Flexi says in that case is a fixed sentence owned by the backend
(AI-2B).

Open point for the owner: may the person who approved an article also publish it? The code allows it today (two
permissions, not three people). See the report §19.

## 5. Product availability policy ("product truth")

### 5.1 The decision

`evaluateAvailability({ productKey, permission, … })` answers one question: may Flexi do *this* about *this product*
for *this caller* now? It returns `{ allowed, classification, reasons[] }`.

Inputs, each of which can only take permission away:

| Brief's condition | Input | Source |
|---|---|---|
| Environment | `environment` | `runtimeEnvironment()` from existing settings; not stated means refused |
| Runtime feature flags | `runtime` | `readRuntimeControls()`: the product's own flag functions |
| Product classification | `register[productKey].classification` | the product register (reviewed code) |
| Audience, role, authentication | `session` | the verified session only |
| Pilot eligibility | `pilot.member` | the product's own pilot mechanism (none is wired yet, so every pilot is closed) |
| Product / partner eligibility | `eligibility.allowed` | the business service that owns the rule, passed in |
| Commercial availability | `commercial.available` | for example gym state (`isDirectoryOnly`) |
| Knowledge approval, effective and expiry dates | `knowledge` | `servableContent()` from the knowledge rules |
| Applicable restrictions | `register[productKey].permissions`, `personalRoles`, `actionsOn` | register, `AI_ACTIONS` |

Order: unknown product or classification → not live → environment → runtime controls, pilot, internal → what is
offered → sign-in and role → actions switch → commercial and eligibility → knowledge. A product that is not on offer is
refused before sign-in is mentioned.

### 5.2 Classifications and what they allow

| Classification | Flexi may |
|---|---|
| LIVE | whatever the register lists, subject to every other input |
| PILOT | the same, only for callers the pilot mechanism names |
| INTERNAL_TESTING | the same, only for staff, never in production |
| DEVELOPMENT, DISABLED, PLANNED | nothing; not mentioned |
| RETIRED | nothing (`product_retired`); a "no longer offered" sentence needs an owner-approved text first |
| UNKNOWN, or anything not in the register | nothing (`classification_unknown`, `product_unknown`) |

Six graded permissions: `explain`, `recommend`, `show`, `direct`, `retrieve_personal`, `initiate_action`. No product in
the register lists `initiate_action` (a test holds that).

### 5.3 Who governs what

- **Product & Operations** own each product's classification and each article. In AI-2A the register is a reviewed
  code file, so a change is visible, attributable and reversible; AI-2C adds a read-only view of it. Moving the
  classification into the database is possible later but adds a way to be wrong without review.
- **Engineering** owns the runtime controls and the session rules.
- An administrator can make Flexi say **less** (suspend an article, classify a product down). Nothing an administrator
  configures can make Flexi say more than the runtime allows: a `LIVE` classification with its switch off is refused
  (`runtime_control_off`), and a switch on with a `DISABLED` classification is refused too (`product_not_live`).

### 5.4 Reason codes

`product_unknown`, `permission_unknown`, `classification_unknown`, `product_not_live`, `product_retired`,
`pilot_not_eligible`, `internal_only`, `environment_not_allowed`, `runtime_control_off`, `runtime_control_unknown`,
`permission_not_offered`, `sign_in_required`, `role_not_allowed`, `actions_disabled`, `eligibility_not_confirmed`,
`eligibility_refused`, `commercially_unavailable`, `knowledge_not_servable`, `knowledge_product_mismatch`.
Content reasons: `article_not_found`, `article_not_published`, `article_not_yet_effective`, `article_expired`,
`translation_missing`, `translation_not_approved`, `sign_in_required`, `role_not_allowed`, `locale_unknown`.
These are for logs, the simulator and tests. The customer sees a fixed sentence, not a code.

## 6. Flag mapping

Classifications are **Engineering's reading of the code on release-candidate `30d4270`, to be confirmed by Product &
Operations.** "Live state" is what the project notes record, not something this phase measured in production.

| Product key | Classification (proposed) | Runtime control | Notes |
|---|---|---|---|
| `company_info`, `support`, `registration`, `privacy`, `terms` | LIVE | none | Content only. Legal text is draft pending Tanzanian counsel. |
| `platform_pass` | LIVE | none | Personal data for members only. |
| `gym_discovery` | LIVE | none | |
| `gym_access`, `check_in` | LIVE | none | Per-gym and per-member answers must come from the gym eligibility and check-in services. |
| `payments` | LIVE | `AZAMPAY_PAYMENTS` | AzamPay is still sandbox in live. |
| `refunds` | LIVE | none | Explain and direct only. Flexi never starts a refund. |
| `trainers`, `marketplace`, `activities`, `corporate_wellness`, `gym_owner_tools`, `vendor_tools` | LIVE | none | |
| `events` | LIVE | `EVENTS_MODULE` | |
| `gym_custom_passes` | LIVE | `GYM_CUSTOM_PASSES` | Commercial: partner gyms only. |
| `rewards` | DISABLED | `REWARDS_PROGRAMME` (**not wired**) | The Rewards module has a guard spec listing every file allowed to refer to it. Wiring its switch into Flexi means adding Flexi to that list: an owner decision. Until then it is unknown, so refused. |
| `gym_directory` | DISABLED | `GYM_DIRECTORY` | Flag off in live. |
| `partner_plans` | DISABLED | `PARTNER_PLANS` | On release-candidate only. |
| `programmes` | DISABLED | `PROGRAMMES_CATALOGUE` | Flag off. |
| `insurance` | UNKNOWN | none | No insurance product exists in the code. |
| `partner_insights` | PLANNED | none | |

Further controls an article can name: `EVENTS_REGISTRATION`, `PARTNER_COMMERCIAL_CENTRE`, `SHOP_HOME_V2`,
`WEB_GYM_PROFILE`, `WEB_QR_CHECKIN`. A name that is not in `runtime-controls.mjs` is refused when the article is
written and again when it is read.

## 7. How an answer will be decided (for AI-2B)

```
question ─> retrieval (AI-2B) ─> article key
        ─> knowledge-store.readForCaller(key, { locale, session })      content rules
        ─> evaluateAvailability({ productKey, permission, runtime, session, knowledge, … })   product rules
        ─> both allow: the approved words are shown.  Either refuses: a fixed sentence and, where useful, /support.
```

The AI-1 capability policy reads the same truth through `productTruthFor()`, so there is one source.

## 8. Knowledge source inventory (KB-01 … KB-20)

Readiness: **A** approved source exists and could be drafted now · **B** source exists but needs an owner decision or
confirmation · **C** depends on legal counsel · **D** no approved source.
"Approved Kiswahili" means reviewed by a native speaker. **None exists for any category**: the website's
`src/i18n/sw.json` opens with "DRAFT Kiswahili. Every string must be reviewed by a native speaker before launch", the
app and portal strings are under the open Swahili review, and the glossary marks most terms "Recommended".
Paths are relative to the repo named; `canon/` and `docs/localization/` are in the parent repo; the website is
`nassabuba/fitflex-website`.

| # | Category | Existing source material | Business service or rule (authoritative) | English | Flags | Missing / decision needed | Proposed owner | Ready |
|---|---|---|---|---|---|---|---|---|
| KB-01 | Company information | `canon/00-master-brain/vision-mission.md`, `who-we-serve.md`, `business-model.md`; website `src/pages/about.html`, `site.config.json` (company name, address) | none | Website text (published) | none | Office hours and phone are empty in `site.config.json` | Product | A |
| KB-02 | Registration and accounts | Website `app.html`; app sign-up strings | `registration-service.mjs`, `auth-service.mjs`, `identity-service.mjs` | App strings only | `IDENTITY_V2`, PIN login (dormant) | Which sign-in methods to describe while Identity V2 is dormant | Product | B |
| KB-03 | Memberships and passes | `canon/03-market-intelligence/gym-tiers-and-pricing.md`, `canon/00-master-brain/glossary-and-metrics.md` (FACT / ASSUMPTION tags) | `subscription-service.mjs`, `src/shared/default-subscription-tiers.mjs`, `gym-pass-rules.mjs` | Website home FAQ | `GYM_CUSTOM_PASSES` | Prices must be read from the catalogue at answer time, never written into an article; confirm which glossary figures are FACT | Product + Finance | B |
| KB-04 | Gym discovery and eligibility | Website home FAQ ("Which gyms can I use?"); `docs/gym-directory/*` | `gym-eligibility.mjs`, `gym-state.mjs`, `gym-directory-service.mjs` | Website FAQ; `GYM_REFUSAL_COPY` (en + sw) | `GYM_DIRECTORY` (off) | Wording for a directory-only gym beyond the existing refusal | Operations | A |
| KB-05 | Check-in | Website home FAQ ("How do I check in?") | `check-in-service.mjs`, `checkin-status.mjs`, `web-checkin-intent.mjs` | Website FAQ | `WEB_QR_CHECKIN` | Real gym QR run not yet done; visit-logging window wording | Operations | B |
| KB-06 | Payments and refunds | Website home FAQ ("How do I pay?") | `refund-service.mjs`, `events-refund-policy.mjs`, `vendor-refund.mjs`; payment services | Website FAQ, **which is out of date**: it names M-Pesa, Airtel Money and Selcom, while AzamPay is the only provider in the code | `AZAMPAY_PAYMENTS` | Approved list of payment methods; refund timelines (none is approved); AzamPay is sandbox | Finance | D |
| KB-07 | Gym owner operations | Website `partners-gyms.html` (5 FAQ); `canon/05-sales-partnerships/*`, `canon/07-operations/gym-vetting-sop.md`; partner help in portal and app | settlement services, `partner-plan-service.mjs` | Website FAQ; partner help | `PARTNER_PLANS` (off) | Payout rate and schedule are empty in `site.config.json`; settlement job still in shadow | Operations | B |
| KB-08 | Trainers and bookings | Website `trainers.html`, `partners-trainers.html` (3 FAQ) | `trainer-booking-service.mjs`, `trainer-pricing.mjs` | Website FAQ | none | The 24-hour cancellation rule is unconfirmed; trainer no-show handling | Operations | B |
| KB-09 | Vendors | Website `partners-vendors.html` | vendor services, `vendor-refund.mjs` | Website text | `VENDOR_*` | Vendor settlement has not had a real phone or live run | Operations | B |
| KB-10 | Marketplace | App shop strings | `shop-service.mjs`, `order-lifecycle.mjs`, `shop-pricing.mjs`, `marketplace-pricing.mjs` | App strings only | `SHOP_HOME_V2` and others (off) | Delivery and returns policy has no approved text; manual payments only | Operations | D |
| KB-11 | Rewards | `docs/loyalty-m5-member-support.md`, `docs/i18n/rewards-swahili-native-review.md` | Rewards services | Draft support notes | Rewards switches (off) | Module is off; not to be mentioned to members | Product | D (disabled) |
| KB-12 | Activities and challenges | App strings | `activity-service.mjs`, `challenge-service.mjs` | App strings only | none | Step counting and run recording need a real device; privacy ruling A-02 pending | Product | B |
| KB-13 | Events | Portal events pages; `events-refund-policy.mjs` | `events-registration-service.mjs`, `events-payment-service.mjs`, `events-refund-service.mjs` | App and portal strings | `EVENTS_MODULE` and sub-flags | Decision D35; organiser payouts are manual | Operations | B |
| KB-14 | Corporate wellness | Website `business.html` (3 FAQ) | `b2b-*` services | Website FAQ | none | Pricing is "to confirm" in the pitch brief | Sales | B |
| KB-15 | Insurance | **None.** No insurance product, document or text was found. | none | none | none | Whether this category exists at all | Owner | D |
| KB-16 | Charging and commissions | `canon/00-master-brain/business-model.md`, `canon/08-finance/pass-unit-economics.md`, `src/shared/partner-plans.mjs` | settlement and payout services | Internal documents, not customer text | `PARTNER_PLANS` | Commission figures for publication; VAT (DR-05); split percentages open | Finance | D |
| KB-17 | Troubleshooting | None as a collected source; `/support` page | `checkin-status-service.mjs` and others | none | none | To be written from support experience; needs the unanswered-enquiry log (AI-2C) | Support | D |
| KB-18 | Support | `/support` page (`functions/health.mjs`); website `contact.html`; `site.config.json` (`support@fitflex.af`, reply within 2 days) | none | Published | none | Office hours and phone are empty; WhatsApp channel not approved for Flexi | Support | A |
| KB-19 | Privacy | Website `src/legal/privacy.html`; legal drafts (owner's `Documents/FitFlex/Legal`) | none | **Draft pending Tanzanian counsel** | none | Counsel review not sent; Flexi must point to the document and not paraphrase it | Legal | C |
| KB-20 | Terms | Website `src/legal/terms.html`, `partners.html`; `member-terms.mjs`, `partner-agreements.mjs` | `terms-service.mjs` | **Draft pending Tanzanian counsel** | none | As KB-19 | Legal | C |

Sources for the first 100 articles: the 15 website FAQ questions (after the payment answer is corrected); the
`/support` page; the partner help texts; the canon documents for KB-01, KB-03, KB-07, KB-16; and the support notes
for Rewards once it is live. That yields roughly 40 to 50 articles from approved material. The rest (payments and
refunds, marketplace, troubleshooting, commissions, insurance) need owner decisions before anything can be written.
Nothing was invented and no article was created.

## 9. Knowledge administration blueprint (AI-2C, not built)

Screens, all in the existing admin portal, all read from one backend API:

| Screen | Purpose |
|---|---|
| Dashboard | Counts by state, articles expiring in 30 days, translations waiting, unanswered enquiries this week |
| Categories | The twenty categories with article counts and readiness |
| Article editor | Controls (audience, roles, product, required controls, source, dates) and words per language side by side |
| Version history | Every version, its state, a diff of words between versions, who did what |
| Translation management | Per language: draft, pending native review, approved; export and import of a review sheet |
| Review queue | Articles in `pending_review`; approve or request changes with a reason |
| Publication | Approved articles; publish now or with a start date; expiry |
| Withdrawal | Suspend, resume, withdraw with a reason |
| Product availability | Read-only: the register, each product's classification, its controls and their current state |
| Sources | Articles by source, and sources not verified for N months |
| Unanswered enquiries | Questions Flexi could not answer (redacted, no identity), grouped, to drive new articles |
| Quality | Answer rate, fallback reasons, articles never used |
| Audit history | `AssistantArticleEvent` per article, plus `AuditLog` rows for publish and withdraw |
| Roles and permissions | Who holds which knowledge permission |

### Role and permission matrix (proposed)

| Permission | View | Write draft | Translate | Approve translation | Review | Publish / suspend / withdraw | Assign permissions |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `knowledge_view` | ✓ | | | | | | |
| `knowledge_author` | ✓ | ✓ | ✓ | | | | |
| `knowledge_translate` | ✓ | | ✓ | | | | |
| `knowledge_translation_review` | ✓ | | | ✓ (not own text) | | | |
| `knowledge_review` | ✓ | | | | ✓ (not own article) | | |
| `knowledge_publish` | ✓ | | | | | ✓ | |
| existing `users` scope | | | | | | | ✓ |

Separation of duties held by the backend and the database: author ≠ reviewer; translator ≠ translation approver.
Held by assignment (recommended): do not give one person both `knowledge_review` and `knowledge_publish`.
Product availability is view-only for everyone in the portal.

API needed in AI-2B (admin only, behind `requireAcl`, flag `AI_ASSISTANT`): list and read articles; create; new
version; update controls; save and approve a translation; lifecycle step; history. Each maps to one store method.

## 10. Testing playground blueprint (AI-2C, not built)

An admin-only screen that **simulates**. It calls the same pure functions with made-up inputs and shows the decision.

Inputs: the enquiry, language, role, signed-in or guest, product classification override, pilot member yes/no, partner
type, each runtime control on/off.

Output: matched intent, matched article and version, the answer that would be shown, evidence (source reference and
version), the article's approval state, the controls evaluated, the availability decision with reason codes, the
capabilities that were restricted, the refusal reason, and whether a customer would see this answer.

Rules:

- it never reads a real member's data: personal tools return the AI-1 synthetic fixtures;
- its overrides exist only in that request; they change no flag, no classification and no session;
- it can show a draft to the person testing, clearly marked "not visible to customers";
- its use is logged (who, when, inputs without free text).

`availabilityMatrix()` already returns every permission's decision for one set of inputs.

## 11. Later sub-phases (documented, not built)

| Phase | Scope |
|---|---|
| AI-2B | Retrieval over published, approved articles (keyword and alternative-question matching in Postgres first; no vector service); the fixed refusal sentences; the admin API of §9; wiring `readForCaller` + `evaluateAvailability` into the AI-1 orchestration in place of the fixture FAQ tool |
| AI-2C | Portal screens of §9 and the playground of §10; the six permissions; `AuditLog` rows |
| AI-2D | Writing the first articles from §8, English first, Kiswahili through native review; owner decisions for the D-rated categories |
| AI-2E | Integration tests, UAT on an isolated database, closure report |
