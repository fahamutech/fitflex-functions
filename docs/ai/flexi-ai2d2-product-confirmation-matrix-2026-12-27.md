# Flexi · product confirmation matrix (25 product areas, five levels)

Prepared 2026-12-27. **Recommendations only. The product confirmation register in the code is not changed by this document, and no product is confirmed by it.** Support remains the only confirmed destination under the current authorisation.

## The five levels

| Level | What Flexi may do |
|---|---|
| Restricted | Nothing about the product. A neutral reply that does not confirm it exists, or the support reply. |
| Educational | explain how it works; point to the right screen or to support |
| Discovery | explain how it works; point to the right screen or to support; suggest an option; show live items from the service |
| Personalised | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records |
| Transactional | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person |

A level never gives more than the product area itself supports, and never overrides a switch that is off. Discovery and above need Flexi to read live data from FitFlex services (phase AI-3), which is **not authorised**; so the highest level that can be used today is Educational.

## Recommended initial levels

| Recommended level | Product areas | Count |
|---|---|---:|
| Restricted | Payments, Refunds, Privacy, Terms, Rewards, Gym directory, Partner plans, Programmes, Insurance, Partner insights | 10 |
| Educational | Company information, Support, Registration and accounts, FitFlex passes, Gym discovery, Gym access with a pass, Check-in, Trainers and bookings, Marketplace (shop), Activities and challenges, Events, Gym's own passes, Corporate wellness (B2B), Gym owner tools, Vendor tools | 15 |
| Discovery | None | 0 |
| Personalised | None | 0 |
| Transactional | None | 0 |

The recommendation follows the three stated aims: partner acquisition, customer acquisition and commercial validation. Areas that help someone join or get started are recommended at Educational. Areas where a wrong sentence costs money or creates a legal position (payments, refunds, privacy, terms) and areas that are switched off stay Restricted.

