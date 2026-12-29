// Flexi AI-2E (§2C, §10) · the question groups, kept apart. A combined figure is never reported: the stored wording
// of the articles themselves always matches and would hide how natural customer questions are handled.
import { realDraftScenarios } from './real-draft-scenarios.mjs';
import { developmentScenarios } from './ai2e-development-scenarios.mjs';
import { unseenScenarios } from './unseen-ai2e-scenarios.mjs';

export const GROUPS = Object.freeze([
  { key: 'stored_exact', name: 'Exact stored questions', natural: false, evidence: 'Regression. The article\'s own question, word for word.' },
  { key: 'stored_alternative', name: 'Stored alternative questions', natural: false, evidence: 'Regression. Alternative questions stored on the article.' },
  { key: 'development', name: 'Hand-written development questions', natural: true, evidence: 'Development. Written by engineering and looked at while the rules were changed: 78 from AI-2D4 and 59 added for AI-2E (synthetic).' },
  { key: 'held_back', name: 'Previously held-back regression questions', natural: true, evidence: 'Regression. Held back at AI-2D4, scored once on the AI-2E rules, not looked at one by one. No longer unseen.' },
  { key: 'unseen', name: 'Newly frozen unseen questions', natural: true, evidence: 'Unseen, engineering-written. Frozen with a hash before any AI-2E rule change, scored once after the rules were frozen. Not independent: the same engineer wrote the questions and the rules.' },
  { key: 'independent', name: 'Independent human-authored questions', natural: true, evidence: 'Not available. 0 of 300 supplied; the gate is pending.' },
]);

/** → [{ key, name, natural, evidence, scenarios }] for the groups that have questions today. */
export function evaluationGroups(drafts) {
  const real = realDraftScenarios(drafts);
  const of = key => ({
    stored_exact: real.filter(s => s.split === 'regression' && s.category === 'exact'),
    stored_alternative: real.filter(s => s.split === 'regression' && s.category !== 'exact'),
    development: [...real.filter(s => s.split === 'dev'), ...developmentScenarios(drafts)],
    held_back: real.filter(s => s.split === 'held'),
    unseen: unseenScenarios(drafts),
    independent: [],
  })[key];
  return GROUPS.map(g => ({ ...g, scenarios: of(g.key) }));
}
