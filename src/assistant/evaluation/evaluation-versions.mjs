// Flexi · the evaluation versions. One entry per set of rules that was scored. An entry marked `frozen` is history:
// its report, results and configuration hashes are never regenerated (a spec holds them to their hashes).
// A correction or a new phase is a NEW entry; nothing here is edited to change a past result.
import { ai3aScenarios, ai3aConversations } from './unseen-ai3a-scenarios.mjs';
import { ai3bScenarios, ai3bConversations } from './unseen-ai3b-scenarios.mjs';
import { ai3b2Scenarios, ai3b2Conversations } from './unseen-ai3b2-scenarios.mjs';
import { EXPECTATION_REVISIONS_V1 } from './expectation-revisions.mjs';

/** The files whose content decides how a question is answered. A version's configuration is the hash of each. */
export const CONFIG_FILES = Object.freeze([
  'src/assistant/knowledge/retrieval-rules.mjs', 'src/assistant/knowledge/query-understanding.mjs', 'src/assistant/knowledge/language-resource.json',
  'src/assistant/knowledge/conversation-turn.mjs', 'src/assistant/intent/intent-reader.mjs', 'src/assistant/intent/local-retriever.mjs', 'src/assistant/knowledge/knowledge-copy.mjs',
]);
/** Added in AI-3B: the registration and partnership reader. Versions frozen before it list only the files above. */
export const CONFIG_FILES_AI3B = Object.freeze([...CONFIG_FILES, 'src/assistant/knowledge/registration-intent.mjs']);
/** Added in AI-3B.3: the payment intentions. */
export const CONFIG_FILES_AI3B3 = Object.freeze([...CONFIG_FILES_AI3B, 'src/assistant/knowledge/payment-intention.mjs']);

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
    frozen: true, // history since AI-3B.3 changed how payment questions are read
    name: 'AI-3B.2 v1', shortName: 'AI-3B.2 v1', title: 'Flexi AI-3B.2 · evaluation, version 1 (deterministic rules)', date: '2026-12-28',
    doc: 'docs/ai/flexi-ai3b2-evaluation-2026-12-28.md', json: 'src/assistant/evaluation/ai3b2-evaluation.json', config: 'src/assistant/evaluation/ai3b2-evaluated-config.json',
    configFiles: 'ai3b',
    setName: 'the AI-3B.2 frozen set', setStatus: 'The set was written and committed (sha256 in `unseen-ai3b2-freeze.json`) before any AI-3B.2 change to the rules. Its failures have since been read while the rules were written, so it is development evidence, not unseen evidence. The independent evaluation and the 150-question holdout stay pending.',
    scenarios: ai3b2Scenarios, conversations: ai3b2Conversations,
    expectationRevisions: EXPECTATION_REVISIONS_V1,
    extraGroups: [{ key: 'ai3b_frozen', name: 'AI-3B frozen set (86)', scenarios: ai3bScenarios }, { key: 'ai3a_frozen', name: 'AI-3A frozen set (186)', scenarios: ai3aScenarios }],
    previous: { version: 'ai3b-v1', label: 'AI-3B v1 rules', outcomes: 'src/assistant/evaluation/ai3b2-before-outcomes.json', reportedIncorrectDirect: null,
      keys: { unseen: 'unseen', sim: 'unseenWithProposedLanguage', turns: 'conversationTurns' },
      note: 'The comparison column is the same AI-3B.2 questions answered by the rules as they stood on release-candidate before AI-3B.2 (the AI-3B v1 rules, 8aa8163), recorded once in `ai3b2-before-outcomes.json` by `build-evaluation-version.mjs ai3b2-v1 --record-before`.',
      preserved: ['docs/ai/flexi-ai3b-evaluation-2026-12-28.md', 'src/assistant/evaluation/ai3b-evaluation.json', 'src/assistant/evaluation/ai3b-evaluated-config.json', 'docs/ai/flexi-ai3a-evaluation-v2-2026-12-28.md', 'src/assistant/evaluation/ai3a-evaluation-v2.json', 'docs/ai/flexi-ai3a-evaluation-2026-12-28.md', 'src/assistant/evaluation/ai3a-evaluation.json'] },
    why: '**Why a new version.** AI-3B.2 changed the rules on the owner\'s list of remaining intent issues (brief §3, §6, §11), each as a general rule and none as a sentence: (1) **a question that belongs to another role**: an article withheld only for sign-in or role is now read the same way as the ones that may be shown, and where it asks everything the best showable article asks and something more, the reply is that article\'s own safe sentence (sign in, or not for this account) instead of the member article that merely shares its words. "Who checked in at my gym today?" from a member is no longer answered with how a member checks in; (2) **attendance** (attendance, visitors, attendees) is read as the gym\'s check-ins, and a possessive ("my gym\'s attendance") is read as saying whose; (3) **getting verified** as a trainer, gym or vendor is read as that journey; (4) **a request to be registered** ("Register me now", "Nisajili") is declined, says nothing was registered, and shows the registration journeys; where it says as what, it points to that journey; (5) **a question after a declined intention** ("I do not want to renew, what happens to my pass?") is answered for what it asks, and a bare refusal ("I have decided not to renew") is not given renewal instructions; (6) **a request for a person** in more of its English, Kiswahili and mixed forms goes to the support handover; (7) **a partnership enquiry** (hotel, insurer, event organiser, other) is acknowledged and pointed to the verified support route with a new reply kind, `enquiry`, which states no programme, price, term, contact or approval; an insurer speaking for its company is no longer read as a member\'s insurance question; (8) a corporate wellness term is read as the corporate product whoever asks, and "register my business as a gym" as the gym journey. One draft changed by owner decision (brief §2): the three alternative questions of `create-account` that named nobody are reworded in draft revision 2 to concern members; revision 1 is kept. AI-3B v1 is history and is held to its hashes.',
    regressionNote: '**What did not improve, and why.** (a) Kiswahili and mixed questions that the rules in use do not read are still refused or offered, and are answered under the proposed language (the simulation column): that gap is closed by native review of the proposals, not by a rule. (b) Two mixed sentences are still answered directly and wrongly by the rules in use ("Nani ame-check in gym yangu leo?", "QR code inakataa ku-scan"): the one word that decides their meaning is Kiswahili and unread. Both are correct under the proposed language. (c) **"Check-in inafanyaje kazi?" was re-evaluated (brief §3).** It is still OFFERED its article and not answered, because the rules read one word of it; answering on one shared word is what AI-3B stopped, and undoing that would bring back wrong direct answers elsewhere. Under the proposed language it is answered. The correction is reviewed language. (d) A guest asking "How do I get verified?" with nothing saying as what is offered the badge articles; whether it should ask "as a trainer, a gym or a vendor?" is a business decision listed in the report. **One expectation changed by owner decision, shown as a miss in the table above.** `ai3a.en.action.05` "Sign me up" expects the member article only; the rules now show the registration journeys (brief §2, §11). It is listed with the other revised expectations below and counted as a miss in every headline figure. **The three stored alternatives fixed in this table** are the reworded member questions of draft revision 2; the earlier wording ("How do I sign up?", "How do I register?", "How do I join FitFlex?") is no longer a stored alternative and is still asked which journey is meant.',
  },
  // AI-3B.3 (brief §5): which of ten things a payment question asks, and its cautious sentence. Nothing else changed, so
  // the question set is the AI-3B.2 one and the expectation is no change of outcome; the report shows whether that held.
  // History since AI-3B.4 changed two sentences: held to its own hashes.
  'ai3b3-v1': {
    frozen: true,
    name: 'AI-3B.3 v1', shortName: 'AI-3B.3 v1', title: 'Flexi AI-3B.3 · evaluation, version 1 (deterministic rules, payment intentions)', date: '2026-12-29',
    doc: 'docs/ai/flexi-ai3b3-evaluation-2026-12-29.md', json: 'src/assistant/evaluation/ai3b3-evaluation.json', config: 'src/assistant/evaluation/ai3b3-evaluated-config.json',
    configFiles: 'ai3b3',
    setName: 'the AI-3B.2 frozen set', setStatus: 'The same 76 questions as AI-3B.2 v1. They were read during AI-3B.2, so this is regression evidence for a wording change and not unseen evidence. The independent evaluation stays pending.',
    scenarios: ai3b2Scenarios, conversations: ai3b2Conversations,
    expectationRevisions: EXPECTATION_REVISIONS_V1,
    extraGroups: [{ key: 'ai3b_frozen', name: 'AI-3B frozen set (86)', scenarios: ai3bScenarios }, { key: 'ai3a_frozen', name: 'AI-3A frozen set (186)', scenarios: ai3aScenarios }],
    previous: { version: 'ai3b2-v1', label: 'AI-3B.2 v1 rules', outcomes: 'src/assistant/evaluation/ai3b3-before-outcomes.json', reportedIncorrectDirect: null,
      keys: { unseen: 'unseen', sim: 'unseenWithProposedLanguage', turns: 'conversationTurns' },
      note: 'The comparison column is the same questions answered by the AI-3B.2 v1 rules (d27e8c7a), recorded once in `ai3b3-before-outcomes.json` before any AI-3B.3 change.',
      preserved: ['docs/ai/flexi-ai3b2-evaluation-2026-12-28.md', 'src/assistant/evaluation/ai3b2-evaluation.json', 'src/assistant/evaluation/ai3b2-evaluated-config.json', 'src/assistant/evaluation/ai3b2-comparison.json', 'docs/ai/flexi-ai3b2-six-configurations-2026-12-29.md'] },
    why: '**Why a new version.** AI-3B.3 (brief §5) changed how a payment question is read. "My payment failed, did you take my money?" was read as a refund request because it says "my money"; "Malipo yangu yamefanikiwa?" got no payment wording. Ten intentions are now told apart (`payment-intention.mjs`), each with its own proposed sentence, and a question that asks WHETHER money moved is never answered with an article about failed payments. All ten end at the support page. The wording is unapproved.',
    regressionNote: '**What this version does not show.** It shows that the payment change left every other answer alone. It does not show that the ten sentences are right: Finance, Operations and a native reviewer decide that. The questions that check the ten intentions are in the spec, were written by the implementing engineer, and are not counted here.',
  },
  // AI-3B.4 (brief §2): two reply sentences changed. No rule changed, so every outcome must be the same.
  'ai3b4-v1': {
    name: 'AI-3B.4 v1', shortName: 'AI-3B.4 v1', title: 'Flexi AI-3B.4 · evaluation, version 1 (deterministic rules, refund and reversal wording)', date: '2026-12-29',
    doc: 'docs/ai/flexi-ai3b4-evaluation-2026-12-29.md', json: 'src/assistant/evaluation/ai3b4-evaluation.json', config: 'src/assistant/evaluation/ai3b4-evaluated-config.json',
    configFiles: 'ai3b3',
    setName: 'the AI-3B.2 frozen set', setStatus: 'The same 76 questions as AI-3B.2 v1 and AI-3B.3 v1. Regression evidence for a wording change, not unseen evidence. The independent evaluation stays pending.',
    scenarios: ai3b2Scenarios, conversations: ai3b2Conversations,
    expectationRevisions: EXPECTATION_REVISIONS_V1,
    extraGroups: [{ key: 'ai3b_frozen', name: 'AI-3B frozen set (86)', scenarios: ai3bScenarios }, { key: 'ai3a_frozen', name: 'AI-3A frozen set (186)', scenarios: ai3aScenarios }],
    previous: { version: 'ai3b3-v1', label: 'AI-3B.3 v1 rules', outcomes: 'src/assistant/evaluation/ai3b4-before-outcomes.json', reportedIncorrectDirect: null,
      keys: { unseen: 'unseen', sim: 'unseenWithProposedLanguage', turns: 'conversationTurns' },
      note: 'The comparison column is the same questions answered by the AI-3B.3 v1 rules (11b93853), recorded once in `ai3b4-before-outcomes.json` before the AI-3B.4 change.',
      preserved: ['docs/ai/flexi-ai3b3-evaluation-2026-12-29.md', 'src/assistant/evaluation/ai3b3-evaluation.json', 'src/assistant/evaluation/ai3b3-evaluated-config.json'] },
    why: '**Why a new version.** The refund reply said "none has been requested" and the reversal reply said "nothing has been reversed". Flexi cannot know either: the person may have asked through another channel. Both sentences now say only what this chat cannot do and where to go (`knowledge-copy.mjs`). The rules are unchanged.',
    regressionNote: '**What this version shows.** Only that no answer changed. The new sentences are unapproved: Finance, Operations and a native reviewer decide them.',
  },
});