| # | Product area | Technical status | Confirmed today | Recommended initial level | Serves | Decision required |
|---:|---|---|---|---|---|---|
| 1 | Company information (`company_info`) | LIVE | unconfirmed | **Educational** | Customer acquisition · Partner acquisition | Approve the public description and confirm at Educational. |
| 2 | Support (`support`) | LIVE | confirmed | **Educational** | Customer acquisition | None now: already confirmed. Channels and hours are KD-18. |
| 3 | Registration and accounts (`registration`) | LIVE | unconfirmed | **Educational** | Customer acquisition · Partner acquisition | Confirm at Educational once KD-15 is answered. |
| 4 | FitFlex passes (`platform_pass`) | LIVE | unconfirmed | **Educational** | Customer acquisition · Commercial validation | Confirm at Educational without numbers; revisit at AI-3. |
| 5 | Gym discovery (`gym_discovery`) | LIVE | unconfirmed | **Educational** | Customer acquisition · Partner acquisition | Confirm at Educational. |
| 6 | Gym access with a pass (`gym_access`) | LIVE | unconfirmed | **Educational** | Customer acquisition | Confirm at Educational. |
| 7 | Check-in (`check_in`) | LIVE | unconfirmed | **Educational** | Customer acquisition | Confirm at Educational after the gym run. |
| 8 | Payments (`payments`) | LIVE · needs AZAMPAY_PAYMENTS, AZAMPAY_LIVE_COLLECTION | unconfirmed | **Restricted** | Commercial validation | Keep Restricted. Decide the date to move to Educational. |
| 9 | Refunds (`refunds`) | LIVE | unconfirmed | **Restricted** | Commercial validation | Keep Restricted until KD-04. |
| 10 | Trainers and bookings (`trainers`) | LIVE | unconfirmed | **Educational** | Customer acquisition · Partner acquisition | Confirm at Educational, excluding cancellation rules. |
| 11 | Marketplace (shop) (`marketplace`) | LIVE | unconfirmed | **Educational** | Commercial validation | Decide whether the shop is on customer offer; if yes, Educational. |
| 12 | Activities and challenges (`activities`) | LIVE | unconfirmed | **Educational** | Customer acquisition | Confirm at Educational. |
| 13 | Events (`events`) | LIVE · needs EVENTS_MODULE | unconfirmed | **Educational** | Customer acquisition · Commercial validation | Decide whether events are on public offer; if yes, Educational. |
| 14 | Gym's own passes (`gym_custom_passes`) | LIVE · needs GYM_CUSTOM_PASSES | unconfirmed | **Educational** | Partner acquisition · Commercial validation | Confirm at Educational after KD-08 and KD-16. |
| 15 | Corporate wellness (B2B) (`corporate_wellness`) | LIVE | unconfirmed | **Educational** | Customer acquisition · Commercial validation | Confirm at Educational; nothing partner-specific. |
| 16 | Gym owner tools (`gym_owner_tools`) | LIVE | unconfirmed | **Educational** | Partner acquisition | Confirm at Educational, excluding payouts. |
| 17 | Vendor tools (`vendor_tools`) | LIVE | unconfirmed | **Educational** | Partner acquisition | Confirm at Educational, excluding payouts and commission. |
| 18 | Privacy (`privacy`) | LIVE | unconfirmed | **Restricted** | Commercial validation | Keep Restricted until counsel signs off. |
| 19 | Terms (`terms`) | LIVE | unconfirmed | **Restricted** | Commercial validation | Keep Restricted until counsel signs off. |
| 20 | Rewards (`rewards`) | DISABLED · needs REWARDS_PROGRAMME | unconfirmed | **Restricted** | Commercial validation | Keep Restricted. |
| 21 | Gym directory (`gym_directory`) | DISABLED · needs GYM_DIRECTORY | unconfirmed | **Restricted** | Partner acquisition | Keep Restricted until the directory opens. |
| 22 | Partner plans (`partner_plans`) | DISABLED · needs PARTNER_PLANS | unconfirmed | **Restricted** | Partner acquisition · Commercial validation | Keep Restricted. |
| 23 | Programmes (`programmes`) | DISABLED · needs PROGRAMMES_CATALOGUE | unconfirmed | **Restricted** | Commercial validation | Keep Restricted. |
| 24 | Insurance (`insurance`) | PLANNED | unconfirmed | **Restricted** | Commercial validation | Keep Restricted. |
| 25 | Partner insights (`partner_insights`) | PLANNED | unconfirmed | **Restricted** | Partner acquisition | Keep Restricted. |

## 1. Company information (`company_info`)

**Recommended initial level: Educational.** First question of every visitor and prospective partner. No live data, no money.

| | |
|---|---|
| Technical status | LIVE |
| Switches that must be on | None |
| Commercial confirmation today | unconfirmed |
| Evidence | Public website and canon documents; no approved source text exists yet |
| Commercial restrictions | None noted |
| Outstanding dependencies | KD-14 public wording. |
| Business decision required | Approve the public description and confirm at Educational. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | — |
| Educational ← recommended | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "FitFlex Africa is a fitness and wellness platform in Tanzania…" (needs KD-14 wording) |
| Discovery | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Personalised | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Transactional | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 2. Support (`support`)

**Recommended initial level: Educational.** Already confirmed. Stays the only confirmed destination under the current authorisation.

| | |
|---|---|
| Technical status | LIVE |
| Switches that must be on | None |
| Commercial confirmation today | confirmed |
| Evidence | Existing support entry in the app; confirmed by the owner in the AI-1 closure as the hand-off destination |
| Commercial restrictions | None noted |
| Outstanding dependencies | KD-18 channels and hours. |
| Business decision required | None now: already confirmed. Channels and hours are KD-18. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | — |
| Educational ← recommended | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "You can reach the FitFlex team through the support page. I have not opened a case for you." |
| Discovery | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Personalised | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Transactional | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 3. Registration and accounts (`registration`)

**Recommended initial level: Educational.** Sign-up help converts visitors of every role. Steps come from released screens.

