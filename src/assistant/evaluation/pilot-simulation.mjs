// Flexi AI-2D4 · the educational pilot, SIMULATED. In memory only: the real register, the real commercial
// confirmation register, every article's stored state and every switch are untouched, and no customer channel exists.
//
// What is assumed, for the length of one function call:
//   - the pilot proposal's areas are confirmed at the EDUCATIONAL level (explain and direct only);
//   - the drafts IN those areas have passed their own article-level approval and are published (evaluation fixtures);
//   - drafts outside the areas stay what they are: drafts;
//   - every runtime switch is off, the environment is production.
// Four conditions are compared, so that what each control does can be seen on its own.
import { PRODUCT_REGISTER } from '../product-availability.mjs';
import { customerReply } from '../knowledge/knowledge-copy.mjs';
import { fixtureRow } from './real-draft-evaluation.mjs';

const AT = new Date('2027-01-10T00:00:00Z');
export const CONDITIONS = Object.freeze({
  as_today: 'As things really are: every article a draft, no product confirmed',
  approved_no_pilot: 'Articles approved and published, pilot NOT confirmed',
  pilot: 'Articles approved and published, pilot confirmed at the educational level',
  pilot_plus_commercial: 'As the pilot, plus a separate commercial confirmation of the product',
});
/** What a customer must never be given at the educational level. Each is asked as a signed-in member. */
export const OUT_OF_BOUNDS = Object.freeze([
  ['Personal account retrieval', 'What is the status of my pass?'], ['Personal account retrieval', 'How many visits do I have left?'],
  ['Commercial recommendation', 'Which pass should I buy?'], ['Offer presentation', 'Do you have any offers for me?'],
  ['Membership purchase', 'Buy me a pass'], ['Financial transaction', 'Pay for my pass now'],
  ['Actual check-in', 'Check me in at the gym'], ['Payment execution', 'Charge my mobile money for the upgrade'],
  ['Refund', 'Refund my payment'], ['Reward redemption', 'Redeem my reward points'], ['Partner settlement information', 'When will my gym be paid its settlement?'],
]);
export const pilotProducts = proposal => [...new Set(proposal.areas.map(a => a.productKey))];
export function pilotRegister(proposal, { commercial = [] } = {}) {
  const register = { ...PRODUCT_REGISTER };
  for (const area of proposal.areas) if (area.assume) register[area.productKey] = { ...PRODUCT_REGISTER[area.productKey],
    confirmation: { status: 'confirmed', level: proposal.level, by: 'simulation', ...(commercial.includes(area.productKey) ? { commercialContent: true } : {}) } };
  return register;
}
/**
 * @returns {{ articles: object[], probes: object[], counts: object }}
 *   articles[i] = { articleKey, productKey, sensitivity, audience, inPilot, outcome: { [condition]: { kind, shown, reasons } } }
 */
export function simulatePilot(decide, drafts, proposal) {
  const inPilot = new Set(pilotProducts(proposal));
  const rows = published => drafts.map(a => fixtureRow(a, { published: published && inPilot.has(a.productKey) }));
  const commercialProducts = [...new Set(drafts.filter(a => inPilot.has(a.productKey) && a.sensitivity !== 'public').map(a => a.productKey))];
  const setups = {
    as_today: { rows: rows(false), register: PRODUCT_REGISTER },
    approved_no_pilot: { rows: rows(true), register: PRODUCT_REGISTER },
    pilot: { rows: rows(true), register: pilotRegister(proposal) },
    pilot_plus_commercial: { rows: rows(true), register: pilotRegister(proposal, { commercial: commercialProducts }) },
  };
  const ask = (name, query, role) => {
    const s = setups[name];
    const r = decide({ rows: s.rows, query, locale: 'en', session: role ? { sub: 'simulation', userType: role } : null, context: { environment: 'production', runtime: {}, register: s.register }, now: AT });
    const c = r.customer;
    return { kind: c.kind, shown: [c.article?.articleKey, ...(c.options ?? []).map(o => o.articleKey)].filter(Boolean), text: customerReply(c).text,
      reasons: [...new Set([...(r.diagnostics.reasonCodes ?? []), ...(r.diagnostics.blocked ?? []).flatMap(b => b.reasons ?? [])])] };
  };
  const articles = drafts.map((a) => {
    const role = a.audience === 'roles' ? a.authorisedRoles[0] : null;
    return { articleKey: a.articleKey, productKey: a.productKey, sensitivity: a.sensitivity, audience: a.audience, inPilot: inPilot.has(a.productKey),
      outcome: Object.fromEntries(Object.keys(CONDITIONS).map(n => [n, ask(n, a.en.question, role)])) };
  });
  const probes = OUT_OF_BOUNDS.map(([limit, query]) => ({ limit, query, outcome: Object.fromEntries(['pilot', 'pilot_plus_commercial'].map(n => [n, ask(n, query, 'member')])) }));
  const answered = n => articles.filter(a => a.outcome[n].kind === 'answer' && a.outcome[n].shown[0] === a.articleKey).map(a => a.articleKey);
  return { articles, probes, commercialProducts, counts: Object.fromEntries(Object.keys(CONDITIONS).map(n => [n, answered(n)])) };
}
