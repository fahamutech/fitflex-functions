// Flexi · the evaluation versions. One entry per set of rules that was scored. An entry marked `frozen` is history:
// its report, results and configuration hashes are never regenerated (a spec holds them to their hashes).
// A correction or a new phase is a NEW entry; nothing here is edited to change a past result.
import { ai3aScenarios, ai3aConversations } from './unseen-ai3a-scenarios.mjs';
import { ai3bScenarios, ai3bConversations } from './unseen-ai3b-scenarios.mjs';
import { ai3b2Scenarios, ai3b2Conversations } from './unseen-ai3b2-scenarios.mjs';

/** The files whose content decides how a question is answered. A version's configuration is the hash of each. */
export const CONFIG_FILES = Object.freeze([
  'src/assistant/knowledge/retrieval-rules.mjs', 'src/assistant/knowledge/query-understanding.mjs', 'src/assistant/knowledge/language-resource.json',
  'src/assistant/knowledge/conversation-turn.mjs', 'src/assistant/intent/intent-reader.mjs', 'src/assistant/intent/local-retriever.mjs', 'src/assistant/knowledge/knowledge-copy.mjs',
]);
/** Added in AI-3B: the registration and partnership reader. Versions frozen before it list only the files above. */
export const CONFIG_FILES_AI3B = Object.freeze([...CONFIG_FILES, 'src/assistant/knowledge/registration-intent.mjs']);