| | |
|---|---|
| Technical status | LIVE |
| Switches that must be on | None |
| Commercial confirmation today | unconfirmed |
| Evidence | Live on main; Identity V2 deployed dormant |
| Commercial restrictions | None noted |
| Outstanding dependencies | KD-15 live sign-in methods. |
| Business decision required | Confirm at Educational once KD-15 is answered. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | — |
| Educational ← recommended | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "Open the FitFlex app and sign up with your email address or with Google." |
| Discovery | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Personalised | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Transactional | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 4. FitFlex passes (`platform_pass`)

**Recommended initial level: Educational.** Explaining the pass is the core customer pitch. Showing live prices or a person's pass needs the service connection (AI-3), which is not authorised.

| | |
|---|---|
| Technical status | LIVE |
| Switches that must be on | None |
| Commercial confirmation today | unconfirmed |
| Evidence | Live on main; live data is test data |
| Commercial restrictions | Prices, tiers and visit caps come only from the service, never from an article |
| Outstanding dependencies | KD-08 tiers; AI-3 for anything live. |
| Business decision required | Confirm at Educational without numbers; revisit at AI-3. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | — |
| Educational ← recommended | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "A FitFlex pass lets you visit partner gyms that accept it…" |
| Discovery | explain how it works; point to the right screen or to support; suggest an option; show live items from the service | read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "Here are the passes and today's prices." (needs AI-3) |
| Personalised | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records | start an action for the person; prices, fees and policy promises in every case | "You have 4 visits left until 31 January." (needs AI-3) |
| Transactional | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records | start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 5. Gym discovery (`gym_discovery`)

**Recommended initial level: Educational.** Tells people how to find a gym; a listed, verified gym is also a partner benefit. Showing actual gyms needs AI-3.

| | |
|---|---|
| Technical status | LIVE |
| Switches that must be on | None |
| Commercial confirmation today | unconfirmed |
| Evidence | Live on main |
| Commercial restrictions | Only gyms the service lists; partner status per gym |
| Outstanding dependencies | KD-16 badge wording; AI-3 for live lists. |
| Business decision required | Confirm at Educational. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | — |
| Educational ← recommended | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "Open the gyms list and search by name or area." |
| Discovery | explain how it works; point to the right screen or to support; suggest an option; show live items from the service | read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "Gyms near Mikocheni: …" (needs AI-3) |
| Personalised | explain how it works; point to the right screen or to support; suggest an option; show live items from the service | read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Transactional | explain how it works; point to the right screen or to support; suggest an option; show live items from the service | read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 6. Gym access with a pass (`gym_access`)

**Recommended initial level: Educational.** Which gyms a pass covers is asked before buying. The answer is a pointer to the per-pass list.

| | |
|---|---|
| Technical status | LIVE |
| Switches that must be on | None |
| Commercial confirmation today | unconfirmed |
| Evidence | Live on main |
| Commercial restrictions | Per-gym commercial agreement and the member's own entitlement; both asked of the service every time |
| Outstanding dependencies | Per-gym agreements are read from the service only. |
| Business decision required | Confirm at Educational. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | — |
| Educational ← recommended | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "Open your pass and tap View gyms." |
| Discovery | explain how it works; point to the right screen or to support; show live items from the service | suggest an option; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Not available before AI-3. |
| Personalised | explain how it works; point to the right screen or to support; show live items from the service; read the signed-in person's own records | suggest an option; start an action for the person; prices, fees and policy promises in every case | "Your pass covers these 12 gyms." (needs AI-3) |
| Transactional | explain how it works; point to the right screen or to support; show live items from the service; read the signed-in person's own records | suggest an option; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 7. Check-in (`check_in`)

**Recommended initial level: Educational.** Needed at the gym door. Protected area: wording must be checked against the live gate.

