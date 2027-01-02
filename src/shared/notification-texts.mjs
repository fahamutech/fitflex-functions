// Texts of the notifications the server builds itself (inbox + push), in
// English and Tanzanian Swahili.
//
// Each entry has an `en` and an `sw` builder taking the same named
// parameters and returning { title, body }. A caller describes what happened
// with `notificationText(key, params)`; the notification service renders it
// in the recipient's language (their stored `locale`, English when unknown).
//
// What people typed themselves — names, an admin's note, a message preview,
// a challenge or goal title — is passed through as it is, in both languages.
// Fallback words ("your trainer", "A member"…) live here so they follow the
// language too: pass null and the builder picks the word.
//
// Swahili follows docs/localization/fitflex-terminology-glossary.md: gym,
// trainer (ma-trainer), challenge and benefits stay English; session is
// kipindi, time slot muda, pass pasi, renew "lipia tena", approval idhini,
// verification uthibitisho, refund marejesho, reward zawadi.
//
// Dates and times inside bodies are numeric (2026-10-05, 09:00) in both
// languages, so no English month or weekday name reaches a Swahili reader.
import { LOCALES } from './communications.mjs';

export const DEFAULT_LOCALE = 'en';

/** 'sw' stays 'sw'; anything else (null, unknown) is English. */
export const notificationLocale = locale => (LOCALES.includes(locale) ? locale : DEFAULT_LOCALE);

const cap = s => (s ? `${s[0].toUpperCase()}${s.slice(1)}` : s);

/** Booked slots, e.g. "2026-10-05 09:00, 2026-10-06 09:00". Numeric in both languages. */
export const formatSlots = (bookings = []) => bookings.map(b => `${b.date} ${b.slot}`).join(', ');

// Words used when a name is missing.
const WORDS = {
  en: {
    aMember: 'A member', someone: 'Someone', yourTrainer: 'your trainer', YourTrainer: 'Your trainer',
    TheTrainer: 'The trainer', aGym: 'A gym', aShop: 'A shop', yourChallenge: 'your challenge',
  },
  sw: {
    aMember: 'Mwanachama', someone: 'Mtu', yourTrainer: 'trainer wako', YourTrainer: 'Trainer wako',
    TheTrainer: 'Trainer huyu', aGym: 'Gym', aShop: 'Duka', yourChallenge: 'challenge yako',
  },
};

/** The "a member" word for a missing name, in the reader's language (the existing WORDS table; no new wording). */
export const aMemberWord = locale => (locale === 'sw' ? WORDS.sw : WORDS.en).aMember;

// Trainer pass periods.
const PERIOD_EN = { daily: 'daily', weekly: 'weekly', monthly: 'monthly' };
const PERIOD_SW = { daily: 'siku', weekly: 'wiki', monthly: 'mwezi' };

// Partner verification documents, as named in an expiry reminder.
const DOCUMENT_EN = {
  owner_id: 'ID', trainer_id: 'ID', representative_id: 'representative ID',
  business_registration: 'business registration certificate', tin_certificate: 'TIN certificate',
  business_licence: 'business licence', certification: 'certification', liability_insurance: 'liability cover',
  representative_authority: 'proof of authority',
  vat_certificate: 'VAT certificate', // vendor tools · S5
  event_permit: 'event permit', // events · S2
};
const DOCUMENT_SW = {
  owner_id: 'kitambulisho', trainer_id: 'kitambulisho', representative_id: 'kitambulisho cha mwakilishi',
  business_registration: 'cheti cha usajili wa biashara', tin_certificate: 'cheti cha TIN',
  business_licence: 'leseni ya biashara', certification: 'cheti cha taaluma', liability_insurance: 'bima ya dhima',
  representative_authority: 'uthibitisho wa mamlaka ya mwakilishi',
  // SW: needs native review (the two below were added on release-candidate)
  vat_certificate: 'cheti cha VAT',
  event_permit: 'kibali cha tukio',
};
/** English name of a verification document (also used in the case history). */
export const documentName = key => DOCUMENT_EN[key] || 'document';

const en = WORDS.en;
const sw = WORDS.sw;
// Swahili counts sessions after the noun and agrees with one or many.
const vipindi = n => (Number(n) === 1 ? 'kipindi 1' : `vipindi ${n}`);
const Vipindi = n => cap(vipindi(n));
const one = n => Number(n) === 1;

