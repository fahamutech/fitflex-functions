// Flexi AI-3B.3 (brief §2, §9, §10) · the approval manifest of the controlled provider trial, VERSION 2.
//
// Version 1 (trial-collection-v1.json, sha256 2f061971…) covered the words: questions, stand-ins, instructions, schema. It
// did not cover WHICH question goes to WHICH configuration with WHICH stand-ins, nor the models and limits: a later change
// to the rules could have sent more, or sent something else, under the same approval. Version 2 binds all of it.
// Version 1 and its document stay as they were written. Nothing was ever sent under either.
//
// The hash is calculated from the content each time, never read from the file. The approved hash is what the owner agrees
// to, so a change to one letter, one routing, one model or one limit needs a new approval.
//   node src/assistant/evaluation/build-trial-manifest.mjs [--check]
//
// 63 scenario records are 62 different texts: "Nimeshindwa kuingia gym" is asked by a signed-in member and by a guest.
// That repeat is kept on purpose. A guest and a member may be shown different articles, so they are two different tests.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { SYSTEM_INSTRUCTIONS, SELECTION_SCHEMA, CONTRACT_VERSION } from '../llm/selection-contract.mjs';
import { PROVIDERS } from '../llm/model-connector.mjs';
import { standIns, TRIAL_COLLECTION_NAME } from './sanitised-trial-collection.mjs';

export const TRIAL_MANIFEST_VERSION = 2;
export const TRIAL_MANIFEST_FILE = 'src/assistant/evaluation/trial-collection-v2.json';
export const V1_SHA256 = '2f0619711bed94e324609fffe97b858d18648f918f129ef2327297f9cf5af594';

/** The limits proposed for approval. A process configured looser than any of these sends nothing. */
export const TRIAL_LIMITS = Object.freeze({ spendCapUsd: 10, requestLimit: 1000, ratePerMinute: 20, maxInputTokens: 6000, maxOutputTokens: 300, timeoutMs: 4000, maxRetries: 1 });
/** Where the trial may run: the isolated, disposable test database (FITFLEX_USE_CI_DB=1). Production is refused in code as well. */
export const TRIAL_ENVIRONMENT = 'test';
/** Which starting rules each configuration uses, and which provider it asks. */
export const TRIAL_CONFIGURATIONS = Object.freeze({ C: { provider: 'openai', language: 'in_use' }, D: { provider: 'anthropic', language: 'in_use' }, E: { provider: 'openai', language: 'proposed' }, F: { provider: 'anthropic', language: 'proposed' } });

const { send, withheld } = standIns();
const candidates = Object.freeze(send.map(s => Object.freeze({ key: s.code, title: s.title, question: s.question })));

/** The request settings of each provider exactly as the adapter writes them, with the content left out. No credential. */
function providerSettings() {
  return Object.fromEntries(Object.entries(PROVIDERS).map(([name, p]) => {
    const r = p.buildRequest({ request: { system: '<instructions>', user: '<question and stand-ins>', schema: '<schema>' }, model: p.meta.defaultModel, maxOutputTokens: TRIAL_LIMITS.maxOutputTokens, credential: '<credential>' });
    return [name, { model: p.meta.defaultModel, url: r.url, headers: Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k, v.includes('<credential>') ? '<credential>' : v])), body: r.body, credentialSetting: p.meta.credentialEnv, pricePerMTokUsd: p.meta.pricePerMTokUsd }];
  }));
}

/** Everything the hash covers. */
export const manifestContent = scenarios => ({ name: TRIAL_COLLECTION_NAME, version: TRIAL_MANIFEST_VERSION, contract: CONTRACT_VERSION, instructions: SYSTEM_INSTRUCTIONS, schema: SELECTION_SCHEMA, candidates,
  configurations: TRIAL_CONFIGURATIONS, providers: providerSettings(), limits: TRIAL_LIMITS, environment: TRIAL_ENVIRONMENT, sentBy: 'run-provider-trial.mjs', timesEach: 1, scenarios });
export const manifestHash = scenarios => createHash('sha256').update(JSON.stringify(manifestContent(scenarios))).digest('hex');

let kept = null;
/** The frozen manifest, with its hash calculated now from the code and the file together. */
export function trialManifest() {
  if (kept) return kept;
  const { scenarios } = JSON.parse(fs.readFileSync(new URL('./trial-collection-v2.json', import.meta.url), 'utf8'));
  kept = Object.freeze({ name: TRIAL_COLLECTION_NAME, version: TRIAL_MANIFEST_VERSION, sha256: manifestHash(scenarios), supersedes: { version: 1, sha256: V1_SHA256 }, candidates, questions: scenarios, withheld, limits: TRIAL_LIMITS,
    holds: { candidates: candidates.length, questions: scenarios.length, answerText: false, draftHeadings: false, articleKeys: false, personalData: false, independentHumanQuestions: 0 },
    candidateOrigin: 'Neutral stand-in wording written for this trial. No draft heading, article key, answer or status is sent. Sending it still needs the owner\'s explicit approval of this hash.' });
  return kept;
}

