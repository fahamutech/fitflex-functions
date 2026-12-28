# Flexi · product confirmation request (25 product areas)

Prepared 2026-12-27. **A request, not a record: no product is confirmed by this document.** The register in the code is unchanged: `support` is the only confirmed area.

Two different things are shown for each area, and they are not the same. **Technical status** is whether the feature is built and switched on. **Commercial confirmation** is the business saying customers may be told about it. A feature can be built and switched on and still not be on commercial offer; Flexi treats it as unconfirmed until the business says otherwise.

Confirmation levels the owner can choose from: restricted (nothing) · educational (explain, point to the right screen) · discovery (also show and recommend) · personalised (also a person’s own records) · transactional (also start an action).

| # | Product area | Technical status | Controls | Commercial confirmation | Batch-1 drafts waiting on it | Proposed owner |
|---:|---|---|---|---|---:|---|
| 1 | Company information (`company_info`) | LIVE | none | unconfirmed | 2 | Founder / Marketing |
| 2 | Support (`support`) | LIVE | none | confirmed | 0 | Operations |
| 3 | Registration and accounts (`registration`) | LIVE | none | unconfirmed | 3 | Product |
| 4 | FitFlex passes (`platform_pass`) | LIVE | none | unconfirmed | 5 | Founder / Commercial |
| 5 | Gym discovery (`gym_discovery`) | LIVE | none | unconfirmed | 3 | Partnerships |
| 6 | Gym access with a pass (`gym_access`) | LIVE | none | unconfirmed | 0 | Partnerships |
| 7 | Check-in (`check_in`) | LIVE | none | unconfirmed | 1 | Operations |
| 8 | Payments (`payments`) | LIVE | AZAMPAY_PAYMENTS, AZAMPAY_LIVE_COLLECTION | unconfirmed | 2 | Founder / Finance |
| 9 | Refunds (`refunds`) | LIVE | none | unconfirmed | 0 | Finance / Legal |
| 10 | Trainers and bookings (`trainers`) | LIVE | none | unconfirmed | 3 | Product / Partnerships |
| 11 | Marketplace (shop) (`marketplace`) | LIVE | none | unconfirmed | 1 | Commercial |
| 12 | Activities and challenges (`activities`) | LIVE | none | unconfirmed | 2 | Product |
| 13 | Events (`events`) | LIVE | EVENTS_MODULE | unconfirmed | 2 | Events lead |
| 14 | Gym's own passes (`gym_custom_passes`) | LIVE | GYM_CUSTOM_PASSES | unconfirmed | 0 | Partnerships |
| 15 | Corporate wellness (B2B) (`corporate_wellness`) | LIVE | none | unconfirmed | 2 | Founder / B2B |
| 16 | Gym owner tools (`gym_owner_tools`) | LIVE | none | unconfirmed | 3 | Partnerships |
| 17 | Vendor tools (`vendor_tools`) | LIVE | none | unconfirmed | 2 | Commercial |
| 18 | Privacy (`privacy`) | LIVE | none | unconfirmed | 0 | Legal |
| 19 | Terms (`terms`) | LIVE | none | unconfirmed | 0 | Legal |
| 20 | Rewards (`rewards`) | DISABLED | REWARDS_PROGRAMME | unconfirmed | 0 | Product |
| 21 | Gym directory (`gym_directory`) | DISABLED | GYM_DIRECTORY | unconfirmed | 0 | Partnerships |
| 22 | Partner plans (`partner_plans`) | DISABLED | PARTNER_PLANS | unconfirmed | 0 | Founder / Commercial |
| 23 | Programmes (`programmes`) | DISABLED | PROGRAMMES_CATALOGUE | unconfirmed | 0 | Product |
| 24 | Insurance (`insurance`) | PLANNED | none | unconfirmed | 0 | Founder |
| 25 | Partner insights (`partner_insights`) | PLANNED | none | unconfirmed | 0 | Founder |

## 1. Company information

