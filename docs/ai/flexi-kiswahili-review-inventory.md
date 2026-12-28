# Flexi · Kiswahili review inventory

Generated from `src/assistant/copy.mjs` and `src/assistant/fixtures.mjs` on 24 December 2026. 56 strings.

Status of every string below is **not approved for customers**. One string is reused unchanged from existing backend copy; the rest were drafted for the AI-1 mock and are waiting for a native reviewer. Placeholders in braces are filled at run time. Known weakness: counts do not change the noun class agreement ("gym 1 zilizoorodheshwa").

The reviewer fills the last two columns. Nothing here is shown to a customer while the switches are off, and it must not be before this table is signed off.

| # | Key | English | Kiswahili (current) | Source and status | Reviewer decision | Corrected text |
|---:|---|---|---|---|---|---|
| 1 | `NOTICES.automated` | I'm {value}, FitFlex's automated assistant. I can be wrong; for anything important, check the app or ask our team. | Mimi ni {value}, msaidizi wa kiotomatiki wa FitFlex. Ninaweza kukosea; kwa jambo muhimu, hakiki kwenye app au wasiliana na timu yetu. | Draft, pending native review | | |
| 2 | `NOTICES.neverShareSecret` | Please don't share your PIN, password or OTP here. FitFlex will never ask for them in a chat. | Tafadhali usiandike PIN, nenosiri wala OTP yako hapa. FitFlex haitakuomba kamwe kwenye chat. | Draft, pending native review | | |
| 3 | `LABELS.signIn` | Sign in | Ingia | Draft, pending native review | | |
| 4 | `LABELS.support` | Contact support | Wasiliana na msaada | Draft, pending native review | | |
| 5 | `LABELS.gyms` | Browse gyms | Angalia gym | Draft, pending native review | | |
| 6 | `LABELS.gym` | View gym | Angalia gym hii | Draft, pending native review | | |
| 7 | `LABELS.passes` | See passes | Angalia pasi | Draft, pending native review | | |
| 8 | `LABELS.myPlan` | My plan | Mpango wangu | Draft, pending native review | | |
| 9 | `LABELS.myPayments` | My payments | Malipo yangu | Draft, pending native review | | |
| 10 | `LABELS.myOrders` | My orders | Oda zangu | Draft, pending native review | | |
| 11 | `LABELS.shop` | Open the shop | Fungua duka | Draft, pending native review | | |
| 12 | `COPY.gymsAskArea` | Which area are you looking in? For example Mikocheni or Masaki. | Unatafuta eneo gani? Kwa mfano Mikocheni au Masaki. | Draft, pending native review | | |
| 13 | `COPY.gymsNone` | I don't have a gym listed in {value} yet. | Bado sina gym iliyoorodheshwa {value}. | Draft, pending native review | | |
| 14 | `COPY.gymsFound` | I found 2 gyms listed in {area}. Each card says whether it is a FitFlex partner gym or listed for discovery only. | Nimepata gym 2 zilizoorodheshwa {area}. Kila kadi inaonyesha kama ni gym mshirika wa FitFlex au imeorodheshwa kwa taarifa pekee. | Draft, pending native review | | |
| 15 | `COPY.gymWhich` | Which gym do you mean? Tell me its name and I'll check. | Unamaanisha gym gani? Niambie jina lake nikuangalizie. | Draft, pending native review | | |
| 16 | `COPY.gymDirectoryOnly` | This gym is listed for discovery only. FitFlex memberships and check-ins are not yet available. | Gym hii imeorodheshwa kwa ajili ya upatikanaji wa taarifa pekee. Huduma za kujiunga na kuhakiki mahudhurio kupitia FitFlex bado hazijaanza. | Reused from `GYM_REFUSAL_COPY.directory_only` (supplied with the gym directory authorisation) | | |
| 17 | `COPY.gymEligible` | Yes. Your current plan covers {value}. | Ndiyo. Mpango wako wa sasa unakuruhusu kutumia {value}. | Draft, pending native review | | |
| 18 | `COPY.gymNotCovered` | Your current plan does not cover {value}. | Mpango wako wa sasa haujumuishi {value}. | Draft, pending native review | | |
| 19 | `COPY.gymPartnerSignIn` | {value} is a FitFlex partner gym. Whether you can use it depends on your plan; sign in and I can check your own plan. | {value} ni gym mshirika wa FitFlex. Kuitumia kunategemea mpango wako; ingia kwenye akaunti yako nikuangalizie. | Draft, pending native review | | |
| 20 | `COPY.gymPartnerUnconfirmed` | {value} is a FitFlex partner gym, but I can't confirm right now whether your plan covers it. Please check the app or ask our team. | {value} ni gym mshirika wa FitFlex, lakini kwa sasa siwezi kuthibitisha kama mpango wako unaijumuisha. Tafadhali angalia kwenye app au wasiliana na timu yetu. | Draft, pending native review | | |
| 21 | `COPY.gymUnconfirmed` | I can't confirm whether {value} can be used with FitFlex. | Siwezi kuthibitisha kama {value} inaweza kutumika kupitia FitFlex. | Draft, pending native review | | |
| 22 | `COPY.gymSeveral` | I found more than one gym with that name. Each card shows what I can confirm. | Nimepata gym zaidi ya moja zenye jina hilo. Kila kadi inaonyesha ninachoweza kuthibitisha. | Draft, pending native review | | |
| 23 | `COPY.passes` | These are the passes in the current catalogue. Prices are in Tanzanian shillings (TZS). | Hizi ndizo pasi zilizopo kwa sasa. Bei ni kwa shilingi za Tanzania (TZS). | Draft, pending native review | | |
| 24 | `COPY.passesNone` | I can't load the pass catalogue right now. | Siwezi kupata orodha ya pasi kwa sasa. | Draft, pending native review | | |
| 25 | `COPY.signIn` | Please sign in so I can show your own information. | Tafadhali ingia kwenye akaunti yako ili nikuonyeshe taarifa zako. | Draft, pending native review | | |
| 26 | `COPY.signInShop` | The FitFlex shop is for signed-in users. Please sign in to browse it. | Duka la FitFlex ni kwa watumiaji walioingia kwenye akaunti. Tafadhali ingia ili uone bidhaa. | Draft, pending native review | | |
| 27 | `COPY.sessionEnded` | Your session has ended. Please sign in again. | Kipindi chako kimeisha. Tafadhali ingia tena. | Draft, pending native review | | |
| 28 | `COPY.shopOpen` | You can browse the shop in the app. | Unaweza kuangalia bidhaa kwenye duka ndani ya app. | Draft, pending native review | | |
| 29 | `COPY.planNone` | I can't find an active plan on your account. | Sioni mpango ulio hai kwenye akaunti yako. | Draft, pending native review | | |
| 30 | `COPY.planExpired` | Your plan {value} has ended. | Mpango wako {value} umeisha muda. | Draft, pending native review | | |
| 31 | `COPY.planActive` | Your plan {plan} is active until {date}. | Mpango wako {plan} uko hai hadi {date}. | Draft, pending native review | | |
| 32 | `COPY.visitsLeft` | You have 2 visits left. | Umebakiwa na ziara 2. | Draft, pending native review | | |
| 33 | `COPY.visitsUnknown` | I can't show a visit count for this plan here; please check the app. | Siwezi kuonyesha idadi ya ziara za mpango huu hapa; tafadhali angalia kwenye app. | Draft, pending native review | | |
| 34 | `COPY.paymentsNone` | I can't find a recent payment request on your account. If you paid, our team can check for you. | Sioni ombi la malipo la hivi karibuni kwenye akaunti yako. Kama umelipa, timu yetu inaweza kukuangalizia. | Draft, pending native review | | |
| 35 | `COPY.paymentsSeveral` | You have 2 recent payment requests. Each card shows its recorded status. | Una maombi 2 ya malipo ya hivi karibuni. Kila kadi inaonyesha hali iliyorekodiwa. | Draft, pending native review | | |
| 36 | `COPY.payment.pending` | Your payment request for {value} is still pending. It has not been confirmed yet, so your plan may not show. | Ombi lako la malipo ya {value} bado linasubiri. Halijathibitishwa bado, kwa hiyo mpango wako huenda usionekane. | Draft, pending native review | | |
| 37 | `COPY.payment.approved` | Your payment for {value} is recorded as approved. | Malipo yako ya {value} yamerekodiwa kuwa yameidhinishwa. | Draft, pending native review | | |
| 38 | `COPY.payment.rejected` | Your payment request for {value} was not approved. Our team can explain why. | Ombi lako la malipo ya {value} halikuidhinishwa. Timu yetu inaweza kukueleza sababu. | Draft, pending native review | | |
| 39 | `COPY.payment.expired` | Your payment request for {value} ran out of time before it was completed. | Ombi lako la malipo ya {value} liliisha muda kabla ya kukamilika. | Draft, pending native review | | |
| 40 | `COPY.payment.unknown` | I can see a payment request for {value}, but I can't tell its status right now. I won't guess; please ask our team to check. | Naona ombi la malipo ya {value}, lakini siwezi kujua hali yake kwa sasa. Sitabashiri; tafadhali omba timu yetu ikuangalizie. | Draft, pending native review | | |
| 41 | `COPY.ordersNone` | I can't find a shop order on your account. | Sioni oda yoyote ya dukani kwenye akaunti yako. | Draft, pending native review | | |
| 42 | `COPY.orders` | Here are your recent orders. Each card shows payment and delivery separately. | Hizi ni oda zako za hivi karibuni. Kila kadi inaonyesha malipo na delivery kila kimoja peke yake. | Draft, pending native review | | |
| 43 | `COPY.rewardsUnavailable` | Rewards are not available right now. | Huduma ya zawadi haipatikani kwa sasa. | Draft, pending native review | | |
| 44 | `COPY.rewardsNone` | You have no stamp card yet. | Bado huna kadi ya stempu. | Draft, pending native review | | |
| 45 | `COPY.unavailable` | That isn't available right now. | Huduma hiyo haipatikani kwa sasa. | Draft, pending native review | | |
| 46 | `COPY.notForRole` | That information isn't available for this type of account. | Taarifa hiyo haipatikani kwa aina hii ya akaunti. | Draft, pending native review | | |
| 47 | `COPY.support` | You can reach the FitFlex team through the support page. I have not opened a case for you; please contact them directly. | Unaweza kuwasiliana na timu ya FitFlex kupitia ukurasa wa msaada. Sijafungua ombi lolote kwa niaba yako; tafadhali wasiliana nao moja kwa moja. | Draft, pending native review | | |
| 48 | `COPY.unsupported` | I can't do that. I can only share information: I can't make payments, refunds, approvals or account changes, or give medical advice. Our team can help. | Siwezi kufanya hilo. Ninaweza kutoa taarifa tu: siwezi kufanya malipo wala marejesho, kuidhinisha, kubadilisha akaunti wala kutoa ushauri wa kitabibu. Timu yetu inaweza kukusaidia. | Draft, pending native review | | |
| 49 | `COPY.unknown` | I'm not sure about that, and I don't want to guess. You can ask about gyms, passes, your plan, payments or orders, or contact our team. | Sina uhakika na hilo, na sitaki kubashiri. Unaweza kuuliza kuhusu gym, pasi, mpango wako, malipo au oda, au uwasiliane na timu yetu. | Draft, pending native review | | |
| 50 | `COPY.noInformation` | I don't have that information. | Sina taarifa hiyo. | Draft, pending native review | | |
| 51 | `COPY.cannotAnswer` | I can't answer that right now. You can still reach our team through the support page. | Siwezi kujibu hilo kwa sasa. Bado unaweza kuwasiliana na timu yetu kupitia ukurasa wa msaada. | Draft, pending native review | | |
| 52 | `COPY.quota` | You've reached the limit for now. Please try again later, or contact our team. | Umefikia kikomo kwa sasa. Tafadhali jaribu tena baadaye, au wasiliana na timu yetu. | Draft, pending native review | | |
| 53 | `fixture syn_kb_about title` | What FitFlex is | FitFlex ni nini | Synthetic test article; draft | | |
| 54 | `fixture syn_kb_about body` | FitFlex Africa connects members with gyms, trainers and fitness shops in Tanzania through one app. | FitFlex Africa inawaunganisha wanachama na gym, ma-trainer na maduka ya fitness nchini Tanzania kupitia app moja. | Synthetic test article; draft | | |
| 55 | `fixture syn_kb_register title` | Creating an account | Kufungua akaunti | Synthetic test article; draft | | |
| 56 | `fixture syn_kb_register body` | Download the FitFlex app, choose "Create account" and follow the steps. FitFlex will never ask you for your PIN in a chat. | Pakua app ya FitFlex, chagua "Fungua akaunti" kisha fuata hatua. FitFlex haitakuomba PIN yako kwenye chat. | Synthetic test article; draft | | |

