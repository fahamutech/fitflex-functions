# Flexi assistant · AI-1 foundation

Flexi is the working name of the FitFlex assistant. AI-1 is the foundation only: an in-process service with a
deterministic mock in place of a language model, synthetic data in place of FitFlex records, and every switch off.
It has **no route, no table, no provider call and no client**. Nothing a customer uses can reach it.

Status and evidence: [AI-1 implementation report](AI-1-implementation-report-2026-12-24.md).

## What is where

| File (`src/assistant/`) | What it is |
|---|---|
| `assistant-service.mjs` | The orchestrator: `createAssistantService(deps).handle(request)` |
| `contracts.mjs` | Request, provider-output and response validators; intents, cards, actions, fallback reasons |
| `capability-policy.mjs` | Capability table, `evaluateCapability`, `trustedSession` |
| `tool-registry.mjs` | Tool allowlist; authorises every call against the verified session |
| `provider.mjs` | The provider contract, the bounded call (`callProvider`), the not-configured provider |
| `mock-provider.mjs` | The deterministic mock (keyword rules) |
| `mock-tools.mjs`, `fixtures.mjs` | Synthetic tools and data (ids start with `syn_`) |
| `copy.mjs` | Every sentence Flexi can say, English and Kiswahili (draft) |
| `language.mjs`, `redaction.mjs`, `conversation-context.mjs` | Language detection, redaction and log shape, in-memory context |

Switches live with the others in `src/shared/feature-flags.mjs` (`AI_ASSISTANT_FLAGS`, `aiAssistantFlags(env)`).

## The path of one message

```
handle({ channel, message, locale?, language?, conversationId?, sessionToken? }, transport?)
  1 switches            AI_ASSISTANT off → { ok: false, error: 'feature_disabled' }; nothing else runs
  2 input validation    unknown field (userId, role, gymId …) → invalid_request
  3 session             verifySession(token) → trustedSession(claims); expired/odd → treated as signed out
  4 quota               per member, per guest client and for all guests together, in memory → quota_exceeded fallback
  5 context             bound to the subject; another subject on the same conversation → wiped first
  6 redaction           PIN/OTP/password values, tokens, e-mail, phone, long numbers
  7 language            en | sw | mixed | unknown → answer locale (order of preference below)
  8 provider            ONE call, timeout, no retry; output validated (intent + tool from the allowlists)
  9 capability          switches → product status → sign-in → role
 10 tool                authorised again; identity only from the session; strict parameters
 11 rendering           backend copy + cards with named fields; the model's text is never shown
 12 response validation contract + truth rules (no payment success without an approved payment; no case reference)
 13 usage event         allowlisted fields only
```

A disabled, invalid or refused request returns `{ ok: false, error }`. Everything else returns
`{ ok: true, response }`, including refusals a person should read (sign in, not available, cannot do that).

## Using it (specs only, for now)

```js
import { createAssistantService } from '../src/assistant/assistant-service.mjs';
import { createMockProvider } from '../src/assistant/mock-provider.mjs';
import { createMockTools } from '../src/assistant/mock-tools.mjs';
import { SYNTHETIC_PRODUCT_TRUTH } from '../src/assistant/fixtures.mjs';

const flexi = createAssistantService({
  provider: createMockProvider(), tools: createMockTools(), productTruth: SYNTHETIC_PRODUCT_TRUTH,
  env: { AI_ASSISTANT: 'true', AI_PUBLIC_ASSISTANT: 'true' },      // a spec's own object, never process.env
  verifySession: async token => null,                              // nobody is signed in
});
const { response } = await flexi.handle({ channel: 'web', message: 'Gym gani ipo karibu na Mikocheni?' });
```

Built with no arguments, the service is inert: no provider, no tools, every product disabled, nobody signed in.

## Owner decisions applied in AI-1C (24 December 2026)

**Answer language.** In this order: (1) a language the person explicitly asked for, as the `language` request field
or in their words ("nijibu kwa Kiswahili", "in English please"), remembered for that conversation; (2) the language
saved in their app settings (`locale`); (3) the message language, when it is clearly English or clearly Kiswahili;
(4) the configured default (`defaultLocale`, English unless set). A mixed or unplaceable message is not a reliable
detection, so it falls to the default. Enquiries in English, Kiswahili and a mix of both are understood either way.

**Name.** "Flexi" is a default, passed as `branding.assistantName`. Only the service default holds the word; a spec
fails if any other assistant file hardcodes it. A branded tenant passes its own name.

