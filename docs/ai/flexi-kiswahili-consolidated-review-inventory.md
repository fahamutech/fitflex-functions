# Flexi · consolidated Kiswahili review inventory (AI-1, AI-2B, AI-2C)

Generated on 24 December 2026 from `src/assistant/copy.mjs`, `src/assistant/knowledge/knowledge-copy.mjs` (fitflex-functions) and `src/lib/i18n-assistant-knowledge.ts` (fitflex-portal, branch `feat/flexi-ai2c-portal-1224`). 601 strings.

**Status of every string: `pending_native_review`. None is approved for customers.** No Kiswahili was written or machine-translated for AI-2B or AI-2C (project rule 11): those rows carry a marked placeholder and the reviewer supplies the text. The AI-1 Kiswahili drafts are engineering drafts and need the same review. The approved repository glossary (`canon/`, Swahili review 2026-11) was not changed by this work.

This file supersedes nothing: `flexi-kiswahili-review-inventory.md` (AI-1, 56 strings) stays as the record of that phase; this one adds AI-2B and the staff portal and groups every string by what it is for.

## Summary

| Part | Strings | Kiswahili drafted | Placeholder only |
|---|---:|---:|---:|
| 1. AI-1 assistant strings (backend) | 47 | 47 | 0 |
| 2. AI-2B knowledge replies (backend) | 11 | 7 | 4 |
| 3. Administration portal strings (fitflex-portal, staff only) | 543 | 0 | 543 |
| **Total** | **601** | **54** | **547** |

By purpose:

| Purpose | Strings |
|---|---:|
| Label | 417 |
| Error or refusal message | 45 |
| Help or explanation | 37 |
| Empty state | 33 |
| Response | 18 |
| Fallback response | 17 |
| Confirmation dialog | 17 |
| Quick action label | 9 |
| Clarification response | 5 |
| Notice | 2 |
| Language notice | 1 |

## Terminology for the reviewer to decide (proposal only)

The same English words are used for four different things in FitFlex, and the drafts do not yet keep them apart. Proposed distinction, for the native reviewer and the owner to accept, change or reject:

| Kiswahili | English | Meaning in FitFlex | Note |
|---|---|---|---|
| Uanachama | membership | Being a member of FitFlex or of a gym (the relationship) | |
| Kifurushi | subscription package | What is bought: a tier or bundle with a price and a period | |
| Mpango wa mazoezi | training plan | A programme of workouts from a trainer or the plans engine | Never shortened to "mpango" alone where a package could be meant |
| Pasi | gym pass | The right to enter gyms (FitFlex pass tiers, custom gym passes) | |

Where the current drafts differ: AI-1 strings use "mpango" for a member's pass or plan (for example `LABELS.myPlan` "Mpango wangu", `COPY.gymEligible`), which under this proposal would read "pasi" or "kifurushi" depending on what is meant. **Nothing has been changed**: the approved glossary and every existing string are as they were, and the proposal is recorded here only so the reviewer can rule on it once for all strings.

## 1. AI-1 assistant strings (backend)

