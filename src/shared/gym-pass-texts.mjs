// Custom gym passes — the wording sent to the people a pass covers and to its buyer (GYM_CUSTOM_PASSES): in-app
// notices (title + body) and the SMS / WhatsApp text.
//
// SW: drafts written at the owner's request (29 Dec 2026) in place of the marked English. The terms follow the app
// (pasi ya gym, amekuongeza). Nothing sent to a person may carry a review marker.
import { aMemberWord } from './notification-texts.mjs';

const en = {
  added: ({ buyerName, planName, gymName, until }) =>
    `FitFlex: ${buyerName} added you to "${planName}" at ${gymName}. Valid until ${until}. Show your FitFlex QR at the gym.`,
  // No link (no portal host configured): the same text without the dead link; the person is still attached by their verified contact.
  invite: ({ buyerName, planName, gymName, link }) =>
    `FitFlex: ${buyerName} added you to "${planName}" at ${gymName}. Sign up on FitFlex with this number to start using it${link ? `: ${link}` : '.'}`,
};

const sw = {
  added: ({ buyerName, planName, gymName, until }) =>
    `FitFlex: ${buyerName} amekuongeza kwenye pasi "${planName}" ya ${gymName}. Itatumika hadi ${until}. Onyesha QR yako ya FitFlex ukifika gym.`,
  invite: ({ buyerName, planName, gymName, link }) =>
    `FitFlex: ${buyerName} amekuongeza kwenye pasi "${planName}" ya ${gymName}. Jisajili FitFlex kwa namba hii ili uanze kuitumia${link ? `: ${link}` : '.'}`,
};

// A missing buyer name falls back to the reader's own language (the shared "a member" word), never English in a Swahili text.
const withName = (p, locale) => ({ ...p, buyerName: p?.buyerName || aMemberWord(locale) });

const notice = {
  added: {
    en: ({ buyerName, planName, gymName, until }) => ({
      title: 'You have a gym pass',
      body: `${buyerName} added you to "${planName}" at ${gymName}. It is valid until ${until}. Show your FitFlex QR at the gym.`,
    }),
    sw: ({ buyerName, planName, gymName, until }) => ({
      title: 'Umepata pasi ya gym',
      body: `${buyerName} amekuongeza kwenye pasi "${planName}" ya ${gymName}. Itatumika hadi ${until}. Onyesha QR yako ya FitFlex ukifika gym.`,
    }),
  },
  active: {
    en: ({ planName, gymName, until }) => ({
      title: 'Your gym pass is active',
      body: `Your payment for "${planName}" at ${gymName} is confirmed. It is valid until ${until}.`,
    }),
    sw: ({ planName, gymName, until }) => ({
      title: 'Pasi yako ya gym inatumika',
      body: `Malipo yako ya pasi "${planName}" ya ${gymName} yamethibitishwa. Itatumika hadi ${until}.`,
    }),
  },
};

/** The in-app notice { title, body } for 'added' (a person the pass covers) or 'active' (the buyer). */
export const gymPassNotice = (kind, params, locale = 'en') => notice[kind][locale === 'sw' ? 'sw' : 'en'](withName(params, locale));

/** @param {'added'|'invite'} kind  @param {'en'|'sw'} locale */
export function gymPassMessage(kind, params, locale = 'en') {
  return (locale === 'sw' ? sw : en)[kind](withName(params, locale));
}
