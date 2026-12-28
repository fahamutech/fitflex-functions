# Flexi · AI-2D1 implementation report

27 December 2026. Covers checkpoints 5 to 9 of the authorisation and the final delivery list. AI-2D1 work is
committed locally only and has not been pushed. Nothing is merged, deployed, approved or published.

## Branches and commits

| Work | Repository | Local branch | Head | Pushed |
|---|---|---|---|---|
| AI-2C backend | fitflex-functions | `feat/flexi-ai2c-backend-1224` | `aef6918` | Yes, PR #505 |
| AI-2C portal | fitflex-portal | `feat/flexi-ai2c-portal-1224` | `0d11b3b` | Yes, PR #382 |
| Rewards read-only availability | fitflex-functions | `feat/flexi-rewards-availability-1227` (from `aef6918`) | `84354b4` | No |
| AI-2D1 backend | fitflex-functions | `feat/flexi-ai2d1-knowledge-1227` (from `aef6918`) | see `git log` (this report is in its last commit) | No |
| AI-2D1 portal | fitflex-portal | `feat/flexi-ai2d1-portal-1227` (from the AI-2C portal branch) | `44acf63` | No |

The Rewards branch was kept local because the authorisation approves implementing it but does not say to push it.

## Checkpoint 5 · Rewards read-only availability

Implemented exactly as the approved proposal, as its own small commit (`84354b4`):

- The existing Rewards switch function is reused. The read-only probe is passed in through the existing start-up
  composition (`src/bootstrap/services.mjs`); no assistant module imports anything from Rewards.
- The Rewards allow-list and guard tests are unchanged. Rewards is not activated; no commercial setting is touched;
  there is no access to stamps or balances and no redemption or write path.
- The Rewards product entry stays **Disabled** and unconfirmed.

Tests (new file, 12 tests): the six isolation tests from the proposal, plus the six owner checks: a true master switch
cannot override a Disabled classification; cannot override a missing commercial approval; general information is
available only when every condition allows it; a true switch does not establish gym or member eligibility; a missing,
false or failing probe stays unavailable; existing Rewards behaviour is unchanged.

Result on an isolated database: all assistant specs, the permission sweep and every Rewards (`loyalty-*`) spec:
541 tests, 541 passed. Nothing outside the approved scope was needed.

## Checkpoint 6 · Initial knowledge drafting

The 36 "ready" questions were re-checked one by one against the released app's own English wording (fitflexmobile
`main` at `5e3dda5`) and the approved documents.

- **31 drafts written.** English only. Each has: stable key, category, title, primary question, answer, alternative
  wordings, keywords, product, audience, required role, required commercial status, runtime controls, source
  references, the date the source was checked, sensitivity, proposed business owner, review requirement, translation
  status, and the open points a reviewer must settle.
- **5 returned to blocked**, because the evidence did not support a customer promise:

| # | Key | What is missing |
|---|---|---|
| 33 | `checkin-visit-not-counted` | What a member is told, and by whom, when a visit is not counted |
| 39 | `payment-receipt` | Whether and how a receipt is issued, and its fiscal status |
| 50 | `owner-own-passes` | Confirmation of the commercial terms for a gym's own passes |
| 62 | `vendor-statement` | Confirmed vendor settlement process and timing |
| 95 | `report-problem-gym` | The approved route and response commitment for a report about a gym |

The target was 36 subject to evidence; content was not written to reach the number. The portal's planning figures
still show 36 ready and 64 blocked, because the planning inventory is unchanged until you accept these five returns.

No draft states a price, visit limit, partner availability, payment channel, refund or settlement time, commission,
insurance benefit, launch date, legal obligation or service commitment. No draft holds live data (prices, balances,
expiry dates, stock, transaction status). A test enforces these rules on the export.

**Deliverables**

- Review pack (human-readable): `docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1-review-pack.md`
- Structured export: `docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1.json`
- Import tool: `scripts/assistant/import-knowledge-drafts.mjs`. It signs in as an author and uses only the staff API
  (reads the list, creates drafts). It accepts only an address on the same computer, refuses a production setting,
  creates nothing twice, leaves any existing article untouched (edited, approved or published), and cannot approve or
  publish. Proposed drafts carry "Proposed draft AI-2D1" in their source reference and an unverified source, which
  keeps them distinct from synthetic fixtures (keys starting `demo-`).
- The drafts were loaded only into throw-away local databases. No production, shared development or UAT database was
  touched. No real person's account was created, used or granted anything.

## Draft preview (§9)

- Backend: `POST /admin/assistant/knowledge/versions/:versionId/preview`, staff only, behind the same switch and
  sign-in. Allowed for people who write, translate, review or publish; view-only staff are refused. It reads one
  version, does not use retrieval, and writes nothing. **This is a new endpoint (28 routes under this base).**
- Portal: a **Draft preview** tab on the article page with a "DRAFT PREVIEW" banner, the answer as a customer would
  read it, and the list of what still stands before a customer could receive it. Kiswahili that has not been written
  is shown as missing, never filled in from English.
- The three views are labelled apart: **Draft preview** (article page), **Approved knowledge simulation** (Playground),
  and **Customer-eligible response** or **Not a customer answer** on every simulated reply.
- Tested: after previewing every draft, no customer question is answered from a draft.