| # | Key | Purpose | English | Kiswahili (current) | Status | Reviewer decision | Corrected text |
|---:|---|---|---|---|---|---|---|
| 1 | `NOTICES.automated` | Notice | I'm {value}, FitFlex's automated assistant. I can be wrong; for anything important, check the app or ask our team. | Mimi ni {value}, msaidizi wa kiotomatiki wa FitFlex. Ninaweza kukosea; kwa jambo muhimu, hakiki kwenye app au wasiliana na timu yetu. | Draft, pending native review | | |
| 2 | `NOTICES.neverShareSecret` | Notice | Please don't share your PIN, password or OTP here. FitFlex will never ask for them in a chat. | Tafadhali usiandike PIN, nenosiri wala OTP yako hapa. FitFlex haitakuomba kamwe kwenye chat. | Draft, pending native review | | |
| 3 | `LABELS.signIn` | Quick action label | Sign in | Ingia | Draft, pending native review | | |
| 4 | `LABELS.support` | Quick action label | Contact support | Wasiliana na msaada | Draft, pending native review | | |
| 5 | `LABELS.gyms` | Quick action label | Browse gyms | Angalia gym | Draft, pending native review | | |
| 6 | `LABELS.gym` | Quick action label | View gym | Angalia gym hii | Draft, pending native review | | |
| 7 | `LABELS.passes` | Quick action label | See passes | Angalia pasi | Draft, pending native review | | |
| 8 | `LABELS.myPlan` | Quick action label | My plan | Mpango wangu | Draft, pending native review | | |
| 9 | `LABELS.myPayments` | Quick action label | My payments | Malipo yangu | Draft, pending native review | | |
| 10 | `LABELS.myOrders` | Quick action label | My orders | Oda zangu | Draft, pending native review | | |
| 11 | `LABELS.shop` | Quick action label | Open the shop | Fungua duka | Draft, pending native review | | |
| 12 | `COPY.gymsAskArea` | Clarification response | Which area are you looking in? For example Mikocheni or Masaki. | Unatafuta eneo gani? Kwa mfano Mikocheni au Masaki. | Draft, pending native review | | |
| 13 | `COPY.gymsNone` | Empty state | I don't have a gym listed in {value} yet. | Bado sina gym iliyoorodheshwa {value}. | Draft, pending native review | | |
| 14 | `COPY.gymsFound` | Response | I found {value} gyms listed in {value2}. Each card says whether it is a FitFlex partner gym or listed for discovery only. | Nimepata gym {value} zilizoorodheshwa {value2}. Kila kadi inaonyesha kama ni gym mshirika wa FitFlex au imeorodheshwa kwa taarifa pekee. | Draft, pending native review | | |
| 15 | `COPY.gymWhich` | Clarification response | Which gym do you mean? Tell me its name and I'll check. | Unamaanisha gym gani? Niambie jina lake nikuangalizie. | Draft, pending native review | | |
| 16 | `COPY.gymDirectoryOnly` | Response | This gym is listed for discovery only. FitFlex memberships and check-ins are not yet available. | Gym hii imeorodheshwa kwa ajili ya upatikanaji wa taarifa pekee. Huduma za kujiunga na kuhakiki mahudhurio kupitia FitFlex bado hazijaanza. | Draft, pending native review | | |
| 17 | `COPY.gymEligible` | Response | Yes. Your current plan covers {value}. | Ndiyo. Mpango wako wa sasa unakuruhusu kutumia {value}. | Draft, pending native review | | |
| 18 | `COPY.gymNotCovered` | Response | Your current plan does not cover {value}. | Mpango wako wa sasa haujumuishi {value}. | Draft, pending native review | | |
| 19 | `COPY.gymPartnerSignIn` | Fallback response | {value} is a FitFlex partner gym. Whether you can use it depends on your plan; sign in and I can check your own plan. | {value} ni gym mshirika wa FitFlex. Kuitumia kunategemea mpango wako; ingia kwenye akaunti yako nikuangalizie. | Draft, pending native review | | |
| 20 | `COPY.gymPartnerUnconfirmed` | Response | {value} is a FitFlex partner gym, but I can't confirm right now whether your plan covers it. Please check the app or ask our team. | {value} ni gym mshirika wa FitFlex, lakini kwa sasa siwezi kuthibitisha kama mpango wako unaijumuisha. Tafadhali angalia kwenye app au wasiliana na timu yetu. | Draft, pending native review | | |
| 21 | `COPY.gymUnconfirmed` | Response | I can't confirm whether {value} can be used with FitFlex. | Siwezi kuthibitisha kama {value} inaweza kutumika kupitia FitFlex. | Draft, pending native review | | |
| 22 | `COPY.gymSeveral` | Response | I found more than one gym with that name. Each card shows what I can confirm. | Nimepata gym zaidi ya moja zenye jina hilo. Kila kadi inaonyesha ninachoweza kuthibitisha. | Draft, pending native review | | |
| 23 | `COPY.passes` | Response | These are the passes in the current catalogue. Prices are in Tanzanian shillings (TSh). | Hizi ndizo pasi zilizopo kwa sasa. Bei ni kwa shilingi za Tanzania (TSh). | Draft, pending native review | | |
| 24 | `COPY.passesNone` | Empty state | I can't load the pass catalogue right now. | Siwezi kupata orodha ya pasi kwa sasa. | Draft, pending native review | | |
| 25 | `COPY.signIn` | Fallback response | Please sign in so I can show your own information. | Tafadhali ingia kwenye akaunti yako ili nikuonyeshe taarifa zako. | Draft, pending native review | | |
| 26 | `COPY.signInShop` | Fallback response | The FitFlex shop is for signed-in users. Please sign in to browse it. | Duka la FitFlex ni kwa watumiaji walioingia kwenye akaunti. Tafadhali ingia ili uone bidhaa. | Draft, pending native review | | |
| 27 | `COPY.sessionEnded` | Response | Your session has ended. Please sign in again. | Kipindi chako kimeisha. Tafadhali ingia tena. | Draft, pending native review | | |
| 28 | `COPY.shopOpen` | Response | You can browse the shop in the app. | Unaweza kuangalia bidhaa kwenye duka ndani ya app. | Draft, pending native review | | |
| 29 | `COPY.planNone` | Empty state | I can't find an active plan on your account. | Sioni mpango ulio hai kwenye akaunti yako. | Draft, pending native review | | |
| 30 | `COPY.planExpired` | Response | Your plan {value} has ended. | Mpango wako {value} umeisha muda. | Draft, pending native review | | |
| 31 | `COPY.planActive` | Response | Your plan {value} is active until undefined. | Mpango wako {value} uko hai hadi undefined. | Draft, pending native review | | |
| 32 | `COPY.visitsLeft` | Response |  You have {value} visits left. |  Umebakiwa na ziara {value}. | Draft, pending native review | | |
| 33 | `COPY.visitsUnknown` | Response |  I can't show a visit count for this plan here; please check the app. |  Siwezi kuonyesha idadi ya ziara za mpango huu hapa; tafadhali angalia kwenye app. | Draft, pending native review | | |
| 34 | `COPY.paymentsNone` | Empty state | I can't find a recent payment request on your account. If you paid, our team can check for you. | Sioni ombi la malipo la hivi karibuni kwenye akaunti yako. Kama umelipa, timu yetu inaweza kukuangalizia. | Draft, pending native review | | |
| 35 | `COPY.paymentsSeveral` | Response | You have {value} recent payment requests. Each card shows its recorded status. | Una maombi {value} ya malipo ya hivi karibuni. Kila kadi inaonyesha hali iliyorekodiwa. | Draft, pending native review | | |
| 36 | `COPY.ordersNone` | Empty state | I can't find a shop order on your account. | Sioni oda yoyote ya dukani kwenye akaunti yako. | Draft, pending native review | | |
| 37 | `COPY.orders` | Response | Here are your recent orders. Each card shows payment and delivery separately. | Hizi ni oda zako za hivi karibuni. Kila kadi inaonyesha malipo na delivery kila kimoja peke yake. | Draft, pending native review | | |
| 38 | `COPY.rewardsUnavailable` | Fallback response | Rewards are not available right now. | Huduma ya zawadi haipatikani kwa sasa. | Draft, pending native review | | |
| 39 | `COPY.rewardsNone` | Empty state | You have no stamp card yet. | Bado huna kadi ya stempu. | Draft, pending native review | | |
| 40 | `COPY.unavailable` | Fallback response | That isn't available right now. | Huduma hiyo haipatikani kwa sasa. | Draft, pending native review | | |
| 41 | `COPY.notForRole` | Fallback response | That information isn't available for this type of account. | Taarifa hiyo haipatikani kwa aina hii ya akaunti. | Draft, pending native review | | |
| 42 | `COPY.support` | Fallback response | You can reach the FitFlex team through the support page. I have not opened a case for you; please contact them directly. | Unaweza kuwasiliana na timu ya FitFlex kupitia ukurasa wa msaada. Sijafungua ombi lolote kwa niaba yako; tafadhali wasiliana nao moja kwa moja. | Draft, pending native review | | |
| 43 | `COPY.unsupported` | Fallback response | I can't do that. I can only share information: I can't make payments, refunds, approvals or account changes, or give medical advice. Our team can help. | Siwezi kufanya hilo. Ninaweza kutoa taarifa tu: siwezi kufanya malipo wala marejesho, kuidhinisha, kubadilisha akaunti wala kutoa ushauri wa kitabibu. Timu yetu inaweza kukusaidia. | Draft, pending native review | | |
| 44 | `COPY.unknown` | Response | I'm not sure about that, and I don't want to guess. You can ask about gyms, passes, your plan, payments or orders, or contact our team. | Sina uhakika na hilo, na sitaki kubashiri. Unaweza kuuliza kuhusu gym, pasi, mpango wako, malipo au oda, au uwasiliane na timu yetu. | Draft, pending native review | | |
| 45 | `COPY.noInformation` | Fallback response | I don't have that information. | Sina taarifa hiyo. | Draft, pending native review | | |
| 46 | `COPY.cannotAnswer` | Fallback response | I can't answer that right now. You can still reach our team through the support page. | Siwezi kujibu hilo kwa sasa. Bado unaweza kuwasiliana na timu yetu kupitia ukurasa wa msaada. | Draft, pending native review | | |
| 47 | `COPY.quota` | Response | You've reached the limit for now. Please try again later, or contact our team. | Umefikia kikomo kwa sasa. Tafadhali jaribu tena baadaye, au wasiliana na timu yetu. | Draft, pending native review | | |

## 2. AI-2B knowledge replies (backend)