| | |
|---|---|
| Technical status | LIVE |
| Switches that must be on | None |
| Commercial confirmation today | unconfirmed |
| Evidence | Live on main; browser check-in flags on since 14 Nov 2026; no real gym QR run yet |
| Commercial restrictions | Same as gym access |
| Outstanding dependencies | KD-17 real gym run. |
| Business decision required | Confirm at Educational after the gym run. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | — |
| Educational ← recommended | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "Show your FitFlex QR code at reception, or scan the QR code at the gym entrance." |
| Discovery | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Personalised | explain how it works; point to the right screen or to support; read the signed-in person's own records | suggest an option; show live items from the service; start an action for the person; prices, fees and policy promises in every case | "Your last check-in was today at 07:12." (needs AI-3) |
| Transactional | explain how it works; point to the right screen or to support; read the signed-in person's own records | suggest an option; show live items from the service; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 8. Payments (`payments`)

**Recommended initial level: Restricted.** Collection is in the provider's test environment. Until live collection is on, Flexi should say nothing beyond the conservative fallback.

| | |
|---|---|
| Technical status | LIVE |
| Switches that must be on | AZAMPAY_PAYMENTS, AZAMPAY_LIVE_COLLECTION |
| Commercial confirmation today | unconfirmed |
| Evidence | Sandbox payments completed 25 Nov and 14 Dec 2026; no production collection |
| Commercial restrictions | Collection channels unconfirmed; AzamPay is on SANDBOX; no instrument is named to customers |
| Outstanding dependencies | KD-09; live collection; Finance approval; KB-06 enhanced approval. |
| Business decision required | Keep Restricted. Decide the date to move to Educational. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted ← recommended | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | "I can't check a payment from here. If money has already left your account, do not pay again: contact FitFlex support." |
| Educational | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "If the app says the payment did not go through, no money was taken." (after go-live) |
| Discovery | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Personalised | explain how it works; point to the right screen or to support; read the signed-in person's own records | suggest an option; show live items from the service; start an action for the person; prices, fees and policy promises in every case | Not available before AI-3. |
| Transactional | explain how it works; point to the right screen or to support; read the signed-in person's own records | suggest an option; show live items from the service; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 9. Refunds (`refunds`)

**Recommended initial level: Restricted.** No written policy, and refunds are paid by hand. Any statement is a liability.

| | |
|---|---|
| Technical status | LIVE |
| Switches that must be on | None |
| Commercial confirmation today | unconfirmed |
| Evidence | Refund flows live on main; legal text draft pending Tanzanian counsel |
| Commercial restrictions | No refund timeline or policy is stated without approved source; payouts and refunds are processed by hand |
| Outstanding dependencies | KD-04 written policy; counsel. |
| Business decision required | Keep Restricted until KD-04. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted ← recommended | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | Support reply only. |
| Educational | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "Open the payment in the app and ask for a refund." (after KD-04) |
| Discovery | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Personalised | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Transactional | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 10. Trainers and bookings (`trainers`)

**Recommended initial level: Educational.** Finding and booking a trainer is drafted from released screens; trainer supply is a partner-acquisition aim.

| | |
|---|---|
| Technical status | LIVE |
| Switches that must be on | None |
| Commercial confirmation today | unconfirmed |
| Evidence | Live on main; trainer settlement statements live, payouts by hand |
| Commercial restrictions | Trainer prices from the service only |
| Outstanding dependencies | KD-05 cancellation rule; KD-03 for "become a trainer". |
| Business decision required | Confirm at Educational, excluding cancellation rules. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | — |
| Educational ← recommended | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "Tap Find a trainer in the app." |
| Discovery | explain how it works; point to the right screen or to support; suggest an option; show live items from the service | read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "Trainers at this gym: …" (needs AI-3) |
| Personalised | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records | start an action for the person; prices, fees and policy promises in every case | Not available before AI-3. |
| Transactional | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records | start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 11. Marketplace (shop) (`marketplace`)

**Recommended initial level: Educational.** Readiness is recorded as conditional (manual payments). How-it-works only; no delivery or returns promise.

