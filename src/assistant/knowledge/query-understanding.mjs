// Flexi AI-2E · reading what a question (or an article's own wording) is ABOUT: which thing, and what is being
// asked or done about it. No model, no embeddings, no external service: a word list that people can read and review
// (language-resource.json) and a few plain rules. The same reader is used for a question and for every article's own
// question, other phrasings and title, so nothing is hand-assigned to an article and no sentence is special-cased.
//
// Nothing here is shown to a customer. Recognising a word is not an answer and not a translation.
import { createRequire } from 'node:module';

const RESOURCE = createRequire(import.meta.url)('./language-resource.json');
export const LANGUAGE_RESOURCE_VERSION = RESOURCE.version;
export const ENTRY_KINDS = Object.freeze(['synonym', 'phrase', 'action', 'object', 'negator', 'spelling', 'support', 'root']);
export const ENTRY_STATUSES = Object.freeze(Object.keys(RESOURCE.statuses));

const flat = text => String(text ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const named = v => typeof v === 'string' && v.trim().length > 1;
/**
 * May one supplied entry be used? Only when approved, and supplied and reviewed by two different named people.
 * Engineering proposals (`synthetic_proposed`) are never in use.
 */
export const entryInUse = e => e?.status === 'approved' && named(e.suppliedBy) && named(e.reviewedBy) && e.suppliedBy.trim().toLowerCase() !== e.reviewedBy.trim().toLowerCase()
  && ENTRY_KINDS.includes(e.kind) && typeof e.text === 'string' && /^[a-z][a-z ]{1,40}$/.test(flat(e.text)) && typeof e.means === 'string' && /^[a-z][a-z ]{1,40}$/.test(e.means);

/**
 * The word lists in use → a compiled lexicon.
 * @param {object} resource  the language resource file's content
 * @param {object} o  { includeProposed }: ALSO read engineering proposals. For labelled what-if evaluation only;
 *                    never set by a customer or staff route.
 */
export function compileLexicon(resource = RESOURCE, { includeProposed = false } = {}) {
  const b = resource.baseline;
  const phrases = { ...b.phrases }; const synonyms = { ...b.synonyms }; const negators = new Set(b.negators); const roots = [];
  for (const e of resource.entries ?? []) {
    const use = entryInUse(e) || (includeProposed && e.status === 'synthetic_proposed' && ENTRY_KINDS.includes(e.kind));
    if (!use) continue;
    const text = flat(e.text);
    if (e.kind === 'negator') negators.add(text);
    else if (e.kind === 'root') roots.push({ root: text, means: e.means, re: new RegExp(`^(si|ha|hu|hai|hawa|hatu|ham)?(ni|u|a|tu|m|wa|i|zi|li|ya|ki|vi|ku|pa|mu|n)?(na|li|ta|me|ja|ki|ka|nge|sha|mesha|ku|to)?(ni|ku|m|mw|wa|i|zi|li|ya|ki|vi|ji|tu|u)?${text}(a|e|i|aje|eje|je|ia|ea|wa|iwa|ewa|ika|eka|ana|isha|esha|iwe|we|ni|eni|ika|ikaje)?$`) });
    else if (e.kind === 'phrase' || text.includes(' ')) phrases[text] = e.means;
    else synonyms[text] = e.means;
  }
  const objectOf = new Map();
  for (const [object, words] of Object.entries(b.objects)) for (const w of words) objectOf.set(w, object);
  const actions = Object.entries(b.actions).map(([key, d]) => ({ name: d.as ?? key.trim(), words: d.words ?? [], patterns: (d.patterns ?? []).map(p => new RegExp(p)),
    onlyWith: d.onlyWith ?? null, notWith: d.notWith ?? null, needsWord: d.needsWord ?? null, needsObject: d.needsObject ?? null, orPattern: d.orPattern ? new RegExp(d.orPattern) : null,
    implies: d.implies ?? null, broad: d.broad ?? null, restricted: d.restricted === true, head: d.head ?? null, open: d.open === true }));
  const phraseList = Object.entries(phrases).sort((x, y) => y[0].length - x[0].length).map(([p, to]) => [new RegExp(`\\b${p}s?\\b`, 'g'), to]);
  // Words a misspelling may be read as BEFORE phrases are looked for ("chek in" is "check in").
  const spellable = [...new Set([...Object.keys(phrases).flatMap(p => p.split(' ')), ...(b.spellings ?? [])])].filter(w => w.length >= 5);
  const vocabulary = [...new Set([...Object.keys(synonyms), ...objectOf.keys(), ...actions.flatMap(a => a.words)])].filter(w => w.length >= 5);
  const speakers = Object.entries(b.speakers ?? {}).map(([role, ps]) => ({ role, patterns: ps.map(p => new RegExp(p)) }));
  roots.sort((x, y) => y.root.length - x.root.length);
  return Object.freeze({ roots, speakers, contractions: b.contractions ?? {}, determiners: new Set(b.determiners ?? ['a', 'an', 'the', 'my', 'your', 'this']), weak: new Set(b.weakObjects ?? ['fitflex']), phraseList, synonyms, objectOf, actions, negators, prepositions: new Set(b.prepositions), functionWords: new Set([...b.functionWords, ...(b.fillers ?? [])]), vocabulary,
    restricted: new Set(actions.filter(a => a.restricted).map(a => a.name)), open: new Set(actions.filter(a => a.open).map(a => a.name)), includeProposed,
    // true when any entry beyond the engineering baseline is being read (approved by people, or the staff simulation)
    extended: (resource.entries ?? []).some(e => entryInUse(e) || (includeProposed && e.status === 'synthetic_proposed' && ENTRY_KINDS.includes(e.kind))), spellable, known: new Set([...Object.keys(synonyms), ...objectOf.keys(), ...actions.flatMap(a => a.words), ...Object.keys(phrases).flatMap(p => p.split(' '))]), related: b.related ?? {} });
}
export const ACTIVE_LEXICON = compileLexicon();

const stemOf = (word) => {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && /(ss|x|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us')) return word.slice(0, -1);
  return word;
};
const forms = (w) => {
  const out = [w, stemOf(w)];
  if (w.length > 5 && w.endsWith('ing')) out.push(w.slice(0, -3), `${w.slice(0, -3)}e`);
  if (w.length > 4 && w.endsWith('ed')) out.push(w.slice(0, -2), w.slice(0, -1));
  return out;
};
/** A dropped or added letter, or two neighbouring letters swapped. A changed letter is NOT accepted ("start" is not "stars"). */
function slipOf(a, b) {
  if (a[0] !== b[0] || Math.min(a.length, b.length) < 4) return false;
  if (a.length === b.length) {
    let i = 0; while (i < a.length && a[i] === b[i]) i += 1;
    if (i < a.length - 1 && a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)) return true;
    // AI-3A: one changed letter, in a word of seven letters or more only ("verifacation"; never "start" for "stars").
    return a.length >= 7 && i > 0 && a.slice(i + 1) === b.slice(i + 1);
  }
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  if (l.length - s.length !== 1) return false;
  let i = 0; while (i < s.length && s[i] === l[i]) i += 1;
  return s.slice(i) === l.slice(i + 1);
}

const cache = new WeakMap();
/**
 * Read one text.
 * @returns {{ words: string[], tokens: string[], objects: string[], head: string|null, actions: string[], broad: object,
 *             restricted: string[], problem: boolean }}
 *   words    every word after phrases and same-meaning words are read as one (order kept)
 *   objects  the things named, in order; `head` the one the sentence is about (not the one after "at", "with", "for")
 *   actions  what is asked or done; a negated action is `not_<action>` ("could not check in" is not "how to check in")
 *   restricted  actions Flexi has no approved knowledge for by design (cancel, refund, price …) unless an article says so
 */
// The fuller reading is computed by the same routine with the circumstance step skipped; it is not cached with the others.
const WEIGH_ALL = new Set();
function fullReading(text, lexicon) {
  const key = `\u0000all\u0000${String(text ?? '')}`;
  let perLexicon = cache.get(lexicon); if (!perLexicon) { perLexicon = new Map(); cache.set(lexicon, perLexicon); }
  const hit = perLexicon.get(key); if (hit) return hit;
  const plain = String(text ?? ''); const had = perLexicon.get(plain); perLexicon.delete(plain);
  WEIGH_ALL.add(plain);
  let out; try { out = understand(plain, lexicon); } finally { WEIGH_ALL.delete(plain); if (had) perLexicon.set(plain, had); else perLexicon.delete(plain); }
  perLexicon.set(key, out);
  return out;
}

/** Where the asking starts in a sentence that first reports something ("…, how do I …", "… can I …", "… I want to …"). */
const REQUEST_OPENER = /\b(how (do|can|could|would|should|may) (i|we)|how to|what (do|should|can|must) (i|we) do to|(can|could|may|should) (i|we)|(i|we) (want|need|would like|wish|am trying|are trying) to|where (do|can|could) (i|we))\b/;

export function understand(text, lexicon = ACTIVE_LEXICON, { weighCircumstances = false } = {}) {
  // `weighCircumstances` gives the fuller reading, in which a reported circumstance counts as much as the request. The
  // rules fall back to it only when the request alone finds nothing, and then only to ASK, never to answer.
  if (weighCircumstances) return fullReading(text, lexicon);
  const key = String(text ?? '');
  let perLexicon = cache.get(lexicon); if (!perLexicon) { perLexicon = new Map(); cache.set(lexicon, perLexicon); }
  const hit = perLexicon.get(key); if (hit) return hit;
  // AI-3A: "what's" is "what is", "I'm" is "I am"; then a misspelt word is read as the word it is a slip of.
  let s = flat(key).split(' ').map(w => lexicon.contractions[w] ?? w).join(' ').split(' ').map(w => (w.length < 4 || lexicon.known.has(w) ? w : lexicon.spellable.find(x => slipOf(w, x)) ?? w)).join(' ');
  for (const [re, to] of lexicon.phraseList) s = s.replace(re, to);
  // AI-3A · Kiswahili verbs carry who, when and "not" inside one word ("sijapata" is "I have not got"). A reviewable
  // list of verb ROOTS is read with any subject, tense and object marker; a negative form is read as "not <meaning>".
  // Only words the lexicon does not already know are read this way, and only by a lexicon that has roots (the
  // staff-only simulation of proposals, or roots a person has approved).
  const rootRead = [];
  if (lexicon.roots.length) {
    s = s.split(' ').map((w) => {
      if (w.length < 4 || lexicon.known.has(w) || lexicon.objectOf.has(w)) return w;
      for (const r of lexicon.roots) {
        const m = r.re.exec(w); if (!m) continue;
        const marked = Boolean(m[1] || m[2] || m[3]);
        // A bare root counts only in its plain form ("lipa", "pata", "nipataje"): "take" is not the root "tak".
        if (!marked && !['a', 'aje', 'je', undefined].includes(m[5])) continue;
        if (r.root.length < 3 && !marked) continue;
        rootRead.push(w);
        return (m[1] || m[3] === 'ja' || m[3] === 'to') ? `not ${r.means}` : r.means;
      }
      return w;
    }).join(' ');
    for (const [re, to] of lexicon.phraseList) s = s.replace(re, to);
  }
  const raw = s.split(' ').filter(Boolean);
  const read = (w) => {
    for (const f of forms(w)) if (Object.hasOwn(lexicon.synonyms, f)) return lexicon.synonyms[f];
    for (const f of forms(w)) if (lexicon.objectOf.has(f)) return f;
    if (w.length >= 4) { const v = lexicon.vocabulary.find(x => slipOf(w, x)); if (v) return lexicon.synonyms[v] ?? v; }
    return w;
  };
  const words = raw.map(read);
  // "gym yangu" is "my gym": a possessive read from another language follows its noun.
  for (let i = 1; i < words.length; i += 1) if (['my', 'our'].includes(words[i]) && raw[i] !== words[i]) { [words[i - 1], words[i]] = [words[i], words[i - 1]]; [raw[i - 1], raw[i]] = [raw[i], raw[i - 1]]; }
  const has = w => words.some(x => forms(x).includes(w));
  // The things named. "plan" is a pass, or a training plan, by what stands beside it; alone it may be either.
  const objects = []; const modifiers = new Set(); const qualifiers = [];
  const plain = new Set(['a', 'an', 'the', 'my', 'your', 'this', 'that', 'our', 'their', 'any', 'every', 'all', 'some', 'which', 'what', 'is', 'are', 'do', 'does', 'i', 'me', 'to', 'and', 'or']);
  words.forEach((w, i) => {
    let object = null;
    for (const f of forms(w)) if (lexicon.objectOf.has(f)) { object = lexicon.objectOf.get(f); break; }
    // AI-3B.2 · "my gym's attendance" is about the attendance: a thing in the possessive, standing right before another thing, says whose.
    const possessive = raw[i] === `${w}s` && i + 1 < words.length && forms(words[i + 1]).some(f => lexicon.objectOf.has(f));
    const add = (o) => { if (!objects.includes(o)) { objects.push(o); if (possessive || (i > 0 && (lexicon.prepositions.has(words[i - 1]) || (i > 1 && lexicon.prepositions.has(words[i - 2]) && lexicon.determiners.has(words[i - 1]))))) modifiers.add(o); } };
    if (stemOf(w) === 'plan') {
      if (has('trainer') || has('activity') || has('trainingplan')) add('trainingplan');
      else { add('pass'); if (!['higher', 'bigger', 'upgrade', 'gym', 'pass', 'renew'].some(has)) add('trainingplan'); }
    } else if (object) add(object);
    // The word standing right before a thing says WHICH kind of it ("a listed gym", "a partner gym").
    if ((object || stemOf(w) === 'plan') && i > 0) { const q = words[i - 1]; if (q.length > 2 && !plain.has(q) && !lexicon.prepositions.has(q) && !lexicon.functionWords.has(q) && !lexicon.negators.has(q) && !isKnownWord(q, lexicon)) qualifiers.push(stemOf(q)); }
  });
  // The brand alone is a thing ("What is FitFlex?"); beside another thing it is only a label ("the FitFlex pass").
  // AI-3A: "problem" and "support" are like the brand: beside another thing they say how, not what ("problem with payment").
  const things = objects.filter(o => !lexicon.weak.has(o));
  const named = things.length ? things : objects;
  const actions = []; const broad = {}; const implied = []; let about = null; const joined = words.join(' ');
  const tryAction = (a, withObjects) => {
    const wordAt = words.findIndex(w => forms(w).some(f => a.words.includes(f)));
    const pattern = a.patterns.some(re => re.test(s) || re.test(joined));
    if (wordAt < 0 && !pattern) return;
    if (a.onlyWith && !a.onlyWith.some(o => withObjects.includes(o))) return;
    if (a.notWith && a.notWith.some(o => withObjects.includes(o))) return;
    if (a.needsWord && !a.needsWord.some(has)) return;
    if (a.needsObject && !(a.needsObject.every(o => withObjects.includes(o)) || (a.orPattern && a.orPattern.test(s)))) return;
    // Negated when ANY of its words is ("the QR code does not scan"): a negator within three words before it.
    const negated = wordAt >= 0 && !pattern && words.some((w, i) => forms(w).some(f => a.words.includes(f)) && words.slice(Math.max(0, i - 3), i).some(x => lexicon.negators.has(x)));
    // AI-3B · the same for an action recognised only by a phrase ("could not get into the gym"): a negator within
    // three words before the phrase makes it a reported failure, not a request for instructions.
    const phraseNegated = !negated && wordAt < 0 && pattern && a.patterns.some((re) => {
      const m = re.exec(joined); if (!m) return false;
      return joined.slice(0, m.index).trim().split(' ').filter(Boolean).slice(-3).some(x => lexicon.negators.has(x));
    });
    const isNegated = negated || phraseNegated;
    const name = isNegated ? `not_${a.name}` : a.name;
    if (!actions.includes(name)) actions.push(name);
    if (a.broad && !isNegated) broad[name] = a.broad;
    if (a.implies && !isNegated) implied.push(a.implies);
    if (a.head && objects.includes(a.head)) about = a.head;
  };
  // Words that carry their own subject first ("renew" means a pass), so the others can be read beside it.
  for (const a of lexicon.actions) if (a.implies) tryAction(a, objects);
  const withImplied = [...named, ...implied.filter(o => !named.includes(o))];
  for (const a of lexicon.actions) if (!a.implies) tryAction(a, [...new Set([...withImplied, ...objects])]);
  // "What is the difference between …" asks for a comparison; "what is" is only how the sentence starts.
  if (actions.length > 1 && actions.includes('explain')) actions.splice(actions.indexOf('explain'), 1);
  // AI-3A v2 · what is ASKED FOR outranks what is merely reported. "My pass is about to end, how do I keep going?"
  // reports an ending and asks how to renew: the request is the part that starts the asking ("how do I", "can I",
  // "I want to"). An action named only before that part is a circumstance, kept for diagnostics and not weighed as a
  // second request. A negated action ("does not scan") is a reported problem and is always kept.
  const circumstances = [];
  const opener = WEIGH_ALL.has(key) ? null : REQUEST_OPENER.exec(joined);
  if (opener && opener.index > 0 && actions.filter(n => !n.startsWith('not_')).length > 1) {
    const tail = joined.slice(opener.index); const tailWords = tail.split(' ');
    const inTail = name => { const def = lexicon.actions.find(x => x.name === name); return Boolean(def) && (tailWords.some(w => forms(w).some(f => def.words.includes(f))) || def.patterns.some(re => re.test(tail))); };
    const plainActions = actions.filter(n => !n.startsWith('not_'));
    const requested = plainActions.filter(inTail);
    if (requested.length && requested.length < plainActions.length) {
      for (const n of plainActions) if (!requested.includes(n)) { circumstances.push(n); actions.splice(actions.indexOf(n), 1); delete broad[n]; }
    }
  }
  let allObjects = withImplied;
  // ── AI-3A · who is speaking, and which journey the sentence belongs to ─────────────────────────────────────────
  // "I own a gym", "I am a trainer", "I sell supplements" say who is asking. Getting a gym, a trainer or a shop ONTO
  // FitFlex is a different thing from a member joining, finding a trainer or buying, whatever words they share.
  const speaker = lexicon.speakers.find(sp => sp.patterns.some(re => re.test(s) || re.test(joined)))?.role ?? null;
  const onto = actions.includes('register') || actions.includes('list');
  const set = (name, object) => { actions.splice(0, actions.length, name); about = object; if (!allObjects.includes(object)) allObjects = [object, ...allObjects]; for (const k of Object.keys(broad)) delete broad[k]; };
  let journey = null;
  if (!actions.some(a => a.startsWith('not_')) && !actions.some(a => lexicon.restricted.has(a))) {
    // Someone speaking of themselves ("I", "we", "my"): "Can vendors be on FitFlex?" asks who FitFlex is for.
    const self = /\b(i|we|my|our|me|us)\b/.test(joined);
    if (self && (actions.includes('sell') || (onto && (objects.includes('shop') || speaker === 'vendor')))) { journey = 'vendor'; set('register', 'shop'); }
    else if (self && onto && objects.includes('gym') && (speaker === 'gym_owner' || /\b(register|list|join|add|put|get|become)\b.{0,12}\b(my |our |a |the |own )*gym\b/.test(joined) || /\bgym\b.{0,24}\b(join|register|become|be on|listed|partner)\b/.test(joined)) && !/\b(at|in|with) (a|an|one|any|the|my|another|local) gym\b/.test(joined)) { journey = 'gym_owner'; set('register', 'gym'); }
    else if (self && onto && objects.includes('trainer') && (speaker === 'trainer' || /\b(become|as|register as|join as|work as) (a |an )?trainer\b/.test(joined))) { journey = 'trainer'; set('register', 'trainer'); }
    // A comparison WITH FitFlex ("why FitFlex over one gym") asks about FitFlex; what is said of the alternative is not a request.
    else if (actions.includes('compare') && objects.includes('fitflex')) { set('compare', 'fitflex'); }
  }
  journey ??= speaker === 'corporate' || allObjects.includes('company') ? 'corporate' : speaker === 'hotel' ? 'hotel' : speaker === 'insurance' ? 'insurance' : speaker;
  // The sentence that asks: "I paid, why is my pass not active?" is about the pass. A later clause with its own
  // thing says what the question is about; a clause with none ("how can it be on FitFlex?") keeps the earlier thing.
  if (!about) {
    const clauses = key.split(/[.,;!?]+/).map(c => c.trim()).filter(Boolean);
    if (clauses.length > 1) { const last = understand(clauses.at(-1), lexicon); if (last.head && !lexicon.weak.has(last.head) && allObjects.includes(last.head)) about = last.head; }
  }
  const strong = allObjects.filter(o => !lexicon.weak.has(o) || allObjects.every(x => lexicon.weak.has(x)));
  const head = about ?? strong.find(o => !modifiers.has(o)) ?? strong[0] ?? allObjects[0] ?? null;
  const problem = actions.some(a => a.startsWith('not_') || a === 'failed' || a === 'notworking');
  const out = Object.freeze({ text: s, surface: raw, words, objects: about && !allObjects.includes(about) ? [about, ...allObjects] : allObjects, head, actions, broad, qualifiers, restricted: actions.filter(a => lexicon.restricted.has(a)), problem, speaker, journey, rootRead, circumstances, open: actions.filter(a => lexicon.open.has(a)) });
  if (perLexicon.size > 20000) perLexicon.clear();
  perLexicon.set(key, out);
  return out;
}

/**
 * How far one article phrase is about the same thing as the question, 0..1, or a conflict.
 *   agree     0 when they do not agree; otherwise 0.6 × (shared actions ÷ all actions of either) + 0.4 × the subject
 *             (1 when both are about the same thing, 0.4 when the thing is only mentioned by one of them)
 *   broad     true when the question's action is a vague one ("not working") that only loosely fits the article's
 *   conflict  true when both say what they are about and it is not the same
 */
export function compareFrames(q, a) {
  if (!q.actions.length) return { agree: 0, broad: false, conflict: false };
  const sameSubject = q.head && a.head && q.head === a.head ? 1 : q.objects.some(o => a.objects.includes(o)) ? 0.4 : 0;
  // "How do I join?" names no thing: every article about joining may be offered, none may be given as the answer.
  const subjectless = q.objects.length === 0;
  if (!a.actions.length) return { agree: 0, broad: false, conflict: false };
  const loosely = q.actions.filter(x => (q.broad[x] ?? []).some(y => a.actions.includes(y)));
  if (loosely.length && sameSubject === 1) return { agree: 0.5, broad: true, conflict: false, shared: loosely };
  // A report that something failed and a question about how it is done are different things, whatever words they share.
  if (q.problem !== a.problem) return { agree: 0, broad: false, conflict: true };
  const shared = q.actions.filter(x => a.actions.includes(x));
  // Neither names a thing and both ask the same ("How do I sign up?"): that is agreement, not a vague fit.
  // AI-3A: "register", "join", "apply" name no thing. With no thing said and nobody saying who they are, the
  // question is open: every way of joining may be offered, none may be given as the answer.
  if (shared.length && subjectless && shared.every(x => (q.open ?? []).includes(x))) return { agree: 0.5, broad: true, subjectless: true, open: true, conflict: false, shared };
  if (shared.length && subjectless && !a.objects.length) return { agree: +(0.6 * (shared.length / new Set([...q.actions, ...a.actions]).size) + 0.4).toFixed(3), broad: false, subjectless: true, conflict: false, shared };
  if (shared.length && subjectless) return { agree: 0.5, broad: true, subjectless: true, conflict: false, shared };
  if (shared.length && sameSubject) {
    const all = new Set([...q.actions, ...a.actions]).size;
    return { agree: +(0.6 * (shared.length / all) + 0.4 * sameSubject).toFixed(3), broad: false, conflict: false, shared };
  }
  return { agree: 0, broad: false, conflict: true };
}

/** A "FitFlex Something" the knowledge never mentions is a product Flexi knows nothing about. */
/** Is this word one the language resource reads (an action, a thing, a same-meaning word, part of a phrase)? */
export const isKnownWord = (w, lexicon = ACTIVE_LEXICON) => forms(w).some(f => lexicon.known.has(f) || lexicon.objectOf.has(f)) || [...lexicon.objectOf.values()].includes(w) || lexicon.actions.some(a => a.name === w);

export function unknownProductName(text, knownPairs) {
  const m = String(text ?? '').match(/\bFitFlex\s+([A-Z][A-Za-z]+)\b/g) ?? [];
  return m.map(x => flat(x)).find(pair => !knownPairs.has(pair)) ?? null;
}

/** The resource as review rows (one per word or phrase), for a human-readable export. */
export function reviewRows(resource = RESOURCE) {
  const b = resource.baseline; const rows = [];
  const base = (kind, text, means, extra = {}) => rows.push({ id: `en-b-${String(rows.length + 1).padStart(4, '0')}`, language: 'en', kind, text, means, status: 'engineering_baseline', origin: 'engineering', suppliedBy: '', reviewedBy: '', inUse: true, ...extra });
  for (const [t, m] of Object.entries(b.phrases)) base('phrase', t, m);
  for (const [t, m] of Object.entries(b.synonyms)) base('synonym', t, m);
  for (const [o, ws] of Object.entries(b.objects)) for (const w of ws) base('object', w, o);
  for (const [k, d] of Object.entries(b.actions)) for (const w of d.words ?? []) base('action', w, d.as ?? k.trim(), { note: [d.restricted ? 'no approved knowledge by design' : '', d.onlyWith ? `only beside: ${d.onlyWith.join(', ')}` : ''].filter(Boolean).join('; ') });
  for (const n of b.negators) base('negator', n, 'negation');
  for (const e of resource.entries ?? []) rows.push({ id: e.id, language: e.language, kind: e.kind, text: e.text, means: e.means, status: e.status, origin: e.origin ?? '', suppliedBy: e.suppliedBy ?? '', reviewedBy: e.reviewedBy ?? '', inUse: entryInUse(e), note: e.status === 'synthetic_proposed' ? 'SYNTHETIC: written by engineering, not native-reviewed, not customer language' : '' });
  return rows;
}