| # | Key | Purpose | English | Kiswahili (current) | Status | Reviewer decision | Corrected text |
|---:|---|---|---|---|---|---|---|
| 1 | `KNOWLEDGE_COPY.clarifyOne` | Clarification response | I found one article that may be what you mean. Is this it? | (none: marked placeholder) | No Kiswahili written; placeholder, never shown to a customer | | |
| 2 | `KNOWLEDGE_COPY.clarifyMany` | Clarification response | I found more than one article that may help. Which of these do you mean? | (none: marked placeholder) | No Kiswahili written; placeholder, never shown to a customer | | |
| 3 | `KNOWLEDGE_COPY.sayMore` | Clarification response | Could you tell me a little more about what you need help with? | (none: marked placeholder) | No Kiswahili written; placeholder, never shown to a customer | | |
| 4 | `KNOWLEDGE_COPY.englishOnly` | Language notice | This answer is available in English only for now. | (none: marked placeholder) | No Kiswahili written; placeholder, never shown to a customer | | |
| 5 | `KNOWLEDGE_COPY.noAnswer` | Fallback response | I don't have that information. | Sina taarifa hiyo. | Reuses the AI-1 string above; draft, pending native review | | |
| 6 | `KNOWLEDGE_COPY.signIn` | Fallback response | Please sign in so I can show your own information. | Tafadhali ingia kwenye akaunti yako ili nikuonyeshe taarifa zako. | Reuses the AI-1 string above; draft, pending native review | | |
| 7 | `KNOWLEDGE_COPY.notForRole` | Fallback response | That information isn't available for this type of account. | Taarifa hiyo haipatikani kwa aina hii ya akaunti. | Reuses the AI-1 string above; draft, pending native review | | |
| 8 | `KNOWLEDGE_COPY.notAvailable` | Fallback response | That isn't available right now. | Huduma hiyo haipatikani kwa sasa. | Reuses the AI-1 string above; draft, pending native review | | |
| 9 | `KNOWLEDGE_COPY.unavailableNow` | Fallback response | I can't answer that right now. You can still reach our team through the support page. | Siwezi kujibu hilo kwa sasa. Bado unaweza kuwasiliana na timu yetu kupitia ukurasa wa msaada. | Reuses the AI-1 string above; draft, pending native review | | |
| 10 | `KNOWLEDGE_COPY.unsupported` | Fallback response | I can't do that. I can only share information: I can't make payments, refunds, approvals or account changes, or give medical advice. Our team can help. | Siwezi kufanya hilo. Ninaweza kutoa taarifa tu: siwezi kufanya malipo wala marejesho, kuidhinisha, kubadilisha akaunti wala kutoa ushauri wa kitabibu. Timu yetu inaweza kukusaidia. | Reuses the AI-1 string above; draft, pending native review | | |
| 11 | `KNOWLEDGE_COPY.handoff` | Fallback response | You can reach the FitFlex team through the support page. I have not opened a case for you; please contact them directly. | Unaweza kuwasiliana na timu ya FitFlex kupitia ukurasa wa msaada. Sijafungua ombi lolote kwa niaba yako; tafadhali wasiliana nao moja kwa moja. | Reuses the AI-1 string above; draft, pending native review | | |

## 3. Administration portal strings (fitflex-portal, staff only)

