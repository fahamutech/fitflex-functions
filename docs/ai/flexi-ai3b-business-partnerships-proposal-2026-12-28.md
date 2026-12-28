# Flexi AI-3B · Business and Partnerships: what exists, what is proposed, what the business must decide

_Prepared 2026-12-28 by the engineering session. A proposal for the knowledge owner. Nothing here is approved, published or shown to a customer. No external message was sent. No price, commission, discount, acceptance or contact detail is promised anywhere in it._

## 1. What was reviewed

| Area in the brief | What exists in FitFlex today (verified in code or approved drafts) | Evidence |
|---|---|---|
| Gym partnerships | A gym registers in the app as Gym Owner, completes Verification, and is reviewed. Approval is not automatic. | Draft article `owner-join` |
| Trainer partnerships | A trainer registers as Personal Trainer (or uses Become a trainer), completes Verification, and is reviewed. | Draft article `become-trainer` |
| Vendor partnerships | A vendor registers as Fitness Vendor (or uses Open a store), completes Verification, and is reviewed. | Draft article `become-vendor` |
| Corporate wellness | FitFlex for Business: set up by an arrangement between the organisation and FitFlex. Enquiries go through the support page. | Draft article `corporate-what` |
| Events | Event organiser accounts exist in the backend (`events-organizer-service.mjs`) and events are live in the portal. **No knowledge article exists** on how an organiser applies. | Code only |
| Fitness equipment suppliers | **No separate route.** A supplier who sells to members is a vendor. A supplier who wants to sell to FitFlex or to gyms has no route. | None |
| Hotels and accommodation | **Nothing approved.** Hotels appear only in market notes and target lists in `canon/`. No product, terms or contact. | None |
| Insurance partnerships | **Nothing approved for an insurer as a partner.** The app shows a member's benefits under "From your employer, insurer or club", which describes a sponsor, not partnership terms. | App label only |
| Strategic partnerships | **Nothing approved.** No route, owner or contact. | None |
| A partnerships contact | **None.** The only approved contact route is the support page. | Draft article `contact-support` |

## 2. How Flexi handles these enquiries now (built in AI-3B.1, staff preview only)

| The person says | Flexi does | Why |
|---|---|---|
| "I want to register", "How do I join?" (no account type) | Asks which of five: Gym member, Gym owner, Personal trainer, Fitness vendor, Organisation or business enquiry | Owner decision, brief §3 |
| "I want to register my business" (no kind of business) | Asks which of six: Gym or fitness centre, Fitness products or equipment vendor, Personal training business, Corporate organisation, Hotel or hospitality partnership, Other partnership enquiry | Owner decision, brief §3. A business is not assumed to be a corporate wellness client |
| Says what they are (gym owner, trainer, vendor, employer) | Gives the existing article for that route, in its stored wording | A verified route exists |
| Hotel, insurer, equipment supplier to FitFlex, strategic or "other" partnership | Says it has no approved information for that kind of partnership, and points to the support page | No approved source. Nothing is invented |
| Asks for a price, fee, commission, discount, or whether they will be accepted | Declines to give terms and points to the support page | Commercial terms are not Flexi's to give |
| Asks for a partnerships email or phone number | Says the support page is the way to reach FitFlex and that it has no other contact | No such contact is approved |

The three sentences used for the last three rows are drafts in `KNOWLEDGE_COPY_AI3B` (English, with Kiswahili as a marked placeholder and an AI-generated draft awaiting native review).

## 3. Draft educational articles proposed

Only one new article is supported by the evidence. It adds no fact: it points at the four routes that already have articles.

**Proposed draft · `partner-with-fitflex` · "Working with FitFlex as a business" · audience: public · category: about FitFlex**

> Question: How can my business work with FitFlex?
>
> It depends on what your business does.
>
> - A gym or fitness centre joins as a Gym Owner in the FitFlex app.
> - A personal trainer or training business joins as a Personal Trainer.
> - A business that sells fitness products joins as a Fitness Vendor.
> - An organisation that wants wellness benefits for its people can ask about FitFlex for Business.
>
> Gyms, trainers and vendors complete a verification that FitFlex reviews. Approval is not automatic.
>
> For anything else, contact FitFlex through the support page and tell us what you have in mind.

Not proposed, because no approved source exists: articles on hotel or guest access, insurance partnerships, equipment supply to FitFlex or gyms, event organiser onboarding, and strategic partnerships. Writing them would mean inventing terms.

This article is **not** added to the draft knowledge source. It goes in when the knowledge owner accepts it, through the ordinary authoring and approval steps.

## 4. Business decisions needed

| # | Decision | Why it blocks |
|---|---|---|
| BP-1 | Is there a partnerships contact (a form, an address, a named team), or is the support page the route for every partnership enquiry? | Flexi currently says the support page is the only route |
| BP-2 | Hotels and accommodation: is guest gym access a product FitFlex offers, plans, or does not offer? What may Flexi say? | Flexi currently says it has no approved information |
| BP-3 | Insurers: may Flexi describe insurer-sponsored benefits to an insurer who asks, and who handles the enquiry? | Same |
| BP-4 | Event organisers: how does an organiser apply, and may Flexi explain it? | The feature exists; no article does |
| BP-5 | Equipment suppliers who want to sell to gyms or to FitFlex (not to members): is there a route? | Flexi sends member-facing sellers to the vendor route only |
| BP-6 | "Organisation or business enquiry" on the joining question: confirm it should lead to the six business choices (as built) | Owner wording, engineering interpretation |
| BP-7 | The three alternative questions on `create-account` ("How do I sign up?", "How do I register?", "How do I join FitFlex?") now ask which journey. Remove or reword them on the draft article? | They count as three misses in the stored-question group until changed |
| BP-8 | Accept the proposed article in section 3, change it, or reject it | Not in the knowledge source until accepted |

Commercial approval is unchanged: nothing in Flexi accepts a partner, quotes a term or starts an application.
