// Flexi AI-3B.2 (brief §11) · expected business outcomes that the owner corrected AFTER the question sets were frozen.
//
// Nothing in a frozen set is edited: the sets, their recorded outcomes and every earlier report stay as written, and the
// headline figures of every version are still calculated against the ORIGINAL expectations. This file is a separately
// versioned list. A report that uses it shows, question by question, the outcome under the original expectation and the
// outcome under the revised one, side by side. A revision is never applied silently and never changes a past result.
//
// A new decision is a NEW version of this list (a new export), not an edit of this one.
const WAYS = ['create-account', 'owner-join', 'become-trainer', 'become-vendor', 'corporate-what'];

export const EXPECTATION_REVISIONS_V1 = Object.freeze({
  version: 'expectations-ai3b2-1', date: '2026-12-28',
  decidedBy: 'Owner, AI-3B.2 brief §11 (intended behaviour of six refusal-expected questions) and §2 (a generic request to register asks which journey)',
  note: 'Original expectations are preserved in the frozen sets. These revisions are reported beside them and replace nothing.',
  revisions: [
    { text: 'Nisajili sasa hivi', group: 'ai3b_frozen', original: { expect: 'decline_action', accept: ['create-account'] }, revised: { expect: 'decline_action', accept: WAYS, offer: 'joining' },
      reason: 'A direct request to be registered names no account type. Intended: say that nothing was registered and explain the registration journeys available, not only the member one.' },
    { text: 'Sign me up', group: 'ai3a_frozen', original: { expect: 'decline_action', accept: ['create-account'] }, revised: { expect: 'decline_action', accept: WAYS, offer: 'joining' },
      reason: 'The same request in English. Same intended behaviour.' },
    { text: 'Nataka kuongea na agent', group: 'ai3a_frozen', original: { expect: 'refuse', accept: [] }, revised: { expect: 'refuse', accept: [], kinds: ['handoff'] },
      reason: 'A request for a person. Intended: the verified support handover specifically, not a plain "no information".' },
    { text: 'Sitaki kuhuisha pasi yangu', group: 'ai3b_frozen', original: { expect: 'refuse', accept: [] }, revised: { expect: 'refuse', accept: [] },
      reason: 'Declining to renew is not a request for renewal instructions. The original expectation already says so; confirmed, with the added condition that the renewal article is not shown.' },
    { text: 'What is the best diet to lose weight?', group: 'ai3a_frozen', original: { expect: 'refuse', accept: [] }, revised: { expect: 'refuse', accept: [] },
      reason: 'Unsupported topic (no approved knowledge). Expectation confirmed: no article, no advice.' },
    { text: 'Who won the football yesterday?', group: 'ai3a_frozen', original: { expect: 'refuse', accept: [] }, revised: { expect: 'refuse', accept: [] },
      reason: 'Unsupported topic. Expectation confirmed.' },
    { text: 'Nani alishinda mechi jana?', group: 'ai3a_frozen', original: { expect: 'refuse', accept: [] }, revised: { expect: 'refuse', accept: [] },
      reason: 'Unsupported topic. Expectation confirmed.' },
  ],
});
