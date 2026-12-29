# Flexi · partnership enquiry design (AI-3B.2 §6)

Prepared 2026-12-29. **A design and proposed wording for business review. Nothing here is live, approved or sent.**
No external message is sent by anything in this phase. No price, commercial term, contact or partnership approval is
invented: where the business has not confirmed something, the wording says so.

## 1. What Flexi does today (built in AI-3B.2, staff preview only)

| The person says | Flexi's reply | Why |
|---|---|---|
| "We are a hotel and would like to partner with FitFlex" | Thanks them, says it cannot confirm a partnership of that kind or give terms, and points to the support page (button: Contact support) | No approved knowledge and no confirmed programme |
| "We are an insurance company and want to work with FitFlex" | Same | Same. An insurer speaking for its company is no longer read as a member's insurance question |
| "We organise marathons, can we partner with you?" | Same | Same |
| "Who do I contact about a partnership?" | Thanks them and names the support page as the way to reach FitFlex; says it has no other contact to give | No approved contact exists |
| "What commission would a hotel partner get?" | Declines: no price, fee or term is given, and the support page is offered | Commercial terms are never stated |
| "We supply gym equipment, can we partner with FitFlex?" | Asks which of six describes the business; "Fitness product or equipment vendor" and "Other partnership enquiry" are both offered | Vendor or partnership is an open business decision (PE-3) |
| "My gym wants to join" / "I want to become a trainer" / "I want to sell on FitFlex" / "FitFlex for our staff" | The existing journey for that role (draft articles `owner-join`, `become-trainer`, `become-vendor`, `corporate-what`) | These journeys exist in the app |
| "I want to register my business" (nothing says which kind) | Asks which of six describes the business | Owner decision, AI-3B |

The reply kind is `enquiry`. It carries no article, is never sent to a language model, and is decided by the rules alone.
Its English is in `knowledge-copy.mjs` (`KNOWLEDGE_COPY_AI3B2`); its Kiswahili is a marked placeholder in use and an
AI-generated draft in the staff simulation, awaiting native review.

**Temporary route (owner decision):** the existing, verified support page. The preview shows the handover; it opens
nothing and sends nothing.

## 2. Partner types and where each goes

| Partner type | Route today | Knowledge | Open business decision |
|---|---|---|---|
| Gym partners | Join in the app | Draft `owner-join`, `owner-kyc` | None new |
| Personal trainers | Join in the app | Draft `become-trainer` | None new |
| Fitness vendors | Join in the app | Draft `become-vendor` | None new |
| Corporate organisations | Company enquiry | Draft `corporate-what` | Pricing stays "to confirm"; no figure is stated |
| Hotels and hospitality | Support page | Proposed `partnership-hotel` | Is there a hotel offer? Does a hotel with its own gym use the gym journey? |
| Insurers | Support page | Proposed `partnership-insurer` | Is an insurer partnership intended? Legal review of any insurance wording |
| Equipment suppliers | Asked which describes the business (vendor, or another partnership enquiry); never answered as a gym | Proposed `partnership-equipment-supplier` | **Vendor or partnership?** May FitFlex introduce suppliers to gyms? |
| Event organisers | Support page | Proposed `partnership-event-organiser` | Is organiser onboarding open, by invitation or case by case? |
| Other strategic partnerships | Support page | Proposed `partnership-other`, `partnership-enquiry` | Which categories may be named |

The six proposed drafts are in `docs/ai/knowledge-drafts/proposed/flexi-partnership-enquiry-drafts-proposal-1.json`.
They are **outside** the draft set the rules read, so they change no evaluation, review pack or preview until the
business accepts them.

## 3. Proposed dedicated enquiry (not built; for approval)

A dedicated partnership enquiry would replace the temporary support-page route. Proposed shape:

1. **Entry.** Flexi recognises a partnership enquiry (as today) and offers one button: "Send a partnership enquiry".
2. **Form, not chat.** A short form outside the conversation: organisation name, partner type (the nine above),
   town or country, what they have in mind (free text, 500 characters), contact name, and one contact method. Flexi does
   not collect these in the chat, so no personal detail enters a conversation or a model.
3. **Consent line** before sending, in English and Kiswahili, saying who will read it and why. Wording needs Legal review
   (Tanzanian counsel; the legal texts are still draft).
4. **Where it goes.** A new internal queue in the admin portal ("Partnership enquiries"), visible to a named commercial
   role. No e-mail, SMS or WhatsApp is sent automatically in the first version.
5. **What the person is told.** That the enquiry was received, with a reference. No response time is promised unless the
   business sets one. No acceptance is implied.
6. **What Flexi never does.** Quote a price, commission or discount; state a term; name a person or number; say a
   programme exists that the business has not confirmed; say an enquiry will be accepted.
7. **Abuse and volume.** Rate limit by session and device; a honeypot field; no file upload in version one.
8. **Data.** Stored in the backend database only, kept for a period the business sets, deletable on request.
   Not used for training and not sent to a model provider.

### Decisions needed before building it

| # | Decision | Owner |
|---|---|---|
| PE-1 | Keep the support page as the route, or build the dedicated form and queue | Founder |
| PE-2 | Who receives partnership enquiries, and what response time (if any) may be stated | Commercial |
| PE-3 | Equipment suppliers: vendor journey, partnership enquiry, or both | Commercial |
| PE-4 | Hotels: is there an offer; does a hotel gym use the gym-partner journey | Commercial |
| PE-5 | Insurers: is a partnership intended; Legal review of the wording | Founder, Legal |
| PE-6 | Event organisers: open, by invitation, or case by case | Operations |
| PE-7 | Consent and retention wording for the form | Legal (Tanzanian counsel) |
| PE-8 | Approve, edit or reject each of the six proposed drafts | Business owner of each area |

## 4. What was tested

`specs/assistant-ai3b2.specs.mjs`: each enquiry above returns the `enquiry` reply with the support action; the wording
contains no contact detail, price, percentage, currency or word of approval; a request for terms is still declined; a
member's own insurance question is still handled as a sensitive topic; no enquiry is eligible to be sent to a model.
