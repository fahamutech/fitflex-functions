#!/usr/bin/env node
// Partner monetisation · P7.0 final acceptance §3 (owner, 24 Dec 2026): demonstrates OD-1 with a REAL synthetic priced
// usage pack on an isolated UAT database, through the real routes and services (no mocked catalogue offer):
//   purchase → manual payment checked by two TEST finance people → activation → consumption at the designated gym →
//   the excluded gym is never charged → reconciliation.
//
//   FITFLEX_USE_CI_DB=1 DATABASE_URL_CI=postgresql://…/fitflex_uat_p70 \
//     node scripts/uat/partner-od1-usage-demo.mjs <evidence.json>
//
// Run it after scripts/uat/partner-commercial-uat.mjs (it reuses that seed's TEST tax configuration). Safety is the
// seed's: refuses production and any database not named fitflex_ci_* / fitflex_uat_* / fitflex_e2e_*; switches are on
// for THIS PROCESS ONLY; every account and gym is made up ("UAT OD-1 …"); every money row is TEST (isTest); no provider is
// called and nothing is sent. The price, rate and quantities are illustrative TEST values, not FitFlex prices.
// This is automated (operator) evidence, never a tester's result: record it apart from human execution.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const out = process.argv[2];
if (!out || out.startsWith('--')) { console.error('usage: node scripts/uat/partner-od1-usage-demo.mjs <evidence.json>'); process.exit(2); }
if (process.env.NODE_ENV === 'production') { console.error('refused: NODE_ENV=production'); process.exit(1); }

const { db } = await import('../../src/infra/knex-store.mjs');
const name = (await db.raw('select current_database() as n')).rows[0].n;
if (!/^fitflex_(ci|uat|e2e)_[a-z0-9_]+$/.test(name)) {
  console.error(`refused: isolated fitflex_ci_* / fitflex_uat_* / fitflex_e2e_* databases only (got ${name})`);
  await db.destroy(); process.exit(1);
}
const TAX = 'TZ-UAT';
if (!await db('PartnerTaxPolicyVersion').where({ jurisdiction: TAX }).first()) {
  console.error('refused: run scripts/uat/partner-commercial-uat.mjs on this database first (TEST tax configuration missing)');
  await db.destroy(); process.exit(1);
}
const SWITCHES = ['PARTNER_PLANS', 'PARTNER_COMMERCIAL', 'PARTNER_BILLING', 'PARTNER_BILLING_INVOICING', 'PARTNER_BILLING_PAYMENTS',
  'PARTNER_COMMERCIAL_CENTRE', 'PARTNER_ADDONS', 'PARTNER_ADDONS_SELF_SERVICE', 'PARTNER_USAGE'];
for (const f of SWITCHES) process.env[f] = '1';
for (const f of ['PARTNER_BILLING_NOTIFICATIONS', 'PARTNER_PLANS_ENFORCE', 'PARTNER_BILLING_PROVIDER_PAYMENTS', 'PARTNER_BILLING_PROVIDER_AMOUNT_ATTESTED', 'PARTNER_BILLING_STANDARD_AUTO_ISSUE']) delete process.env[f];

const { sign } = await import('../../src/auth/jwt.mjs');
const S = await import('../../src/bootstrap/services.mjs');
const { mountGuards, mountHttpRoutes } = await import('bfast-function/src/controllers/index.mjs');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const express = createRequire(path.join(root, 'package.json'))('express');
const run = randomUUID().replace(/-/g, '').slice(0, 6);
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const C = '/admin/partner-commercial'; const B = '/admin/partner-billing'; const X = '/admin/partner-addons'; const U = '/admin/partner-usage';
const DAY = 86_400_000;

const functions = {};
for (const file of fs.readdirSync(path.join(root, 'functions')).filter(f => f.endsWith('.mjs') && f !== 'index.mjs').sort()) {
  const mod = await import(path.join(root, 'functions', file));
  for (const [k, d] of Object.entries(mod)) if (d && typeof d === 'object' && (d.onRequest || d.onGuard)) functions[`${file}:${k}`] = d;
}
const app = express();
app.use(express.json());
mountGuards(Object.keys(functions).filter(k => functions[k].onGuard), functions, app);
mountHttpRoutes(Object.keys(functions).filter(k => functions[k].onRequest), functions, app);
const server = app.listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;