| | |
|---|---|
| Key | `company_info` |
| Technical status (in the code) | LIVE |
| Switches that must be on | None |
| What Flexi could do if confirmed | explain, direct |
| Personal answers limited to | Not applicable |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | None (static facts; approved articles only) |
| Evidence held | Public website and canon documents; no approved source text exists yet |
| Commercial restrictions noted | None noted |
| Decision asked for | Approve the source text for company facts |
| Batch-1 drafts for this area | `what-is-fitflex`, `who-fitflex-is-for` |
| Proposed owner | Founder / Marketing |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 2. Support

| | |
|---|---|
| Key | `support` |
| Technical status (in the code) | LIVE |
| Switches that must be on | None |
| What Flexi could do if confirmed | explain, direct |
| Personal answers limited to | Not applicable |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **confirmed** (the only confirmed area) |
| Source of truth | Support destination in the app (existing contact route) |
| Evidence held | Existing support entry in the app; confirmed by the owner in the AI-1 closure as the hand-off destination |
| Commercial restrictions noted | None noted |
| Decision asked for | None. Confirm support hours and channels before articles state them |
| Batch-1 drafts for this area | None |
| Proposed owner | Operations |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 3. Registration and accounts

| | |
|---|---|
| Key | `registration` |
| Technical status (in the code) | LIVE |
| Switches that must be on | None |
| What Flexi could do if confirmed | explain, direct |
| Personal answers limited to | Not applicable |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | registration-service, identity-service, auth-service |
| Evidence held | Live on main; Identity V2 deployed dormant |
| Commercial restrictions noted | None noted |
| Decision asked for | Confirm which sign-in methods to describe (PIN login is dormant) |
| Batch-1 drafts for this area | `create-account`, `verification-code-not-received`, `change-language` |
| Proposed owner | Product |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 4. FitFlex passes

| | |
|---|---|
| Key | `platform_pass` |
| Technical status (in the code) | LIVE |
| Switches that must be on | None |
| What Flexi could do if confirmed | explain, recommend, show, direct, retrieve_personal |
| Personal answers limited to | member |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | subscription-service |
| Evidence held | Live on main; live data is test data |
| Commercial restrictions noted | Prices, tiers and visit caps come only from the service, never from an article |
| Decision asked for | Confirm the pass tiers, prices and visit caps as commercially final |
| Batch-1 drafts for this area | `what-is-a-pass`, `upgrade-pass`, `renew-pass`, `pass-expiry`, `pass-pending` |
| Proposed owner | Founder / Commercial |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 5. Gym discovery

| | |
|---|---|
| Key | `gym_discovery` |
| Technical status (in the code) | LIVE |
| Switches that must be on | None |
| What Flexi could do if confirmed | explain, recommend, show, direct |
| Personal answers limited to | Not applicable |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | gym-service, gym-visibility |
| Evidence held | Live on main |
| Commercial restrictions noted | Only gyms the service lists; partner status per gym |
| Decision asked for | Confirm which gyms are real partners (live data is test data) |
| Batch-1 drafts for this area | `find-gym`, `gyms-for-my-tier`, `gym-reviews` |
| Proposed owner | Partnerships |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 6. Gym access with a pass

| | |
|---|---|
| Key | `gym_access` |
| Technical status (in the code) | LIVE |
| Switches that must be on | None |
| What Flexi could do if confirmed | explain, show, direct, retrieve_personal |
| Personal answers limited to | member |
| Needs a per-person or per-gym check | Yes |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | gym-commerce-gate, subscription-service |
| Evidence held | Live on main |
| Commercial restrictions noted | Per-gym commercial agreement and the member's own entitlement; both asked of the service every time |
| Decision asked for | Confirm the partner gym list and tier mapping |
| Batch-1 drafts for this area | None |
| Proposed owner | Partnerships |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 7. Check-in

