// Flexi AI-2D4 · the owner's working review direction for Kiswahili terminology (brief §5), in one place.
// A DIRECTION for the native reviewer. It approves nothing, and no generator uses it to write or replace Kiswahili:
// it only produces notes beside the entries concerned and a list of existing drafts that depart from it.

/** English term, the working Kiswahili term, standing, note for the reviewer. */
export const WORKING_TERMS = Object.freeze([
  { en: 'Membership', sw: 'Uanachama', standing: 'Retained', note: 'Same as the approved glossary.' },
  { en: 'FitFlex pass', sw: 'Pasi ya FitFlex', standing: 'Retained', note: 'The product is a "pasi". Do not introduce "kifurushi" for an existing FitFlex pass.' },
  { en: 'Gym pass', sw: 'Pasi ya gym', standing: 'Retained', note: 'A gym\'s own pass. "Gym" stays "gym" ("jimu" is not used).' },
  { en: 'Personal trainer', sw: 'Trainer Binafsi', standing: 'Retained', note: 'Decided in October 2026. Do not replace it with "Mkufunzi binafsi"; "kocha" is not used.' },
  { en: 'Training plan', sw: 'Mpango wa mazoezi', standing: 'Retained', note: 'Extends the glossary word "mpango".' },
  { en: 'Customer support', sw: 'Huduma kwa wateja', standing: 'Proposed, for native review', note: 'Contextual: "huduma" is also the word for amenities. The reviewer confirms the two cannot be confused in the sentences where they appear.' },
  { en: 'Gym amenities', sw: 'Huduma za gym', standing: 'Proposed, for native review', note: 'Contextual: see Customer support.' },
  { en: 'Refund', sw: 'Marejesho ya fedha', standing: 'Retained', note: 'The long form, everywhere. It must never label a deduction.' },
  { en: 'Rewards', sw: 'Zawadi', standing: 'Retained', note: '"tuzo" is not used. Rewards stays restricted for Flexi.' },
]);

/** Notes placed beside an English entry that uses a term. First match per line; several lines may apply. */
export const TERM_NOTES = Object.freeze([
  [/\bmembership\b/i, 'Membership: Uanachama'],
  [/\bfitflex pass(es)?\b/i, 'FitFlex pass: Pasi ya FitFlex (never "kifurushi")'],
  [/\bgym pass(es)?\b/i, 'Gym pass: Pasi ya gym'],
  [/\bpass(es)?\b/i, 'Pass: pasi (never "kifurushi")'],
  [/\b(personal )?trainers?\b/i, 'Personal trainer: Trainer Binafsi (never "mkufunzi" or "kocha")'],
  [/\btraining plans?\b/i, 'Training plan: Mpango wa mazoezi'],
  [/\bplans?\b/i, 'Plan: mpango'],
  [/\bsupport\b/i, 'Customer support: Huduma kwa wateja (proposed, contextual: native review)'],
  [/\bamenit(y|ies)\b/i, 'Gym amenities: Huduma za gym (proposed, contextual: native review)'],
  [/\brefund(s|ed)?\b/i, 'Refund: Marejesho ya fedha'],
  [/\brewards?\b/i, 'Rewards: Zawadi (never "tuzo")'],
  [/\bsubscription( package)?s?\b/i, 'Subscription: no working term was given. Do not use "kifurushi" where a FitFlex pass is meant; reviewer to flag'],
]);

/** Words the direction rules out, looked for in EXISTING Kiswahili drafts so the reviewer sees every exception. */
export const RULED_OUT = Object.freeze([
  [/\bmkufunzi\b|\bwakufunzi\b/i, '"mkufunzi": the retained term is "Trainer Binafsi"'],
  [/\bkocha\b|\bmakocha\b/i, '"kocha": the retained term is "Trainer Binafsi"'],
  [/\bkifurushi\b|\bvifurushi\b/i, '"kifurushi": a FitFlex pass is "pasi"'],
  [/\bjimu\b/i, '"jimu": the word is "gym"'],
  [/\btuzo\b/i, '"tuzo": rewards are "zawadi"'],
]);
/** Where a retained term's English appears but its Kiswahili does not appear in the draft. A prompt to look, not a verdict. */
export const EXPECTED = Object.freeze([
  [/\brefund(s|ed)?\b/i, /marejesho ya fedha/i, 'English says "refund"; the draft does not use "marejesho ya fedha"'],
  [/\bmembership\b/i, /uanachama/i, 'English says "membership"; the draft does not use "uanachama"'],
  [/\b(personal )?trainers?\b/i, /\btrainer\b/i, 'English says "trainer"; the draft does not use "Trainer"'],
  [/\bpass(es)?\b/i, /\bpasi\b/i, 'English says "pass"; the draft does not use "pasi"'],
  [/\brewards?\b/i, /zawadi/i, 'English says "reward"; the draft does not use "zawadi"'],
]);
/** Every departure of one existing draft from the direction. Empty when there is no draft. */
export function glossaryExceptions(en, sw) {
  if (!sw || !sw.trim()) return [];
  return [...RULED_OUT.filter(([re]) => re.test(sw)).map(([, note]) => `Uses ${note}`), ...EXPECTED.filter(([e, s]) => e.test(en) && !s.test(sw)).map(([, , note]) => note)];
}