**Support.** The existing `/support` page is the only destination. `SUPPORT_CHANNELS.planned` names WhatsApp,
telephone, email, support ticket and live agent so configuration can enable them later, each with a destination
Operations has approved. Until then the response contract rejects a card naming any of them, and `caseReference` must
be null, so no contact detail or ticket number can be made up.

**Pilot features** stay hidden: only a `live` product is offered. AI-2A's availability policy adds the pilot rule
(only for people the product's own pilot mechanism names).

**Request limits.** AI-1 first counted every guest in one bucket, so one busy guest (or one script) would have locked
out all guests once the assistant was public. Now:

- a member is counted on their own (`u:<id>`);
- a guest is counted per `clientKey`, an opaque key the receiving code supplies as `transport.clientKey`; it is not a
  request field, so a caller cannot choose their own bucket;
- all guests together have a ceiling (`quota.guestMax`), so many keys cannot multiply the load;
- a guest without a key shares one bucket.

It uses the repo's existing in-memory counter (`createCounterWindow`), so, like every other limiter here, the real
allowance is the figure times the number of servers, and a restart resets it.

*Before the assistant is public* (a later phase, nothing to build or buy now): issue a signed guest session token and
use its hash as the client key; add a per-address limit at the route, as the website intake does with a salted hash;
move the counters to Postgres or the platform's limiter if more than one server runs; add a daily ceiling per guest
and a spend ceiling on the provider; and require a human check only after repeated limit hits. None of this needs
paid infrastructure.

**Kiswahili.** Still draft. `docs/ai/flexi-kiswahili-review-inventory.md` lists all 56 strings for a native reviewer.
Terms follow the project glossary where it decides one.

## Switches

All default off. Only `1`, `true`, `on`, `yes` switch one on; anything else, and any name not listed, is off. Every
switch also needs `AI_ASSISTANT`.

| Switch | Gates | In AI-1 |
|---|---|---|
| `AI_ASSISTANT` | everything | checked first |
| `AI_PUBLIC_ASSISTANT` | FAQ, gym discovery, pass catalogue, support contact | used |
| `AI_MEMBER_ASSISTANT` | own plan, payments, orders; shop sign-in | used |
| `AI_LIVE_INFERENCE` | a paid model | reserved: a live provider is never called |
| `AI_PARTNER_ASSISTANT` | partner tools | reserved: the one partner capability is `planned` |
| `AI_WHATSAPP_ASSISTANT` | WhatsApp channel | reserved: the channel is refused |
| `AI_ACTIONS` | writes | reserved: a write tool cannot be registered |

Do not set any of these on a shared or production environment. There is nothing for them to switch on yet.

## Rules the code holds to

- **Identity** comes from the verified session. A request has no identity field, tools take no identity parameter,
  and a model proposal carrying one (`userId`, `role`, `orgId` …) is rejected.
- **Product truth**: a capability is offered only when its product is `live` in the `productTruth` map. Missing means
  disabled. Code being present proves nothing.
- **Eligibility**: `partner` and `directory_only` are labels. Only the eligibility answer for the signed-in member
  says a plan covers a gym; without one the answer is "can't confirm".
- **Money**: a payment is described by its recorded status. An unrecognised status is `unknown`. The response
  validator rejects success wording unless every payment card is `approved`.
- **Words** come from `copy.mjs`. A provider's free text is accepted by the contract and never displayed.
- **Untrusted text** (catalogue descriptions, the message) is never sent back to the provider as instructions and
  never appears in a card: cards have named fields only.
- **Logs** hold codes and counts. No message, subject id, token, card or tool result.
- **Kiswahili** in `copy.mjs` and the fixture articles is a draft. Every response says
  `swReview: 'pending_native_review'`.

## Adding things later

- **A real provider (AI-4)**: one file that fills `provider.mjs`, with `live: true`; then remove the "never call a
  live provider" line in the service on purpose, behind `AI_LIVE_INFERENCE` and a spending limit.
- **A real tool (AI-5)**: keep the name and output shape in `mock-tools.mjs`, replace `run` with a call to the
  existing service (the description names it), keep `session.sub` as the only subject.
- **A route (AI-3/AI-5)**: `functions/assistant.mjs` with `requireAuth`-derived claims passed as the session; the
  service is then built in `src/bootstrap/services.mjs`. Not before owner approval.
- **Product truth**: replace the fixture with a function of the runtime switches and settings.

## Tests

```bash
node --test specs/assistant-ai1-acceptance.specs.mjs specs/assistant-ai1-units.specs.mjs
```

No database, network, credentials or `npm install` needed. `npm test` picks both files up with the rest of the suite.