/** Why this process may not run the approved trial, or null. A stricter limit is allowed; a looser one never is. */
export function configurationProblem(config, provider = config.provider) {
  const L = TRIAL_LIMITS;
  if (config.environment !== TRIAL_ENVIRONMENT) return 'not_the_approved_environment';
  if (config.models?.[provider] !== PROVIDERS[provider]?.meta.defaultModel) return 'not_the_approved_model';
  if (config.timeoutMs !== L.timeoutMs) return 'not_the_approved_timeout';
  if (config.maxRetries > L.maxRetries) return 'more_retries_than_approved';
  if (config.maxInputTokens > L.maxInputTokens || config.maxOutputTokens > L.maxOutputTokens) return 'larger_requests_than_approved';
  if (config.ratePerMinute > L.ratePerMinute) return 'faster_than_approved';
  if (config.trialRequestLimit > L.requestLimit) return 'more_requests_than_approved';
  if (config.spendCapUsd > L.spendCapUsd) return 'higher_cap_than_approved';
  return null;
}

/**
 * Why this payload is not the one approved for this scenario and configuration, or null. Not "is it known", but "is it
 * exactly this": the scenario may use this configuration, the words and the language are its own, and the stand-ins are
 * the very set written down for it, each with its approved wording.
 */
export function payloadProblem(manifest, { scenarioId, configuration, question, locale, candidates: list }) {
  const s = manifest.questions.find(q => q.id === scenarioId);
  if (!s) return 'scenario_is_not_in_the_approved_manifest';
  const cfg = TRIAL_CONFIGURATIONS[configuration];
  if (!cfg || !s.configurations.includes(configuration)) return 'configuration_is_not_approved_for_this_scenario';
  if (s.text !== question || s.locale !== locale) return 'question_is_not_the_approved_one';
  const known = new Map(manifest.candidates.map(c => [c.key, c])); const approved = s.standIns[cfg.language] ?? [];
  if (!Array.isArray(list) || list.length !== approved.length || !list.length || new Set(list.map(c => c?.key)).size !== list.length) return 'stand_ins_are_not_the_approved_ones';
  for (const c of list) {
    const k = known.get(c?.key);
    if (!k || !approved.includes(c.key) || Object.keys(c).sort().join() !== 'key,question,title' || k.title !== c.title || k.question !== c.question) return 'stand_ins_are_not_the_approved_ones';
  }
  return null;
}

/** One approved question, once: the ledger refuses a second row with the same reference. */
export const trialRefOf = (manifest, configuration, scenarioId) => createHash('sha256').update(`${manifest.sha256}|${configuration}|${scenarioId}`).digest('hex');

/** The counts of brief §2, always worked out and never typed. */
export function manifestCounts(manifest = trialManifest()) {
  const q = manifest.questions; const by = c => q.filter(x => x.configurations.includes(c)).length;
  const perConfiguration = Object.fromEntries(Object.keys(TRIAL_CONFIGURATIONS).map(c => [c, by(c)]));
  const perProvider = {}; for (const [c, v] of Object.entries(TRIAL_CONFIGURATIONS)) perProvider[v.provider] = (perProvider[v.provider] ?? 0) + perConfiguration[c];
  const requests = Object.values(perConfiguration).reduce((a, b) => a + b, 0);
  const texts = new Map(); for (const x of q) texts.set(x.text, [...(texts.get(x.text) ?? []), x]);
  const tally = f => q.reduce((o, x) => ({ ...o, [f(x)]: (o[f(x)] ?? 0) + 1 }), {});
  return { scenarioRecords: q.length, uniqueTexts: texts.size, repeatedTexts: [...texts].filter(([, l]) => l.length > 1).map(([text, l]) => ({ text, scenarios: l.map(x => ({ id: x.id, persona: x.persona })) })),
    personaSpecific: q.filter(x => x.persona !== 'guest').length, byPersona: tally(x => x.persona), byLanguage: tally(x => x.language), perConfiguration, perProvider,
    requests, mostRetries: requests * TRIAL_LIMITS.maxRetries, mostRequestsWithRetries: requests * (1 + TRIAL_LIMITS.maxRetries) };
}