| | |
|---|---|
| Key | `check_in` |
| Technical status (in the code) | LIVE |
| Switches that must be on | None |
| What Flexi could do if confirmed | explain, direct, retrieve_personal |
| Personal answers limited to | member |
| Needs a per-person or per-gym check | Yes |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | check-in-service, checkin-status-service |
| Evidence held | Live on main; browser check-in flags on since 14 Nov 2026; no real gym QR run yet |
| Commercial restrictions noted | Same as gym access |
| Decision asked for | Confirm after a real gym check-in run |
| Batch-1 drafts for this area | `checkin-how` |
| Proposed owner | Operations |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 8. Payments

| | |
|---|---|
| Key | `payments` |
| Technical status (in the code) | LIVE |
| Switches that must be on | AZAMPAY_PAYMENTS, AZAMPAY_LIVE_COLLECTION |
| What Flexi could do if confirmed | explain, direct, retrieve_personal |
| Personal answers limited to | member, trainer, gym_operator, vendor |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | mobile-money-service with AzamPay |
| Evidence held | Sandbox payments completed 25 Nov and 14 Dec 2026; no production collection |
| Commercial restrictions noted | Collection channels unconfirmed; AzamPay is on SANDBOX; no instrument is named to customers |
| Decision asked for | Confirm the production go-live and the enabled channels (see the payment reconciliation) |
| Batch-1 drafts for this area | `payment-failed`, `payment-pending` |
| Proposed owner | Founder / Finance |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 9. Refunds

| | |
|---|---|
| Key | `refunds` |
| Technical status (in the code) | LIVE |
| Switches that must be on | None |
| What Flexi could do if confirmed | explain, direct |
| Personal answers limited to | Not applicable |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | refund-service |
| Evidence held | Refund flows live on main; legal text draft pending Tanzanian counsel |
| Commercial restrictions noted | No refund timeline or policy is stated without approved source; payouts and refunds are processed by hand |
| Decision asked for | Approve the refund policy and timelines |
| Batch-1 drafts for this area | None |
| Proposed owner | Finance / Legal |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 10. Trainers and bookings

| | |
|---|---|
| Key | `trainers` |
| Technical status (in the code) | LIVE |
| Switches that must be on | None |
| What Flexi could do if confirmed | explain, recommend, show, direct, retrieve_personal |
| Personal answers limited to | member, trainer |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | trainer-service, trainer-booking-service |
| Evidence held | Live on main; trainer settlement statements live, payouts by hand |
| Commercial restrictions noted | Trainer prices from the service only |
| Decision asked for | Confirm trainer onboarding and commercial terms as final |
| Batch-1 drafts for this area | `find-trainer`, `book-trainer`, `trainer-plans` |
| Proposed owner | Product / Partnerships |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 11. Marketplace (shop)

| | |
|---|---|
| Key | `marketplace` |
| Technical status (in the code) | LIVE |
| Switches that must be on | None |
| What Flexi could do if confirmed | explain, show, direct, retrieve_personal |
| Personal answers limited to | member, trainer, gym_operator, vendor |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | shop-service |
| Evidence held | Live on main; vendor settlement statements live, payouts by hand |
| Commercial restrictions noted | Stock and prices from the service only; "conditionally ready (manual payments only)" per the marketplace readiness review |
| Decision asked for | Confirm the marketplace as commercially open |
| Batch-1 drafts for this area | `shop-order-track` |
| Proposed owner | Commercial |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 12. Activities and challenges

| | |
|---|---|
| Key | `activities` |
| Technical status (in the code) | LIVE |
| Switches that must be on | None |
| What Flexi could do if confirmed | explain, direct, retrieve_personal |
| Personal answers limited to | member |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | activity-service, challenge-service |
| Evidence held | Live on main |
| Commercial restrictions noted | None noted |
| Decision asked for | None beyond confirmation |
| Batch-1 drafts for this area | `record-activity`, `join-challenge` |
| Proposed owner | Product |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 13. Events

