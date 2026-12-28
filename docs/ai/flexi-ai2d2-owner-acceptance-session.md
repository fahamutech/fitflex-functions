# Flexi · owner acceptance session (AI-2D2)

A guided walk through what AI-2D2 changed, on one computer. Everything runs on a throw-away local database with
synthetic staff accounts. Nothing is deployed, nothing is reachable from outside the computer, no customer record is
read, and no AI model is connected: the Playground is a deterministic knowledge simulation.

This replaces `flexi-ai2d1-owner-demonstration.md` for this phase. Allow about 45 minutes.

## Before you start

| You need | Detail |
|---|---|
| Backend checkout | `fitflex-functions` on branch `feat/flexi-ai2d2-knowledge-1227` (local only, not pushed), packages installed with `npm ci --ignore-scripts` |
| Portal checkout | `fitflex-portal` on branch `feat/flexi-ai2d2-portal-1227` (local only, not pushed), packages installed the same way |
| Tools | Local Postgres, Node 22, the `bfast` command line tool |
| Database | `fitflex_e2e_flexi_demo_d2`. The tools refuse any database that is not on this computer or is not named `fitflex_e2e_*` / `fitflex_demo_*` |

The two branches must be used together: the AI-2D2 portal reads fields only the AI-2D2 backend returns.

## Start it

**Terminal 1, in the fitflex-functions checkout**

```bash
export DEMO_DB=postgresql://localhost:5432/fitflex_e2e_flexi_demo_d2
FITFLEX_USE_CI_DB=1 DATABASE_URL_CI=$DEMO_DB DATABASE_URL=$DEMO_DB NODE_ENV=development KYC_ENFORCEMENT=off \
ZEBRA_BASE_URL=http://127.0.0.1:9 VERIFICATION_EMAIL_PROVIDER=fake JWT_SECRET=fitflex-dev-secret-change-me \
AI_KNOWLEDGE_ADMIN=true AI_ASSISTANT=false AI_PUBLIC_ASSISTANT=false AI_MEMBER_ASSISTANT=false \
sh -c 'node scripts/create-db.mjs && npx knex --knexfile knexfile.cjs migrate:latest && bfast fs serve --port 4590 --static'
```

Only the staff knowledge switch is on. The three customer assistant switches are off on purpose.

**Terminal 2, in the fitflex-portal checkout**

```bash
NEXT_PUBLIC_API_BASE=http://localhost:4590 NEXT_PUBLIC_AI_KNOWLEDGE_ADMIN=true NEXT_DIST_DIR=.next-dev-demo npx next dev -p 4591
```

**Terminal 3, in the fitflex-portal checkout** (once; safe to run again, it creates nothing twice)

```bash
FITFLEX_FUNCTIONS_DIR=<path to the fitflex-functions checkout> DEMO_DATABASE_URL=postgresql://localhost:5432/fitflex_e2e_flexi_demo_d2 DEMO_DRAFTS_FILE=flexi-knowledge-drafts-batch-1-revision-1.json node scripts/assistant-knowledge-demo.mjs seed
```

Expected output: `Proposed drafts: created 31`, `Synthetic demo articles: created 10`. `DEMO_DRAFTS_FILE` loads the
revised wording (revision 1). Leave it out to load the original wording instead. Either way they are drafts.

**Open the portal as a persona**

```bash
FITFLEX_FUNCTIONS_DIR=<path to the fitflex-functions checkout> node scripts/assistant-knowledge-demo.mjs open author
```

A signed-in browser window opens at AI Assistant. Run it again with another persona for a second window.

| Persona | Can do |
|---|---|
| `viewer` | Read everything; run simulations. Cannot use Draft preview. |
| `author` | Write and edit drafts, submit for review. |
| `reviewer` | Approve a submitted article or send it back with a reason. Not their own writing. |
| `translator` | Write a translation. |
| `translation_reviewer` | Approve a translation they did not write. |
| `publisher` | Publish, schedule, suspend, withdraw. |

## The session