| | |
|---|---|
| Technical status | LIVE |
| Switches that must be on | None |
| Commercial confirmation today | unconfirmed |
| Evidence | Live on main; vendor settlement statements live, payouts by hand |
| Commercial restrictions | Stock and prices from the service only; "conditionally ready (manual payments only)" per the marketplace readiness review |
| Outstanding dependencies | KD-06 open/closed and policies. |
| Business decision required | Decide whether the shop is on customer offer; if yes, Educational. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | — |
| Educational ← recommended | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "Open My orders in the shop and tap the order." |
| Discovery | explain how it works; point to the right screen or to support; show live items from the service | suggest an option; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "Protein products in stock: …" (needs AI-3) |
| Personalised | explain how it works; point to the right screen or to support; show live items from the service; read the signed-in person's own records | suggest an option; start an action for the person; prices, fees and policy promises in every case | Not available before AI-3. |
| Transactional | explain how it works; point to the right screen or to support; show live items from the service; read the signed-in person's own records | suggest an option; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 12. Activities and challenges (`activities`)

**Recommended initial level: Educational.** Low commercial risk; helps retention. Privacy wording needs care (location, steps).

| | |
|---|---|
| Technical status | LIVE |
| Switches that must be on | None |
| Commercial confirmation today | unconfirmed |
| Evidence | Live on main |
| Commercial restrictions | None noted |
| Outstanding dependencies | KD-19 device checks; privacy approval for record-activity. |
| Business decision required | Confirm at Educational. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | — |
| Educational ← recommended | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "Open Activity in the app and tap Log activity." |
| Discovery | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Personalised | explain how it works; point to the right screen or to support; read the signed-in person's own records | suggest an option; show live items from the service; start an action for the person; prices, fees and policy promises in every case | "You have logged 3 workouts this week." (needs AI-3) |
| Transactional | explain how it works; point to the right screen or to support; read the signed-in person's own records | suggest an option; show live items from the service; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 13. Events (`events`)

**Recommended initial level: Educational.** Events are switched on with test-environment payments. Explain registration and handover; no refund promise.

| | |
|---|---|
| Technical status | LIVE |
| Switches that must be on | EVENTS_MODULE |
| Commercial confirmation today | unconfirmed |
| Evidence | On main; EVENTS_MODULE on; organiser payouts by hand |
| Commercial restrictions | Event prices from the service; payments sandbox |
| Outstanding dependencies | KD-07; live collection for paid events. |
| Business decision required | Decide whether events are on public offer; if yes, Educational. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | — |
| Educational ← recommended | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "Open the event in the app and look at Your result." |
| Discovery | explain how it works; point to the right screen or to support; show live items from the service | suggest an option; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "Upcoming events: …" (needs AI-3) |
| Personalised | explain how it works; point to the right screen or to support; show live items from the service; read the signed-in person's own records | suggest an option; start an action for the person; prices, fees and policy promises in every case | Not available before AI-3. |
| Transactional | explain how it works; point to the right screen or to support; show live items from the service; read the signed-in person's own records | suggest an option; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 14. Gym's own passes (`gym_custom_passes`)

**Recommended initial level: Educational.** A gym selling its own pass through FitFlex is a strong partner pitch. Prices are per gym and come from the service only.

| | |
|---|---|
| Technical status | LIVE |
| Switches that must be on | GYM_CUSTOM_PASSES |
| Commercial confirmation today | unconfirmed |
| Evidence | On main 30 Nov 2026; switch on; devices not tested |
| Commercial restrictions | Per-gym; prices from the service |
| Outstanding dependencies | KD-16 owner-side steps (question 50); KD-08 how it sits beside the FitFlex pass. |
| Business decision required | Confirm at Educational after KD-08 and KD-16. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | — |
| Educational ← recommended | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "Some gyms sell their own plans in the app. The gym's page shows them." |
| Discovery | explain how it works; point to the right screen or to support; show live items from the service | suggest an option; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Not available before AI-3. |
| Personalised | explain how it works; point to the right screen or to support; show live items from the service | suggest an option; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Transactional | explain how it works; point to the right screen or to support; show live items from the service | suggest an option; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 15. Corporate wellness (B2B) (`corporate_wellness`)

**Recommended initial level: Educational.** Members with a sponsor need to know how a benefit is used. Company-specific pricing is confidential and never served.