| | |
|---|---|
| Key | `events` |
| Technical status (in the code) | LIVE |
| Switches that must be on | EVENTS_MODULE |
| What Flexi could do if confirmed | explain, show, direct, retrieve_personal |
| Personal answers limited to | member |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | events-registration-service, events-payment-service |
| Evidence held | On main; EVENTS_MODULE on; organiser payouts by hand |
| Commercial restrictions noted | Event prices from the service; payments sandbox |
| Decision asked for | Confirm events as commercially open; counsel items open |
| Batch-1 drafts for this area | `event-transfer`, `event-results` |
| Proposed owner | Events lead |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 14. Gym's own passes

| | |
|---|---|
| Key | `gym_custom_passes` |
| Technical status (in the code) | LIVE |
| Switches that must be on | GYM_CUSTOM_PASSES |
| What Flexi could do if confirmed | explain, show, direct |
| Personal answers limited to | Not applicable |
| Needs a per-person or per-gym check | Yes |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | gym-pass-service |
| Evidence held | On main 30 Nov 2026; switch on; devices not tested |
| Commercial restrictions noted | Per-gym; prices from the service |
| Decision asked for | Confirm after device test |
| Batch-1 drafts for this area | None |
| Proposed owner | Partnerships |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 15. Corporate wellness (B2B)

| | |
|---|---|
| Key | `corporate_wellness` |
| Technical status (in the code) | LIVE |
| Switches that must be on | None |
| What Flexi could do if confirmed | explain, direct |
| Personal answers limited to | Not applicable |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | b2b-service, b2b-program-service |
| Evidence held | B2B phases live on main; pitch pricing "to confirm" |
| Commercial restrictions noted | Partner-specific pricing is confidential (never in public retrieval) |
| Decision asked for | Confirm the B2B offer and its public wording |
| Batch-1 drafts for this area | `corporate-join-company`, `corporate-benefit-use` |
| Proposed owner | Founder / B2B |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 16. Gym owner tools

| | |
|---|---|
| Key | `gym_owner_tools` |
| Technical status (in the code) | LIVE |
| Switches that must be on | None |
| What Flexi could do if confirmed | explain, direct |
| Personal answers limited to | Not applicable |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | owner-gym-service, owner-staff-service |
| Evidence held | Live on main; settlement job in shadow mode |
| Commercial restrictions noted | Settlement figures from the service only |
| Decision asked for | Confirm; VAT and KYC grace date decisions open |
| Batch-1 drafts for this area | `owner-add-staff`, `owner-checkins`, `owner-photos` |
| Proposed owner | Partnerships |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 17. Vendor tools

| | |
|---|---|
| Key | `vendor_tools` |
| Technical status (in the code) | LIVE |
| Switches that must be on | None |
| What Flexi could do if confirmed | explain, direct |
| Personal answers limited to | Not applicable |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | vendor-sale-service, vendor-settlement-service |
| Evidence held | On main; VENDOR_* switches reported set 11 Nov 2026; phone run open |
| Commercial restrictions noted | Commission terms confidential |
| Decision asked for | Confirm after a real-phone run |
| Batch-1 drafts for this area | `vendor-add-product`, `vendor-orders` |
| Proposed owner | Commercial |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 18. Privacy

| | |
|---|---|
| Key | `privacy` |
| Technical status (in the code) | LIVE |
| Switches that must be on | None |
| What Flexi could do if confirmed | explain, direct |
| Personal answers limited to | Not applicable |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | terms-service (published legal documents) |
| Evidence held | Legal text is DRAFT pending Tanzanian counsel |
| Commercial restrictions noted | Only approved legal text; no summary that changes meaning |
| Decision asked for | Counsel sign-off before any article |
| Batch-1 drafts for this area | None |
| Proposed owner | Legal |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 19. Terms

| | |
|---|---|
| Key | `terms` |
| Technical status (in the code) | LIVE |
| Switches that must be on | None |
| What Flexi could do if confirmed | explain, direct |
| Personal answers limited to | Not applicable |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | terms-service |
| Evidence held | Legal text is DRAFT pending Tanzanian counsel |
| Commercial restrictions noted | Same as privacy |
| Decision asked for | Counsel sign-off before any article |
| Batch-1 drafts for this area | None |
| Proposed owner | Legal |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 20. Rewards