| # | What to check | Persona | Where | Expected result |
|---|---|---|---|---|
| 1 | Dashboard reconciliation | any | Overview | Planned 100 · Written 31 · Ready and not yet drafted 0 · Blocked 69 · Published 0. "Where the articles stand" is a list of counts with no percentage bar; Customer eligible 0, with the line that the customer assistant is switched off. Synthetic records are in the collapsed block at the bottom and are in none of these numbers. |
| 2 | The five returned questions | any | Readiness, filter Blocked | 69 rows. `checkin-visit-not-counted`, `payment-receipt`, `owner-own-passes`, `vendor-statement` and `report-problem-gym` each show that they were first planned as ready and returned to blocked on 2026-12-27, with the decision they wait for. |
| 3 | Review of the 31 drafts | `author` | Library | 31 drafts, none approved. Open the review pack `docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1-revision-1-review-pack.md` alongside: original wording, proposed wording, reason, source, remaining approval. |
| 4 | Draft preview | `author` | Library → `payment-failed` → Draft preview | The answer under a DRAFT PREVIEW banner, classed **Draft preview only**, with the list of what still stands before a customer could see it. As `viewer` the tab is refused. |
| 5 | Article editing | `author` | Library → any draft → Content | Change a sentence and save. A new version is recorded with your persona as author; the status stays Draft. |
| 6 | Independent review | `author`, then `reviewer` | Review and publish → `demo-renew-pass` | The author cannot approve their own article. The reviewer can approve or send back with a reason. Use only `demo-` articles for this; do not approve a real draft. |
| 7 | Translation workflow | `translator`, then `translation_reviewer` | Translations → `demo-renew-pass` | The Kiswahili text is a marked placeholder awaiting native review. The reviewer cannot be the person who wrote it. |
| 8 | Basic Playground | `viewer` | Playground, Basic | Ask "What is FitFlex Africa?" and "How do I check in?". Each reply carries **Simulation only**, never "Customer eligible", and its text says it is synthetic. |
| 9 | Advanced Playground | `viewer` | Playground, Advanced | Ask "What happens if my payment is pending?" as a member with the payments product assumed confirmed and the payment switches assumed on. An answer appears, still classed **Simulation only** (synthetic record, assumed conditions). The details list which checks pass and which do not. |
| 10 | Product availability restrictions | any | Products; then Playground | 25 areas, only Support confirmed. "How do I earn reward points?" → "I don't have that information." The reply does not say whether a rewards product exists. |
| 11 | Commercially blocked content | any | Readiness, filter Blocked; Playground | Pricing, commission and refund questions are blocked with their decision IDs. In the Playground "How much does a pass cost?" and "What is the commission rate for gyms?" → "I don't have that information."; a refund question gets the payment wording of row 12. |
| 12 | Payment fallback | `viewer`, persona Member | Playground, Basic | "What happens if my payment is pending?" and "I paid twice, where is my refund?" → "I can't check a payment from here. If money has already left your account, do not pay again: contact FitFlex support." No status, no refund time, no promise. |
| 13 | Rewards isolation | any | Products; Playground | Rewards is unconfirmed and no Rewards article is served. The read-only Rewards probe is a separate pull request (functions#506) and is not part of this demonstration. |
| 14 | Knowledge evaluation results | n/a | `docs/ai/flexi-knowledge-evaluation-coverage-2026-12-27.md` | Draft isolation 31 held, draft preview 31, synthetic 120, actual approved 0, independent 0 of 300. Customer-answer accuracy: no evidence. No language set is complete. |

## Reset without losing anything else

The demonstration database is the only thing the session writes to.

- **Start again clean:** stop terminal 1, run `dropdb fitflex_e2e_flexi_demo_d2`, then repeat "Start it". Nothing else
  on the computer is touched.
- **Keep it and carry on:** run the seed command again. It reports what is already there and changes nothing.
- The earlier AI-2D1 demonstration database `fitflex_e2e_flexi_demo` is separate and is not used here.
- `next dev` may rewrite `tsconfig.json` and `next-env.d.ts` in the portal checkout. Put them back with
  `git checkout -- tsconfig.json next-env.d.ts`.

## Limits

- Every answer in the simulation comes from a **synthetic** record. No business article is approved or published.
- Kiswahili shown anywhere is a marked placeholder or an unreviewed draft.
- There is no customer screen and no customer route. The demonstration must stay on this computer.
- Screenshots of this session as prepared on 2026-12-27 are in `.ai2d2-evidence/` of the backend checkout (not committed).