export const NOTIFICATION_TEXTS = Object.freeze({
  // ── Trainer bookings ─────────────────────────────────────────────────────
  trainer_booking_requested: {
    en: ({ memberName, count, slots }) => ({
      title: 'New booking request',
      body: `${memberName || en.aMember} booked ${count} session(s): ${slots}. Awaiting payment confirmation.`,
    }),
    sw: ({ memberName, count, slots }) => ({
      title: 'Ombi jipya la kipindi',
      body: `${memberName || sw.aMember} ameweka ${vipindi(count)}: ${slots}. ${one(count) ? 'Kinasubiri' : 'Vinasubiri'} uthibitisho wa malipo.`,
    }),
  },
  trainer_booking_confirmed_trainer: {
    en: ({ memberName, count, slots }) => ({
      title: 'Booking paid and confirmed',
      body: `${memberName || en.aMember}'s ${count} session(s) are confirmed: ${slots}.`,
    }),
    sw: ({ memberName, count, slots }) => ({
      title: 'Kipindi kimelipiwa na kuthibitishwa',
      body: `${Vipindi(count)} ${one(count) ? 'cha' : 'vya'} ${memberName || sw.aMember} ${one(count) ? 'kimethibitishwa' : 'vimethibitishwa'}: ${slots}.`,
    }),
  },
  trainer_booking_confirmed_member: {
    en: ({ trainerName, count, slots }) => ({
      title: 'Trainer session confirmed',
      body: `Your ${count} session(s) with ${trainerName || en.yourTrainer} are confirmed: ${slots}.`,
    }),
    sw: ({ trainerName, count, slots }) => ({
      title: 'Kipindi na trainer kimethibitishwa',
      body: one(count)
        ? `Kipindi chako 1 na ${trainerName || sw.yourTrainer} kimethibitishwa: ${slots}.`
        : `Vipindi vyako ${count} na ${trainerName || sw.yourTrainer} vimethibitishwa: ${slots}.`,
    }),
  },
  trainer_booking_cancelled_by_member: {
    en: ({ memberName, slots }) => ({
      title: 'Session cancelled',
      body: `${memberName || en.aMember} cancelled: ${slots}. The slot is free again.`,
    }),
    sw: ({ memberName, slots }) => ({
      title: 'Kipindi kimeghairiwa',
      body: `${memberName || sw.aMember} ameghairi: ${slots}. Muda huo uko wazi tena.`,
    }),
  },
  trainer_booking_cancelled_by_trainer: {
    en: ({ trainerName, slots }) => ({
      title: 'Trainer session cancelled',
      body: `${trainerName || en.YourTrainer} cancelled your session: ${slots}. Anything you paid for it will be refunded.`,
    }),
    sw: ({ trainerName, slots }) => ({
      title: 'Kipindi na trainer kimeghairiwa',
      body: `${trainerName || sw.YourTrainer} ameghairi kipindi chako: ${slots}. Kiasi ulicholipa kitarejeshwa.`,
    }),
  },
  // Wording as release-candidate shipped it (trainer marks a member absent).
  // SW: needs native review
  trainer_booking_no_show: {
    en: ({ trainerName, slots }) => ({
      title: 'Missed session',
      body: `${trainerName || en.YourTrainer} recorded that you missed your session: ${slots}. Missed sessions are not refunded. If this is wrong, contact FitFlex.`,
    }),
    sw: ({ trainerName, slots }) => ({
      title: 'Hukuhudhuria kipindi',
      body: `${trainerName || sw.YourTrainer} amerekodi kwamba hukuhudhuria kipindi chako: ${slots}. Hutarejeshewa pesa za kipindi hiki. Ukiona si sahihi, wasiliana na FitFlex.`,
    }),
  },

  // ── Passes ───────────────────────────────────────────────────────────────
  subscription_renewal: {
    en: ({ tier, daysLeft }) => ({
      title: `Your ${tier ? cap(tier) : 'membership'} pass ends ${daysLeft === 0 ? 'today' : daysLeft === 1 ? 'tomorrow' : `in ${daysLeft} days`}`,
      body: 'To keep training, renew it from the Passes screen. You can also choose a different tier.',
    }),
    sw: ({ tier, daysLeft }) => ({
      title: `Pasi yako${tier ? ` ya ${cap(tier)}` : ''} inaisha ${daysLeft === 0 ? 'leo' : daysLeft === 1 ? 'kesho' : `baada ya siku ${daysLeft}`}`,
      body: 'Ili uendelee na mazoezi, lipia tena kwenye ukurasa wa Pasi. Unaweza pia kuchagua daraja lingine.',
    }),
  },
  trainer_pass_activated: {
    en: ({ plan }) => ({
      title: 'Trainer pass active',
      body: `Your ${PERIOD_EN[plan] ? `${PERIOD_EN[plan]} ` : ''}trainer pass is active. Show your check-in QR at reception to train your clients.`,
    }),
    sw: ({ plan }) => ({
      title: 'Pasi ya trainer inatumika',
      body: `Pasi yako ya trainer${PERIOD_SW[plan] ? ` ya ${PERIOD_SW[plan]}` : ''} inatumika. Onyesha QR yako ya kuingia mapokezi ili uwafundishe wateja wako.`,
    }),
  },
  subscription_activated: {
    en: ({ tier }) => ({
      title: 'Payment confirmed',
      body: `Your ${tier ? `${cap(tier)} pass` : 'gym membership'} is active. Show your QR code at the gym to check in.`,
    }),
    sw: ({ tier }) => ({
      title: 'Malipo yamethibitishwa',
      body: `${tier ? `Pasi yako ya ${cap(tier)} inatumika` : 'Uanachama wako wa gym uko hai'}. Onyesha msimbo wako wa QR gym ili kuingia.`,
    }),
  },

  // ── Partner verification (KYC). `note` is the reviewer's own words. ──────
  kyc_submitted: {
    en: () => ({ title: 'Verification details received', body: 'Thank you. FitFlex will review your details and let you know the outcome.' }),
    sw: () => ({ title: 'Taarifa za uthibitisho zimepokelewa', body: 'Asante. FitFlex itakagua taarifa zako na kukujulisha matokeo.' }),
  },
  kyc_info_requested: {
    en: ({ note }) => ({ title: 'More information needed', body: note || 'FitFlex needs more information to finish verifying you. Open your verification to see what to update.' }),
    sw: ({ note }) => ({ title: 'Taarifa zaidi zinahitajika', body: note || 'FitFlex inahitaji taarifa zaidi ili kukamilisha uthibitisho wako. Fungua uthibitisho wako uone cha kurekebisha.' }),
  },
  kyc_approved: {
    en: () => ({ title: 'You are verified', body: 'Your FitFlex partner verification is approved.' }),
    sw: () => ({ title: 'Umethibitishwa', body: 'Uthibitisho wako wa mshirika wa FitFlex umeidhinishwa.' }),
  },
  kyc_rejected: {
    en: ({ note }) => ({ title: 'Verification not approved', body: note || 'Your FitFlex partner verification was not approved.' }),
    sw: ({ note }) => ({ title: 'Uthibitisho haujaidhinishwa', body: note || 'Uthibitisho wako wa mshirika wa FitFlex haujaidhinishwa.' }),
  },
  kyc_suspended: {
    en: ({ note }) => ({ title: 'Verification suspended', body: note || 'Your FitFlex partner verification has been suspended.' }),
    sw: ({ note }) => ({ title: 'Uthibitisho umesimamishwa', body: note || 'Uthibitisho wako wa mshirika wa FitFlex umesimamishwa.' }),
  },
  kyc_reinstated: {
    en: () => ({ title: 'Verification restored', body: 'Your FitFlex partner verification is active again.' }),
    sw: () => ({ title: 'Uthibitisho umerejeshwa', body: 'Uthibitisho wako wa mshirika wa FitFlex unatumika tena.' }),
  },
  kyc_reopened: {
    en: () => ({ title: 'Verification reopened', body: 'You can update your details and submit them again.' }),
    sw: () => ({ title: 'Uthibitisho umefunguliwa tena', body: 'Unaweza kurekebisha taarifa zako na kuzituma tena.' }),
  },
  // Sent instead of the three above when the reason is sensitive (suspected fraud, …): no note, no reason.
  // Wording as release-candidate shipped it. SW: needs native review
  kyc_under_review: {
    en: () => ({ title: 'Verification under review', body: 'Your FitFlex partner verification is under review. Please contact FitFlex support.' }),
    sw: () => ({ title: 'Uthibitishaji unakaguliwa', body: 'Uthibitishaji wako wa mshirika wa FitFlex unakaguliwa. Tafadhali wasiliana na huduma kwa wateja ya FitFlex.' }),
  },
  kyc_document_expiring: {
    en: ({ requirementKey, daysLeft, expiresOn }) => {
      const name = documentName(requirementKey);
      return daysLeft > 0
        ? { title: `Your ${name} expires in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`, body: `Your ${name} expires on ${expiresOn}. Upload the renewed one in Verification.` }
        : { title: `Your ${name} has expired`, body: `Your ${name} expired on ${expiresOn}. Upload the renewed one in Verification.` };
    },
    // Worded around "muda" so the sentence agrees whatever the document is.
    sw: ({ requirementKey, daysLeft, expiresOn }) => {
      const name = DOCUMENT_SW[requirementKey] || 'hati';
      return daysLeft > 0
        ? { title: `${cap(name)}: muda wake unaisha baada ya siku ${daysLeft}`, body: `Muda wa ${name} unaisha tarehe ${expiresOn}. Pakia hati mpya kwenye Uthibitisho.` }
        : { title: `${cap(name)}: muda wake umeisha`, body: `Muda wa ${name} uliisha tarehe ${expiresOn}. Pakia hati mpya kwenye Uthibitisho.` };
    },
  },

  // ── Gym directory: an owner's claim (GYM_CLAIMS). `note` is the reviewer's own words. SW: needs native review ──
  gym_claim_approved: {
    en: ({ gym }) => ({ title: 'Your gym is confirmed', body: `${gym ?? WORDS.en.aGym} is now linked to your account. FitFlex will contact you about the next steps to become a partner.` }),
    sw: ({ gym }) => ({ title: 'Gym yako imethibitishwa', body: `${gym ?? WORDS.sw.aGym} sasa imeunganishwa na akaunti yako. FitFlex itawasiliana nawe kuhusu hatua za kuwa mshirika.` }),
  },
  gym_claim_rejected: {
    en: ({ gym, note }) => ({ title: 'Your gym claim was not approved', body: note || `FitFlex could not confirm that you run ${gym ?? 'this gym'}. Open the claim to see why.` }),
    sw: ({ gym, note }) => ({ title: 'Ombi lako la gym halijaidhinishwa', body: note || `FitFlex haikuweza kuthibitisha kuwa unaendesha ${gym ?? 'gym hii'}. Fungua ombi uone sababu.` }),
  },
  gym_claim_info_requested: {
    en: ({ gym, note }) => ({ title: 'More information needed for your gym', body: note || `FitFlex needs more information about ${gym ?? 'your gym'}. Open the claim to see what to send.` }),
    sw: ({ gym, note }) => ({ title: 'Taarifa zaidi zinahitajika kuhusu gym yako', body: note || `FitFlex inahitaji taarifa zaidi kuhusu ${gym ?? 'gym yako'}. Fungua ombi uone cha kutuma.` }),
  },
  // ── Gym directory: a claimed gym becomes a partner (GYM_ACTIVATION). SW: needs native review ──
  gym_setup_started: {
    en: ({ gym }) => ({ title: 'Let’s set up your gym', body: `FitFlex has started setting up ${gym ?? 'your gym'}. Complete the gym’s profile and your verification so it can open.` }),
    sw: ({ gym }) => ({ title: 'Tuandae gym yako', body: `FitFlex imeanza kuandaa ${gym ?? 'gym yako'}. Kamilisha taarifa za gym na uthibitisho wako ili ifunguliwe.` }),
  },
  gym_now_partner: {
    en: ({ gym }) => ({ title: 'Your gym is now a FitFlex partner', body: `${gym ?? 'Your gym'} is open to FitFlex members.` }),
    sw: ({ gym }) => ({ title: 'Gym yako sasa ni mshirika wa FitFlex', body: `${gym ?? 'Gym yako'} iko wazi kwa wanachama wa FitFlex.` }),
  },
  // ── Gym directory: a gym a member asked for is open (GYM_DEMAND; only to those who asked to know). SW: needs native review ──
  gym_opened: {
    en: ({ gym }) => ({ title: 'A gym you asked for is on FitFlex', body: `${gym ?? 'It'} is now open to FitFlex members. Have a look in the app.` }),
    sw: ({ gym }) => ({ title: 'Gym uliyoiomba iko FitFlex', body: `${gym ?? 'Gym hiyo'} sasa iko wazi kwa wanachama wa FitFlex. Iangalie kwenye app.` }),
  },

  // ── Social ───────────────────────────────────────────────────────────────
  social_friends: {
    en: ({ name }) => ({ title: 'You\'re friends', body: `${name ?? en.someone} followed you back.` }),
    sw: ({ name }) => ({ title: 'Sasa ni marafiki', body: `${name ?? sw.someone} amekufuata pia.` }),
  },
  social_follow: {
    en: ({ name }) => ({ title: 'New follower', body: `${name ?? en.someone} started following you.` }),
    sw: ({ name }) => ({ title: 'Mfuasi mpya', body: `${name ?? sw.someone} ameanza kukufuata.` }),
  },
  social_kudos: {
    en: ({ name }) => ({ title: 'Kudos', body: `${name ?? en.someone} gave you kudos.` }),
    sw: ({ name }) => ({ title: 'Pongezi', body: `${name ?? sw.someone} amekupongeza.` }),
  },
  social_comment: {
    en: ({ name, preview }) => ({ title: 'New comment', body: `${name ?? en.someone}: ${preview}` }),
    sw: ({ name, preview }) => ({ title: 'Maoni mapya', body: `${name ?? sw.someone}: ${preview}` }),
  },

  // ── Trainer enquiries. `preview` is the person's own message. ────────────
  trainer_enquiry: {
    en: ({ memberName, preview }) => ({ title: `New enquiry from ${memberName || en.aMember}`, body: preview }),
    sw: ({ memberName, preview }) => ({ title: `Ulizo jipya kutoka kwa ${memberName || sw.aMember}`, body: preview }),
  },
  trainer_interest: {
    en: ({ memberName }) => ({ title: `${memberName || en.aMember} is interested in training with you`, body: 'Say hello and tell them how you work.' }),
    sw: ({ memberName }) => ({ title: `${memberName || sw.aMember} angependa kufanya mazoezi nawe`, body: 'Msalimie na umweleze unavyofanya kazi.' }),
  },
  trainer_enquiry_reply: {
    en: ({ trainerName, preview }) => ({ title: `${trainerName || en.YourTrainer} replied`, body: preview }),
    sw: ({ trainerName, preview }) => ({ title: `${trainerName || sw.YourTrainer} amejibu`, body: preview }),
  },
  trainer_enquiry_member_reply: {
    en: ({ memberName, preview }) => ({ title: `${memberName || en.aMember} replied`, body: preview }),
    sw: ({ memberName, preview }) => ({ title: `${memberName || sw.aMember} amejibu`, body: preview }),
  },

  // ── Trainer and client ───────────────────────────────────────────────────
  trainer_client_request: {
    en: ({ memberName }) => ({ title: 'New client request', body: `${memberName || en.aMember} would like to train with you.` }),
    sw: ({ memberName }) => ({ title: 'Ombi jipya la mteja', body: `${memberName || sw.aMember} angependa kufanya mazoezi nawe.` }),
  },
  trainer_connected: {
    en: ({ trainerName }) => ({ title: 'Trainer connected', body: `${trainerName || en.YourTrainer} accepted your request.` }),
    sw: ({ trainerName }) => ({ title: 'Umeunganishwa na trainer', body: `${trainerName || sw.YourTrainer} amekubali ombi lako.` }),
  },
  trainer_declined: {
    en: ({ trainerName }) => ({ title: 'Trainer request', body: `${trainerName || en.TheTrainer} isn't taking new clients right now.` }),
    sw: ({ trainerName }) => ({ title: 'Ombi kwa trainer', body: `${trainerName || sw.TheTrainer} hapokei wateja wapya kwa sasa.` }),
  },
  trainer_goal_assigned: {
    en: ({ trainerName, goalTitle }) => ({ title: 'New goal from your trainer', body: `${trainerName || en.YourTrainer} set you a goal${goalTitle ? `: ${goalTitle}` : ''}.` }),
    sw: ({ trainerName, goalTitle }) => ({ title: 'Lengo jipya kutoka kwa trainer wako', body: `${trainerName || sw.YourTrainer} amekuwekea lengo${goalTitle ? `: ${goalTitle}` : ''}.` }),
  },
  trainer_workout_assigned: {
    en: ({ trainerName, workoutName, days }) => ({
      title: 'New workout from your trainer',
      body: `${trainerName || en.YourTrainer} planned "${workoutName}" for you${days > 1 ? ` on ${days} days` : ''}.`,
    }),
    sw: ({ trainerName, workoutName, days }) => ({
      title: 'Mazoezi mapya kutoka kwa trainer wako',
      body: `${trainerName || sw.YourTrainer} amekupangia "${workoutName}"${days > 1 ? ` kwa siku ${days}` : ''}.`,
    }),
  },

  // ── Challenge rewards. `label`, `challengeName` and `note` pass through. ─
  challenge_reward_earned: {
    en: ({ challengeName, label }) => ({ title: 'Reward earned', body: `${challengeName}: ${label}. Pending fulfilment.` }),
    sw: ({ challengeName, label }) => ({ title: 'Umepata zawadi', body: `${challengeName}: ${label}. Inasubiri kutolewa.` }),
  },
  challenge_reward_issued: {
    en: ({ label, challengeName, reference }) => ({
      title: 'Reward on its way',
      body: `${label} from ${challengeName ?? en.yourChallenge} has been handed out.${reference ? ` Reference: ${reference}` : ''}`,
    }),
    sw: ({ label, challengeName, reference }) => ({
      title: 'Zawadi yako inakuja',
      body: `${label} kutoka ${challengeName ?? sw.yourChallenge} imetolewa.${reference ? ` Kumbukumbu: ${reference}` : ''}`,
    }),
  },
  challenge_reward_rejected: {
    en: ({ label, challengeName, note }) => ({ title: 'Reward not approved', body: `${label} from ${challengeName ?? en.yourChallenge}: ${note}` }),
    sw: ({ label, challengeName, note }) => ({ title: 'Zawadi haijaidhinishwa', body: `${label} kutoka ${challengeName ?? sw.yourChallenge}: ${note}` }),
  },

  // ── Shop orders collected at a gym (GYM_PARCELS). Names, gyms and products pass through. SW: needs native review ──
  gym_parcel_on_the_way: {
    en: ({ ref, items, gym }) => ({ title: 'A parcel is on its way', body: `Order ${ref} (${items}) is coming to ${gym}. Tap "I have received it" when it arrives.` }),
    sw: ({ ref, items, gym }) => ({ title: 'Parcel iko njiani', body: `Oda ${ref} (${items}) inakuja ${gym}. Bonyeza "Nimepokea" ikifika.` }),
  },
  gym_parcel_request: {
    en: ({ items, gym }) => ({ title: 'A member wants to collect an order at your gym', body: `They chose ${gym} for: ${items}. Do you accept? Your yes is for every member. Open Parcels to answer.` }),
    sw: ({ items, gym }) => ({ title: 'Member anataka kuchukua oda kwenye gym yako', body: `Amechagua ${gym} kwa: ${items}. Unakubali? Ukikubali, ni kwa members wote. Fungua Parcels ujibu.` }),
  },
  shop_gym_accepted: {
    en: ({ ref, gym }) => ({ title: 'The gym said yes', body: `${gym} will hold order ${ref} for you. We will tell you when it arrives.` }),
    sw: ({ ref, gym }) => ({ title: 'Gym imekubali', body: `${gym} itakupokelea oda ${ref}. Tutakuambia ikifika.` }),
  },
  shop_gym_declined: {
    en: ({ ref, gym }) => ({ title: 'Choose another place for your order', body: `${gym} cannot hold order ${ref}. Open the order and choose another gym, or enter your home address. Your payment is safe.` }),
    sw: ({ ref, gym }) => ({ title: 'Chagua sehemu nyingine ya kupokea oda', body: `${gym} haiwezi kupokea oda ${ref}. Fungua oda uchague gym nyingine, au uandike address ya nyumbani. Malipo yako yapo salama.` }),
  },
  shop_gym_silent: {
    en: ({ ref, gym }) => ({ title: 'The gym has not answered yet', body: `${gym} has not answered about order ${ref}. You can wait, or open the order and choose another gym or your home address.` }),
    sw: ({ ref, gym }) => ({ title: 'Gym bado haijajibu', body: `${gym} bado haijajibu kuhusu oda ${ref}. Unaweza kusubiri, au fungua oda uchague gym nyingine au address ya nyumbani.` }),
  },
  vendor_gym_accepted: {
    en: ({ ref, gym }) => ({ title: 'You can send this order', body: `${gym} will receive order ${ref}. Send it there when it is ready.` }),
    sw: ({ ref, gym }) => ({ title: 'Unaweza kutuma oda hii', body: `${gym} itapokea oda ${ref}. Itume huko ikiwa tayari.` }),
  },
  vendor_delivery_home: {
    en: ({ ref }) => ({ title: 'Deliver this order to a home address', body: `The buyer of order ${ref} chose home delivery. The address is on the order.` }),
    sw: ({ ref }) => ({ title: 'Peleka oda hii nyumbani', body: `Mteja wa oda ${ref} amechagua kuletewa nyumbani. Address ipo kwenye oda.` }),
  },
  shop_parcel_at_gym: {
    en: ({ ref, items, gym, code }) => ({ title: 'Your parcel has arrived', body: `Order ${ref} (${items}) is at ${gym}. Your pickup code is ${code}. Give it to the front desk.` }),
    sw: ({ ref, items, gym, code }) => ({ title: 'Parcel yako imefika', body: `Oda ${ref} (${items}) ipo ${gym}. Code yako ya kuchukua ni ${code}. Mpe staff wa reception.` }),
  },
  shop_parcel_collected: {
    en: ({ ref, gym, by }) => ({ title: 'Your parcel was collected', body: `Order ${ref} was handed over at ${gym}${by ? ` to ${by}` : ''}. If that was not you, tell FitFlex.` }),
    sw: ({ ref, gym, by }) => ({ title: 'Parcel yako imechukuliwa', body: `Oda ${ref} imekabidhiwa ${gym}${by ? ` kwa ${by}` : ''}. Kama si wewe, tuambie FitFlex.` }),
  },
  vendor_parcel_at_gym: {
    en: ({ ref, gym }) => ({ title: 'The gym has your parcel', body: `${gym} has received order ${ref}. The buyer has been told.` }),
    sw: ({ ref, gym }) => ({ title: 'Gym imepokea parcel yako', body: `${gym} imepokea oda ${ref}. Mteja ameambiwa.` }),
  },
  vendor_parcel_collected: {
    en: ({ ref, gym }) => ({ title: 'Your parcel was collected', body: `The buyer has collected order ${ref} at ${gym}.` }),
    sw: ({ ref, gym }) => ({ title: 'Parcel imechukuliwa', body: `Mteja amechukua oda ${ref} ${gym}.` }),
  },
  vendor_parcel_problem: {
    en: ({ ref, gym, reason }) => ({ title: 'A problem with your parcel', body: `${gym} reported a problem with order ${ref}: ${{ wrong_item: 'wrong item', damaged: 'damaged', missing: 'something is missing' }[reason] ?? 'see the order'}. The buyer has not taken it.` }),
    sw: ({ ref, gym, reason }) => ({ title: 'Kuna tatizo na parcel yako', body: `${gym} imeripoti tatizo la oda ${ref}: ${{ wrong_item: 'bidhaa si sahihi', damaged: 'imeharibika', missing: 'kuna kitu hakipo' }[reason] ?? 'angalia oda'}. Mteja hajaichukua.` }),
  },

  // ── Refunds. `amount` arrives formatted ("TSh 10,000"). ──────────────────
  refund_on_its_way: {
    en: ({ amount }) => ({ title: 'Refund on its way', body: `Your refund of ${amount} is approved. FitFlex will send it to the account you paid from.` }),
    sw: ({ amount }) => ({ title: 'Marejesho yako yanakuja', body: `Marejesho yako ya ${amount} yameidhinishwa. FitFlex itayatuma kwenye akaunti uliyolipia.` }),
  },
  // Raised by FitFlex, waiting for a second admin (MONEY_SECOND_APPROVER / REFUND_SPLIT_SCOPES); added on release-candidate.
  // SW: needs native review
  refund_preparing: {
    en: ({ amount }) => ({ title: 'Refund being prepared', body: `FitFlex is preparing a refund of ${amount} for your payment. We will tell you when it is sent.` }),
    sw: ({ amount }) => ({ title: 'Marejesho yanaandaliwa', body: `FitFlex inaandaa marejesho ya ${amount} kwa malipo yako. Tutakujulisha yakishatumwa.` }),
  },
  refund_requested: {
    en: ({ amount }) => ({ title: 'Refund request received', body: `We have your request for ${amount} and will reply soon.` }),
    sw: ({ amount }) => ({ title: 'Ombi la marejesho limepokelewa', body: `Tumepokea ombi lako la ${amount} na tutakujibu hivi karibuni.` }),
  },
  refund_approved: {
    en: ({ amount }) => ({ title: 'Refund approved', body: `Your refund of ${amount} is approved. FitFlex will send it to the account you paid from.` }),
    sw: ({ amount }) => ({ title: 'Marejesho yameidhinishwa', body: `Marejesho yako ya ${amount} yameidhinishwa. FitFlex itayatuma kwenye akaunti uliyolipia.` }),
  },
  refund_rejected: {
    en: ({ note }) => ({ title: 'Refund not approved', body: note }),
    sw: ({ note }) => ({ title: 'Marejesho hayajaidhinishwa', body: note }),
  },
  refund_withdrawn: {
    en: ({ note }) => ({ title: 'Refund withdrawn', body: note }),
    sw: ({ note }) => ({ title: 'Marejesho yameondolewa', body: note }),
  },
  refund_paid: {
    en: ({ amount, reference }) => ({ title: 'Refund sent', body: `We sent ${amount} back to you. Reference: ${reference}.` }),
    sw: ({ amount, reference }) => ({ title: 'Marejesho yametumwa', body: `Tumekurejeshea ${amount}. Kumbukumbu: ${reference}.` }),
  },

  // ── Trainer payouts ──────────────────────────────────────────────────────
  trainer_payout_paid: {
    en: ({ amount, sessionCount, from, to, reference }) => ({
      title: 'Payout sent',
      body: `FitFlex sent you ${amount} for ${sessionCount} session(s), ${from} to ${to}. Reference: ${reference}.`,
    }),
    sw: ({ amount, sessionCount, from, to, reference }) => ({
      title: 'Malipo yako yametumwa',
      body: `FitFlex imekutumia ${amount} kwa ${vipindi(sessionCount)}, ${from} hadi ${to}. Kumbukumbu: ${reference}.`,
    }),
  },

  // ── Sponsors (B2B) ───────────────────────────────────────────────────────
  b2b_sponsor_visibility: {
    en: ({ name }) => ({
      title: `What ${name} can see`,
      body: `${name} gives you benefits through FitFlex and can see your FitFlex activity, including activity from before you joined: gym visits, workouts, steps and challenge progress. It cannot see your weight, height or anything from another sponsor. See Benefits for details.`,
    }),
    // SW: needs native review ("including activity from before you joined" added on release-candidate).
    sw: ({ name }) => ({
      title: `Kile ${name} inaweza kuona`,
      body: `${name} inakupa benefits kupitia FitFlex na inaweza kuona shughuli zako za FitFlex, zikiwemo za kabla hujajiunga: ziara za gym, mazoezi, hatua na maendeleo ya challenge. Haiwezi kuona uzito wako, urefu wako wala chochote kutoka kwa mdhamini mwingine. Angalia Benefits kwa maelezo zaidi.`,
    }),
  },
  b2b_payment_confirmed: {
    en: ({ amount, reference, receiptNumber }) => ({ title: 'Payment received', body: `FitFlex has confirmed your payment of ${amount} (${reference}). Receipt ${receiptNumber}.` }),
    sw: ({ amount, reference, receiptNumber }) => ({ title: 'Malipo yamepokelewa', body: `FitFlex imethibitisha malipo yako ya ${amount} (${reference}). Risiti ${receiptNumber}.` }),
  },
  b2b_payment_not_found: {
    en: ({ amount, reference, reason }) => ({ title: 'Payment not confirmed', body: `FitFlex could not confirm your payment of ${amount} (${reference}): ${reason}` }),
    sw: ({ amount, reference, reason }) => ({ title: 'Malipo hayajathibitishwa', body: `FitFlex haikuweza kuthibitisha malipo yako ya ${amount} (${reference}): ${reason}` }),
  },
  // `daysLate` is 0 on the due day; `soon` is the reminder three days before.
  b2b_invoice_reminder: {
    en: ({ soon, invoiceNumber, amount, dueDate, daysLate }) => {
      const what = `Invoice ${invoiceNumber} (${amount})`;
      if (soon) return { title: 'Invoice due soon', body: `${what} is due on ${dueDate}.` };
      if (daysLate === 0) return { title: 'Invoice due today', body: `${what} is due today.` };
      return { title: 'Invoice overdue', body: `${what} was due on ${dueDate} and is ${daysLate} day${daysLate === 1 ? '' : 's'} overdue.` };
    },
    sw: ({ soon, invoiceNumber, amount, dueDate, daysLate }) => {
      const what = `Ankara ${invoiceNumber} (${amount})`;
      if (soon) return { title: 'Ankara inakaribia kulipwa', body: `${what} inapaswa kulipwa tarehe ${dueDate}.` };
      if (daysLate === 0) return { title: 'Ankara inapaswa kulipwa leo', body: `${what} inapaswa kulipwa leo.` };
      return { title: 'Ankara imechelewa kulipwa', body: `${what} ilipaswa kulipwa tarehe ${dueDate} na imechelewa kwa siku ${daysLate}.` };
    },
  },
});

/**
 * One notification's { title, body } in `locale` (English when the locale is
 * unknown). Returns null for a key that is not defined.
 */
export function renderNotificationText(key, params = {}, locale = DEFAULT_LOCALE) {
  const entry = NOTIFICATION_TEXTS[key];
  if (!entry) return null;
  const { title, body } = entry[notificationLocale(locale)](params || {});
  return { title, body };
}

/**
 * What a caller hands to notify(): the text key and its parameters, plus the
 * English title and body. The notification service renders the key in the
 * recipient's language; the English text is what goes out if it cannot.
 * Spread it into the message: `notify(userId, { type, data, ...notificationText(key, params) })`.
 */
export function notificationText(key, params = {}) {
  const english = renderNotificationText(key, params, DEFAULT_LOCALE);
  if (!english) throw new Error(`unknown notification text: ${key}`);
  return { text: { key, params }, title: english.title, body: english.body };
}