| | |
|---|---|
| Key | `rewards` |
| Technical status (in the code) | DISABLED |
| Switches that must be on | REWARDS_PROGRAMME |
| What Flexi could do if confirmed | explain, direct, retrieve_personal |
| Personal answers limited to | member |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | Rewards availability controls (isolated module) |
| Evidence held | On main with switches off; M7 on release-candidate only |
| Commercial restrictions noted | Unknown to Flexi until the read-only integration is approved (see the Rewards proposal) |
| Decision asked for | Approve the read-only integration scope |
| Batch-1 drafts for this area | None |
| Proposed owner | Product |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 21. Gym directory

| | |
|---|---|
| Key | `gym_directory` |
| Technical status (in the code) | DISABLED |
| Switches that must be on | GYM_DIRECTORY |
| What Flexi could do if confirmed | explain, show, direct |
| Personal answers limited to | Not applicable |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | gym-directory-service |
| Evidence held | On main with switches off; business UAT not started |
| Commercial restrictions noted | Directory-only gyms are not partners: no pass use, no check-in |
| Decision asked for | Business UAT, then confirm |
| Batch-1 drafts for this area | None |
| Proposed owner | Partnerships |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 22. Partner plans

| | |
|---|---|
| Key | `partner_plans` |
| Technical status (in the code) | DISABLED |
| Switches that must be on | PARTNER_PLANS |
| What Flexi could do if confirmed | explain, direct |
| Personal answers limited to | Not applicable |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | partner-plan-service, partner-billing-service |
| Evidence held | On release-candidate only; switches off |
| Commercial restrictions noted | Partner pricing is confidential until published |
| Decision asked for | Approve partner pricing for publication |
| Batch-1 drafts for this area | None |
| Proposed owner | Founder / Commercial |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 23. Programmes

| | |
|---|---|
| Key | `programmes` |
| Technical status (in the code) | DISABLED |
| Switches that must be on | PROGRAMMES_CATALOGUE |
| What Flexi could do if confirmed | explain, direct |
| Personal answers limited to | Not applicable |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | Programmes catalogue |
| Evidence held | On main; switch off; pre-switch gates open |
| Commercial restrictions noted | None stated |
| Decision asked for | Decide split %, referral bonus, pilot gyms |
| Batch-1 drafts for this area | None |
| Proposed owner | Product |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 24. Insurance

| | |
|---|---|
| Key | `insurance` |
| Technical status (in the code) | PLANNED |
| Switches that must be on | None |
| What Flexi could do if confirmed | Nothing |
| Personal answers limited to | Not applicable |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | None (no service exists) |
| Evidence held | No implementation found |
| Commercial restrictions noted | No benefit, cover, eligibility, partner or verification statement without approved source |
| Decision asked for | Decide whether insurance is on the roadmap and who the insurer is |
| Batch-1 drafts for this area | None |
| Proposed owner | Founder |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |

## 25. Partner insights

| | |
|---|---|
| Key | `partner_insights` |
| Technical status (in the code) | PLANNED |
| Switches that must be on | None |
| What Flexi could do if confirmed | Nothing |
| Personal answers limited to | Not applicable |
| Needs a per-person or per-gym check | No |
| Commercial confirmation today | **unconfirmed** |
| Source of truth | None |
| Evidence held | No implementation found |
| Commercial restrictions noted | Not offered |
| Decision asked for | Decide scope |
| Batch-1 drafts for this area | None |
| Proposed owner | Founder |
| Confirmed? (owner to complete) | ☐ Confirmed  ☐ Not yet  ☐ Declined |
| Level (owner to complete) | ☐ restricted ☐ educational ☐ discovery ☐ personalised ☐ transactional |
| Confirmed by, date, evidence | |