| # | Key | Purpose | English | Kiswahili (current) | Status | Reviewer decision | Corrected text |
|---:|---|---|---|---|---|---|---|
| 1 | `admin.nav.assistantKnowledge` | Label | AI Assistant | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 2 | `ak.title` | Label | AI Assistant Management | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 3 | `ak.subtitle` | Help or explanation | The approved knowledge Flexi may use. Nothing here is shown to customers until it is reviewed and published, and the customer assistant is switched off. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 4 | `ak.banner.off` | Help or explanation | The customer assistant is off. This area manages knowledge and runs simulations only. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 5 | `ak.tabs.label` | Label | AI Assistant sections | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 6 | `ak.tab.overview` | Label | Overview | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 7 | `ak.tab.library` | Label | Library | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 8 | `ak.tab.review` | Label | Review and publish | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 9 | `ak.tab.translations` | Label | Translations | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 10 | `ak.tab.products` | Label | Products | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 11 | `ak.tab.playground` | Label | Test | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 12 | `ak.tab.readiness` | Label | Readiness | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 13 | `ak.loading` | Label | Loading… | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 14 | `ak.retry` | Label | Try again | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 15 | `ak.open` | Label | Open | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 16 | `ak.back` | Label | Back to the list | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 17 | `ak.none` | Empty state | None | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 18 | `ak.yes` | Label | Yes | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 19 | `ak.no` | Label | No | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 20 | `ak.notSet` | Label | Not set | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 21 | `ak.times` | Label | All times are East Africa Time (Dar es Salaam). | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 22 | `ak.synthetic` | Label | Synthetic | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 23 | `ak.synthetic.hint` | Help or explanation | A demonstration or test record. It is not operational knowledge. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 24 | `ak.denied.title` | Error or refusal message | You do not have access to AI Assistant Management | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 25 | `ak.denied.body` | Error or refusal message | Knowledge permissions are given to named people on purpose. Being an administrator does not include them. Ask a super-admin to grant you one in Portal users. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 26 | `ak.denied.users` | Error or refusal message | Open Portal users | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 27 | `ak.unavailable.title` | Error or refusal message | AI Assistant Management is not switched on | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 28 | `ak.unavailable.body` | Error or refusal message | The server has this area turned off. Nothing was changed. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 29 | `ak.error.title` | Error or refusal message | This could not be loaded | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 30 | `ak.error.body` | Error or refusal message | Check your connection and try again. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 31 | `ak.perm.title` | Label | Your permissions | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 32 | `ak.perm.manage` | Label | Permissions are granted in Portal users. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 33 | `ak.scope.knowledge_view` | Label | AI knowledge: view | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 34 | `ak.scope.knowledge_author` | Label | AI knowledge: write and edit articles | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 35 | `ak.scope.knowledge_translate` | Label | AI knowledge: write translations | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 36 | `ak.scope.knowledge_translation_review` | Label | AI knowledge: approve language versions | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 37 | `ak.scope.knowledge_review` | Label | AI knowledge: review and approve articles | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 38 | `ak.scope.knowledge_publish` | Label | AI knowledge: publish, schedule and withdraw | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 39 | `ak.scope.hint` | Help or explanation | AI knowledge permissions are never included in a role preset. The three approval permissions can be granted by a super-admin only. Nobody approves their own work. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 40 | `ak.needs` | Help or explanation | Needs the permission: | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 41 | `ak.state.draft` | Label | Draft | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 42 | `ak.state.pending_review` | Label | Pending review | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 43 | `ak.state.changes_requested` | Label | Changes requested | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 44 | `ak.state.approved` | Label | Approved | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 45 | `ak.state.scheduled` | Label | Scheduled | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 46 | `ak.state.published` | Label | Published | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 47 | `ak.state.suspended` | Label | Suspended | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 48 | `ak.state.withdrawn` | Label | Withdrawn | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 49 | `ak.state.archived` | Label | Archived | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 50 | `ak.state.expired` | Label | Expired | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 51 | `ak.lang.en` | Label | English | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 52 | `ak.lang.sw` | Label | Kiswahili | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 53 | `ak.lv.missing` | Label | Missing | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 54 | `ak.lv.draft` | Label | Draft | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 55 | `ak.lv.pending_native_review` | Label | Awaiting native review | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 56 | `ak.lv.approved` | Label | Approved | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 57 | `ak.lv.outdated` | Label | Out of date | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 58 | `ak.audience.public` | Label | Everyone | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 59 | `ak.audience.signed_in` | Label | Signed-in people | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 60 | `ak.audience.roles` | Label | Chosen roles only | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 61 | `ak.sens.public` | Label | Public | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 62 | `ak.sens.commercial` | Label | Commercial | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 63 | `ak.sens.partner_confidential` | Label | Partner confidential (never shown) | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 64 | `ak.sens.internal` | Label | Internal (never shown) | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 65 | `ak.policy.standard` | Label | Standard approval | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 66 | `ak.policy.enhanced` | Label | Sensitive: independent approval | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 67 | `ak.cap.explain` | Label | Explain | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 68 | `ak.cap.recommend` | Label | Recommend | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 69 | `ak.cap.direct` | Label | Point to a screen | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 70 | `ak.cap.show` | Label | Show offers | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 71 | `ak.cap.retrieve_personal` | Label | Read the person's own details | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 72 | `ak.cap.initiate_action` | Label | Start an action | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 73 | `ak.role.member` | Label | Member | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 74 | `ak.role.gym_operator` | Label | Gym owner | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 75 | `ak.role.gym_staff` | Label | Gym staff | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 76 | `ak.role.trainer` | Label | Trainer | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 77 | `ak.role.vendor` | Label | Vendor | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 78 | `ak.role.vendor_staff` | Label | Vendor staff | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 79 | `ak.role.corporate_hr` | Label | Company HR | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 80 | `ak.role.event_organizer` | Label | Event organizer | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 81 | `ak.role.organizer_staff` | Label | Organizer staff | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 82 | `ak.role.admin` | Label | FitFlex staff | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 83 | `ak.ov.knowledge` | Label | Knowledge articles | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 84 | `ak.ov.knowledge.sub` | Help or explanation | Written in this system. Synthetic records are counted separately below. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 85 | `ak.ov.total` | Label | Total articles | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 86 | `ak.ov.inForce` | Label | Answering now (isolated testing only) | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 87 | `ak.ov.awaitingTranslation` | Label | Awaiting translation | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 88 | `ak.ov.awaitingNative` | Label | Awaiting native review | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 89 | `ak.ov.englishPending` | Label | English not yet approved | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 90 | `ak.ov.productsAwaiting` | Label | Products awaiting confirmation | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 91 | `ak.ov.productsOf` | Label | of | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 92 | `ak.ov.coverage` | Label | Coverage by category | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 93 | `ak.ov.col.category` | Label | Category | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 94 | `ak.ov.col.written` | Label | Written | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 95 | `ak.ov.col.inForce` | Label | Published | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 96 | `ak.ov.col.planned` | Label | Planned questions | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 97 | `ak.ov.activity` | Label | Recent activity | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 98 | `ak.ov.activity.empty` | Empty state | Nothing has been done yet. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 99 | `ak.ov.expiring` | Label | Ending in the next 60 days | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 100 | `ak.ov.expiring.empty` | Empty state | No published article ends in the next 60 days. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 101 | `ak.ov.planned` | Label | Planned FAQ inventory | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 102 | `ak.ov.planned.sub` | Help or explanation | A planning list. These are not articles. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 103 | `ak.ov.plannedTotal` | Label | Planned | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 104 | `ak.ov.ready` | Label | Ready to draft | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 105 | `ak.ov.blocked` | Label | Commercially blocked or missing a source | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 106 | `ak.ov.syntheticTitle` | Label | Synthetic demonstration records | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 107 | `ak.ov.syntheticSub` | Label | Made for demonstrations and tests. Never operational data. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 108 | `ak.ov.usage` | Label | Usage figures | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 109 | `ak.ov.usage.none` | Empty state | Not available. No questions are counted because the customer assistant is off. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 110 | `ak.ov.empty` | Empty state | No knowledge article has been written yet. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 111 | `ak.lib.new` | Label | New article | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 112 | `ak.lib.search` | Label | Search by key, title or question | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 113 | `ak.lib.filters` | Label | Filters | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 114 | `ak.lib.clear` | Label | Clear filters | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 115 | `ak.lib.f.category` | Label | Category | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 116 | `ak.lib.f.product` | Label | Product | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 117 | `ak.lib.f.state` | Label | Status | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 118 | `ak.lib.f.audience` | Label | Audience | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 119 | `ak.lib.f.sensitive` | Label | Sensitivity | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 120 | `ak.lib.f.language` | Label | Language status | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 121 | `ak.lib.f.dates` | Label | Dates | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 122 | `ak.lib.f.records` | Label | Records | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 123 | `ak.lib.f.all` | Label | All | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 124 | `ak.lib.f.sensitiveYes` | Label | Sensitive (independent approval) | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 125 | `ak.lib.f.sensitiveNo` | Label | Standard | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 126 | `ak.lib.f.swMissing` | Label | Kiswahili missing | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 127 | `ak.lib.f.swDraft` | Label | Kiswahili in draft | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 128 | `ak.lib.f.swPending` | Label | Kiswahili awaiting native review | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 129 | `ak.lib.f.swApproved` | Label | Kiswahili approved | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 130 | `ak.lib.f.swOutdated` | Label | Kiswahili out of date | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 131 | `ak.lib.f.enDraft` | Label | English not approved | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 132 | `ak.lib.f.expiring` | Label | Ending within 30 days | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 133 | `ak.lib.f.scheduled` | Label | Scheduled to publish | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 134 | `ak.lib.f.realOnly` | Label | Hide synthetic records | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 135 | `ak.lib.f.syntheticOnly` | Label | Synthetic records only | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 136 | `ak.lib.col.article` | Label | Article | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 137 | `ak.lib.col.category` | Label | Category | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 138 | `ak.lib.col.product` | Label | Product | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 139 | `ak.lib.col.audience` | Label | Audience | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 140 | `ak.lib.col.languages` | Label | Languages | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 141 | `ak.lib.col.version` | Label | Version | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 142 | `ak.lib.col.state` | Label | Status | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 143 | `ak.lib.col.approval` | Label | Approval | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 144 | `ak.lib.col.sensitivity` | Label | Sensitivity | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 145 | `ak.lib.col.owner` | Label | Business owner | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 146 | `ak.lib.col.effective` | Label | Starts | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 147 | `ak.lib.col.expires` | Label | Ends | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 148 | `ak.lib.col.changed` | Label | Last change | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 149 | `ak.lib.owner.none` | Empty state | Not assigned | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 150 | `ak.lib.owner.hint` | Help or explanation | Proposed functional owner from the planning list. No person is assigned. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 151 | `ak.lib.empty.title` | Empty state | No articles yet | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 152 | `ak.lib.empty.body` | Empty state | When someone writes an article it appears here. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 153 | `ak.lib.none.title` | Empty state | No article matches | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 154 | `ak.lib.none.body` | Empty state | Change or clear the filters. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 155 | `ak.lib.table` | Label | Knowledge articles | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 156 | `ak.lib.count` | Label | articles | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 157 | `ak.lib.inForce` | Label | answering: version | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 158 | `ak.art.newTitle` | Label | New article | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 159 | `ak.art.tabs` | Label | Article sections | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 160 | `ak.art.tab.content` | Label | Content | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 161 | `ak.art.tab.translation` | Label | Translation | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 162 | `ak.art.tab.compare` | Label | Compare versions | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 163 | `ak.art.tab.history` | Label | History | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 164 | `ak.art.version` | Label | Version | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 165 | `ak.art.versionPick` | Label | Version shown | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 166 | `ak.art.inForce` | Label | Answering now | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 167 | `ak.art.notFound.title` | Empty state | This article was not found | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 168 | `ak.art.notFound.body` | Empty state | It may have been removed, or the link is wrong. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 169 | `ak.art.locked` | Label | This version can no longer be edited. To change it, start a new version; it goes through review again. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 170 | `ak.art.readonly` | Help or explanation | You can read this article. Editing needs the permission to write articles. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 171 | `ak.art.sec.identity` | Label | Identity | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 172 | `ak.art.sec.identity.d` | Help or explanation | The key never changes once the article exists. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 173 | `ak.art.sec.words` | Label | English text | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 174 | `ak.art.sec.words.d` | Help or explanation | Plain text only. Line breaks are kept; nothing is shown as HTML. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 175 | `ak.art.sec.audience` | Label | Who may be shown it | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 176 | `ak.art.sec.source` | Label | Source | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 177 | `ak.art.sec.source.d` | Help or explanation | Where the facts come from and when they were last checked. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 178 | `ak.art.sec.dates` | Label | Dates | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 179 | `ak.art.sec.dates.d` | Help or explanation | East Africa Time. Dates are part of what is reviewed. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 180 | `ak.f.key` | Label | Stable key | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 181 | `ak.f.key.hint` | Help or explanation | Lower-case letters, numbers and hyphens. For a demonstration record start it with demo-. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 182 | `ak.f.category` | Label | Category | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 183 | `ak.f.title` | Label | Title | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 184 | `ak.f.question` | Label | Primary question | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 185 | `ak.f.answer` | Label | Answer | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 186 | `ak.f.alt` | Label | Alternative questions | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 187 | `ak.f.alt.hint` | Help or explanation | One per line. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 188 | `ak.f.keywords` | Label | Keywords | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 189 | `ak.f.keywords.hint` | Help or explanation | One per line. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 190 | `ak.f.product` | Label | Product | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 191 | `ak.f.audience` | Label | Audience | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 192 | `ak.f.roles` | Label | Roles | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 193 | `ak.f.roles.hint` | Help or explanation | Used when the audience is chosen roles. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 194 | `ak.f.flags` | Label | Required feature controls | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 195 | `ak.f.flags.hint` | Help or explanation | The article is shown only while each chosen control is on. This does not change any control. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 196 | `ak.f.sensitivity` | Label | Sensitivity | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 197 | `ak.f.capability` | Label | What Flexi does with it | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 198 | `ak.f.sourceRef` | Label | Source reference | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 199 | `ak.f.sourceVersion` | Label | Source version | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 200 | `ak.f.sourceVerified` | Label | Source last verified | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 201 | `ak.f.verified.no` | Label | Not verified | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 202 | `ak.f.effective` | Label | Starts | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 203 | `ak.f.effective.hint` | Help or explanation | Empty means as soon as it is published. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 204 | `ak.f.expires` | Label | Ends | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 205 | `ak.f.expires.hint` | Help or explanation | Empty means it does not end. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 206 | `ak.f.required` | Label | This is needed. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 207 | `ak.f.keyFormat` | Label | Use lower-case letters, numbers and hyphens only. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 208 | `ak.f.expiresBefore` | Label | The end must be after the start. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 209 | `ak.art.saveDraft` | Label | Save draft | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 210 | `ak.art.create` | Label | Create draft | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 211 | `ak.art.saved` | Label | Saved. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 212 | `ak.art.created` | Label | The draft was created. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 213 | `ak.art.unsaved` | Label | You have changes that are not saved. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 214 | `ak.art.conflict.title` | Error or refusal message | Someone else changed this version | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 215 | `ak.art.conflict.body` | Error or refusal message | Your text is still on this page. Load the latest version to see their changes, then make yours again. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 216 | `ak.art.conflict.reload` | Error or refusal message | Load the latest | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 217 | `ak.art.preview` | Label | Customer response preview | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 218 | `ak.art.preview.hint` | Help or explanation | How the answer would read. Plain text. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 219 | `ak.art.preview.empty` | Empty state | Write an answer to see it here. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 220 | `ak.art.sourceInfo` | Label | Source information | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 221 | `ak.art.people` | Label | People | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 222 | `ak.art.author` | Label | Author | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 223 | `ak.art.reviewer` | Label | Reviewer | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 224 | `ak.art.publisher` | Label | Publisher | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 225 | `ak.art.published` | Label | Published | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 226 | `ak.art.sensitiveNote` | Label | Sensitive content: the source must be verified, and the author, the reviewer and the publisher must be three different people. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 227 | `ak.art.ownLanguage` | Label | Shown only in an approved version of the reader's language. Without approved Kiswahili, a Kiswahili reader is sent to support. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 228 | `ak.art.englishStatus` | Label | English text | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 229 | `ak.act.title` | Label | Next steps | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 230 | `ak.act.none` | Empty state | There is no step to take on this version. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 231 | `ak.act.submit` | Label | Send for review | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 232 | `ak.act.request-changes` | Label | Request changes | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 233 | `ak.act.approve` | Label | Approve | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 234 | `ak.act.reopen` | Label | Take back to draft | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 235 | `ak.act.publish` | Label | Publish | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 236 | `ak.act.schedule` | Label | Schedule publication | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 237 | `ak.act.unschedule` | Label | Cancel scheduling | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 238 | `ak.act.suspend` | Label | Suspend | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 239 | `ak.act.resume` | Label | Resume | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 240 | `ak.act.withdraw` | Label | Withdraw | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 241 | `ak.act.discard` | Label | Discard | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 242 | `ak.act.archive` | Label | Archive | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 243 | `ak.act.newVersion` | Label | Start a new version | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 244 | `ak.act.restore` | Label | Restore as a new draft | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 245 | `ak.act.approveEnglish` | Label | Approve the English text | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 246 | `ak.act.reason` | Label | Reason | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 247 | `ak.act.reason.hint` | Confirmation dialog | Kept in the article history. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 248 | `ak.act.reason.required` | Confirmation dialog | Give a reason. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 249 | `ak.confirm.submit` | Confirmation dialog | Send this version for review? You cannot edit it while it is being reviewed. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 250 | `ak.confirm.approve` | Confirmation dialog | Approve this version? It can then be published by someone with the publish permission. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 251 | `ak.confirm.publish` | Confirmation dialog | Publish this version? In this environment it becomes the answer used by the knowledge simulation. It does not switch on the customer assistant. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 252 | `ak.confirm.schedule` | Confirmation dialog | Schedule this version to start on the date that was reviewed? The version answering now stays until then. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 253 | `ak.confirm.resume` | Confirmation dialog | Resume this version? It answers again at once. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 254 | `ak.confirm.archive` | Confirmation dialog | Archive this withdrawn version? | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 255 | `ak.confirm.newVersion` | Confirmation dialog | Start a new draft version from this one? The version answering now stays until the new one is reviewed and published. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 256 | `ak.confirm.restore` | Confirmation dialog | Restore this content as a new draft? It is reviewed again before it can be published. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 257 | `ak.confirm.approveEnglish` | Confirmation dialog | Approve the English text of this version? It cannot be your own text. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 258 | `ak.reason.request-changes` | Confirmation dialog | Say what must change. The author sees this. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 259 | `ak.reason.reopen` | Confirmation dialog | Say why it goes back to draft. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 260 | `ak.reason.unschedule` | Confirmation dialog | Say why the scheduling is cancelled. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 261 | `ak.reason.suspend` | Confirmation dialog | Say why it is suspended. It stops answering at once. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 262 | `ak.reason.withdraw` | Confirmation dialog | Say why it is withdrawn. It stops answering and cannot be resumed. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 263 | `ak.reason.discard` | Confirmation dialog | Say why this version is discarded. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 264 | `ak.done` | Label | Done. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 265 | `ak.why.status` | Help or explanation | Not possible in this status. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 266 | `ak.why.future` | Help or explanation | Its start date is in the future: use Schedule publication. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 267 | `ak.why.noFuture` | Help or explanation | It has no start date in the future. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 268 | `ak.why.openVersion` | Help or explanation | There is already an open version. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 269 | `ak.why.unsaved` | Help or explanation | Save your changes first. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 270 | `ak.err.generic` | Error or refusal message | That did not work. Nothing was changed. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 271 | `ak.err.network` | Error or refusal message | The server could not be reached. Nothing was changed. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 272 | `ak.err.knowledge_permission_required` | Error or refusal message | You do not have the permission for this. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 273 | `ak.err.acl_forbidden` | Error or refusal message | You do not have the permission for this. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 274 | `ak.err.forbidden` | Error or refusal message | You do not have the permission for this. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 275 | `ak.err.feature_disabled` | Error or refusal message | AI Assistant Management is switched off on the server. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 276 | `ak.err.knowledge_unavailable` | Error or refusal message | The knowledge service is not available right now. Nothing was changed. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 277 | `ak.err.stale_revision` | Error or refusal message | Someone else changed this version first. Load the latest and try again. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 278 | `ak.err.author_cannot_review_own_article` | Error or refusal message | You wrote this version, so you cannot review it. Another reviewer must. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 279 | `ak.err.translator_cannot_approve_own_text` | Error or refusal message | You wrote this text, so you cannot approve it. Another reviewer must. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 280 | `ak.err.independent_publisher_required` | Error or refusal message | Sensitive content must be published by someone who neither wrote nor reviewed it. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 281 | `ak.err.source_verification_required` | Error or refusal message | Sensitive content needs a verified source before it can be approved. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 282 | `ak.err.no_approved_language` | Error or refusal message | No language version is approved yet. Approve the English text first. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 283 | `ak.err.reason_required` | Error or refusal message | Give a reason. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 284 | `ak.err.invalid_article` | Error or refusal message | Some details are not valid: | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 285 | `ak.err.invalid_translation` | Error or refusal message | Some of the text is not valid: | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 286 | `ak.err.invalid_transition` | Error or refusal message | That step is not possible in the current status. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 287 | `ak.err.open_version_exists` | Error or refusal message | There is already an open version of this article. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 288 | `ak.err.article_key_taken` | Error or refusal message | That key is already used by another article. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 289 | `ak.err.article_not_found` | Error or refusal message | The article was not found. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 290 | `ak.err.version_not_found` | Error or refusal message | The version was not found. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 291 | `ak.err.effectiveAt_must_be_in_the_future` | Error or refusal message | The start date must be in the future. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 292 | `ak.err.effectiveAt_differs_from_reviewed_version` | Error or refusal message | The start date is not the one that was reviewed. Change it in a draft and review it again. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 293 | `ak.err.translation_out_of_date` | Error or refusal message | The English changed after this translation was written. Update the translation first. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 294 | `ak.err.english_not_approved` | Error or refusal message | Approve the English text first. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 295 | `ak.err.not_editable` | Error or refusal message | This version can no longer be edited. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 296 | `ak.rev.queues` | Label | Queues | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 297 | `ak.rev.q.pending` | Label | Pending review | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 298 | `ak.rev.q.changes` | Label | Changes requested | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 299 | `ak.rev.q.translation` | Label | Translation review | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 300 | `ak.rev.q.approved` | Label | Approved, awaiting publication | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 301 | `ak.rev.q.scheduled` | Label | Scheduled | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 302 | `ak.rev.q.sensitive` | Label | Sensitive, needs an independent publisher | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 303 | `ak.rev.empty` | Empty state | Nothing is waiting in this queue. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 304 | `ak.rev.table` | Label | Articles in this queue | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 305 | `ak.rev.hint` | Help or explanation | Open an article to inspect it, compare versions and take the next step. The server refuses anyone approving their own work. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 306 | `ak.tr.status` | Label | Kiswahili status | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 307 | `ak.tr.empty` | Empty state | No article has this translation status. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 308 | `ak.tr.table` | Label | Articles by translation status | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 309 | `ak.tr.hint` | Help or explanation | Translations are written by a person and approved by a different person. Nothing is translated automatically. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 310 | `ak.tr.source` | Label | English (source) | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 311 | `ak.tr.target` | Label | Kiswahili | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 312 | `ak.tr.noEnglish` | Label | There is no English text yet. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 313 | `ak.tr.englishNotApproved` | Label | The English text is not approved yet. A translation can be written, but it cannot be approved before the English is. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 314 | `ak.tr.outdated` | Label | The English changed after this translation was written. It is not shown to anyone until it is updated and approved again. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 315 | `ak.tr.save` | Label | Save translation draft | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 316 | `ak.tr.send` | Label | Save and send for native review | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 317 | `ak.tr.approve` | Label | Approve Kiswahili | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 318 | `ak.tr.confirmApprove` | Label | Approve this Kiswahili text? It cannot be your own translation. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 319 | `ak.tr.readonly` | Help or explanation | Writing a translation needs the translation permission. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 320 | `ak.tr.locked` | Label | This version is no longer open for translation. Translate the newest version. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 321 | `ak.tr.ph.missing` | Label | Missing from the translation: | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 322 | `ak.tr.ph.extra` | Label | Not in the English: | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 323 | `ak.tr.ph.ok` | Label | Placeholders match the English. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 324 | `ak.tr.ph.none` | Empty state | The English has no placeholders. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 325 | `ak.tr.ph.title` | Label | Placeholders | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 326 | `ak.tr.plural` | Label | The English has a singular/plural form. Keep the same form in the translation and check each case reads correctly. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 327 | `ak.tr.pluralMissing` | Label | The translation has no singular/plural form but the English does. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 328 | `ak.tr.previous` | Label | English of the previous version | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 329 | `ak.tr.previous.none` | Empty state | There is no earlier version. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 330 | `ak.tr.previous.same` | Label | The English is the same as in the previous version. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 331 | `ak.tr.history` | Label | Translation history | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 332 | `ak.tr.history.empty` | Empty state | No translation step has been recorded. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 333 | `ak.tr.by` | Label | Written by | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 334 | `ak.tr.reviewedBy` | Label | Approved by | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 335 | `ak.cmp.left` | Label | Older | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 336 | `ak.cmp.right` | Label | Newer | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 337 | `ak.cmp.field` | Label | Field | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 338 | `ak.cmp.one` | Label | There is only one version. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 339 | `ak.cmp.same` | Label | Same | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 340 | `ak.cmp.changed` | Label | Changed | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 341 | `ak.cmp.table` | Label | Version comparison | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 342 | `ak.hist.table` | Label | Article history | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 343 | `ak.hist.when` | Label | When | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 344 | `ak.hist.who` | Label | Who | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 345 | `ak.hist.what` | Label | Action | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 346 | `ak.hist.version` | Label | Version | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 347 | `ak.hist.reason` | Label | Reason | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 348 | `ak.hist.change` | Label | Status change | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 349 | `ak.hist.empty` | Empty state | Nothing has been recorded. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 350 | `ak.hist.system` | Label | System | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 351 | `ak.hist.unknown` | Label | Staff member | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 352 | `ak.ev.created` | Label | Created | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 353 | `ak.ev.version_created` | Label | New version started | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 354 | `ak.ev.controls_updated` | Label | Details edited | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 355 | `ak.ev.translation_saved` | Label | Text saved | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 356 | `ak.ev.translation_approved` | Label | Language version approved | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 357 | `ak.ev.translation_invalidated` | Label | Translation made out of date | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 358 | `ak.ev.submit` | Label | Sent for review | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 359 | `ak.ev.request_changes` | Label | Changes requested | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 360 | `ak.ev.approve` | Label | Approved | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 361 | `ak.ev.reopen` | Label | Taken back to draft | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 362 | `ak.ev.publish` | Label | Published | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 363 | `ak.ev.unschedule` | Label | Scheduling cancelled | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 364 | `ak.ev.suspend` | Label | Suspended | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 365 | `ak.ev.resume` | Label | Resumed | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 366 | `ak.ev.withdraw` | Label | Withdrawn | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 367 | `ak.ev.discard` | Label | Discarded | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 368 | `ak.ev.archive` | Label | Archived | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 369 | `ak.ev.activate` | Label | Started on schedule | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 370 | `ak.ev.supersede` | Label | Replaced by a newer version | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 371 | `ak.ev.restored` | Label | Restored as a new draft | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 372 | `ak.pr.readonly` | Help or explanation | Read-only. Nothing on this page switches a feature on, confirms a product or changes a commercial setting. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 373 | `ak.pr.env` | Label | Environment | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 374 | `ak.pr.table` | Label | Product availability register | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 375 | `ak.pr.col.product` | Label | Product area | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 376 | `ak.pr.col.code` | Label | Implemented in code | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 377 | `ak.pr.col.enabled` | Label | Technically enabled | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 378 | `ak.pr.col.approved` | Label | Commercially approved | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 379 | `ak.pr.col.eligible` | Label | Eligible for the person | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 380 | `ak.pr.col.flexi` | Label | Available to Flexi | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 381 | `ak.pr.col.owner` | Label | Proposed owner | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 382 | `ak.pr.eligible.perPerson` | Label | Asked of the service per person | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 383 | `ak.pr.eligible.na` | Label | No per-person check | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 384 | `ak.pr.flexi.general` | Label | General explanation only | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 385 | `ak.pr.flexi.none` | Empty state | Nothing | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 386 | `ak.pr.flexi.full` | Label | Explanation and offers | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 387 | `ak.pr.enabled.noSwitch` | Label | No switch | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 388 | `ak.pr.enabled.on` | Label | On | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 389 | `ak.pr.enabled.off` | Label | Off | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 390 | `ak.pr.detail` | Label | Details | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 391 | `ak.pr.identifier` | Label | Identifier | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 392 | `ak.pr.classification` | Label | Engineering classification | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 393 | `ak.pr.confirmation` | Label | Commercial confirmation | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 394 | `ak.pr.level` | Label | Confirmation level | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 395 | `ak.pr.level.recorded` | Label | recorded | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 396 | `ak.pr.level.derived` | Label | as it stands | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 397 | `ak.pr.switches` | Label | Feature switches | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 398 | `ak.pr.audience` | Label | Audience | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 399 | `ak.pr.restrictions` | Label | Restrictions | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 400 | `ak.pr.capabilities` | Label | What Flexi may do for a guest now | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 401 | `ak.pr.offered` | Label | Capabilities the product offers | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 402 | `ak.pr.service` | Label | Authoritative service | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 403 | `ak.pr.decision` | Label | Outstanding decision | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 404 | `ak.pr.evidence` | Label | Confirmation evidence | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 405 | `ak.pr.conf.unconfirmed` | Label | Awaiting confirmation | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 406 | `ak.pr.conf.confirmed` | Label | Confirmed | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 407 | `ak.pr.conf.declined` | Label | Declined | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 408 | `ak.pr.lvl.restricted` | Label | Restricted | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 409 | `ak.pr.lvl.educational` | Label | Educational | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 410 | `ak.pr.lvl.discovery` | Label | Discovery | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 411 | `ak.pr.lvl.personalised` | Label | Personalised | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 412 | `ak.pr.lvl.transactional` | Label | Transactional | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 413 | `ak.pr.cannot` | Label | Products cannot be activated from this screen. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 414 | `ak.pr.allowed` | Label | Allowed | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 415 | `ak.pr.refused` | Label | Refused | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 416 | `ak.pr.summary.total` | Label | Product areas | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 417 | `ak.pr.summary.confirmed` | Label | Commercially confirmed | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 418 | `ak.pr.summary.awaiting` | Label | Awaiting confirmation | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 419 | `ak.pg.label` | Label | Knowledge simulation — no live AI model connected. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 420 | `ak.pg.intro` | Help or explanation | Answers come from approved articles by fixed matching rules. The caller is made up: no member record is read, and nothing here changes a switch, a product, a permission or an article. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 421 | `ak.pg.enquiry` | Label | Enquiry | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 422 | `ak.pg.enquiry.hint` | Help or explanation | Up to 1,000 characters. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 423 | `ak.pg.language` | Label | Language | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 424 | `ak.pg.role` | Label | Synthetic role | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 425 | `ak.pg.auth` | Label | Authentication state | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 426 | `ak.pg.auth.in` | Label | Signed in (synthetic) | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 427 | `ak.pg.auth.out` | Label | Not signed in | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 428 | `ak.pg.role.guest` | Label | Guest | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 429 | `ak.pg.role.member` | Label | Member | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 430 | `ak.pg.role.gym_owner` | Label | Gym owner | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 431 | `ak.pg.role.trainer` | Label | Trainer | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 432 | `ak.pg.role.vendor` | Label | Vendor | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 433 | `ak.pg.product` | Label | Limit to a product | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 434 | `ak.pg.assume` | Label | Assumptions for this request only | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 435 | `ak.pg.asReal` | Label | As it really is | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 436 | `ak.pg.pilot` | Label | Pilot eligibility | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 437 | `ak.pg.eligible` | Label | Membership entitles the person | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 438 | `ak.pg.commercial` | Label | Commercially available at the gym | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 439 | `ak.pg.env` | Label | Environment | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 440 | `ak.pg.switches` | Label | Simulated feature availability | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 441 | `ak.pg.switch.on` | Label | Assume on | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 442 | `ak.pg.switch.off` | Label | Assume off | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 443 | `ak.pg.simProduct` | Label | Product to re-classify | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 444 | `ak.pg.simClass` | Label | Assumed classification | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 445 | `ak.pg.simLevel` | Label | Assumed confirmation level | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 446 | `ak.pg.expected` | Label | Expected outcome (optional) | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 447 | `ak.pg.expectedKind` | Label | Expected response | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 448 | `ak.pg.expectedKey` | Label | Expected article key | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 449 | `ak.pg.run` | Label | Run simulation | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 450 | `ak.pg.need` | Label | Write an enquiry first. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 451 | `ak.pg.empty` | Empty state | Run a simulation to see what Flexi would say. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 452 | `ak.pg.a` | Label | Customer response preview | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 453 | `ak.pg.b` | Label | Retrieval diagnostics | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 454 | `ak.pg.c` | Label | Product and permission diagnostics | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 455 | `ak.pg.d` | Help or explanation | Expected and actual | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 456 | `ak.pg.answer` | Label | Answer | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 457 | `ak.pg.clarify` | Label | Clarification options | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 458 | `ak.pg.actions` | Label | Quick actions | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 459 | `ak.pg.replyLanguage` | Label | Response language | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 460 | `ak.pg.notice` | Label | Language notice | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 461 | `ak.pg.fallback` | Label | Support fallback | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 462 | `ak.pg.display` | Label | Would be shown as an answer | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 463 | `ak.pg.kind` | Label | Response type | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 464 | `ak.pg.matched` | Label | Matched article | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 465 | `ak.pg.noMatch` | Empty state | No article was matched. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 466 | `ak.pg.source` | Label | Source reference | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 467 | `ak.pg.method` | Label | Match method | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 468 | `ak.pg.points` | Label | Match points | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 469 | `ak.pg.points.hint` | Help or explanation | Points from the keyword rules, 0 to 100. They are not a probability and not an AI confidence. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 470 | `ak.pg.alternatives` | Label | Other eligible matches | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 471 | `ak.pg.alternatives.none` | Empty state | No other eligible article matched. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 472 | `ak.pg.reason` | Label | Reason | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 473 | `ak.pg.outcome` | Label | Retrieval outcome | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 474 | `ak.pg.considered` | Label | Articles considered | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 475 | `ak.pg.showable` | Label | Could be shown to this caller | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 476 | `ak.pg.blocked` | Label | Matched but not shown | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 477 | `ak.pg.classification` | Label | Product classification | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 478 | `ak.pg.confirmation` | Label | Business confirmation | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 479 | `ak.pg.permission` | Label | Capability asked for | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 480 | `ak.pg.runtime` | Label | Runtime availability | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 481 | `ak.pg.eligibility` | Label | Eligibility outcome | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 482 | `ak.pg.restriction` | Label | Restriction reason | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 483 | `ak.pg.translation` | Label | Translation status | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 484 | `ak.pg.noProduct` | Label | No product was involved. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 485 | `ak.pg.perms` | Label | What Flexi may do about this product for this caller | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 486 | `ak.pg.cmp.kind` | Label | Response | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 487 | `ak.pg.cmp.article` | Label | Article | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 488 | `ak.pg.cmp.expected` | Label | Expected | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 489 | `ak.pg.cmp.actual` | Label | Actual | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 490 | `ak.pg.cmp.pass` | Label | As expected | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 491 | `ak.pg.cmp.fail` | Label | Different from expected | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 492 | `ak.pg.cmp.none` | Empty state | Choose an expected outcome to compare. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 493 | `ak.pg.cmp.table` | Label | Expected and actual outcome | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 494 | `ak.kind.answer` | Label | Answer | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 495 | `ak.kind.clarify` | Label | Asks which article is meant | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 496 | `ak.kind.say_more` | Label | Asks for more detail | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 497 | `ak.kind.no_answer` | Label | No information | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 498 | `ak.kind.sign_in_required` | Label | Sign-in needed | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 499 | `ak.kind.not_for_role` | Label | Not for this kind of account | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 500 | `ak.kind.not_available` | Label | Not available | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 501 | `ak.kind.unavailable_now` | Error or refusal message | Temporarily unavailable | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 502 | `ak.kind.unsupported` | Label | Not supported | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 503 | `ak.kind.handoff` | Label | Support hand-off | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 504 | `ak.action.support` | Label | Contact support | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 505 | `ak.action.sign_in` | Label | Sign in | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 506 | `ak.rd.planning` | Help or explanation | Planning data from the approved FAQ inventory. These are planned questions, not articles, and none has an answer here. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 507 | `ak.rd.planned` | Label | Planned questions | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 508 | `ak.rd.ready` | Label | Ready for drafting | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 509 | `ak.rd.blocked` | Label | Awaiting decisions or source material | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 510 | `ak.rd.missingDecision` | Label | Missing a decision | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 511 | `ak.rd.missingSource` | Label | Missing a source | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 512 | `ak.rd.written` | Label | Written as articles | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 513 | `ak.rd.inForce` | Label | Published | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 514 | `ak.rd.needsSw` | Help or explanation | Still need approved Kiswahili | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 515 | `ak.rd.byOwner` | Label | By business owner | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 516 | `ak.rd.bySensitivity` | Label | By sensitivity | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 517 | `ak.rd.byCategory` | Label | By category | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 518 | `ak.rd.owner.hint` | Help or explanation | Proposed functional owners. No person is assigned and nobody has been notified. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 519 | `ak.rd.f.readiness` | Label | Readiness | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 520 | `ak.rd.f.owner` | Label | Owner | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 521 | `ak.rd.f.category` | Label | Category | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 522 | `ak.rd.s.ready_to_draft` | Label | Ready to draft | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 523 | `ak.rd.s.blocked` | Label | Blocked | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 524 | `ak.rd.col.question` | Label | Planned question | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 525 | `ak.rd.col.readiness` | Label | Readiness | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 526 | `ak.rd.col.missing` | Label | Missing decision | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 527 | `ak.rd.col.source` | Label | Source | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 528 | `ak.rd.col.owner` | Label | Owner | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 529 | `ak.rd.col.sensitivity` | Label | Sensitivity | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 530 | `ak.rd.col.article` | Label | Article | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 531 | `ak.rd.notWritten` | Empty state | Not written | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 532 | `ak.rd.table` | Label | Planned FAQ inventory | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 533 | `ak.rd.none` | Empty state | No planned question matches. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 534 | `ak.rd.count` | Label | planned questions | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 535 | `ak.col.count` | Label | Count | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 536 | `ak.err.schedule_leaves_gap` | Error or refusal message | The version in force expires before this one would start, which would leave customers without an answer. Change the dates first. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 537 | `ak.err.approved_text_is_locked` | Error or refusal message | Approved text cannot be changed. Create a new version instead. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 538 | `ak.err.already_approved` | Error or refusal message | This text is already approved. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 539 | `ak.err.already_expired` | Error or refusal message | This version has already expired. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 540 | `ak.err.permission_denied` | Error or refusal message | Your permissions do not allow this step. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 541 | `ak.err.translation_missing` | Error or refusal message | There is no text in this language yet. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 542 | `ak.err.duplicate_article_key` | Error or refusal message | An article with this key already exists. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |
| 543 | `ak.err.rejected_by_database_rule` | Error or refusal message | The server refused this change to protect the approval rules. | (none: marked placeholder) | No Kiswahili written; shown to staff as "[SW pending review] " + English | | |

## Knowledge articles

Article text is not in this list: each article's Kiswahili is written by a person with `knowledge_translate` and approved by a different person with `knowledge_translation_review` in the portal's Translation centre, and its status (`missing`, `draft`, `pending_native_review`, `approved`, `outdated`) is shown there per version. No article exists yet outside synthetic test records.
