# Flexi · local owner demonstration (AI-2D1)

Everything here runs on one computer, on a throw-away database, with synthetic staff accounts. Nothing is deployed,
nothing is reachable from outside the computer, no customer record is read, and no AI model is connected: the
Playground is a deterministic knowledge simulation.

## What you need

- The two AI-2D1 checkouts: `fitflex-functions` on `feat/flexi-ai2d1-knowledge-1227` and `fitflex-portal` on
  `feat/flexi-ai2d1-portal-1227`, each with its packages installed (`npm ci --ignore-scripts`).
- The `bfast` command line tool (the same one the browser tests use) and a local Postgres. The demonstration database is named `fitflex_e2e_flexi_demo`; the tools refuse any database that
  is not on this computer or is not named `fitflex_e2e_*` / `fitflex_demo_*`.

## 1. Start the backend (terminal 1, in the fitflex-functions checkout)

```bash
export DEMO_DB=postgresql://localhost:5432/fitflex_e2e_flexi_demo
FITFLEX_USE_CI_DB=1 DATABASE_URL_CI=$DEMO_DB DATABASE_URL=$DEMO_DB NODE_ENV=development KYC_ENFORCEMENT=off \
ZEBRA_BASE_URL=http://127.0.0.1:9 VERIFICATION_EMAIL_PROVIDER=fake JWT_SECRET=fitflex-dev-secret-change-me \
AI_KNOWLEDGE_ADMIN=true AI_ASSISTANT=false AI_PUBLIC_ASSISTANT=false AI_MEMBER_ASSISTANT=false \
sh -c 'node scripts/create-db.mjs && npx knex --knexfile knexfile.cjs migrate:latest && bfast fs serve --port 4590 --static'
```

Only the staff knowledge switch is on. The customer assistant switches are set to off on purpose.

## 2. Start the portal (terminal 2, in the fitflex-portal checkout)

```bash
NEXT_PUBLIC_API_BASE=http://localhost:4590 NEXT_PUBLIC_AI_KNOWLEDGE_ADMIN=true NEXT_DIST_DIR=.next-dev-demo npx next dev -p 4591
```

## 3. Prepare the demonstration content (terminal 3, in the fitflex-portal checkout)

```bash
FITFLEX_FUNCTIONS_DIR=<path to the fitflex-functions checkout> DEMO_DATABASE_URL=postgresql://localhost:5432/fitflex_e2e_flexi_demo node scripts/assistant-knowledge-demo.mjs seed
```

This does three things, and can be run again safely (it creates nothing twice):

1. Six synthetic staff personas (below). No real person's account is created or changed.
2. The 31 proposed business drafts, imported through the staff API as the synthetic author. **They stay drafts.**
3. Ten synthetic demonstration articles (keys starting `demo-`, each saying in its own text that it is synthetic),
   taken through the real steps by the persona allowed to do each one. Nine are published; one waits for review with
   a marked Kiswahili placeholder.

## 4. Open the portal as a persona

```bash
FITFLEX_FUNCTIONS_DIR=<path to the fitflex-functions checkout> node scripts/assistant-knowledge-demo.mjs open author
```

A browser window opens, signed in. Close it to end. Run the command again with another persona for a second window.

| Persona | Can do |
|---|---|
| `viewer` | Read everything; run simulations. Cannot use Draft preview. |
| `author` | Write and edit drafts, submit for review. |
| `reviewer` | Approve a submitted article or send it back with a reason. Cannot approve their own writing. |
| `translator` | Write a translation. |
| `translation_reviewer` | Approve a translation they did not write. |
| `publisher` | Publish, schedule, suspend, withdraw. |

## What to look at

| Demonstration | Persona | Where | What you should see |
|---|---|---|---|
| Dashboard | any | Overview | Written 31, Published 0 for real content; the synthetic records counted apart in the collapsed block. |
| Drafting | `author` | Library, open a proposed draft (for example `create-account`), Content tab | The draft text, its source reference, and the open points still to settle in the review pack. |
| Draft preview | `author` | The same article, **Draft preview** tab | The answer as a customer would read it, under a DRAFT PREVIEW banner, with the list of what still stands before a customer could receive it. As `viewer` the tab explains that preview is not available. |
| Author and reviewer | `author`, then `reviewer` | Review and publish, open `demo-renew-pass` | The reviewer can approve or send back with a reason; the author cannot approve their own article. |
| Approved knowledge simulation | any | Playground, Basic mode | Ask "What is FitFlex Africa?", "How do I create an account?", "How do I find a gym?", "How do I check in?", "How do I find a trainer?", "How do I change the application language?". Each is answered from a synthetic demonstration article and marked **Customer-eligible response**. As the member persona in the Playground, also "Can I use any gym?" and "How do I track an order?". |
| A draft is never an answer | any | Playground, Basic mode | Ask a question only a proposed draft covers, for example "How do I upgrade my pass?". As a guest Flexi has no answer; as a member it asks what you meant and offers only published articles. The draft is never used. |
| Product restriction | any | Playground | Ask "What happens if my payment is pending?" as a member: withheld, because payments are not confirmed as a live service. In Advanced mode, assume the payment controls on and the product confirmed: the answer appears, under a banner saying overrides are active. Reset all assumptions puts it back. Nothing real is changed. |
| Translation review | `translator`, then `translation_reviewer` | Translations, open `demo-renew-pass` | The marked Kiswahili placeholder waiting for native review, the completion bar, the field indicators and the glossary references. A translator cannot approve their own translation. |
| Product register | any | Products | 25 areas; only Support is confirmed; filters; "Not commercially live" on built but unconfirmed products. |

## Limits of this demonstration

- The answers shown in the simulation come from **synthetic** copies of the proposed drafts. They are not approved
  FitFlex knowledge and say so in their text.
- Kiswahili shown anywhere is a marked placeholder or an unreviewed draft.
- The customer assistant does not exist as a customer feature: there is no customer screen and no customer route.

## Clearing up

Stop the three terminals, then:

```bash
dropdb fitflex_e2e_flexi_demo
```
