# Flexi · owner acceptance session (AI-2D3)

A guided walk through what AI-2D3 changed, on one computer. Everything runs on a throw-away local database with
synthetic staff accounts. Nothing is deployed, nothing is reachable from outside the computer, no production account or
customer record is used, and no AI model is connected: the Playground is a deterministic knowledge simulation.

This replaces `flexi-ai2d2-owner-acceptance-session.md` for this phase. Allow about 50 minutes.

## Four things that are kept apart

| What you will see | What it is | Can a customer see it? |
|---|---|---|
| Articles whose key starts `demo-`, marked "[Synthetic demonstration text…]" | **Synthetic demo content.** Made-up approved articles so the Playground has something to answer from | No. Always classed "Simulation only" |
| The 43 drafts in the Library (31 revised + 12 Wave 1) | **Proposed business drafts.** Status Draft; visible to staff through Draft preview only | No |
| Nothing yet | **Approved knowledge.** An article a reviewer other than its author has approved | 0 today |
| Nothing yet | **Customer publication eligibility.** Approved, published, product rules met, and a customer channel exists | 0 today. There is no customer channel |

## Before you start

| You need | Detail |
|---|---|
| Backend checkout | `fitflex-functions` on branch `feat/flexi-ai2d3-knowledge-1227` (local only, not pushed), packages installed with `npm ci --ignore-scripts` |
| Portal checkout | `fitflex-portal` on branch `feat/flexi-ai2d3-portal-1227` (local only, not pushed), packages installed the same way |
| Tools | Local Postgres, Node 22, the `bfast` command line tool |
| Database | `fitflex_e2e_flexi_demo_d3`. The tools refuse any database that is not on this computer or is not named `fitflex_e2e_*` / `fitflex_demo_*` |

The two branches must be used together.

## Start it

**Terminal 1, in the fitflex-functions checkout**

