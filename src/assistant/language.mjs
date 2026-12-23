// Flexi (AI-1) · which language a message is in, decided by word lists, with no model. English, Kiswahili, or the
// mix Tanzanians actually type ("Nataka kuona my orders"). Deterministic, so the same text always answers the same.

const SW = new Set(('na ni ya wa za la kwa cha vya katika hii hiyo hizi huyu yangu yako zangu changu langu wangu mimi wewe sisi '
  + 'nataka naomba nahitaji natafuta naweza nimelipa nimelipia nimepata nampataje napataje nipate nisaidie tafadhali asante habari '
  + 'gani ipo iko wapi lini nini nani vipi kwanini mbona je bado sasa leo kesho jana karibu mwezi wiki siku huu hili '
  + 'kuona kuongea kutumia kuanza kulipa kujiunga kusaidia kunisaidia kupata kujua kufanya inakubali inapokea haionekani haijaonekana '
  + 'malipo mazoezi kifurushi pasi mpango mipango marejesho bei gharama mtu msaada zawadi duka bidhaa oda mwanachama uanachama kiasi imeingiza zimebaki ngapi '
  + 'lakini au pia tu sana kwamba kama ili hapana ndiyo sawa pesa shilingi huduma akaunti namba simu').split(' '));
const EN = new Set(('the a an is are was were do does did can could will would should i you we my your our me it this that these those '
  + 'what where when why how which who many much have has had want need find show see get use using help please thanks hello hi '
  + 'near nearby around remaining left paid pay payment payments order orders membership subscription package packages price prices '
  + 'cost visit visits reward rewards shop product products buy accept accepts for with to of in on at and or not no yes still '
  + 'speak talk human person agent someone support customer care about does status expire expires refund cancel').split(' '));

/** Lower-cased words of a message, punctuation dropped. */
export function tokens(text) {
  return String(text ?? '').toLowerCase().normalize('NFKC').split(/[^a-z0-9']+/).filter(Boolean);
}

/** → 'en' | 'sw' | 'mixed' | 'unknown'. Mixed: both languages carry at least a quarter of the recognised words. */
export function detectLanguage(text) {
  let sw = 0; let en = 0;
  for (const word of tokens(text)) {
    if (SW.has(word)) sw += 1;
    else if (EN.has(word)) en += 1;
  }
  const known = sw + en;
  if (!known) return 'unknown';
  if (sw && en && Math.min(sw, en) / known >= 0.25) return 'mixed';
  return sw > en ? 'sw' : en > sw ? 'en' : 'mixed';
}

const ASKED_EN = /\b(in english|english please|answer in english|kwa kiingereza|kiingereza tafadhali)\b/;
const ASKED_SW = /\b(in (ki)?swahili|(ki)?swahili please|kwa kiswahili|kiswahili tafadhali)\b/;
/** A language the person asked for in so many words ("nijibu kwa Kiswahili", "in English please"), else null. */
export function requestedLanguageIn(text) {
  const flat = tokens(text).join(' ');
  if (ASKED_EN.test(flat)) return 'en';
  if (ASKED_SW.test(flat)) return 'sw';
  return null;
}

const LOCALE = new Set(['en', 'sw']);
/**
 * The language to answer in, by the owner's order of preference (AI-1C, 24 Dec 2026):
 *   1 `requested`  the language the person explicitly asked for (a request field, or words in the message)
 *   2 `preferred`  the language saved in their app settings
 *   3 `detected`   the message language, only when it is clearly English or clearly Kiswahili
 *   4 `fallback`   the configured default
 * A mixed or unplaceable message is not a reliable detection, so it falls through to the default. Product words such
 * as "pass" stay as they are in either language.
 */
export function responseLocale({ requested = null, preferred = null, detected = null, fallback = 'en' } = {}) {
  if (LOCALE.has(requested)) return requested;
  if (LOCALE.has(preferred)) return preferred;
  if (LOCALE.has(detected)) return detected;
  return LOCALE.has(fallback) ? fallback : 'en';
}