## Terms

Taken from the project glossary (`docs/localization/fitflex-terminology-glossary.md` in the parent repo): pass = pasi, plan = mpango, order = oda, visit (count) = ziara, reward = zawadi, refund = marejesho, pending = inasubiri, sign in = ingia, payment = malipo; `gym` and `delivery` stay English; trainer plural is "ma-trainer". The glossary marks most of these "Recommended", not "Decided", so they are still open to the reviewer.

Kept in English without a glossary entry (please confirm): `app`, `chat`, `PIN`, `OTP`, `stempu` for stamp is a draft.

## Not yet written

No Kiswahili exists for: trainer, event, activity, challenge, check-in history, booking, partner and admin answers (none are built), or for any real knowledge article (AI-2D).

## AI-2B additions (24 December 2026)

Automated tests check that these strings exist and are marked; that is not approval of their language quality. Only a native reviewer's decision in the table is.

### New customer sentences (`src/assistant/knowledge/knowledge-copy.mjs`)

Engineering did not write Kiswahili for these. Each Kiswahili value is the marker `[SW PENDING NATIVE REVIEW]` followed by the English, so it cannot be mistaken for a translation. The English is itself a draft for the owner to accept.

| # | Key | English (draft) | Kiswahili (current) | Status | Reviewer decision | Approved text |
|---:|---|---|---|---|---|---|
| 57 | `KNOWLEDGE_COPY.clarifyOne` | I found one article that may be what you mean. Is this it? | Placeholder | Not translated; pending native review | | |
| 58 | `KNOWLEDGE_COPY.clarifyMany` | I found more than one article that may help. Which of these do you mean? | Placeholder | Not translated; pending native review | | |
| 59 | `KNOWLEDGE_COPY.sayMore` | Could you tell me a little more about what you need help with? | Placeholder | Not translated; pending native review | | |
| 60 | `KNOWLEDGE_COPY.englishOnly` | This answer is available in English only for now. | Placeholder | Not translated; pending native review | | |

Points for the reviewer on 57 and 58: the sentence must work for one article and for several (singular and plural), and the count is not stated in the sentence, so no number agreement is needed.

### Glossary terms used to find articles (`GLOSSARY_EQUIVALENTS` in `retrieval-rules.mjs`)

These are not shown to customers. When a question contains the Kiswahili term, retrieval reads it as the English word so that a mixed-language question can find an English article. Each pair is taken from the terminology glossary; the reviewer should confirm the pairing is safe for search.

| Kiswahili | Read as | Kiswahili | Read as | Kiswahili | Read as |
|---|---|---|---|---|---|
| pasi | pass | uanachama | membership | mwanachama, wanachama | member |
| mpango, mipango | plan | ziara | visit | oda | order |
| malipo | payment | marejesho | refund | zawadi | reward |
| kipindi, vipindi | session | hatua | step | skani | scan |
| mazoezi | workout | zoezi | exercise | ankara | invoice |
| risiti | receipt | darasa, madarasa | class | lengo, malengo | goal |
| maendeleo | progress | kalori | calorie | vifaa | equipment |
| msimamo | leaderboard | | | | |

### Terminology that must stay distinct

| Concept | Approved project term | Must not be confused with |
|---|---|---|
| Membership (being a member) | uanachama | a pass or a plan |
| Subscription package bought from FitFlex | pasi (pass), with daraja for its tier | uanachama; mpango |
| Workout or training plan | mpango (wa mazoezi) | pasi |
| A visit to a gym | ziara; mahudhurio for attendance | kipindi (a session with a trainer) |

Open question for the reviewer: "mpango" is read as "plan" for search. If members also say "mpango" for a pass, searches for passes may surface training-plan articles as a choice. The reviewer should say whether to keep, remove or split this pairing.

### Counts and plurals

No AI-2B sentence contains a number. The AI-1 sentences that do (for example "I found 2 gyms") are items 14 onward above and still need a reviewed form for one, two and many.

### Synthetic test content

Benchmark articles carry Kiswahili fields that are the same marker plus English. They exist only in test runs on disposable databases and are not part of this inventory.
