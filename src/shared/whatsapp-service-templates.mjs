// WhatsApp templates for service messages: short facts about something the
// person already has (a session, a pass, an order). Meta must approve each
// one, in each language, before it can be sent.
//
// All are "utility". Meta bills a text that sells or persuades ("renew now",
// a discount) as marketing, at more than five times the price, so these only
// state what happened or what is due. Keep it that way when editing, and
// give a changed text a new name: an approved one keeps its old wording.
//
// Meta refuses a text that starts or ends with a variable.
// SW: drafts, to be read by the owner before they are submitted.

const t = (key, variables, en, sw) => ({
  key, name: `fitflex_${key}`, category: 'utility',
  variables: Object.keys(variables), examples: variables,
  bodies: { en, sw },
});

export const WHATSAPP_FOOTER = Object.freeze({
  en: 'Reply STOP to stop WhatsApp messages.',
  sw: 'Jibu ACHA kusitisha ujumbe wa WhatsApp.',
});

export const SERVICE_TEMPLATES = Object.freeze([
  t('session_reminder', { member_name: 'Amina', trainer_name: 'Baraka', session_time: '17:00', gym_name: 'Kilele Gym' },
    'Hi {{member_name}}, your session with {{trainer_name}} starts at {{session_time}} at {{gym_name}}. See you there!',
    'Habari {{member_name}}, session yako na {{trainer_name}} inaanza saa {{session_time}}, {{gym_name}}. Tukutane huko!'),
  t('pass_ending', { member_name: 'Amina', expiry_date: '29 Jan' },
    'Hi {{member_name}}, your pass ends on {{expiry_date}}. You can see its details in the FitFlex app.',
    'Habari {{member_name}}, pass yako inaisha {{expiry_date}}. Unaweza kuona details zake kwenye app ya FitFlex.'),
  t('payment_confirmed', { member_name: 'Amina' },
    'Hi {{member_name}}, your payment is confirmed and your pass is active. Show your QR code in the FitFlex app when you get to the gym.',
    'Habari {{member_name}}, malipo yako yamethibitishwa na pass yako iko active. Onyesha QR code yako kwenye app ya FitFlex ukifika gym.'),
  t('session_confirmed', { trainer_name: 'Baraka', session_times: '2027-01-29 17:00' },
    'Your session with {{trainer_name}} is confirmed: {{session_times}}. The details are in the FitFlex app.',
    'Session yako na {{trainer_name}} imethibitishwa: {{session_times}}. Details ziko kwenye app ya FitFlex.'),
  t('session_booked', { member_name: 'Amina', session_times: '2027-01-29 17:00' },
    'A session with {{member_name}} is paid and confirmed: {{session_times}}. The details are in the FitFlex app.',
    'Session na {{member_name}} imelipiwa na kuthibitishwa: {{session_times}}. Details ziko kwenye app ya FitFlex.'),
  t('session_cancelled', { cancelled_by: 'Baraka', session_times: '2027-01-29 17:00' },
    'Session cancelled by {{cancelled_by}}: {{session_times}}. The details are in the FitFlex app.',
    'Session imeghairiwa na {{cancelled_by}}: {{session_times}}. Details ziko kwenye app ya FitFlex.'),
  // The pickup code stays in the app: Meta allows codes only in its own authentication templates.
  t('order_at_gym', { order_ref: 'FF-1042', gym_name: 'Kilele Gym' },
    'Your order {{order_ref}} has arrived at {{gym_name}}. Open the FitFlex app to see your pickup code.',
    'Oda yako {{order_ref}} imefika {{gym_name}}. Fungua app ya FitFlex uone code yako ya kuchukua.'),
]);

const BY_KEY = new Map(SERVICE_TEMPLATES.map(x => [x.key, x]));
export const serviceTemplate = (key) => BY_KEY.get(key) || null;
export const SERVICE_VARIABLES = [...new Set(SERVICE_TEMPLATES.flatMap(x => x.variables))];

const WORDS = {
  en: { trainer: 'your trainer', member: 'a member', gym: 'your gym' },
  sw: { trainer: 'trainer wako', member: 'member', gym: 'gym yako' },
};
export const serviceWords = (locale) => WORDS[locale === 'en' ? 'en' : 'sw'];

/**
 * In-app notices that also have a WhatsApp version, by their key in
 * notification-texts.mjs: the template, and its values from the notice's.
 * They go out on WhatsApp only when no phone took the free push.
 */
export const NOTICE_TEMPLATES = Object.freeze({
  subscription_activated: { key: 'payment_confirmed', values: (_p, w, person) => ({ member_name: person || w.member }) },
  trainer_booking_confirmed_member: { key: 'session_confirmed', values: (p, w) => ({ trainer_name: p.trainerName || w.trainer, session_times: p.slots }) },
  trainer_booking_confirmed_trainer: { key: 'session_booked', values: (p, w) => ({ member_name: p.memberName || w.member, session_times: p.slots }) },
  trainer_booking_cancelled_by_member: { key: 'session_cancelled', values: (p, w) => ({ cancelled_by: p.memberName || w.member, session_times: p.slots }) },
  trainer_booking_cancelled_by_trainer: { key: 'session_cancelled', values: (p, w) => ({ cancelled_by: p.trainerName || w.trainer, session_times: p.slots }) },
  shop_parcel_at_gym: { key: 'order_at_gym', values: (p, w) => ({ order_ref: p.ref, gym_name: p.gym || w.gym }) },
});
