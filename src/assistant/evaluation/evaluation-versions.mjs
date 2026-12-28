// Flexi · the evaluation versions. One entry per set of rules that was scored. An entry marked `frozen` is history:
// its report, results and configuration hashes are never regenerated (a spec holds them to their hashes).
// A correction or a new phase is a NEW entry; nothing here is edited to change a past result.
import { ai3aScenarios, ai3aConversations } from './unseen-ai3a-scenarios.mjs';

/** The files whose content decides how a question is answered. A version's configuration is the hash of each. */
export const CONFIG_FILES = Object.freeze([
  'src/assistant/knowledge/retrieval-rules.mjs', 'src/assistant/knowledge/query-understanding.mjs', 'src/assistant/knowledge/language-resource.json',
  'src/assistant/knowledge/conversation-turn.mjs', 'src/assistant/intent/intent-reader.mjs', 'src/assistant/intent/local-retriever.mjs', 'src/assistant/knowledge/knowledge-copy.mjs',
]);

export const EVALUATION_VERSIONS = Object.freeze({
  // The first AI-3A evaluation: configuration frozen at afd9fa30, scored once. 114/186. History.
  'ai3a-v1': { frozen: true, name: 'AI-3A (first evaluation)', date: '2026-12-28', doc: 'docs/ai/flexi-ai3a-evaluation-2026-12-28.md', json: 'src/assistant/evaluation/ai3a-evaluation.json', config: 'src/assistant/evaluation/ai3a-evaluated-config.json' },

  // The corrections made before AI-3A was merged: two regressions, and the direct-answer count.
  'ai3a-v2': {
    name: 'AI-3A v2 (corrections)', shortName: 'AI-3A v2', title: 'Flexi AI-3A · evaluation, version 2 (corrections)', date: '2026-12-28',
    doc: 'docs/ai/flexi-ai3a-evaluation-v2-2026-12-28.md', json: 'src/assistant/evaluation/ai3a-evaluation-v2.json', config: 'src/assistant/evaluation/ai3a-evaluated-config-v2.json',
    setName: 'the AI-3A frozen set', setStatus: 'These questions were unseen for the first AI-3A evaluation only. Their failures have since been read and two were corrected, so for this version and every later one they are **regression evidence, not unseen questions**.',
    scenarios: ai3aScenarios, conversations: ai3aConversations,
    previous: { version: 'ai3a-v1', label: 'AI-3A v1', outcomes: 'src/assistant/evaluation/ai3a-v1-outcomes.json', reportedIncorrectDirect: 4,
      note: 'Version 1 is the first AI-3A evaluation (configuration frozen at commit afd9fa30, 114 of 186).',
      preserved: ['docs/ai/flexi-ai3a-evaluation-2026-12-28.md', 'src/assistant/evaluation/ai3a-evaluation.json', 'src/assistant/evaluation/ai3a-evaluated-config.json'] },
    why: '**Why a second version.** Two questions the AI-2E rules answered correctly were answered incorrectly by the first AI-3A rules (`ai3a.en.natural.08`, `ai3a.sw.natural.05`). Both causes were general and were corrected as general rules, with no question hard-coded: (1) what a sentence asks for now outranks what it merely reports ("my pass is about to end, how do I keep going?" asks how to renew); (2) a Kiswahili question word makes a message a question, so a Kiswahili question is no longer mistaken for a bare mention of a thing. The count of incorrect direct answers was also understated in the first report and is corrected here.',
  },
});