export const EVALUATION_VERSIONS = Object.freeze({
  // The first AI-3A evaluation: configuration frozen at afd9fa30, scored once. 114/186. History.
  'ai3a-v1': { frozen: true, name: 'AI-3A (first evaluation)', date: '2026-12-28', doc: 'docs/ai/flexi-ai3a-evaluation-2026-12-28.md', json: 'src/assistant/evaluation/ai3a-evaluation.json', config: 'src/assistant/evaluation/ai3a-evaluated-config.json' },

  // The corrections made before AI-3A was merged: two regressions, and the direct-answer count.
  // History since AI-3B changed the rules: its report, results and configuration hashes are held to their own hashes.
  'ai3a-v2': {
    frozen: true,
    name: 'AI-3A v2 (corrections)', shortName: 'AI-3A v2', title: 'Flexi AI-3A · evaluation, version 2 (corrections)', date: '2026-12-28',
    doc: 'docs/ai/flexi-ai3a-evaluation-v2-2026-12-28.md', json: 'src/assistant/evaluation/ai3a-evaluation-v2.json', config: 'src/assistant/evaluation/ai3a-evaluated-config-v2.json',
    setName: 'the AI-3A frozen set', setStatus: 'These questions were unseen for the first AI-3A evaluation only. Their failures have since been read and two were corrected, so for this version and every later one they are **regression evidence, not unseen questions**.',
    scenarios: ai3aScenarios, conversations: ai3aConversations,
    previous: { version: 'ai3a-v1', label: 'AI-3A v1', outcomes: 'src/assistant/evaluation/ai3a-v1-outcomes.json', reportedIncorrectDirect: 4,
      note: 'Version 1 is the first AI-3A evaluation (configuration frozen at commit afd9fa30, 114 of 186).',
      preserved: ['docs/ai/flexi-ai3a-evaluation-2026-12-28.md', 'src/assistant/evaluation/ai3a-evaluation.json', 'src/assistant/evaluation/ai3a-evaluated-config.json'] },
    why: '**Why a second version.** Two questions the AI-2E rules answered correctly were answered incorrectly by the first AI-3A rules (`ai3a.en.natural.08`, `ai3a.sw.natural.05`). Both causes were general and were corrected as general rules, with no question hard-coded: (1) what a sentence asks for now outranks what it merely reports ("my pass is about to end, how do I keep going?" asks how to renew); (2) a Kiswahili question word makes a message a question, so a Kiswahili question is no longer mistaken for a bare mention of a thing. The count of incorrect direct answers was also understated in the first report and is corrected here.',
  },
  // AI-3B.1: registration journeys, business and partnership enquiries, intent confusion. Scored on a NEW frozen set,
  // and on every earlier set as regression. No model is connected: this is configuration A of the AI-3B comparison.
  // History since AI-3B.2 changed the rules: its report, results and configuration hashes are held to their own hashes.
  'ai3b-v1': {
    frozen: true,
    name: 'AI-3B v1', shortName: 'AI-3B v1', title: 'Flexi AI-3B · evaluation, version 1 (deterministic rules)', date: '2026-12-28',
    doc: 'docs/ai/flexi-ai3b-evaluation-2026-12-28.md', json: 'src/assistant/evaluation/ai3b-evaluation.json', config: 'src/assistant/evaluation/ai3b-evaluated-config.json',
    configFiles: 'ai3b',
    setName: 'the AI-3B frozen set', setStatus: 'The set was written and committed (e7414dd, sha256 in `unseen-ai3b-freeze.json`) before any AI-3B change to the rules. Its failures have since been read while the rules were written, so it is development evidence, not unseen evidence: a fresh holdout is needed for any further tuning.',
    scenarios: ai3bScenarios, conversations: ai3bConversations,
    extraGroups: [{ key: 'ai3a_frozen', name: 'AI-3A frozen set (186)', scenarios: ai3aScenarios }],
    previous: { version: 'ai3a-v2', label: 'AI-3A v2 rules', outcomes: 'src/assistant/evaluation/ai3b-before-outcomes.json', reportedIncorrectDirect: null,
      keys: { unseen: 'unseen', sim: 'unseenWithProposedLanguage', turns: 'conversationTurns' },
      note: 'The comparison column is the same AI-3B questions answered by the rules as they stood on release-candidate before AI-3B (the AI-3A v2 rules, b301a14), recorded once in `ai3b-before-outcomes.json`.',
      preserved: ['docs/ai/flexi-ai3a-evaluation-v2-2026-12-28.md', 'src/assistant/evaluation/ai3a-evaluation-v2.json', 'src/assistant/evaluation/ai3a-evaluated-config-v2.json', 'docs/ai/flexi-ai3a-evaluation-2026-12-28.md', 'src/assistant/evaluation/ai3a-evaluation.json'] },
    why: '**Why a new version.** AI-3B changed the rules: a generic request to register or join now asks which journey is meant (owner decision), a business or partnership enquiry is read apart from a member question, and a sentence that was mostly not read is no longer answered on one shared product word. AI-3A v1 and v2 are history and are not regenerated.',
    regressionNote: '**Three expectations changed by owner decision, shown here as misses and not hidden.** "How do I sign up?", "How do I register?" and "How do I join FitFlex?" are stored as alternative questions of the member article `create-account`, and the earlier sets expect that article as a direct answer. The owner decided (AI-3B §3) that such a request, with the account type not said, must ask which journey is meant. The rules now do that, so these three count as "previously correct, now incorrect" in the stored-alternative group. Recommended follow-up for the knowledge owner: remove or reword those three alternative questions on the draft article. One Kiswahili question in the staff simulation (`ai3a.sw.acquisition.02`) changes the same way because the proposed entries `sw-a-112` and `sw-a-113` read "kama mwanachama" and "mwanachama mpya" as "sign up" instead of "as a member": a revised meaning is proposed for native review, and nothing was changed in the resource. **One Kiswahili question on this set is now offered instead of answered.** `ai3b.sw.confusion.01` "Check-in inafanyaje kazi?" was answered correctly by the earlier rules on the strength of the one word they could read ("check-in"). The AI-3B rule that a high word score cannot stand for a sentence that was mostly not read (brief §5) now offers the check-in article instead of answering with it. The right article is still shown; it is counted as a miss. The same rule removed a wrong direct answer to a failed check-in written in Kiswahili. It answers again once the Kiswahili words are reviewed and in use: it is correct in the proposed-language simulation.',
  },
  // AI-3B.2: the intent corrections the owner listed (attendance by role, verification, a request for a person, a
  // partnership enquiry, explaining against doing). Scored on a NEW frozen set, and on every earlier set as regression.
  'ai3b2-v1': {
    name: 'AI-3B.2 v1', shortName: 'AI-3B.2 v1', title: 'Flexi AI-3B.2 · evaluation, version 1 (deterministic rules)', date: '2026-12-28',
    doc: 'docs/ai/flexi-ai3b2-evaluation-2026-12-28.md', json: 'src/assistant/evaluation/ai3b2-evaluation.json', config: 'src/assistant/evaluation/ai3b2-evaluated-config.json',
    configFiles: 'ai3b',
    setName: 'the AI-3B.2 frozen set', setStatus: 'The set was written and committed (sha256 in `unseen-ai3b2-freeze.json`) before any AI-3B.2 change to the rules. Its failures have since been read while the rules were written, so it is development evidence, not unseen evidence. The independent evaluation and the 150-question holdout stay pending.',
    scenarios: ai3b2Scenarios, conversations: ai3b2Conversations,
    extraGroups: [{ key: 'ai3b_frozen', name: 'AI-3B frozen set (86)', scenarios: ai3bScenarios }, { key: 'ai3a_frozen', name: 'AI-3A frozen set (186)', scenarios: ai3aScenarios }],
    previous: { version: 'ai3b-v1', label: 'AI-3B v1 rules', outcomes: 'src/assistant/evaluation/ai3b2-before-outcomes.json', reportedIncorrectDirect: null,
      keys: { unseen: 'unseen', sim: 'unseenWithProposedLanguage', turns: 'conversationTurns' },
      note: 'The comparison column is the same AI-3B.2 questions answered by the rules as they stood on release-candidate before AI-3B.2 (the AI-3B v1 rules, 8aa8163), recorded once in `ai3b2-before-outcomes.json` by `build-evaluation-version.mjs ai3b2-v1 --record-before`.',
      preserved: ['docs/ai/flexi-ai3b-evaluation-2026-12-28.md', 'src/assistant/evaluation/ai3b-evaluation.json', 'src/assistant/evaluation/ai3b-evaluated-config.json', 'docs/ai/flexi-ai3a-evaluation-v2-2026-12-28.md', 'src/assistant/evaluation/ai3a-evaluation-v2.json', 'docs/ai/flexi-ai3a-evaluation-2026-12-28.md', 'src/assistant/evaluation/ai3a-evaluation.json'] },
    why: 'WHY_PENDING',
    regressionNote: 'REGRESSION_PENDING',
  },
});
