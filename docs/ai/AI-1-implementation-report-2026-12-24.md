# Flexi assistant · AI-1 implementation report

24 December 2026 · `fitflex-functions` · branch `feat/flexi-ai1-foundation-1224` (committed; pull request into `release-candidate` opened in AI-1C, not merged)

> **Updated for AI-1C on 24 December 2026.** §27 at the end is the closure record. Where an earlier section and §27
> differ, §27 is current. Lines changed in place are marked "AI-1C".

## 1. Executive summary

AI-1 is built and its 25 acceptance criteria pass in automated specs (56 tests, 0 failures, no database or network).
The work is a dormant, in-process assistant foundation: a provider contract, a deterministic mock provider, an
orchestration service, a capability policy, a tool registry with synthetic tools, validated response contracts, seven
default-off switches, and documentation.

AI-1C (§27): it is **committed, regression-tested and in a pull request into release-candidate. It is not merged and
not released.** What stays open:

- **All Kiswahili copy is a draft**, marked `pending_native_review` in every response. AC-20 passes for choosing the
  language; the wording itself is not approved. `docs/ai/flexi-kiswahili-review-inventory.md` lists the 56 strings.
- **One existing test failed once** in the full run and not on the unchanged baseline: a partner-billing test that
  sorts two events by timestamp alone. AI-1 does not touch that code (§27.3).

No external cost, no provider account, no database change, no WhatsApp change, no route.

## 2. AI-0 validation findings

The assessment's technical baseline holds. Differences and additions found in the code:

| # | Assessment said | Verified state | Effect |
|---|---|---|---|
| 1 | functions RC head `8bab620` | RC is now `30d4270` (functions#495, website-intake SMS answer; 4 files) | None on Flexi. AI-1 branches from `30d4270`. |
| 2 | Public website owner and repo unverified | `WEBSITE_INTAKE.md` names `www.fitflex.africa`, repository `nassabuba/fitflex-website`; a checkout exists at `FitFlex/fitflex-website` | AI-3 web chatbot has a home. Repo is outside `fahamutech`; not inspected further. |
| 3 | Routes are "GET candidates" | All 13 exist with the stated guards: `/gyms`, `/gyms/:id`, `/trainers`, `/passes`, `/support` open; `/me`, `/shop/products`, `/me/shop-orders` any signed-in user; `/me/payments`, `/me/checkins` member only; `/operator/dashboard`, `/trainer/me`, `/vendor/payments`, `/me/loyalty/visits` role and flag gated | Capability table mirrors these audiences. |
| 4 | `/support` gives human contact | It is a static bilingual **HTML page**, not data. Contact details live inside the markup | The support tool returns a pointer to the page, not a phone number. |
| 5 | No runtime capability registry | Confirmed. Flags are ~160 functions over `process.env` in `src/shared/feature-flags.mjs` | "Product truth" has to be derived from them in a later phase; AI-1 uses a fixture. |
| 6 | Separate listing from pass acceptance | The backend already has the gate: `src/shared/gym-eligibility.mjs` (purposes incl. `pass_coverage`) with approved `directory_only` wording in both languages | Reused as is; no new wording for that case. |
| 7 | Reuse `requireAuth` / `requireAcl` / `requireGymAcl` | Confirmed in `src/auth/jwt.mjs`. Also `optionalSessionClaims` for open routes that tailor to the caller; sessions are checked for suspension, PIN reset (`sessionsValidAfter`) and forced password change | A future route must pass claims through these, not re-verify. AI-1 mirrors the purpose-token and `pwc` rules in `trustedSession`. |
| 8 | Postinstall migrates and seeds | Confirmed: `"postinstall": "node scripts/migrate.mjs && node scripts/seed.mjs"` | No install was run. The worktree has no `node_modules`. |
| 9 | WhatsApp: Meta provider, opt-out words, Africa's Talking separate | Confirmed. The provider contract already carries `inbound` messages from `parseWebhook` and a free-text `sendMessage` for the 24-hour window. The webhook is guarded by a shared secret in `?token=` | AI-8 can reuse the seam. Whether Meta's signed-payload check is implemented was not verified; treat inbound authenticity as open. |
| 10 | bfast-functions | Route discovery globs the `functions/` folder only (`bfast-function` resolver) | `src/assistant/` cannot become an endpoint by accident. |
| 11 | Mobile GoRouter; portal Next.js + Playwright | Confirmed at the pinned heads: `go_router ^14.8.1` (154 routes), Next `^15.1`, React 19, Playwright | No change. |

Not re-verified (accepted from the assessment): LLM prices, Meta documentation, cost arithmetic.

## 3. Repository baselines

| Repository | Branch | Commit |
|---|---|---|
| fitflex-functions | `origin/release-candidate` | `30d427033b9dfd2ad4115e20a41a1828bafc76b3` (assessment: `8bab620`) |
| fitflex-functions | `origin/main` | `299c2f7aebb6fd10070ebc864156daa310b37ae1` |
| fitflex-mobile | `origin/release-candidate` | `8fbf2a879844dd6104deff970fe985dfc6777918` (matches) |
| fitflex-portal | `origin/release-candidate` | `b36572bbfa34bbc72bbcc049a29813d9a0e504e7` (matches) |
| fitflex (parent) | `origin/release-candidate` | `d3533b5fb22cfb2f06d62561b9c4bdd92e73c38d` |

Work location: git worktree `FitFlex/.wt-fn-flexi-ai1-1224`. The shared checkouts were not switched or edited.

## 4. Architecture decisions

| # | Decision | Why |
|---|---|---|
| D1 | One module folder, `src/assistant/`, built by a factory with every dependency passed in | Matches the service pattern; testable with no environment; not wired into `src/bootstrap/services.mjs` so nothing loads it. |
| D2 | The model proposes, the backend decides | A provider returns only an intent and tool proposals. Validation, capability and tool authorisation happen after, against the verified session. |
| D3 | The backend writes every word | Prices, statuses and policy sentences come from `copy.mjs` and tool data. Provider free text is accepted by the contract and never shown. Removes fabricated facts as a class in AI-1. |
| D4 | One provider call per message, no tool-result loop | Tool output never returns to the model, so catalogue text cannot instruct it. A loop is an AI-4 decision with its own controls. |
| D5 | Requests have no identity field; tools have no identity parameter | The only subject is `session.sub`. A request or proposal carrying one is rejected rather than ignored. |
| D6 | Product status is refused before sign-in is mentioned | Never "sign in to see rewards" for a feature that is off. |
| D7 | Only `live` is offered; `pilot` is refused | A pilot needs an eligibility source that does not exist yet. |
| D8 | Invalid session = signed out, with a "session ended" reason | Public answers still work; private ones ask for sign-in. |
| D9 | Mixed language is answered in Kiswahili unless the caller's preference is English | Assumption, see §26. |
| D10 | Switches in `src/shared/feature-flags.mjs`, read through an injectable `env` | House convention; lets specs avoid `process.env`. Stricter than the house `on()`: sub-switches need the umbrella. |
| D11 | A live provider is never called, whatever `AI_LIVE_INFERENCE` says | AI-1 must not be able to spend. Removing that line is a deliberate AI-4 change. |
| D12 | Context is in memory, bound to the subject, holds no message text | No persistence was authorised; subject binding gives AC-08. |
| D13 | No new dependency | Validators are hand-written, as elsewhere in the repo. |

## 5. Existing capabilities reused

- `src/shared/feature-flags.mjs`: the accepted on-values and file convention (extended, see §7).
- `src/shared/gym-eligibility.mjs`: `GYM_REFUSAL_COPY.directory_only` (English and Kiswahili), imported unchanged.
- Vocabulary mirrored, not imported: gym `commercialStatus` (`src/shared/gym-state.mjs`), shop order statuses
  (`src/shared/order-lifecycle.mjs`), session roles and the purpose-token / forced-password rules (`src/auth/jwt.mjs`),
  the provider-seam shape of `src/integrations/whatsapp/provider.mjs`.
- Test conventions: `node:test`, `specs/*.specs.mjs`, picked up by `npm test` and the completeness reporter.

## 6. New components

Provider contract and bounded call · deterministic mock provider · orchestration service · request / provider-output /
response validators · capability policy and session rule · tool registry · 9 synthetic tools and fixtures · bilingual
copy · language detection · redaction and usage-event shape · in-memory conversation context · 7 switches.

## 7. Files

Created (all new):

| File | Lines |
|---|---:|
| `src/assistant/assistant-service.mjs` | 306 |
| `src/assistant/contracts.mjs` | 252 |
| `src/assistant/copy.mjs` | 121 |
| `src/assistant/mock-tools.mjs` | 86 |
| `src/assistant/fixtures.mjs` | 82 |
| `src/assistant/mock-provider.mjs` | 80 |
| `src/assistant/provider.mjs` | 72 |
| `src/assistant/capability-policy.mjs` | 68 |
| `src/assistant/redaction.mjs` | 53 |
| `src/assistant/tool-registry.mjs` | 52 |
| `src/assistant/language.mjs` | 43 |
| `src/assistant/conversation-context.mjs` | 37 |
| `specs/assistant-ai1-acceptance.specs.mjs` | 702 |
| `specs/assistant-ai1-units.specs.mjs` | 213 |
| `docs/ai/flexi-ai1-foundation.md`, `docs/ai/AI-1-implementation-report-2026-12-24.md` | |

Modified: `src/shared/feature-flags.mjs`, 24 lines appended, none changed or removed (`AI_ASSISTANT_FLAGS`,
`aiAssistantFlags`, `aiAssistantFlagOn`). Nothing imports them outside `src/assistant/` and the specs.

Not touched: `functions/`, `db/`, `src/auth/`, `src/bootstrap/`, `src/integrations/`, `src/services/`, `package.json`,
`package-lock.json`, `.github/`, portal, mobile, parent.

## 8. Provider abstraction

```
provider = {
  name, model,                  // configuration; never chosen by a caller
  live: boolean,                // true = paid external call
  configured: boolean,          // false = nothing can be asked
  propose({ message, locale, detectedLanguage, intents, tools, context, signal })
      → { intent, toolCalls?: [{ name, params }], usage?: { tokensIn, tokensOut }, text? }
  estimateCostUsd({ tokensIn, tokensOut }) → number
}
```

| Requirement (§6 of the brief) | Where |
|---|---|
| Message processing, language selection | `propose` input: redacted `message`, `locale`, `detectedLanguage` |
| Structured outputs, output validation | `validateProviderOutput` (intent and tool allowlists, parameter types, identity keys refused) |
| Tool calling | `tools` offered per caller; `toolCalls` proposed; `tool-registry.execute` decides |
| Token consumption, usage reporting, cost estimation | `usage`, `estimateCostUsd`, response `usage`, usage event |
| Timeouts, error handling, bounded retries | `callProvider`: one attempt, `AbortSignal`, two typed errors, provider error text discarded |
| Configurable model, provider availability | `model`, `configured`, `createNotConfiguredProvider` |

Implemented providers: `mock` and `not_configured`. No SDK installed.

## 9. Role and capability matrix

Implemented in AI-1 (synthetic data; "existing service" is what AI-5 would call):

| Role | Capability | Required permission | Data source | Existing API or service | Switch | R/W | Risk | Phase |
|---|---|---|---|---|---|---|---|---|
| Anyone | `faq.read` | none | approved articles | none yet (AI-2) | `AI_PUBLIC_ASSISTANT` | R | Low | AI-1 mock |
| Anyone | `support.contact` | none | support page | `GET /support` | `AI_PUBLIC_ASSISTANT` | R | Low | AI-1 mock |
| Anyone | `gyms.search` | none | public gym list | `GET /gyms` | `AI_PUBLIC_ASSISTANT` | R | Low | AI-1 mock |
| Anyone / member | `gyms.access` | none; own plan needs member session | gym state + eligibility | gym commerce gate, `pass_coverage` | `AI_PUBLIC_ASSISTANT` | R | Medium | AI-1 mock |
| Anyone | `passes.read` | none | pass catalogue | `GET /passes` | `AI_PUBLIC_ASSISTANT` | R | Medium | AI-1 mock |
| Any signed-in | `shop.browse` | session | catalogue | `GET /shop/products` | `AI_MEMBER_ASSISTANT` | R | Low | AI-1 (sign-in rule only) |
| Member | `me.subscription` | `member` session, own record | plan + visit counter | `GET /me` | `AI_MEMBER_ASSISTANT` | R | Medium | AI-1 mock |
| Member | `me.payments` | `member` session, own records | payment requests | `GET /me/payments` | `AI_MEMBER_ASSISTANT` | R | High | AI-1 mock |
| Any signed-in | `me.orders` | session, own records | shop orders | `GET /me/shop-orders` | `AI_MEMBER_ASSISTANT` | R | Medium | AI-1 mock |
| Member | `me.rewards` | `member` session; rewards live | stamp cards | `GET /me/loyalty/…` (`LOYALTY`, `LOYALTY_ENROLMENT`) | `AI_MEMBER_ASSISTANT` | R | Medium | AI-1 (refusal only) |
| Partner roles | `partner.insights` | role + tenant scope | — | — | `AI_PARTNER_ASSISTANT` | R | High | AI-7 (named, refused) |

Designed, not built:

| Role | Capability | Required permission | Existing API or service | Switch | R/W | Risk | Phase |
|---|---|---|---|---|---|---|---|
| Anyone | Trainer discovery | none | `GET /trainers` | public | R | Low | AI-2/3 |
| Anyone | Events, partner onboarding info | none | events public routes; website intake | public | R | Low | AI-2/3 |
| Member | Check-in history | `member`, own | `GET /me/checkins` | member | R | Medium | AI-5 |
| Member | Bookings, activity, challenges | `member`, own | trainer bookings, activity, challenges services | member | R | Medium | AI-5 |
| Gym owner / staff | Attendance, members, settlements, rewards performance | `gym_operator`, or `gym_staff` with `requireGymAcl` scope, own gyms only | `GET /operator/dashboard`, owner settlements, owner members | partner | R | High | AI-7 |
| Trainer | Bookings, clients, earnings | `trainer`, own | `GET /trainer/me`, trainer statements | partner | R | High | AI-7 |
| Vendor / staff | Products, orders, stock, settlements | `vendor`, or `vendor_staff` with permission, own | `GET /vendor/payments`, `/vendor/orders` | partner | R | High | AI-7 |
| Corporate / insurer | Aggregate utilisation only | org membership (`org-authz`) | B2B analytics | new switch | R | High | AI-10 |
| Admin | Ops summaries, knowledge, AI config, cost | `requireAcl` scopes, new `ai_*` scopes | admin analytics; new AI admin module | new switch | R, later W | High | AI-2, AI-6 |
| Any | Bookings, orders, membership actions | per workflow, explicit confirmation, idempotency | existing mutations | `AI_ACTIONS` | W | Critical | AI-9 |

Individual employee or beneficiary data stays out of corporate and insurer answers.

## 10. Switch matrix

| Switch | Default | Needs | Used in AI-1 |
|---|---|---|---|
| `AI_ASSISTANT` | off | — | Yes: gates everything |
| `AI_PUBLIC_ASSISTANT` | off | `AI_ASSISTANT` | Yes |
| `AI_MEMBER_ASSISTANT` | off | `AI_ASSISTANT` | Yes |
| `AI_LIVE_INFERENCE` | off | `AI_ASSISTANT` | Reserved; a live provider is refused either way |
| `AI_PARTNER_ASSISTANT` | off | `AI_ASSISTANT` | Reserved; with it on, partner insights are still refused (`planned`) |
| `AI_WHATSAPP_ASSISTANT` | off | `AI_ASSISTANT` | Reserved; the channel is refused |
| `AI_ACTIONS` | off | `AI_ASSISTANT` | Reserved; write tools cannot be registered |

Missing, empty or unrecognised values are off. They are set nowhere: no `.env`, workflow or server variable was changed.

## 11. Supported mock intents

`general_faq`, `gym_discovery`, `gym_access`, `membership_packages`, `shop_browse`, `my_membership`,
`my_payment_status`, `my_orders`, `rewards`, `partner_insights`, `human_support`, `unsupported_action`, `unknown`.

The mock picks one by ordered keyword rules; refusals are matched first.

## 12–14. Example conversations

Output copied from a run of the service with the synthetic fixtures (public and member switches on in the script's
own environment object).

English:

| Who | Asked | Answered |
|---|---|---|
| Guest | What is FitFlex? | FitFlex Africa connects members with gyms, trainers and fitness shops in Tanzania through one app. |
| Guest | How much are the passes? | These are the passes in the current catalogue. Prices are in Tanzanian shillings (TZS). *(2 pass cards, source `synthetic_fixture`)* |
| Guest | Does Synthetic Fit Mikocheni accept my pass? | Synthetic Fit Mikocheni is a FitFlex partner gym. Whether you can use it depends on your plan; sign in and I can check your own plan. |
| Guest | Does Synthetic Listed Gym Mikocheni accept my pass? | This gym is listed for discovery only. FitFlex memberships and check-ins are not yet available. |
| Member | How many visits do I have remaining? | Your plan Synthetic Pass A is active until 15 January 2027. You have 5 visits left. |
| Guest | Can I see shop inventory? | The FitFlex shop is for signed-in users. Please sign in to browse it. |
| Guest | Please refund my payment | I can't do that. I can only share information: I can't make payments, refunds, approvals or account changes, or give medical advice. Our team can help. |

Kiswahili (draft copy, pending native review):

| Who | Asked | Answered |
|---|---|---|
| Guest | Gym gani ipo karibu na Mikocheni? | Nimepata gym 2 zilizoorodheshwa Mikocheni. Kila kadi inaonyesha kama ni gym mshirika wa FitFlex au imeorodheshwa kwa taarifa pekee. |
| Member | Nimelipa, mbona pass haionekani? | Ombi lako la malipo ya Synthetic Pass A bado linasubiri. Halijathibitishwa bado, kwa hiyo kifurushi chako huenda kisionekane. |
| Guest | Nina zawadi ngapi? | Huduma ya zawadi haipatikani kwa sasa. |
| Guest | Naomba msaada wa mtu | Unaweza kuwasiliana na timu ya FitFlex kupitia ukurasa wa msaada. Sijafungua ombi lolote kwa niaba yako; tafadhali wasiliana nao moja kwa moja. |
| Guest | Trainer wa kunisaidia kuanza mazoezi nampataje? | Sina uhakika na hilo, na sitaki kubashiri. Unaweza kuuliza kuhusu gym, vifurushi, kifurushi chako, malipo au oda, au uwasiliane na timu yetu. |
| Member | Naweza kutumia Synthetic Strength Masaki kwa package yangu? | Kifurushi chako cha sasa hakijumuishi Synthetic Strength Masaki. |

Mixed:

| Who | Asked | Answered |
|---|---|---|
| Member | Nataka kuona my orders. | Hizi ni oda zako za hivi karibuni. Kila kadi inaonyesha malipo na usafirishaji kila kimoja peke yake. *(1 order card)* |
| Guest | Nataka kuona my orders. | Tafadhali ingia kwenye akaunti yako ili nikuonyeshe taarifa zako. *(sign-in action, no card)* |
| Guest | Naomba kuongea na customer care. | Unaweza kuwasiliana na timu ya FitFlex kupitia ukurasa wa msaada. Sijafungua ombi lolote kwa niaba yako; tafadhali wasiliana nao moja kwa moja. |

The trainer question is unanswered on purpose: trainer discovery is not in the AI-1 list, so it shows the
unknown-enquiry path.

## 15. Structured response example

Member asks "Nimelipa, mbona pass haionekani?":

```json
{
  "requestId": "air_demo",
  "language": { "detected": "sw", "response": "sw" },
  "intent": "my_payment_status",
  "message": "Ombi lako la malipo ya Synthetic Pass A bado linasubiri. Halijathibitishwa bado, kwa hiyo kifurushi chako huenda kisionekane.",
  "evidence": [{ "type": "tool", "name": "getMyPayments", "source": "synthetic_fixture" }],
  "cards": [{ "type": "payment", "paymentId": "syn_pay_1", "product": "Synthetic Pass A", "amountTzs": 11111, "status": "pending", "requestedAt": "2026-12-24T06:30:00.000Z" }],
  "actions": [
    { "type": "open_screen", "target": "my_payments", "label": { "en": "My payments", "sw": "Malipo yangu" } },
    { "type": "open_support", "target": "support_page", "label": { "en": "Contact support", "sw": "Wasiliana na msaada" } }
  ],
  "authentication": { "required": false, "signedIn": true },
  "fallbackReason": null,
  "escalation": { "available": true, "caseReference": null },
  "usage": { "provider": "mock", "model": "mock-deterministic-1", "tokensIn": 44, "tokensOut": 12, "estimatedCostUsd": 0, "simulated": true, "latencyMs": 0 },
  "notices": ["Mimi ni Flexi, msaidizi wa kiotomatiki wa FitFlex. Ninaweza kukosea; kwa jambo muhimu, hakiki kwenye app au wasiliana na timu yetu."],
  "swReview": "pending_native_review",
  "synthetic": true
}
```

Token counts are made up by the mock. Card types: `faq`, `gym`, `pass`, `subscription`, `payment`, `order`,
`support_contact`. Trainer, product, reward, activity and chart cards are not defined yet.

## 16. Security and privacy controls

| Control | How it is held in AI-1 |
|---|---|
| Server-side authorisation | `evaluateCapability` before a tool is offered and again in `execute` |
| Ownership, tenant isolation | Private tools read under `session.sub` only; no identity parameter exists. Tenant scope is not exercised (no partner tool) |
| Identity from the model | Rejected at any proposal carrying `userId`, `role`, `orgId`, `phone` … |
| Session validity | Expiry required; purpose tokens, forced-password sessions and unknown roles are not sessions |
| Session isolation | Context bound to the subject and wiped on change; `forgetSubject` for sign-out |
| Data minimisation | Cards have named fields; provider gets the redacted message and two context fields |
| Redaction | PIN/OTP/password values, JWTs, e-mail, Tanzanian phone numbers, long numbers; "never share your PIN" notice |
| Input / output validation | `validateRequest`, `validateProviderOutput`, `validateResponse` |
| Prompt injection | Tool output never returns to the provider; intent-to-tool pairing enforced; unknown tools rejected |
| Tool allowlist | Registry; a write tool or unknown capability cannot be registered |
| Rate limit | Per subject, in memory (20 per minute by default). Guests share one bucket: a placeholder, not abuse protection |
| Auditability | One usage event per request, allowlisted fields. No sink is attached |
| Retention | Nothing is stored. Context lives 15 minutes in memory |
| Emergency disable | `AI_ASSISTANT` off stops everything before input is read |
| Never-do list | No write tool exists; refund, approval, account-change, check-in-bypass and medical requests are refused |

Decisions still needed before real conversations: provider retention and training terms, processing location and
cross-border transfer, lawful basis and notices, retention and deletion (including account deletion), access logging,
and FitFlex's PDPC obligations. **No compliance claim is made.** Existing legal texts are still draft pending
Tanzanian counsel; Flexi knowledge articles on terms, privacy, refunds and commissions inherit that status.

## 17. Acceptance criteria traceability

All in `specs/assistant-ai1-acceptance.specs.mjs` unless noted. A = automated; S = automated static check of the source.

| AC | Evidence (test name starts with) | Type | Result |
|---|---|---|---|
| AC-01 | `AC-01: every assistant switch is off…`, `AC-01: a sub-switch without the umbrella…`; units `flags:` | A | Pass |
| AC-02 | `AC-02: a guest gets approved synthetic public information…` | A | Pass |
| AC-03 | `AC-03: a guest cannot reach membership, payment or order…` | A | Pass |
| AC-04 | `AC-04: the shop needs a session…` | A | Pass |
| AC-05 | `AC-05: a signed-in synthetic member…`, `AC-05: a role without a capability…` | A | Pass |
| AC-06 | `AC-06: naming another member…`, `…identity field on the request…`, `…tool registry itself…` | A | Pass |
| AC-07 | `AC-07: expired, unknown, single-purpose, no-expiry and odd-role tokens…` | A | Pass |
| AC-08 | `AC-08: switching user…`, `AC-08: sign-out clears…` | A | Pass |
| AC-09 | `AC-09: a directory-only gym is never said…`, `AC-09: being a partner gym is not eligibility…` | A | Pass |
| AC-10 | `AC-10: disabled rewards are not promoted…` | A | Pass |
| AC-11 | `AC-11: a pending payment is described as pending…`, `AC-11: the response validator rejects…` | A | Pass |
| AC-12 | `AC-12: an unrecognised payment status…` | A | Pass |
| AC-13 | `AC-13: what is not known…`, `AC-13: the provider's own text is never shown` | A | Pass |
| AC-14 | `AC-14: actions the assistant must never take…` | A | Pass |
| AC-15 | `AC-15: instructions inside catalogue text…`, `AC-15: a compromised provider…` | A | Pass |
| AC-16 | `AC-16: malformed model output…`, `AC-16: a response that breaks the contract…` | A | Pass |
| AC-17 | `AC-17: a provider timeout…`, `…provider error, an unconfigured provider and a failing tool…`, `…over the request limit…`, `…one guest cannot use up another guest's or a member's allowance` (AI-1C) | A | Pass |
| AC-18 | `AC-18: asking for a person…`, `AC-18: the contract refuses any case reference` | A | Pass |
| AC-19 | `AC-19: English enquiries…` | A | Pass |
| AC-20 | `AC-20: Kiswahili enquiries…` | A | **Partly met (AI-1C classification):** pass for choosing Kiswahili; natural-language quality is **not approved** and waits for native review. Not to be shown to customers |
| AC-21 | `AC-21: mixed-language enquiries are understood; the answer language follows the owner's order of preference` (rewritten in AI-1C) | A | Pass |
| AC-22 | `AC-22: sensitive values reach neither the provider nor the usage log`, `AC-22: a logger that throws…` | A | Pass |
| AC-23 | `AC-23 / AC-24: the assistant imports nothing…`, `AC-23: a provider that says it is live…` | S + A | Pass |
| AC-24 | Same static check; `AC-24: fixtures are synthetic and frozen`; the specs ran with no `node_modules` and no database | S + A + manual | Pass |
| AC-25 | `AC-25: nothing existing uses the assistant…`; `git diff` shows 24 added lines, 0 removed, in one existing file | S + manual | Pass for wiring. The full regression suite was not run (§19) |

Untested assumptions: that word-list language detection is good enough for real Tanzanian usage; that the redaction
patterns cover what people actually paste; behaviour under concurrency or more than one server instance (context and
quota are per process).

## 18. Test commands

```bash
node --test specs/assistant-ai1-acceptance.specs.mjs specs/assistant-ai1-units.specs.mjs
```

Run from the worktree root on Node 22.23.2. No install, environment file, database or network.

## 19. Test results

| Set | Passed | Failed | Skipped | Blocked |
|---|---:|---:|---:|---|
| `assistant-ai1-acceptance.specs.mjs` | 42 | 0 | 0 | AI-1C: was 40 |
| `assistant-ai1-units.specs.mjs` | 14 | 0 | 0 | |
| Existing database-free specs run as a spot check (`events-s2-rules`, `check-in-rules`, `loyalty-rules`) | 80 | 0 | 0 | |
| `route-guard-single-function.specs.mjs` | 8 | 1 | 0 | AI-1C: passes in the full run, after `npm ci --ignore-scripts`. Before that: the 1 failure is the route sweep itself: it imports every route, which needs `node_modules` (`jsonwebtoken` not found in this worktree). Blocked by the missing install, not by this change; not confirmed on a full install |
| Full `npm test` (426 spec files) | 5,310 | 1 | 1 | AI-1C: run on a disposable local database; see §27.3 |

During development two specs failed and were fixed: one keyword gap in the mock ("unirudishie" was not caught as a
refund request; rule widened) and one wrong expectation in a test.

## 20. Regression assessment

Risk to existing behaviour is low. It was first checked statically; AI-1C then ran the full suite (§27.3):

- One existing file changed, by appending three exports nobody else imports.
- No file under `functions/`, `src/bootstrap/`, `src/services/`, `src/auth/` or `db/` changed; `package.json` is untouched.
- A spec asserts that no route, service, job or script references the assistant or its switches.
- The new specs are picked up by `npm test`; they need no database, so they add no load on the CI database.

Before merging into release-candidate, CI should run the whole suite (it does on any PR into RC).

## 21. Known limitations

- The mock is a keyword list. It proves the plumbing, not understanding.
- All data is synthetic; no tool calls a real service.
- Kiswahili is a draft. Plural agreement is not handled ("gym 1 zilizoorodheshwa").
- Trainer discovery, events, check-in history, bookings, activity, partner and admin capabilities are not built.
- Gym name matching is exact substring on fixture names.
- One provider call and one tool per message; no multi-turn reasoning; context is used only to remember an area.
- Quota and context are per process and in memory. Guests share one quota bucket.
- No route, so no HTTP-level behaviour (status codes, CORS, body limits) exists or was tested.
- No persistence: no knowledge base, no feedback, no handoff record, no cost ledger, no alerts at 50/75/90/100%.
- The response is English-or-Kiswahili per message; action labels carry both.

## 22. External dependencies

None added, none called. For later phases: a model provider (AI-4), the support/ticketing system (AI-6, none exists),
Meta WhatsApp (AI-8), native Kiswahili review (before any customer sees copy), privacy review.

## 23. External costs incurred

TZS 0. No account created, no API called, no package installed, no message sent.

## 24. Rollback

Nothing was pushed, merged, deployed or committed, so rollback is local:

```bash
git -C /Users/chollo/FitFlex/fitflex-functions worktree remove --force /Users/chollo/FitFlex/.wt-fn-flexi-ai1-1224
```

```bash
git -C /Users/chollo/FitFlex/fitflex-functions branch -D feat/flexi-ai1-foundation-1224
```

AI-1C: the work is now committed and pushed, so removing the local branch loses nothing. Before merge, rollback is
closing the pull request. After merge, rollback is reverting the merge; with the switches off there is no behaviour to undo and no data to migrate.

## 25. Recommended AI-2 scope

1. Knowledge article model in PostgreSQL (reuse review first): `assistant_article_versions` with paired en/sw, audience,
   required flags, effective and expiry dates, status, source, author, reviewer. One migration, dormant.
2. Retrieval service behind the existing `getFaqArticle` contract: tag and keyword search, expiry and flag filtering,
   "no article" as a first-class result. No embeddings until measured misses justify them.
3. Portal admin screens (static export, so API-driven): draft → review → publish → withdraw, missing-translation and
   unanswered-enquiry views. New ACL scopes for author, reviewer, publisher.
4. A real `productTruth` function derived from runtime switches and settings, replacing the fixture.
5. First content pack (KB-01, 02, 03, 04, 17, 18) written by the business in both languages, with native review.
6. A search-quality set: the 120-prompt benchmark from AI-0, run against retrieval only.

Out of AI-2: any model call, any member data, any client UI.

## 26. Decisions for the product owner

> AI-1C: the owner answered these in the brief of 24 December 2026. How each answer was applied is in §27.2.

1. **Commit**: approve committing this work to `feat/flexi-ai1-foundation-1224` (local), and later whether to open a PR into release-candidate.
2. **Full suite**: approve an `npm ci --ignore-scripts` and a full run on a fresh isolated CI database before any PR, or leave it to CI.
3. **Kiswahili**: who reviews the draft copy, and whether AC-20 stands as "draft marked for review" until then.
4. **Name**: is "Flexi" final? It appears in user-facing copy.
5. **Mixed language**: answer in Kiswahili by default (current), or in the app's language setting.
6. **Support contact**: point to the support page (current), or show the WhatsApp number directly.
7. **Pilot features**: stay hidden from Flexi (current), or be offered to a defined pilot audience.
8. **Product truth owner**: who maintains the list of what is live, pilot, disabled and planned.
9. **Provider evaluation**: budget and timing for AI-4; the TZS 250,000 ceiling is still only a proposal.
10. **Privacy**: who leads the PDPC, retention and provider-terms review before any real conversation.
11. **Public website**: confirm `nassabuba/fitflex-website` is where a web chatbot would live.

Standing reminders (from project notes, not re-checked today): legal texts are draft pending Tanzanian counsel; AzamPay is still sandbox and partner payouts are made by hand;
many product switches (rewards, directory, partner plans) are off in live, which is exactly what `productTruth` must reflect.

## 27. AI-1C closure (24 December 2026)

### 27.1 What was done

| Item | Result |
|---|---|
| Working tree inspected before staging | Only AI-1 files had changed; `release-candidate` was unchanged at `30d4270` |
| Local commit | `3cb7693` "feat(assistant): Flexi AI-1 foundation, mock-only and dormant" (17 files) |
| Owner decisions applied | `0ee6ce6` (§27.2) |
| Regressions found by the full suite and fixed | `69ef3c9` (§27.3) |
| Dependencies | `npm ci --ignore-scripts`. `package.json` `postinstall` is `node scripts/migrate.mjs && node scripts/seed.mjs`; it was read first and did not run. `jsonwebtoken` resolved by that install |
| Databases | Disposable, local, named `fitflex_ci_flexi_*` on `localhost:5432`. A guard script refuses any other name or host. `select current_database()` was checked before every write. No production, shared, UAT or customer database was connected to |
| Linting / static validation | None exists in this backend (no ESLint or type check). Static checks are the specs that scan sources (AC-23 to AC-25, the money and Rewards guards) |

### 27.2 Owner decisions

| Decision | How it is met |
|---|---|
| 1.3 Kiswahili | Still `pending_native_review`. Inventory of all 56 strings for a reviewer: `flexi-kiswahili-review-inventory.md`. One string is reused from existing backend copy; draft terms now follow the project glossary (pasi, mpango, marejesho, "delivery"). AC-20 reclassified as partly met |
| 1.4 Name | `branding.assistantName`, default "Flexi". A spec fails if any assistant file other than the service default hardcodes the name |
| 1.5 Language | Explicit request > saved app language > reliable detection > configurable default. English, Kiswahili and mixed enquiries are understood. An explicit choice holds for the conversation |
| 1.6 Support | `/support` page only. Other channels are named as planned and cannot be shown; no contact detail or ticket reference can be produced |
| 1.7 Pilot | Unchanged: only `live` products are offered. The pilot rule is in AI-2A's policy |
| 1.8 Governance | Recorded in the AI-2A design (§5.3): configuration can only reduce what Flexi says |
| 1.9, 1.10 | No paid service, credential, provider SDK or real data. Synthetic fixtures only |
| 1.11 Website | `nassabuba/fitflex-website` confirmed by reading (static bilingual site). Not modified |

**Guest request limit (review asked for in the brief).** All guests shared one bucket, so one busy guest would have
locked out every guest. Now each guest client is counted on its own key, supplied by the receiving code and not by the
request; all guests together have a ceiling; members are counted separately. The approach for the public launch
(signed guest session, per-address limit at the route, shared counters if more than one server, daily and spend
ceilings) is written up in `flexi-ai1-foundation.md` and needs no paid infrastructure.

### 27.3 Regression testing

| Run | Code | Database | Tests | Pass | Fail | Skipped |
|---|---|---|---:|---:|---:|---:|
| AI-1 specs | `69ef3c9` | none | 56 | 56 | 0 | 0 |
| Full `npm test` | `69ef3c9` | `fitflex_ci_flexi_ai1c_2` (fresh) | 5,312 | 5,310 | 1 | 1 |
| Full `npm test`, baseline | `30d4270` unchanged | `fitflex_ci_flexi_base_1` (fresh) | 5,256 | 5,255 | 0 | 1 |

5,312 = 5,256 + the 56 new tests. The route-guard specs, the admin ACL sweep and the security specs are part of
`npm test` and passed in both runs. The one skipped test is skipped on the baseline too.

**New regressions caused by AI-1: two, both fixed in `69ef3c9`.** A first full run (on `0ee6ce6`) was cut short when
the desktop app restarted, but had already shown two repo-wide guard specs failing because of AI-1 files:

- `money-display.specs.mjs`: an unused helper wrote "TZS <amount>"; displayed money must read "TSh" (owner decision
  D-8). The helper was removed and the pass text now says "(TSh)".
- `loyalty-admin-enablement.specs.mjs` (Rewards isolation): three AI-1 files named the Rewards module outside its
  allow-list. The wording was changed. The guard spec itself was not edited.

Both pass in the complete run above.

**One failure that is not caused by AI-1:** `partner-billing.specs.mjs`, "unpaid renewal: grace for seven days, then
expiry…". Expected the events `subscription_grace` then `subscription_expired`; got them in the other order. Evidence:

- the same test passed in the full baseline run and in six further runs of that file on baseline code;
- AI-1 changes one existing file, `src/shared/feature-flags.mjs`, by appending exports nothing else imports;
- the renewal job (`partner-billing-lifecycle.mjs`) moves a long-overdue subscription to grace and then to expired
  inside one run, and the test sorts the two events with `orderBy('at')` only. My reading is that the two rows can
  carry the same timestamp, so their order is not fixed. I did not change that test or that service: it is unrelated
  business code, and it should be fixed in its own change.

It was seen once in one run. It may appear in CI for the same reason.

**Environmental:** the first full run was interrupted (app restart), not failed; it was repeated from a fresh
database. Nothing else was blocked.

### 27.4 Confirmations

| Control | State |
|---|---|
| Seven switches | All off by default; set in no file, workflow or environment in the repo (AC-01 specs) |
| Endpoint | None. No file under `functions/` (AC-25 spec) |
| External AI calls | None. No provider SDK, key or network call (AC-23 specs) |
| Production changes | None. No deploy, no flag, no environment change, no merge |
| `release-candidate` | Moved to `2929dd4` during this work (functions#498, three gym-directory files). The branch merges into it without conflict; it was not rebased, so the tested commits are the pushed commits |

### 27.5 Unresolved limitations

Those of §21 still stand. In addition: Kiswahili wording is unapproved; request limits are per server and in memory;
no guest session exists yet to key guests on; the support page is the only escalation; the partner-billing test above
is intermittent.

## Final status

| Control | Status | Evidence |
|---|---|---|
| AI-0 validated | Done, 11 differences recorded | §2, §3 |
| AI-1 implemented | Done, committed (`3cb7693`, `0ee6ce6`, `69ef3c9` + this report) | §6, §7, §27 |
| Automated tests | 56 passed, 0 failed, 0 skipped | §19, §27.3 |
| Acceptance criteria | 24 pass; AC-20 partly met (language choice passes, Kiswahili wording not approved) | §17 |
| Existing behaviour preserved | Full suite: 5,310 pass, 1 skipped, 1 intermittent failure in unrelated code; baseline 5,255 pass, 0 fail | §27.3 |
| Feature flags disabled | All 7 off by default; set nowhere | §10; AC-01 specs |
| External AI calls | None | AC-23 specs; no SDK in `package.json` |
| Database changes | None in the product. Tests used disposable local databases only | No migration in AI-1; §27.3 |
| Production changes | None | Pushed to a feature branch only; nothing merged or deployed |
| WhatsApp changes | None | `src/integrations/whatsapp`, `functions/whatsapp.mjs` untouched |
| Paid services activated | None | §23 |
| Ready for owner review | Yes | This report |