## Checkpoint 7 · Business decision backlog

- `docs/ai/flexi-knowledge-decision-backlog-2026-12-27.md`: all 64 blocked questions and the 5 returned ones, grouped
  into 19 decisions (KD-01 to KD-19), each with the business question, affected keys, number blocked, existing
  evidence, conflicts, options, a recommendation with its reason, proposed owner, sensitivity, whether legal or
  finance review is needed, priority and status. **Every decision is Open. No recommendation has been applied.**
- `docs/ai/flexi-product-confirmation-request-2026-12-27.md`: all 25 product areas. Only Support is confirmed.
  Nothing was confirmed by this work.

## Kiswahili preparation (§10)

- `docs/ai/flexi-kiswahili-review-inventory-2026-12-27.csv`: 850 rows with the columns you listed. Priority 1
  (assistant replies) 63, Priority 2 (knowledge articles) 93, Priority 3 (portal strings) 694.
- Reconciliation with the earlier figure of 601: assistant strings 58 to 63 (labels now listed one per row); portal
  strings 543 to 694 (the review round and draft preview added screens); plus 93 article rows that did not exist
  before.
- 757 rows are `pending_native_review`; the 93 article rows are `awaiting_translation`. Every earlier
  `pending_native_review` classification is preserved. 59 rows carry an existing Kiswahili draft.
- **No new Kiswahili was written.** Your proposed terms (Uanachama, Kifurushi, Mpango wa mazoezi, Pasi ya gym) are in
  the "proposed terminology" column for the reviewer. Two of them differ from the approved glossary
  (`docs/localization/fitflex-terminology-glossary.md`); the difference is flagged in the sheet and the glossary was
  not changed.

## Checkpoint 8 · Knowledge evaluation

- `src/assistant/evaluation/`: saved scenarios with expected article, refusal, clarification, language, audience and
  product restriction, fallback, actual outcome, pass or fail, and the reason for a failure.
- Batch 1 holds 62 scenarios: 31 "a draft is not served to a customer" and 31 "draft preview shows the draft to
  staff". **All 62 pass.** The two kinds are counted separately, and a rule (tested) prevents unpublished content from
  passing any scenario that requires publication.
- The original 120-question benchmark is unchanged.
- Structure for the future 300-question evaluation (100 English, 100 Kiswahili, 100 mixed) is in place and reports
  **incomplete**: 31 English held, 0 Kiswahili, 0 mixed, no independent reviewer named. Nothing is reported as passing
  for a language set that is not complete.

## Testing

| Check | Result |
|---|---|
| AI-2D1 spec (`specs/assistant-ai2d1.specs.mjs`) | 13 of 13 |
| All assistant specs, permission sweep, staff permission scopes, Rewards guard (AI-2D1 backend) | 194 tests, 194 passed |
| Rewards branch: assistant, permission and all Rewards specs | 541 tests, 541 passed |
| Portal module browser suite on the AI-2D1 branches (includes draft preview and a phone-width check) | 15 passed, 1 skipped (the flag-off test) |
| Portal type-check | Clean |
| Owner demonstration walked end to end by script, as each persona | Passed; seeding repeated with nothing created twice |

Not run for AI-2D1: the whole backend suite and the whole portal regression (run for AI-2C, see the closure report);
a production build of the AI-2D1 portal branch; CI (the branches are not pushed).

## Checkpoint 9 · Owner demonstration readiness

Ready. Procedure: `docs/ai/flexi-ai2d1-owner-demonstration.md`. It starts a local backend and portal on a throw-away
database, creates six synthetic personas, loads the 31 proposed drafts as drafts, and creates ten clearly labelled
synthetic demonstration articles through the real approval steps. It covers the author and reviewer, drafting, draft
preview, approved knowledge simulation, translation review and product restriction demonstrations. Nothing is
reachable from outside the computer.

The simulated answers in the demonstration come from synthetic copies of the drafts; each says in its text that it is
synthetic and not approved FitFlex knowledge.

Screenshots: `.ai2d1-evidence/` in the AI-2D1 backend worktree (not committed).

## External costs

None.

## Remaining risks and known gaps

- The 31 drafts are unreviewed proposals. Each lists open points; some depend on decisions in the backlog.
- All Kiswahili is placeholder or unreviewed draft text pending native review.
- Legal texts remain draft pending Tanzanian counsel; nothing here should be read as legal compliance.
- Payments run on the AzamPay sandbox; partner payouts are made by hand. Vendor settlement timing is unconfirmed
  (this is why the vendor statement question was returned to blocked).
- All flags are off. The customer assistant does not exist as a customer feature.
- AI-2D1 depends on AI-2C: it should be pushed and reviewed only after PRs #505 and #382 are decided.

## Recommended AI-2D2 scope

1. Owner decisions on the backlog, starting with the highest-priority items, and acceptance or rejection of the five
   returns.
2. Review of the 31 drafts by named reviewers in an agreed non-production environment, using the portal's own steps.
3. Native-speaker review of the Priority 1 Kiswahili (63 strings), then translation of approved articles.
4. A second batch of drafts for questions unblocked by those decisions.
5. An independently written 300-question evaluation set.
6. Pushing AI-2D1 and the Rewards branch for review, after AI-2C is decided.

Not recommended yet: any model connection, any customer-facing surface, AI-3 or AI-4.
