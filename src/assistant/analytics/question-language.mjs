// Flexi AI-3B.3 (brief §4) · the language a question was WRITTEN in, which is not the language of the screen. A person on
// an English screen may write Kiswahili. Only the label is stored; the question is read once, here, and not kept.
//   'en' | 'sw' | 'mixed' | 'unclassified'
// Everyday words only, counted. A word both languages use in Tanzania (gym, FitFlex, app, QR, PIN …) decides nothing. A
// question of which nothing is recognised is "unclassified", never guessed. How often it is right is measured in a spec
// on the 348 labelled test questions.
const EN = new Set(`a about after again am an and any anyone are as ask at be because before but by can cannot cant change check choose close code did do does doesnt dont download else enter ever every find first for from get give go good had has have help her here his how i if in into is isnt it its join just know last leave left let like list long look lost make many me mean money more most much my myself near need never new next no not now of off on once one only open or other our out over own paid pay payment payments people please problem register say see sell send should show sign some someone start still stop take tell than that the their them then there these they thing this time to today too try two under until up upgrade us use used user using very want was we went were what whats when where which who why will with without work working would yes yesterday yet you your
 access account active add attendance become book booking business buy cancel card challenge check-in checkin class coach company complaint details event expire expired expires failed free invoice member members membership month nearby nearest offline order orders owner partner pass passes password pending people person photo photos plan price product products receipt refund registration report results review reviews reverse run session shop staff status subscription support trainers transfer update vendor verification verified verify visitors week workout agent available badge benefit benefits care commission customer insurance issue language log login mobile partnership payout rules scan settlement system update website`.split(/\s+/));
const SW = new Set(`na ya wa za la cha vya kwa ni si au kama lakini hii hiyo hizi huyu hapa huko yangu yako wangu wako langu lako zangu zako changu yetu yenu wao wote zote yote gani nini nani lini wapi vipi je ngapi kiasi sana tu pia bado sasa leo jana kesho tena kabla baada bila mpaka hadi kila moja mbili tatu ndani nje karibu juu chini katika kwenye kuhusu ili hivyo ndiyo hapana hakuna kuna iko ipo yupo naomba tafadhali asante habari samahani jinsi namna kitu watu mtu pesa hela fedha malipo akaunti pasi mazoezi mwanachama wanachama mmiliki muuzaji bidhaa oda risiti marejesho ujumbe msaada tatizo shida lugha jina namba simu picha programu huduma wateja mteja bei gharama siku wiki mwezi mwaka saa kampuni biashara shirika mfanyakazi wafanyakazi kazi mlango mashindano tukio matokeo ushirikiano mahudhurio dukani duka mkocha kocha mkufunzi nauliza swali jibu kiingereza kiswahili english unaweza naweza siwezi nataka nahitaji natafuta nimelipa nimepata sijapata nifanye`.split(/\s+/));
const NEUTRAL = new Set(`gym gyms fitflex flexi app trainer trainers qr pin otp code sms ok vip email whatsapp tier bronze silver gold platinum corporate hr id tanzania dar salaam zanzibar arusha mwanza dodoma english kiswahili`.split(/\s+/));
/** A Kiswahili verb: a subject (and often a tense) in front of a stem ending in a, e or i, with an optional question ending. */
const SW_VERB = /^(ni|u|a|tu|m|wa|i|li|ya|zi|ku|si|hu|ha|hai|haya|haja|hawa|hatu|hazi|una|nina|ana|tuna|wana|ina|yana|zina|nime|ume|ame|tume|wame|ime|yame|zime|nita|uta|ata|tuta|wata|ita|yata|nili|uli|ali|tuli|wali|ili|yali|naku|naji|sija|sita|kuji)[bcdfghjklmnpqrstvwyz]?[a-z]{2,}(a|e|i|aje|eje|je|wa|ni)$/;
/** "Nawezaje", "inafanyaje", "nifanyeje": how-questions, which no English word looks like. */
const SW_ASKING = /^(ni|na|u|a|tu|m|wa|i|li|ya|zi)[a-z]{3,}(aje|eje|vipi)$/;
const EN_SHAPE = /(tion|ing|ment|ness|ght|ould|tch|ck|ee|oo|th)$|^(wh|th|sh)[a-z]+[^aeiou]$|[^aeiou]{3}$/;

export function questionLanguage(text) {
  const words = String(text ?? '').toLowerCase().replace(/[’'`]/g, '').split(/[^\p{L}-]+/u).flatMap(w => (EN.has(w) || SW.has(w) ? [w] : w.split('-'))).filter(w => w.length > 0);
  let en = 0; let sw = 0; let shapedEn = 0; let shapedSw = 0;
  for (const w of words) {
    if (NEUTRAL.has(w)) continue;
    if (SW.has(w) || SW_ASKING.test(w)) sw += 1; else if (EN.has(w)) en += 1; else if (w.length >= 5 && !EN_SHAPE.test(w) && SW_VERB.test(w)) shapedSw += 1; else if (w.length >= 4 && EN_SHAPE.test(w)) shapedEn += 1;
  }
  // The shape of an unknown word ("insure", "approve") is weak: it decides only where no known word did. It never turns a
  // question that is otherwise plainly one language into a mixed one.
  if (!en && !sw) { en = shapedEn; sw = shapedSw; }
  if (!en && !sw) return 'unclassified';
  if (en && sw) return 'mixed';
  return en ? 'en' : 'sw';
}
export const QUESTION_LANGUAGES = Object.freeze(['en', 'sw', 'mixed', 'unclassified']);