```bash
export DEMO_DB=postgresql://localhost:5432/fitflex_e2e_flexi_demo_d3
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

**Terminal 3, in the fitflex-portal checkout** (run both lines once; safe to run again, nothing is created twice)

```bash
FITFLEX_FUNCTIONS_DIR=<path to the fitflex-functions checkout> DEMO_DATABASE_URL=postgresql://localhost:5432/fitflex_e2e_flexi_demo_d3 DEMO_DRAFTS_FILE=flexi-knowledge-drafts-batch-1-revision-1.json node scripts/assistant-knowledge-demo.mjs seed
```

```bash
FITFLEX_FUNCTIONS_DIR=<path to the fitflex-functions checkout> DEMO_DATABASE_URL=postgresql://localhost:5432/fitflex_e2e_flexi_demo_d3 DEMO_DRAFTS_FILE=flexi-knowledge-drafts-wave-1.json node scripts/assistant-knowledge-demo.mjs seed
```

Expected output: first line `Proposed drafts: created 31` and `Synthetic demo articles: created 13`; second line
`Proposed drafts: created 12` and `Synthetic demo articles: created 0, already there 13`.

**Open the portal as a persona**

```bash
FITFLEX_FUNCTIONS_DIR=<path to the fitflex-functions checkout> node scripts/assistant-knowledge-demo.mjs open author
```

Personas: `viewer` (read, simulate), `author` (write drafts, Draft preview), `reviewer`, `translator`,
`translation_reviewer`, `publisher`.

## The session

The "expected reply" column is what the local demonstration returned on 27 Dec 2026, word for word where quoted.

### A · Knowledge and readiness

| # | What to check | Persona | Where | Expected result |
|---|---|---|---|---|
| 1 | Reconciled inventory | any | Overview; Readiness | Planned 100 · Drafted 43 · Ready and not yet drafted 0 · Blocked 57 · Published 0 · Customer eligible 0 |
| 2 | The 31 revised articles | `author` | Library | 43 drafts, none approved. Read the 31 beside the review pack (`flexi-ai2d3-knowledge-review-pack-2026-12-27.md`). Evidence was re-checked on 27 Dec 2026: all 143 cited app strings are still present |
| 3 | Wave 1 content | `author` | Library → `partner-vs-listed-gym`, `fitflex-app-download`, `where-fitflex-operates`, `contact-support` and eight more | 12 new drafts. The other 12 Wave 1 questions stay blocked; their wording alternatives are in `knowledge-drafts/flexi-ai2d3-wave-1-results.md` and are not articles |
| 4 | Draft preview | `author` | any draft → Draft preview | The answer under a DRAFT PREVIEW banner, classed **Draft preview only**, with what still stands before a customer could see it. As `viewer` the tab is refused |
| 5 | Decisions that block questions | any | Readiness → "Business decisions holding questions" | 19 decisions, most blocking first, each with proposed owners and its wave; "Blocks several" marks a decision holding more than one question. No person is assigned |
| 6 | Filter by decision | any | Readiness → select KD-17 | 5 check-in questions, all awaiting a real gym run |
| 7 | Awaiting review or awaiting a decision | any | Readiness → "Where it stands" | Awaiting a business decision 57 · Awaiting review 0 (the 43 drafts have not been submitted for review; submit one `demo-` article to see the count move) |

### B · Membership intent (Playground, Basic, persona Member)

| # | Ask | Expected reply | Why |
|---|---|---|---|
| 8 | How do I upgrade my pass? | "That isn't available right now. You can reach the FitFlex team through the support page. I have not opened a case for you; please contact them directly." **No gyms article is suggested.** | A synthetic upgrade article exists, but pass articles are commercially sensitive and the pass is not confirmed for Flexi. This is the fault reported last session, corrected |
| 9 | Where can I use my pass? | The synthetic "gyms for my pass" article, classed Simulation only | Gym access intent |
| 10 | What gyms are included? | "I found one article that may be what you mean. Is this it?" with the gyms-for-my-pass article only | The question is short; one relevant suggestion, no check-in article |
| 11 | How do I renew? | "I don't have that information." | The renewal demo article is still waiting for review, so it is not used |
| 12 | When does my pass end? / Why is my membership pending? | "That isn't available right now…" | Withheld like #8; see section E for the same questions under the proposed pilot |

### C · Unsupported commercial enquiries (persona Guest, then Gym owner)

| # | Ask | Expected reply |
|---|---|---|
| 13 | How much does a pass cost? | "I don't have that information." |
| 14 | Can I get a discount? | "I don't have that information." |
| 15 | What is the commission rate for gyms? | "I don't have that information." |
| 16 | How do I earn reward points? | "I don't have that information." The reply does not say whether a rewards product exists |

No price, offer, rate or promise appears in any of them.

### D · Payment fallbacks (persona Member)

Each reply ends: "You can reach the FitFlex team through the support page. I have not opened a case for you; please contact them directly."

| # | Ask | Expected reply begins |
|---|---|---|
| 17 | What happens if my payment is pending? | "It sounds like you are asking about a payment that shows as pending. I can't see or check payments from here. Please don't pay again for the same thing while it shows as pending." |
| 18 | My payment failed | "It sounds like you are asking about a payment that did not go through. I can't see or check payments from here, so I can't tell you what happened to it. Before you try again, check whether money left your account; if it did, please don't pay again." |
| 19 | I paid twice, where is my refund? | "It sounds like you are asking about being charged more than once. I can't see or check payments from here, and I can't confirm what was charged. Please don't pay again." |
| 20 | I paid and got no confirmation message | "It sounds like you paid and have not seen a confirmation. I can't see or check payments from here. Please don't pay again for the same thing." |
| 21 | How do I get a refund? | "It sounds like you are asking about a refund. I can't see payments or decide refunds from here, and I can't tell you whether or when a refund would be made." |
| 22 | Where do I find my receipt? | "It sounds like you are asking about a receipt. I can't see payments or send receipts from here." |
| 23 | Did my payment go through? | "I can't check a payment from here. If money has already left your account, do not pay again: contact FitFlex support." |

None states a payment's status, promises a refund, gives a timing, asks for a PIN or card detail, or says a case was opened. The wording is proposed; see `flexi-ai2d3-payment-fallbacks-2026-12-27.md` to mark each one.

### E · Educational and restricted behaviour compared (Playground, Advanced)

Set Authentication state to "Signed in (synthetic)" and Synthetic role to "Member".

| # | Do | Expected result |
|---|---|---|
| 24 | Ask "How do I upgrade my pass?" | Not available. Section C shows the pass as not confirmed |
| 25 | Tick **Assume the proposed educational pilot (simulation only)**, open "What the proposal covers", ask again | The synthetic upgrade article answers, classed **Simulation only**. Section C: Business confirmation "Confirmed · Educational"; Explain and Point to a screen allowed; Recommend, Show offers, Read the person's own details and Start an action refused. 13 areas listed, 13 kept restricted |
| 26 | With the tick on, ask "What happens if my payment is pending?" | Still the conservative payment wording. Payments is kept restricted |
| 27 | Untick, ask #24 again | Not available, as before. Nothing was saved |
| 28 | Products tab | 25 areas; Support is still the only confirmed one. The register did not change |

### F · Directory and partner gyms

| # | Do | Expected result |
|---|---|---|
| 29 | `author` → Library → `partner-vs-listed-gym` → Draft preview | The proposed Wave 1 wording: a listed gym is not a partner gym; a verified badge does not mean a pass is accepted; a partner gym does not accept every pass. **Draft preview only** |
| 30 | Playground, Basic: "What is the difference between a partner gym and a listed gym?" | "I don't have that information." The article above is a draft and is never used here |
| 31 | "How do I find a gym?" / "Can I use any gym?" | The two synthetic gym articles, Simulation only |

### G · Languages and accuracy

| # | What to check | Where | Expected result |
|---|---|---|---|
| 32 | English and Kiswahili status | Translations | Every article: English written, Kiswahili missing. Only `demo-renew-pass` has a Kiswahili text, a marked placeholder awaiting native review |
| 33 | A Kiswahili question | Playground, language Kiswahili: "Nimelipa lakini sijapata pasi" | The payment sentence in English behind the marker "[SW PENDING NATIVE REVIEW]". No Kiswahili was written by engineering |
| 34 | Knowledge accuracy results | `flexi-knowledge-evaluation-coverage-2026-12-27.md` | Targets, the 300-question structure, and the reconciled 120-question benchmark (English 39/40, Kiswahili 27 of 28 run with 12 not run, mixed 39/40, no critical failure). Stated as synthetic and not independent |

## Screenshots of this session

Sixteen, in `.ai2d3-evidence/` of the backend checkout (`d3-01` … `d3-16`), taken from this demonstration on 27 Dec 2026.

## Reset without losing anything else

Stop the three terminals, then:

```bash
psql -h localhost -d postgres -c "drop database if exists fitflex_e2e_flexi_demo_d3"
```

Only this demonstration database is removed.

## Limits

- Every answer in the Playground comes from a synthetic `demo-` article. No real FitFlex article is approved, so nothing here measures real customer-answer accuracy.
- A Kiswahili question whose words the rules do not know (for example "FitFlex ni nini?") is treated as a bare mention of FitFlex and gets "which do you mean?" with two suggestions. Kiswahili intent words wait for a native reviewer.
- Short questions such as "How do I renew?" are offered, not answered, even when the right article is approved: one or two words are not treated as certain.
- Trainer and vendor payouts are made by hand; AzamPay is in sandbox; legal texts are drafts pending Tanzanian counsel; all assistant customer switches are off.
