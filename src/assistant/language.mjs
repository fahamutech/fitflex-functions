// Flexi (AI-1) · which language a message is in, decided by word lists, with no model. English, Kiswahili, or the
// mix Tanzanians actually type ("Nataka kuona my orders"). Deterministic, so the same text always answers the same.

const SW = new Set(('na ni ya wa za la kwa cha vya katika hii hiyo hizi huyu yangu yako zangu changu langu wangu mimi wewe sisi '
  + 'nataka naomba nahitaji natafuta naweza nimelipa nimelipia nimepata nampataje napataje nipate nisaidie tafadhali asante habari '
  + 'gani ipo iko wapi lini nini nani vipi kwanini mbona je bado sasa leo kesho jana karibu mwezi wiki siku huu hili '
  + 'kuona kuongea kutumia kuanza kulipa kujiunga kusaidia kunisaidia kupata kujua kufanya inakubali inapokea haionekani haijaonekana '
  + 'malipo mazoezi kifurushi bei gharama mtu msaada zawadi duka bidhaa oda mwanachama uanachama kiasi imeingiza zimebaki ngapi '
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

/**
 * The language to answer in. What the person just wrote wins over a stored preference; a mixed message is answered
 * in Kiswahili unless the caller's preference says English (product terms such as "pass" stay as they are either
 * way); text we cannot place uses the preference, else English.
 */
export function responseLocale(detected, preferred = null) {
  if (detected === 'en' || detected === 'sw') return detected;
  if (detected === 'mixed') return preferred === 'en' ? 'en' : 'sw';
  return preferred === 'sw' ? 'sw' : 'en';
}
