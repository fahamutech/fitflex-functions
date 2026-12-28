// Flexi AI-3B.1 · the ONE collection that could be sent to an external model in a later, separately approved trial.
//
// It holds two lists and nothing else:
//   candidates  for each draft article: its key, English title and English question. No answer text, no keywords,
//               no note, no status, no product, no audience.
//   questions   the engineering question sets (AI-3A and AI-3B), which are synthetic: written by the implementing
//               engineer, about no real person or account.
// It holds no member record, identifier, phone number, email address, payment reference, credential, account data,
// internal note or independent human question.
//
// OWNER DECISION NEEDED BEFORE ANY TRIAL: the candidate titles and questions are FitFlex's DRAFT article headings,
// which no one has approved for publication. The owner either approves sending exactly this collection (by its
// SHA-256, set as FLEXI_MODEL_PAYLOAD_SHA256 in the trial environment) or asks for neutral stand-in headings.
// Until a hash is set, the connector is shut (model-connector.mjs: no_approved_payload) and the lab sends nothing.
// AI-3B.1 sends nothing to any provider.
import { createHash } from 'node:crypto';
import { currentDrafts } from '../planning/knowledge-draft-source.mjs';
import { ai3aScenarios } from './unseen-ai3a-scenarios.mjs';
import { ai3bScenarios } from './unseen-ai3b-scenarios.mjs';

export const COLLECTION_NAME = 'flexi-synthetic-evaluation-collection';
export const COLLECTION_VERSION = 1;

export function syntheticCollection(drafts = currentDrafts()) {
  const candidates = drafts.map(a => ({ key: a.articleKey, title: a.en.title, question: a.en.question })).sort((x, y) => (x.key < y.key ? -1 : 1));
  const questions = [...ai3bScenarios(drafts), ...ai3aScenarios(drafts)].map(s => ({ id: s.id, language: s.language, role: s.role ?? null, text: s.text, expect: s.expect, accept: s.accept ?? [], scenario: s }));
  // Only what would be SENT is hashed: the candidate metadata and the question texts.
  const sent = { name: COLLECTION_NAME, version: COLLECTION_VERSION, candidates, questions: questions.map(q => q.text).sort() };
  const sha256 = createHash('sha256').update(JSON.stringify(sent)).digest('hex');
  return Object.freeze({ name: COLLECTION_NAME, version: COLLECTION_VERSION, sha256, candidates, questions,
    holds: { candidates: candidates.length, questions: questions.length, answerText: false, personalData: false, independentHumanQuestions: 0 },
    candidateOrigin: 'English title and question of each draft article. Draft headings, approved by no one for publication: sending them needs the owner\'s explicit approval of this hash.' });
}

/** True when what is about to be sent is exactly a question and candidates of the collection. */
export function withinCollection(collection, { question, candidates }) {
  const byKey = new Map(collection.candidates.map(c => [c.key, c]));
  return collection.questions.some(q => q.text === question)
    && Array.isArray(candidates) && candidates.every((c) => { const k = byKey.get(c?.key); return Boolean(k) && Object.keys(c).sort().join() === 'key,question,title' && k.title === c.title && k.question === c.question; });
}
