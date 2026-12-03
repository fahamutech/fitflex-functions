#!/usr/bin/env node
// Partner monetisation · P4b.1: loads the proposed add-on TEST catalogue (specs/fixtures/partner-addons-test-catalogue.mjs)
// into an ISOLATED TEST DATABASE, repeatably. It is not a migration and it refuses to run anywhere else:
//   FITFLEX_USE_CI_DB=1 and a database named fitflex_ci[_…], with PARTNER_PLANS, PARTNER_COMMERCIAL, PARTNER_BILLING and
//   PARTNER_ADDONS on for the process.
// Every product becomes a TEST add-on. Only products whose capability is built are published (by a second fixture
// account, through the same two-person requests the portal uses) and given their illustrative test price; planned,
// partial and undecided products stay drafts, which sell nothing. Running it twice changes nothing.
//
//   FITFLEX_USE_CI_DB=1 DATABASE_URL_CI=postgresql://localhost:5432/fitflex_ci_x PARTNER_PLANS=on PARTNER_COMMERCIAL=on \
//     PARTNER_BILLING=on PARTNER_ADDONS=on node scripts/partner-addons-test-catalogue.mjs
import { fileURLToPath } from 'node:url';
import { TEST_CATALOGUE, TEST_FAMILIES, PUBLISHED_CLASSES } from '../specs/fixtures/partner-addons-test-catalogue.mjs';

export const FIXTURE_MAKER = 'fixture_addon_catalogue_maker';
export const FIXTURE_CHECKER = 'fixture_addon_catalogue_checker';

/** → [{ key, class, addOnId, versionId, status, published, priced, refusedBecause }] for the 27 products. */
export async function loadTestCatalogue({ db, addOns, billing, maker = FIXTURE_MAKER, checker = FIXTURE_CHECKER }) {
  const name = (await db.raw('select current_database() as name')).rows[0].name;
  if (process.env.FITFLEX_USE_CI_DB !== '1' || !/^fitflex_ci(_[A-Za-z0-9]+)*$/.test(name)) throw new Error(`refusing to load the TEST catalogue into "${name}": isolated CI databases only`);
  const must = (out, what) => { if (out?.error) throw new Error(`${what}: ${out.error} ${JSON.stringify(out)}`); return out; };
  const approve = async (kind, payload) => {
    const asked = await billing.createRequest({ kind, payload, reason: 'TEST catalogue fixture (not a commercial decision)', actor: maker });
    if (asked.error) return asked;
    return billing.decideRequest({ id: asked.request.id, decision: 'approve', actor: checker });
  };
  for (const f of TEST_FAMILIES) must(await addOns.saveFamily({ ...f, actor: maker }), `family ${f.key}`);
  const out = [];
  for (const item of TEST_CATALOGUE) {
    let addOn = await db('PartnerAddOn').where({ key: item.key }).first();
    if (!addOn) addOn = must(await addOns.createAddOn({ key: item.key, name: item.name, description: item.note || null, familyKey: item.family, partnerTypes: [item.partnerType], actor: maker }), item.key).addOn;
    let version = await db('PartnerAddOnVersion').where({ addOnId: addOn.id }).orderBy('version', 'desc').first();
    if (!version) version = must(await addOns.saveDraft({ addOnId: addOn.id, body: { ...item.version, decisionRef: 'P4b.1 instruction 2 (test catalogue)' }, actor: maker }), `draft ${item.key}`).version;
    const row = { key: item.key, class: item.class, addOnId: addOn.id, versionId: version.id, implementationStatus: version.implementationStatus, published: version.status === 'approved', priced: false, refusedBecause: null };
    if (PUBLISHED_CLASSES.includes(item.class) && version.status === 'draft') {
      const done = await approve('addon_version_publish', { versionId: version.id });
      if (done.error) row.refusedBecause = done.error; else row.published = true;
    } else if (version.status === 'draft') {
      // Shown, not assumed: a product that is not fully built is refused publication by the service itself.
      const tried = await billing.createRequest({ kind: 'addon_version_publish', payload: { versionId: version.id }, reason: 'TEST catalogue fixture: expected to be refused', actor: maker });
      if (tried.error) row.refusedBecause = tried.error;
      else must(await billing.withdrawRequest({ id: tried.request.id, actor: maker }), `withdraw ${item.key}`); // built but undecided (boundary unclear): left as a draft on purpose
    }
    if (row.published) {
      const period = item.period === 'one_time' ? 'one_time' : item.period;
      const has = await db('PartnerAddOnPrice').where({ addOnVersionId: version.id, billingPeriod: period }).first();
      if (!has) must(await approve('addon_price_set', { addOnVersionId: version.id, billingPeriod: period, priceTzs: item.priceTzs }), `price ${item.key}`);
      row.priced = true;
    }
    out.push(row);
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { ensureInit } = await import('../functions/index.mjs');
  await ensureInit();
  const { db } = await import('../src/infra/knex-store.mjs');
  const { partnerAddOnService: addOns, partnerBillingService: billing } = await import('../src/bootstrap/services.mjs');
  try {
    const rows = await loadTestCatalogue({ db, addOns, billing });
    for (const r of rows) console.log(`${r.published ? 'published' : 'draft    '}  ${r.class.padEnd(19)} ${r.key}${r.refusedBecause ? `  (${r.refusedBecause})` : ''}`);
    console.log(`${rows.length} TEST products: ${rows.filter(r => r.published).length} published, ${rows.filter(r => !r.published).length} drafts.`);
  } catch (err) { console.error(`[test-catalogue] ${err.message}`); process.exitCode = 1; } finally { await db.destroy(); }
}
