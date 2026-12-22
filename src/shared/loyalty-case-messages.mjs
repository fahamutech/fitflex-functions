// FitFlex Rewards D-R61 (founder, 2026-12-21): what members and partners are told about a reward case.
// Customer-safe by construction: the only placeholders are {reference}, {gym}, {reward}, {date}; no internal notes,
// admin reasoning, fault or decider is ever inserted. English is the source; Swahili is a DRAFT awaiting native
// Tanzanian review (tracked in the parent repo, docs/i18n/rewards-swahili-native-review.md). The legal wording of any
// message sent in production is a pre-launch dependency (Tanzanian counsel). Delivery is M9: nothing here sends.

export const CASE_MESSAGE_PLACEHOLDERS = Object.freeze(['reference', 'gym', 'reward', 'date']);

export const CASE_MESSAGES = Object.freeze({
  acknowledgement: {
    en: 'We received your report about reward {reference} at {gym}. Our team will review it and keep you updated here.',
    sw: 'Tumepokea ripoti yako kuhusu zawadi {reference} katika {gym}. Timu yetu itaikagua na itakujulisha hapa.',
  },
  information_request: {
    en: 'We need a little more information about reward {reference}. Please open the case and answer our question.',
    sw: 'Tunahitaji taarifa kidogo zaidi kuhusu zawadi {reference}. Tafadhali fungua kesi na ujibu swali letu.',
  },
  information_reminder: {
    en: 'We are still waiting for your answer about reward {reference}. Please open the case and reply so we can finish the review.',
    sw: 'Bado tunasubiri jibu lako kuhusu zawadi {reference}. Tafadhali fungua kesi na ujibu ili tukamilishe ukaguzi.',
  },
  escalation: {
    en: 'Your case about reward {reference} needs a closer look, so a senior member of our team is reviewing it. You do not need to do anything.',
    sw: 'Kesi yako kuhusu zawadi {reference} inahitaji kuangaliwa kwa undani zaidi, kwa hiyo mtaalamu wetu wa ngazi ya juu anaikagua. Huhitaji kufanya chochote.',
  },
  resolution: {
    en: 'We have finished reviewing your case about reward {reference}. Open the case to see the result.',
    sw: 'Tumemaliza kukagua kesi yako kuhusu zawadi {reference}. Fungua kesi ili uone matokeo.',
  },
  correction_approved: {
    en: 'We reviewed reward {reference} and corrected the redemption. The original record stays in your history.',
    sw: 'Tumekagua zawadi {reference} na tumerekebisha matumizi yake. Kumbukumbu ya awali inabaki kwenye historia yako.',
  },
  reward_restored: {
    en: 'Your reward {reward} at {gym} is available again. You can use it until {date}.',
    sw: 'Zawadi yako {reward} katika {gym} inapatikana tena. Unaweza kuitumia hadi {date}.',
  },
  rejection: {
    en: 'We reviewed reward {reference} and the redemption stands as recorded.',
    sw: 'Tumekagua zawadi {reference} na matumizi yake yanabaki kama yalivyorekodiwa.',
  },
  appeal_available: {
    en: 'If you disagree, you can appeal once until {date}. Open the case and tell us why.',
    sw: 'Kama hukubaliani, unaweza kukata rufaa mara moja hadi {date}. Fungua kesi na utueleze kwa nini.',
  },
  appeal_received: {
    en: 'We received your appeal about reward {reference}. Someone who did not make the first decision will review it.',
    sw: 'Tumepokea rufaa yako kuhusu zawadi {reference}. Mtu ambaye hakufanya uamuzi wa kwanza ataikagua.',
  },
  appeal_resolution: {
    en: 'We have finished reviewing your appeal about reward {reference}. Open the case to see the result.',
    sw: 'Tumemaliza kukagua rufaa yako kuhusu zawadi {reference}. Fungua kesi ili uone matokeo.',
  },
});

/**
 * The messages for a prepared notice (the `notification` data a case event carries) → [messageKey, ...] in order.
 * `outcome` is the party view ('reward_restored' | 'redemption_stands'); `appealOpen` whether the party may appeal.
 */
export function caseMessagesFor({ kind, caseKind = 'standard', outcome = null, appealOpen = false }) {
  switch (kind) {
    case 'case_received': return ['acknowledgement'];
    case 'case_information_needed': return ['information_request'];
    case 'case_information_reminder': return ['information_reminder'];
    case 'case_escalated': return ['escalation'];
    case 'appeal_received': return ['appeal_received'];
    case 'case_decided': {
      if (caseKind === 'appeal') return outcome === 'reward_restored' ? ['appeal_resolution', 'reward_restored'] : ['appeal_resolution'];
      if (outcome === 'reward_restored') return ['correction_approved', 'reward_restored'];
      return appealOpen ? ['rejection', 'appeal_available'] : ['rejection'];
    }
    default: return ['resolution'];
  }
}

/** Fill a message; unknown or missing values are left as an em dash, never as internal data. */
export function renderCaseMessage(key, lang, values = {}) {
  const m = CASE_MESSAGES[key];
  if (!m) return null;
  const text = m[lang === 'sw' ? 'sw' : 'en'];
  return text.replace(/\{(\w+)\}/g, (_, k) => (CASE_MESSAGE_PLACEHOLDERS.includes(k) && values[k] != null && values[k] !== '' ? String(values[k]) : '—'));
}