| | |
|---|---|
| Technical status | LIVE |
| Switches that must be on | None |
| Commercial confirmation today | unconfirmed |
| Evidence | B2B phases live on main; pitch pricing "to confirm" |
| Commercial restrictions | Partner-specific pricing is confidential (never in public retrieval) |
| Outstanding dependencies | KD-14 company wording; KD-01 for what a sponsor sees. |
| Business decision required | Confirm at Educational; nothing partner-specific. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | — |
| Educational ← recommended | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "A benefit is used automatically when you check in at a gym or finish a trainer session." |
| Discovery | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Personalised | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Transactional | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 16. Gym owner tools (`gym_owner_tools`)

**Recommended initial level: Educational.** Helps a new partner gym get started (staff, check-ins, photos). Settlement figures are never explained by Flexi.

| | |
|---|---|
| Technical status | LIVE |
| Switches that must be on | None |
| Commercial confirmation today | unconfirmed |
| Evidence | Live on main; settlement job in shadow mode |
| Commercial restrictions | Settlement figures from the service only |
| Outstanding dependencies | KD-10 payouts and statements; KD-03 joining. |
| Business decision required | Confirm at Educational, excluding payouts. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | — |
| Educational ← recommended | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "Open Manage staff and tap Add staff." |
| Discovery | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Personalised | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Transactional | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 17. Vendor tools (`vendor_tools`)

**Recommended initial level: Educational.** Helps a new vendor list and fulfil. Commission is confidential.

| | |
|---|---|
| Technical status | LIVE |
| Switches that must be on | None |
| Commercial confirmation today | unconfirmed |
| Evidence | On main; VENDOR_* switches reported set 11 Nov 2026; phone run open |
| Commercial restrictions | Commission terms confidential |
| Outstanding dependencies | KD-10, KD-11. |
| Business decision required | Confirm at Educational, excluding payouts and commission. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | — |
| Educational ← recommended | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "Open your orders in your vendor tools." |
| Discovery | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Personalised | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Transactional | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 18. Privacy (`privacy`)

**Recommended initial level: Restricted.** Texts are drafts pending Tanzanian counsel.

| | |
|---|---|
| Technical status | LIVE |
| Switches that must be on | None |
| Commercial confirmation today | unconfirmed |
| Evidence | Legal text is DRAFT pending Tanzanian counsel |
| Commercial restrictions | Only approved legal text; no summary that changes meaning |
| Outstanding dependencies | KD-01; counsel. |
| Business decision required | Keep Restricted until counsel signs off. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted ← recommended | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | Support reply only. |
| Educational | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "You can read how FitFlex uses your information in the privacy policy in the app." (after counsel) |
| Discovery | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Personalised | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Transactional | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 19. Terms (`terms`)

**Recommended initial level: Restricted.** As for privacy.

| | |
|---|---|
| Technical status | LIVE |
| Switches that must be on | None |
| Commercial confirmation today | unconfirmed |
| Evidence | Legal text is DRAFT pending Tanzanian counsel |
| Commercial restrictions | Same as privacy |
| Outstanding dependencies | KD-02; counsel. |
| Business decision required | Keep Restricted until counsel signs off. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted ← recommended | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | Support reply only. |
| Educational | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "The terms are in the app." (after counsel) |
| Discovery | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Personalised | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Transactional | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 20. Rewards (`rewards`)

**Recommended initial level: Restricted.** Built and switched off everywhere.

