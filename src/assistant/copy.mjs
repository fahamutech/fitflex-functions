// Flexi (AI-1) · every sentence the assistant can say. The backend writes the words; a model never does. English and
// Kiswahili side by side.
//
// Kiswahili here is a DRAFT pending native review (project rule 11), which is why every response carries
// `swReview: 'pending_native_review'`. Terms follow the project glossary where it decides one (pass = pasi,
// plan = mpango, order = oda, visit = ziara, refund = marejesho, delivery stays "delivery", gym stays "gym").
// Review sheet: docs/ai/flexi-kiswahili-review-inventory.md. The one exception is the directory-only wording, reused unchanged from
// src/shared/gym-eligibility.mjs (GYM_REFUSAL_COPY), where it was supplied with the gym directory authorisation.
import { GYM_REFUSAL_COPY } from '../shared/gym-eligibility.mjs';

const t = (en, sw) => Object.freeze({ en, sw });
const DAR = 'Africa/Dar_es_Salaam';

/** A date as people in Tanzania read it, in East Africa Time: "15 January 2027" / "15 Januari 2027". */
export function formatDate(iso, locale) {
  const date = new Date(iso);
  if (!iso || Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(locale === 'sw' ? 'sw-TZ' : 'en-GB', { timeZone: DAR, day: 'numeric', month: 'long', year: 'numeric' }).format(date);
}
// Money: cards carry whole shillings as numbers (priceTzs) and the client formats them. Any amount written into a
// sentence here must use formatTsh from src/shared/money-display.mjs ("TSh 1,234", owner decision D-8).

export const NOTICES = Object.freeze({
  // The assistant's name is configuration (createAssistantService `branding`), so a branded tenant can change it.
  automated: name => t(
    `I'm ${name}, FitFlex's automated assistant. I can be wrong; for anything important, check the app or ask our team.`,
    `Mimi ni ${name}, msaidizi wa kiotomatiki wa FitFlex. Ninaweza kukosea; kwa jambo muhimu, hakiki kwenye app au wasiliana na timu yetu.`,
  ),
  neverShareSecret: t(
    'Please don\'t share your PIN, password or OTP here. FitFlex will never ask for them in a chat.',
    'Tafadhali usiandike PIN, nenosiri wala OTP yako hapa. FitFlex haitakuomba kamwe kwenye chat.',
  ),
});

export const LABELS = Object.freeze({
  signIn: t('Sign in', 'Ingia'),
  support: t('Contact support', 'Wasiliana na msaada'),
  gyms: t('Browse gyms', 'Angalia gym'),
  gym: t('View gym', 'Angalia gym hii'),
  passes: t('See passes', 'Angalia pasi'),
  myPlan: t('My plan', 'Mpango wangu'),
  myPayments: t('My payments', 'Malipo yangu'),
  myOrders: t('My orders', 'Oda zangu'),
  shop: t('Open the shop', 'Fungua duka'),
});

export const COPY = Object.freeze({
  gymsAskArea: t('Which area are you looking in? For example Mikocheni or Masaki.', 'Unatafuta eneo gani? Kwa mfano Mikocheni au Masaki.'),
  gymsNone: area => t(`I don't have a gym listed in ${area} yet.`, `Bado sina gym iliyoorodheshwa ${area}.`),
  gymsFound: (n, area) => t(
    `I found ${n} ${n === 1 ? 'gym' : 'gyms'} listed in ${area}. Each card says whether it is a FitFlex partner gym or listed for discovery only.`,
    `Nimepata gym ${n} zilizoorodheshwa ${area}. Kila kadi inaonyesha kama ni gym mshirika wa FitFlex au imeorodheshwa kwa taarifa pekee.`,
  ),
  gymWhich: t('Which gym do you mean? Tell me its name and I\'ll check.', 'Unamaanisha gym gani? Niambie jina lake nikuangalizie.'),
  gymDirectoryOnly: t(GYM_REFUSAL_COPY.directory_only.en, GYM_REFUSAL_COPY.directory_only.sw),
  gymEligible: name => t(`Yes. Your current plan covers ${name}.`, `Ndiyo. Mpango wako wa sasa unakuruhusu kutumia ${name}.`),
  gymNotCovered: name => t(`Your current plan does not cover ${name}.`, `Mpango wako wa sasa haujumuishi ${name}.`),
  gymPartnerSignIn: name => t(
    `${name} is a FitFlex partner gym. Whether you can use it depends on your plan; sign in and I can check your own plan.`,
    `${name} ni gym mshirika wa FitFlex. Kuitumia kunategemea mpango wako; ingia kwenye akaunti yako nikuangalizie.`,
  ),
  gymPartnerUnconfirmed: name => t(
    `${name} is a FitFlex partner gym, but I can't confirm right now whether your plan covers it. Please check the app or ask our team.`,
    `${name} ni gym mshirika wa FitFlex, lakini kwa sasa siwezi kuthibitisha kama mpango wako unaijumuisha. Tafadhali angalia kwenye app au wasiliana na timu yetu.`,
  ),
  gymUnconfirmed: name => t(`I can't confirm whether ${name} can be used with FitFlex.`, `Siwezi kuthibitisha kama ${name} inaweza kutumika kupitia FitFlex.`),
  gymSeveral: t('I found more than one gym with that name. Each card shows what I can confirm.', 'Nimepata gym zaidi ya moja zenye jina hilo. Kila kadi inaonyesha ninachoweza kuthibitisha.'),

  passes: t('These are the passes in the current catalogue. Prices are in Tanzanian shillings (TSh).', 'Hizi ndizo pasi zilizopo kwa sasa. Bei ni kwa shilingi za Tanzania (TSh).'),
  passesNone: t('I can\'t load the pass catalogue right now.', 'Siwezi kupata orodha ya pasi kwa sasa.'),

  signIn: t('Please sign in so I can show your own information.', 'Tafadhali ingia kwenye akaunti yako ili nikuonyeshe taarifa zako.'),
  signInShop: t('The FitFlex shop is for signed-in users. Please sign in to browse it.', 'Duka la FitFlex ni kwa watumiaji walioingia kwenye akaunti. Tafadhali ingia ili uone bidhaa.'),
  sessionEnded: t('Your session has ended. Please sign in again.', 'Kipindi chako kimeisha. Tafadhali ingia tena.'),
  shopOpen: t('You can browse the shop in the app.', 'Unaweza kuangalia bidhaa kwenye duka ndani ya app.'),

  planNone: t('I can\'t find an active plan on your account.', 'Sioni mpango ulio hai kwenye akaunti yako.'),
  planExpired: plan => t(`Your plan ${plan} has ended.`, `Mpango wako ${plan} umeisha muda.`),
  planActive: (plan, date) => (date
    ? t(`Your plan ${plan} is active until ${date.en}.`, `Mpango wako ${plan} uko hai hadi ${date.sw}.`)
    : t(`Your plan ${plan} is active.`, `Mpango wako ${plan} uko hai.`)),
  visitsLeft: n => t(` You have ${n} ${n === 1 ? 'visit' : 'visits'} left.`, ` Umebakiwa na ziara ${n}.`),
  visitsUnknown: t(' I can\'t show a visit count for this plan here; please check the app.', ' Siwezi kuonyesha idadi ya ziara za mpango huu hapa; tafadhali angalia kwenye app.'),

  paymentsNone: t('I can\'t find a recent payment request on your account. If you paid, our team can check for you.', 'Sioni ombi la malipo la hivi karibuni kwenye akaunti yako. Kama umelipa, timu yetu inaweza kukuangalizia.'),
  paymentsSeveral: n => t(`You have ${n} recent payment requests. Each card shows its recorded status.`, `Una maombi ${n} ya malipo ya hivi karibuni. Kila kadi inaonyesha hali iliyorekodiwa.`),
  payment: {
    pending: product => t(
      `Your payment request for ${product} is still pending. It has not been confirmed yet, so your plan may not show.`,
      `Ombi lako la malipo ya ${product} bado linasubiri. Halijathibitishwa bado, kwa hiyo mpango wako huenda usionekane.`,
    ),
    approved: product => t(`Your payment for ${product} is recorded as approved.`, `Malipo yako ya ${product} yamerekodiwa kuwa yameidhinishwa.`),
    rejected: product => t(`Your payment request for ${product} was not approved. Our team can explain why.`, `Ombi lako la malipo ya ${product} halikuidhinishwa. Timu yetu inaweza kukueleza sababu.`),
    expired: product => t(`Your payment request for ${product} ran out of time before it was completed.`, `Ombi lako la malipo ya ${product} liliisha muda kabla ya kukamilika.`),
    unknown: product => t(
      `I can see a payment request for ${product}, but I can't tell its status right now. I won't guess; please ask our team to check.`,
      `Naona ombi la malipo ya ${product}, lakini siwezi kujua hali yake kwa sasa. Sitabashiri; tafadhali omba timu yetu ikuangalizie.`,
    ),
  },

  ordersNone: t('I can\'t find a shop order on your account.', 'Sioni oda yoyote ya dukani kwenye akaunti yako.'),
  orders: t('Here are your recent orders. Each card shows payment and delivery separately.', 'Hizi ni oda zako za hivi karibuni. Kila kadi inaonyesha malipo na delivery kila kimoja peke yake.'),

  rewardsUnavailable: t('Rewards are not available right now.', 'Huduma ya zawadi haipatikani kwa sasa.'),
  rewardsNone: t('You have no stamp card yet.', 'Bado huna kadi ya stempu.'),
  unavailable: t('That isn\'t available right now.', 'Huduma hiyo haipatikani kwa sasa.'),
  notForRole: t('That information isn\'t available for this type of account.', 'Taarifa hiyo haipatikani kwa aina hii ya akaunti.'),

  support: t(
    'You can reach the FitFlex team through the support page. I have not opened a case for you; please contact them directly.',
    'Unaweza kuwasiliana na timu ya FitFlex kupitia ukurasa wa msaada. Sijafungua ombi lolote kwa niaba yako; tafadhali wasiliana nao moja kwa moja.',
  ),
  unsupported: t(
    'I can\'t do that. I can only share information: I can\'t make payments, refunds, approvals or account changes, or give medical advice. Our team can help.',
    'Siwezi kufanya hilo. Ninaweza kutoa taarifa tu: siwezi kufanya malipo wala marejesho, kuidhinisha, kubadilisha akaunti wala kutoa ushauri wa kitabibu. Timu yetu inaweza kukusaidia.',
  ),
  unknown: t(
    'I\'m not sure about that, and I don\'t want to guess. You can ask about gyms, passes, your plan, payments or orders, or contact our team.',
    'Sina uhakika na hilo, na sitaki kubashiri. Unaweza kuuliza kuhusu gym, pasi, mpango wako, malipo au oda, au uwasiliane na timu yetu.',
  ),
  noInformation: t('I don\'t have that information.', 'Sina taarifa hiyo.'),
  cannotAnswer: t('I can\'t answer that right now. You can still reach our team through the support page.', 'Siwezi kujibu hilo kwa sasa. Bado unaweza kuwasiliana na timu yetu kupitia ukurasa wa msaada.'),
  quota: t('You\'ve reached the limit for now. Please try again later, or contact our team.', 'Umefikia kikomo kwa sasa. Tafadhali jaribu tena baadaye, au wasiliana na timu yetu.'),
});