async function api(method, url, claims, body) {
  const res = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json', ...(claims ? { authorization: `Bearer ${sign(claims)}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let parsed = text; try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: parsed };
}
function ok(r, what, status = [200, 201]) {
  if (!status.includes(r.status)) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
async function user(userType, label, extra = {}) {
  const id = uid(`uat_${userType.slice(0, 3)}`);
  await db('User').insert({ id, userType, displayName: `UAT OD-1 ${label}`, accountStatus: 'active', onboardingCompleted: true, updatedAt: new Date(), ...extra });
  return id;
}
async function admin(label, acl) { const id = await user('admin', label, { portalUser: true, aclPermissions: acl }); return { sub: id, userType: 'admin', portalUser: true, aclPermissions: acl }; }
const A = {
  cfgMaker: await admin('commercial maker', ['partner_commercial']),
  cfgChecker: await admin('commercial checker', ['partner_commercial_approve']),
  billing: await admin('billing', ['partner_billing']),
  verifier: await admin('verifier', ['partner_billing_verify']),
  verifier2: await admin('verifier 2', ['partner_billing_verify']),
  approver: await admin('approver', ['partner_billing_approve']),
  adjMaker: await admin('finance maker', ['partner_finance_adjust']),
  adjApprover: await admin('finance approver', ['partner_finance_approve']),
};
const REASON = 'UAT OD-1 synthetic fixture (not a commercial decision)';
async function finance(kind, payload, { adj = false } = {}) {
  const r = ok(await api('POST', `${B}/requests`, adj ? A.adjMaker : A.cfgMaker, { kind, payload, reason: REASON }), `request ${kind}`);
  return ok(await api('POST', `${B}/requests/${r.request.id}/decide`, adj ? A.adjApprover : A.cfgChecker, { decision: 'approve' }), `approve ${kind}`);
}
async function commercial(kind, payload) {
  const r = ok(await api('POST', `${C}/requests`, A.cfgMaker, { kind, payload, reason: REASON }), `request ${kind}`);
  return ok(await api('POST', `${C}/requests/${r.request.id}/decision`, A.cfgChecker, { decision: 'approve' }), `approve ${kind}`);
}
const invalidate = () => S.partnerPlanService.invalidate?.();
/** A manual "I have paid" notice for the whole amount, checked by two TEST verifiers and approved by a third (the P4 path). */
async function payManually(invoiceId, { onNotice = null } = {}) {
  if (!invoiceId) throw new Error('no invoice to pay');
  if ((await db('PartnerInvoice').where({ id: invoiceId }).first()).status === 'draft') ok(await api('POST', `${B}/invoices/${invoiceId}/issue`, A.billing, {}), 'issue');
  const inv = await db('PartnerInvoice').where({ id: invoiceId }).first();
  const notice = ok(await api('POST', `${B}/invoices/${invoiceId}/payment-notices`, A.verifier, { amountTzs: Number(inv.totalTzs), method: 'bank_transfer', reference: `UATOD1${run}${Date.now()}`, paidOn: new Date().toISOString().slice(0, 10) }), 'notice').notice;
  if (onNotice) await onNotice(notice);
  ok(await api('POST', `${B}/payment-notices/${notice.id}/verify`, A.verifier2, {}), 'verify');
  ok(await api('POST', `${B}/payment-notices/${notice.id}/decide`, A.approver, { decision: 'approve' }), 'approve');
  return notice;
}
const steps = [];
const check = (step, pass, detail) => { steps.push({ step, result: pass ? 'pass' : 'FAIL', detail }); console.log(`${pass ? 'pass' : 'FAIL'}  ${step}: ${detail}`); };

try {
  // 1. Two gyms of one owner: designated at A only; nobody designated at B (the conservative rule).
  const gA = uid('uat_gym'); const gB = uid('uat_gym');
  await db('Gym').insert([[gA, 'A (designated)'], [gB, 'B (not designated)']].map(([id, l]) => ({ id, name: `UAT OD-1 gym ${l} ${run}`, tier: 'standard', location: 'Dar es Salaam (synthetic)', updatedAt: new Date() })));
  // The owner starts with gym A only (designated) and holds a TEST paid plan; they later take on gym B, which nobody is
  // designated for yet. P7.0 final integration §2: an admin cannot start a plan for an owner with an undecided gym, so the
  // plan comes first, as it would for an owner who already had one when they acquired a second gym.
  const o = await user('gym_operator', 'owner', { gymId: gA, gymIds: [gA] });
  const P = { sub: o, userType: 'gym_operator', gymIds: [gA, gB] };
  ok(await api('POST', `${B}/accounts/tax-jurisdiction`, A.billing, { subjectType: 'gym_owner', subjectId: o, jurisdiction: TAX }), 'tax');
  await commercial('billing_owner_set', { gymId: gA, ownerUserId: o, commitmentsReviewed: true });
  invalidate();
  const account = await db('PartnerBillingAccount').where({ subjectType: 'gym_owner', subjectId: o }).first();
  // The Free plan is unlimited for every meter it does not mention (P4C-D1), so the owner holds a TEST paid plan that
  // does not include this meter: usage then needs a pack (or authorised overage). Subscribed by finance, paid manually.
  const plan = ok(await api('POST', `${C}/plans`, A.cfgMaker, { partnerType: 'gym', key: `uat_od1_gym_${run}`, name: `UAT OD-1 gym plan ${run}`, rank: 45 }), 'plan');
  const pdraft = ok(await api('POST', `${C}/plans/${plan.plan.id}/versions`, A.cfgMaker, { priceTzs: 0, billingPeriod: null, entitlements: {} }), 'plan version');
  await commercial('plan_version_publish', { versionId: pdraft.version.id });
  await finance('plan_price_set', { planVersionId: pdraft.version.id, billingPeriod: 'monthly', priceTzs: 20000 });
  const sub = ok(await api('POST', `${B}/subscriptions`, A.billing, { subjectType: 'gym_owner', subjectId: o, planVersionId: pdraft.version.id, billingPeriod: 'monthly' }), 'subscribe');
  await payManually(sub.invoice?.id ?? sub.subscription?.invoiceId);
  // Gym B joins the owner's account, undesignated. Finance can no longer start an account-wide plan for them (§2).
  await db('User').where({ id: o }).update({ gymIds: [gA, gB] });
  invalidate();
  const again = await api('POST', `${B}/subscriptions`, A.billing, { subjectType: 'gym_owner', subjectId: o, planVersionId: pdraft.version.id, billingPeriod: 'monthly' });
  check('finance cannot start an account-wide plan for a partly designated owner (§2)', again.status === 409 && again.body?.error === 'billing_owner_not_designated', `${again.status} ${again.body?.error}`);

  // 2. A TEST gym meter, a TEST overage rate, and a TEST priced usage pack (two-person approvals throughout).
  const key = `uat.od1_${run}`;
  const m = ok(await api('POST', `${U}/meters`, A.cfgMaker, { key, name: `UAT OD-1 meter ${run}`, partnerTypes: ['gym'], unit: 'unit', sourceSystem: 'uat', sourceEventType: 'unit_used' }), 'meter').meter;
  const mv = ok(await api('POST', `${U}/meters/${m.id}/versions`, A.cfgMaker, { implementationStatus: 'implemented', billable: true, quantityPrecision: 0, completionRule: 'completed', reconciliationPolicy: 'internal_record' }), 'meter version').version;
  await finance('usage_meter_version_publish', { versionId: mv.id });
  await finance('usage_rate_set', { meterId: m.id, unitPriceTzs: 50 });
  const PACK_UNITS = 100; const PACK_PRICE = 5000;
  const pa = ok(await api('POST', `${X}/catalogue`, A.cfgMaker, { key: `uat.od1pack_${run}`, name: `UAT OD-1 usage pack ${run}`, family: 'engagement', partnerTypes: ['gym'] }), 'pack').addOn;
  const pv = ok(await api('POST', `${X}/catalogue/${pa.id}/versions`, A.cfgMaker, { kind: 'consumption_pack', grants: { meters: { [key]: PACK_UNITS } }, mergeMethod: 'none', billingModel: 'one_time', durationDays: 30, maxQuantity: 3 }), 'pack version').version;
  await finance('addon_version_publish', { versionId: pv.id });
  await finance('addon_price_set', { addOnVersionId: pv.id, billingPeriod: 'one_time', priceTzs: PACK_PRICE });

  // 3. What the partner's apps show (server-authoritative), then the purchase through the partner route.
  const centre = ok(await api('GET', '/partner/centre', P), 'centre');
  const scope = centre.viewer?.usageScope;
  check('scope shown before confirmation', scope?.eligibleGyms?.map(g => g.id).join() === gA && scope?.excludedGyms?.map(g => `${g.id}:${g.reason}`).join() === `${gB}:billing_owner_not_designated`,
    `eligible [gym A], excluded [gym B: no billing owner decided]`);
  const offer = ok(await api('GET', '/partner/addons', P), 'offers').addOns.find(x => x.version?.id === pv.id);
  check('priced pack offered as usage-only (real catalogue, not mocked)', Boolean(offer && offer.usageOnly === true), `usageOnly=${offer?.usageOnly}`);
  const order = ok(await api('POST', '/partner/addons/orders', P, { addOnVersionId: pv.id }), 'order');
  const invoiceId = order.invoice?.id;
  check('purchase creates a draft TEST invoice; nothing active yet', Boolean(invoiceId) && !await db('PartnerUsagePack').where({ billingAccountId: account.id }).first(), `invoice ${order.invoice?.number ?? invoiceId} (${order.invoice?.status})`);

  // 4. Payment verification: a manual "I have paid" notice, checked by two TEST people and approved by a third.
  let before = null;
  await payManually(invoiceId, { onNotice: async () => { before = await db('PartnerUsagePack').where({ billingAccountId: account.id }).first(); } });
  invalidate();
  check('no balance before the payment is verified and approved', !before, 'pack absent while the notice was waiting');

  // 5. Activation.
  const pack = await db('PartnerUsagePack').where({ billingAccountId: account.id }).first();
  check('activation after approval', Boolean(pack) && Number(pack.purchasedQty) === PACK_UNITS && pack.isTest !== false, `pack of ${pack ? Number(pack.purchasedQty) : 0} units`);

  // 6. Consumption: usage at gym A comes from the pack; usage at gym B is held, never charged to this account.
  const usage = S.partnerUsageService;
  const rec = (sourceEventId, quantity, gymId) => db.transaction(trx => usage.recordEvent(trx, { meterKey: key, sourceSystem: 'uat', sourceEventId, subjectType: 'gym_owner', subjectId: o, actor: 'uat-od1', quantity, contextType: 'gym', contextId: gymId }));
  const eA = await rec(`od1-a-${run}`, 30, gA);
  const eB = await rec(`od1-b-${run}`, 7, gB);
  const fundingOf = async id => (await db('PartnerUsageAllocation').where({ eventId: id })).map(a => [a.funding, Number(a.quantity)]);
  const fa = await fundingOf(eA.event.id); const fb = await fundingOf(eB.event.id);
  check('consumption at the designated gym from the pack', fa.length > 0 && fa.every(([f]) => f === 'pack') && fa.reduce((s, [, q]) => s + q, 0) === 30, JSON.stringify(fa));
  const ratingsB = await db('PartnerUsageRating').where({ eventId: eB.event.id }).whereNot('status', 'void');
  const exB = await db('PartnerUsageException').where({ eventId: eB.event.id, kind: 'unfunded_usage' }).first();
  check('excluded gym protected: held, no rating, no charge, no obligation', JSON.stringify(fb) === JSON.stringify([['exception', 7]]) && ratingsB.length === 0 && exB?.detail?.obligation === 'none', `${JSON.stringify(fb)}; ratings ${ratingsB.length}; exception obligation ${exB?.detail?.obligation}`);

  // 7. Reconciliation: invoice = price + TEST tax, fully paid by the one approved notice; pack balance = bought − used;
  //    no usage charge or rating exists for this account; every money row is TEST.
  const paidInv = await db('PartnerInvoice').where({ id: invoiceId }).first();
  const used = Number((await db('PartnerUsageAllocation').where({ billingAccountId: account.id, funding: 'pack' }).sum({ s: 'quantity' }).first()).s || 0);
  const usageCharges = await db('PartnerCharge').where({ billingAccountId: account.id, sourceType: 'usage' });
  const ratings = await db('PartnerUsageRating').where({ billingAccountId: account.id }).whereNot('status', 'void');
  const testRows = [paidInv.isTest, pack.isTest].every(v => v === true);
  check('reconciliation', Number(paidInv.netTzs) === PACK_PRICE && Number(paidInv.paidTzs) === Number(paidInv.totalTzs) && used === 30 && usageCharges.length === 0 && ratings.length === 0 && testRows,
    `invoice net ${paidInv.netTzs} + tax ${paidInv.taxTzs} = ${paidInv.totalTzs}, paid ${paidInv.paidTzs} (${paidInv.status}); pack ${PACK_UNITS} bought, ${used} used, ${PACK_UNITS - used} left; usage charges ${usageCharges.length}; ratings ${ratings.length}; TEST rows ${testRows}`);

  const failed = steps.filter(s => s.result !== 'pass').length;
  fs.writeFileSync(out, JSON.stringify({ kind: 'automated operator evidence (not a tester result)', database: name, run, at: new Date().toISOString(), provider: 'none (manual TEST payment notice)', steps }, null, 2));
  console.log(`${steps.length - failed}/${steps.length} OD-1 checks passed on ${name}; evidence in ${out}.`);
  process.exitCode = failed ? 1 : 0;
} catch (err) {
  console.error('OD-1 demonstration stopped:', err.message);
  process.exitCode = 1;
} finally {
  server.close();
  await db.destroy();
}