| | |
|---|---|
| Technical status | DISABLED |
| Switches that must be on | REWARDS_PROGRAMME |
| Commercial confirmation today | unconfirmed |
| Evidence | On main with switches off; M7 on release-candidate only |
| Commercial restrictions | Unknown to Flexi until the read-only integration is approved (see the Rewards proposal) |
| Outstanding dependencies | KD-12; the Rewards switch; the read-only availability check (functions#506, not merged). |
| Business decision required | Keep Restricted. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted ← recommended | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | "That isn't available right now." |
| Educational | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | — |
| Discovery | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Personalised | explain how it works; point to the right screen or to support; read the signed-in person's own records | suggest an option; show live items from the service; start an action for the person; prices, fees and policy promises in every case | Not available before AI-3. |
| Transactional | explain how it works; point to the right screen or to support; read the signed-in person's own records | suggest an option; show live items from the service; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 21. Gym directory (`gym_directory`)

**Recommended initial level: Restricted.** Switched off; business acceptance not started. Valuable for partner acquisition once open.

| | |
|---|---|
| Technical status | DISABLED |
| Switches that must be on | GYM_DIRECTORY |
| Commercial confirmation today | unconfirmed |
| Evidence | On main with switches off; business UAT not started |
| Commercial restrictions | Directory-only gyms are not partners: no pass use, no check-in |
| Outstanding dependencies | KD-16; directory acceptance. |
| Business decision required | Keep Restricted until the directory opens. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted ← recommended | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | Nothing. |
| Educational | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | "A listed gym is shown for information only." (after acceptance) |
| Discovery | explain how it works; point to the right screen or to support; show live items from the service | suggest an option; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Not available before AI-3. |
| Personalised | explain how it works; point to the right screen or to support; show live items from the service | suggest an option; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Transactional | explain how it works; point to the right screen or to support; show live items from the service | suggest an option; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 22. Partner plans (`partner_plans`)

**Recommended initial level: Restricted.** Switched off; partner pricing is confidential until published.

| | |
|---|---|
| Technical status | DISABLED |
| Switches that must be on | PARTNER_PLANS |
| Commercial confirmation today | unconfirmed |
| Evidence | On release-candidate only; switches off |
| Commercial restrictions | Partner pricing is confidential until published |
| Outstanding dependencies | Partner monetisation decisions; KD-11. |
| Business decision required | Keep Restricted. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted ← recommended | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | Nothing. |
| Educational | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | — |
| Discovery | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Personalised | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Transactional | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 23. Programmes (`programmes`)

**Recommended initial level: Restricted.** Switched off.

| | |
|---|---|
| Technical status | DISABLED |
| Switches that must be on | PROGRAMMES_CATALOGUE |
| Commercial confirmation today | unconfirmed |
| Evidence | On main; switch off; pre-switch gates open |
| Commercial restrictions | None stated |
| Outstanding dependencies | Programmes pre-flag gates. |
| Business decision required | Keep Restricted. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted ← recommended | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | Nothing. |
| Educational | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | — |
| Discovery | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Personalised | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Transactional | explain how it works; point to the right screen or to support | suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 24. Insurance (`insurance`)

**Recommended initial level: Restricted.** Planned only; a regulated product.

| | |
|---|---|
| Technical status | PLANNED |
| Switches that must be on | None |
| Commercial confirmation today | unconfirmed |
| Evidence | No implementation found |
| Commercial restrictions | No benefit, cover, eligibility, partner or verification statement without approved source |
| Outstanding dependencies | KD-13; counsel. |
| Business decision required | Keep Restricted. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted ← recommended | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | Nothing. Flexi does not confirm that it is planned. |
| Educational | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Discovery | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Personalised | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Transactional | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:

## 25. Partner insights (`partner_insights`)

**Recommended initial level: Restricted.** Planned only; not offered.

| | |
|---|---|
| Technical status | PLANNED |
| Switches that must be on | None |
| Commercial confirmation today | unconfirmed |
| Evidence | No implementation found |
| Commercial restrictions | Not offered |
| Outstanding dependencies | None yet. |
| Business decision required | Keep Restricted. |

| Level | Permitted capabilities | Prohibited | Customer-facing example |
|---|---|---|---|
| Restricted ← recommended | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person | Nothing. |
| Educational | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Discovery | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Personalised | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |
| Transactional | Nothing | explain how it works; point to the right screen or to support; suggest an option; show live items from the service; read the signed-in person's own records; start an action for the person; prices, fees and policy promises in every case | Same as the level above: this area has nothing more to offer at this level. |

Owner decision: ☐ Restricted ☐ Educational ☐ Discovery ☐ Personalised ☐ Transactional · Confirmed by, date:
