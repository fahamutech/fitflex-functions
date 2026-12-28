#!/usr/bin/env node
// Partner monetisation · P6.1 §12–§13: seeds the 18 SYNTHETIC UAT personas for the Partner Commercial Centre through the
// real routes (nothing in the ledger is faked; the one exception is said below), and writes their test sessions.
//
//   FITFLEX_USE_CI_DB=1 DATABASE_URL_CI=postgresql://…/fitflex_ci_uat_p61 JWT_SECRET=<the UAT backend's> \
//     node scripts/uat/partner-commercial-uat.mjs <output.json> [--hours=8]
//
// Safety:
//   - refuses NODE_ENV=production and any database not named fitflex_ci_* / fitflex_uat_* / fitflex_e2e_*;
//   - switches are turned on for THIS PROCESS ONLY while seeding; nothing is written to any environment or file of the
//     backend: the UAT backend's own switches are set by the operator (runbook);
//   - every account is made up (display names "UAT …", no phone, no e-mail), every money row is TEST (isTest);
//   - no provider is called: the payment states come from manual "I have paid" notices checked by two TEST finance
//     accounts, exactly as P4 does; nothing is sent by SMS, e-mail, push or WhatsApp;
//   - the output file (mode 600) holds signed sessions that expire after --hours (default 8, at most 12); keep it out of
//     git, share no token in chat, and delete it at teardown.
// Persona list and expected screens: parent repo docs/plans/partner-monetisation/p6-1-uat/.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const out = process.argv[2];
const hours = Number((process.argv.find(a => a.startsWith('--hours=')) || '--hours=8').slice(8));
if (!out || out.startsWith('--')) { console.error('usage: node scripts/uat/partner-commercial-uat.mjs <output.json> [--hours=8]'); process.exit(2); }
if (!Number.isInteger(hours) || hours < 1 || hours > 12) { console.error('refused: --hours must be a whole number from 1 to 12'); process.exit(2); }
if (process.env.NODE_ENV === 'production') { console.error('refused: NODE_ENV=production'); process.exit(1); }

const { db } = await import('../../src/infra/knex-store.mjs');
const name = (await db.raw('select current_database() as n')).rows[0].n;
if (!/^fitflex_(ci|uat|e2e)_[a-z0-9_]+$/.test(name)) {
  console.error(`refused: isolated fitflex_ci_* / fitflex_uat_* / fitflex_e2e_* databases only (got ${name})`);
  await db.destroy(); process.exit(1);
}
const SWITCHES = ['PARTNER_PLANS', 'PARTNER_COMMERCIAL', 'PARTNER_BILLING', 'PARTNER_BILLING_INVOICING', 'PARTNER_BILLING_PAYMENTS',
  'PARTNER_COMMERCIAL_CENTRE', 'PARTNER_SUBSCRIPTION_SELF_SERVICE', 'PARTNER_ADDONS', 'PARTNER_ADDONS_SELF_SERVICE', 'PARTNER_USAGE'];
for (const f of SWITCHES) process.env[f] = '1';
for (const f of ['PARTNER_BILLING_NOTIFICATIONS', 'PARTNER_PLANS_ENFORCE', 'PARTNER_BILLING_PROVIDER_PAYMENTS', 'PARTNER_BILLING_PROVIDER_AMOUNT_ATTESTED', 'PARTNER_BILLING_STANDARD_AUTO_ISSUE']) delete process.env[f];

const { sign, signSession } = await import('../../src/auth/jwt.mjs');
const S = await import('../../src/bootstrap/services.mjs');
const { PROPOSED_TEST_POLICY } = await import('../../src/shared/partner-billing.mjs');
const { TEST_FAMILIES, TEST_CATALOGUE } = await import('../../specs/fixtures/partner-addons-test-catalogue.mjs');
const { mountGuards, mountHttpRoutes } = await import('bfast-function/src/controllers/index.mjs');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const express = createRequire(path.join(root, 'package.json'))('express');
const run = randomUUID().replace(/-/g, '').slice(0, 6);
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const TAX = 'TZ-UAT';
const C = '/admin/partner-commercial'; const B = '/admin/partner-billing'; const PC = '/partner/centre';
const DAY = 86_400_000;

// In-process server on 127.0.0.1 only, the same routes the backend mounts.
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
const must = (out, what) => { if (!out || out.error) throw new Error(`${what}: ${JSON.stringify(out)}`); return out; };
async function user(userType, label, extra = {}) {
  const id = uid(`uat_${userType.slice(0, 3)}`);
  await db('User').insert({ id, userType, displayName: `UAT ${label}`, accountStatus: 'active', onboardingCompleted: true, updatedAt: new Date(), ...extra });
  return id;
}
const adminClaims = (id, acl) => ({ sub: id, userType: 'admin', portalUser: true, aclPermissions: acl });
async function admin(label, acl) { const id = await user('admin', label, { portalUser: true, aclPermissions: acl }); return adminClaims(id, acl); }

// TEST finance and commercial staff. The three named personas (16–18) are what testers use; the two "fixture" pairs only
// make the seed's own two-person approvals (a maker never approves their own request).
const A = {
  cfgMaker: await admin('fixture commercial maker', ['partner_commercial']),
  cfgChecker: await admin('fixture commercial checker', ['partner_commercial_approve']),
  billing: await admin('fixture billing', ['partner_billing']),
  verifier: await admin('fixture verifier', ['partner_billing_verify']),
  verifier2: await admin('fixture verifier 2', ['partner_billing_verify']),
  approver: await admin('fixture approver', ['partner_billing_approve']),
};
const P16 = await admin(`Finance maker ${run}`, ['partner_billing', 'partner_finance_adjust', 'partner_billing_verify', 'partner_finance_view']);
const P17 = await admin(`Finance checker ${run}`, ['partner_finance_approve', 'partner_billing_approve', 'partner_commercial_approve', 'partner_finance_view']);
const P18 = await admin(`Commercial support ${run}`, ['partner_billing', 'partner_finance_view', 'partner_commercial']);

async function commercial(kind, payload) {
  const r = ok(await api('POST', `${C}/requests`, A.cfgMaker, { kind, payload, reason: 'UAT synthetic fixture (not a commercial decision)' }), `request ${kind}`);
  return ok(await api('POST', `${C}/requests/${r.request.id}/decision`, A.cfgChecker, { decision: 'approve' }), `approve ${kind}`);
}
async function finance(kind, payload) {
  const r = ok(await api('POST', `${B}/requests`, A.cfgMaker, { kind, payload, reason: 'UAT synthetic fixture (not a commercial decision)' }), `request ${kind}`);
  return ok(await api('POST', `${B}/requests/${r.request.id}/decide`, A.cfgChecker, { decision: 'approve' }), `approve ${kind}`);
}
const invalidate = () => S.partnerPlanService.invalidate?.();

// ── Policies and TEST plans (illustrative prices, not FitFlex prices) ──────────────────────────────────────────
const existingTax = await db('PartnerTaxPolicyVersion').where({ jurisdiction: TAX }).first();
if (!await db('PartnerBillingPolicyVersion').where({ status: 'approved' }).first()) await finance('billing_policy_publish', { rules: PROPOSED_TEST_POLICY });
if (!existingTax) await finance('tax_policy_publish', { jurisdiction: TAX, treatment: 'standard', rateBps: 1800, pricesIncludeTax: false, level: 'line', rounding: 'half_up' });
async function plan(partnerType, rank, prices, entitlements = {}) {
  const created = ok(await api('POST', `${C}/plans`, A.cfgMaker, { partnerType, key: `uat_${partnerType}_${rank}_${run}`, name: `UAT ${partnerType} plan ${rank}`, rank }), 'plan');
  const draft = ok(await api('POST', `${C}/plans/${created.plan.id}/versions`, A.cfgMaker, { priceTzs: 0, billingPeriod: null, entitlements }), 'plan version');
  await commercial('plan_version_publish', { versionId: draft.version.id });
  for (const [billingPeriod, priceTzs] of Object.entries(prices)) await finance('plan_price_set', { planVersionId: draft.version.id, billingPeriod, priceTzs });
  return draft.version.id;
}
const PLAN = {
  gym: await plan('gym', 40, { monthly: 20000 }),
  gymLow: await plan('gym', 30, { monthly: 10000 }),
  trainer: await plan('trainer', 40, { monthly: 15000 }, { features: { 'trainer.profile': true }, limits: { 'trainer.clients': 25 } }),
  trainerLow: await plan('trainer', 30, { monthly: 8000 }, { features: { 'trainer.profile': true }, limits: { 'trainer.clients': 10 } }),
  vendor: await plan('vendor', 40, { monthly: 15000 }, { features: {}, limits: { 'vendor.products': 20 } }),
};

// TEST add-ons for personas 7 and 9 (one trainer product, one vendor capacity product), published by two people.
const { partnerAddOnService: addOns, partnerBillingService: billing } = S;
async function addOn(key) {
  const item = TEST_CATALOGUE.find(i => i.key === key);
  const fam = TEST_FAMILIES.find(f => f.key === item.family);
  if (fam && !await db('PartnerAddOnFamily').where({ key: fam.key }).first()) must(await addOns.saveFamily({ ...fam, actor: A.cfgMaker.sub }), `family ${fam.key}`);
  let a = await db('PartnerAddOn').where({ key: item.key }).first();
  if (!a) a = must(await addOns.createAddOn({ key: item.key, name: item.name, description: item.note || null, familyKey: item.family, partnerTypes: [item.partnerType], actor: A.cfgMaker.sub }), item.key).addOn;
  let v = await db('PartnerAddOnVersion').where({ addOnId: a.id }).orderBy('version', 'desc').first();
  if (!v) v = must(await addOns.saveDraft({ addOnId: a.id, body: { ...item.version, decisionRef: 'P6.1 UAT synthetic catalogue' }, actor: A.cfgMaker.sub }), `draft ${item.key}`).version;
  if (v.status === 'draft') {
    const r = must(await billing.createRequest({ kind: 'addon_version_publish', payload: { versionId: v.id }, reason: 'UAT synthetic catalogue', actor: A.cfgMaker.sub }), 'publish');
    must(await billing.decideRequest({ id: r.request.id, decision: 'approve', actor: A.cfgChecker.sub }), 'publish approve');
  }
  if (!await db('PartnerAddOnPrice').where({ addOnVersionId: v.id, billingPeriod: 'monthly' }).first()) {
    const r = must(await billing.createRequest({ kind: 'addon_price_set', payload: { addOnVersionId: v.id, billingPeriod: 'monthly', priceTzs: item.priceTzs }, reason: 'UAT synthetic catalogue', actor: A.cfgMaker.sub }), 'price');
    must(await billing.decideRequest({ id: r.request.id, decision: 'approve', actor: A.cfgChecker.sub }), 'price approve');
  }
  return v.id;
}
const ADDON = { trainer: await addOn('test.trainer.additional_clients'), vendor: await addOn('test.vendor.additional_products') };

// ── Helpers on the real routes ─────────────────────────────────────────────────────────────────────────
async function tax(subjectType, subjectId) {
  ok(await api('POST', `${B}/accounts/tax-jurisdiction`, A.billing, { subjectType, subjectId, jurisdiction: TAX }), 'tax');
  return (await db('PartnerBillingAccount').where({ subjectType, subjectId }).first()).id;
}
async function gym(label) {
  const id = uid('uat_gym');
  await db('Gym').insert({ id, name: `UAT ${label} ${run}`, tier: 'standard', location: 'Dar es Salaam (synthetic)', updatedAt: new Date() });
  return id;
}
async function issue(invoiceId) {
  const inv = await db('PartnerInvoice').where({ id: invoiceId }).first();
  if (inv.status === 'draft') ok(await api('POST', `${B}/invoices/${invoiceId}/issue`, A.billing, {}), 'issue');
}
/** A manual "I have paid" notice, checked by two TEST verifiers and approved by a third: the P4 path. */
async function pay(invoiceId, { extraTzs = 0, stopAfter = null } = {}) {
  await issue(invoiceId);
  const inv = await db('PartnerInvoice').where({ id: invoiceId }).first();
  const due = Number(inv.totalTzs) - Number(inv.paidTzs) - Number(inv.creditedTzs);
  const notice = ok(await api('POST', `${B}/invoices/${invoiceId}/payment-notices`, A.verifier, { amountTzs: due + extraTzs, method: 'bank_transfer', reference: `UAT${run}${Date.now()}`, paidOn: new Date().toISOString().slice(0, 10) }), 'notice').notice;
  if (stopAfter === 'reported') return notice;
  ok(await api('POST', `${B}/payment-notices/${notice.id}/verify`, A.verifier2, {}), 'verify');
  ok(await api('POST', `${B}/payment-notices/${notice.id}/decide`, A.approver, { decision: 'approve' }), 'approve');
  invalidate();
  return notice;
}
async function adminSubscribe(subjectType, subjectId, planVersionId) {
  return ok(await api('POST', `${B}/subscriptions`, A.billing, { subjectType, subjectId, planVersionId, billingPeriod: 'monthly' }), 'subscribe');
}

// ── The personas ──────────────────────────────────────────────────────────────────────────────────────
const P = {};
const persona = (n, key, claims, note, extra = {}) => { P[n] = { key, claims, note, ...extra }; };

// 1 Free gym owner (designated billing owner, Free default plan).
const g1 = await gym('Free Gym');
const o1 = await user('gym_operator', `Free gym owner ${run}`, { gymId: g1, gymIds: [g1] });
await commercial('billing_owner_set', { gymId: g1, ownerUserId: o1, commitmentsReviewed: true }); await tax('gym_owner', o1);
persona(1, 'free_gym_owner', { sub: o1, userType: 'gym_operator', gymIds: [g1] }, 'Free plan; may choose a plan (preview, request).');

// 2 Paid gym owner (designated) and 4 co-owner of the same gym (not designated: read-only) and 5 staff of that gym.
const g2 = await gym('Paid Gym');
const o2 = await user('gym_operator', `Paid gym owner ${run}`, { gymId: g2, gymIds: [g2] });
await commercial('billing_owner_set', { gymId: g2, ownerUserId: o2, commitmentsReviewed: true }); await tax('gym_owner', o2);
const s2 = await adminSubscribe('gym_owner', o2, PLAN.gym); await pay(s2.invoice.id);
persona(2, 'paid_gym_owner', { sub: o2, userType: 'gym_operator', gymIds: [g2] }, 'Active TEST paid plan, invoice paid.');
const o4 = await user('gym_operator', `Co-owner ${run}`, { gymId: g2, gymIds: [g2] });
persona(4, 'co_owner_no_billing_authority', { sub: o4, userType: 'gym_operator', gymIds: [g2] }, 'Owner of the paid gym, not its billing owner: reads only; buying is refused (billed_to_another_owner).');
const st5 = await user('gym_staff', `Gym staff ${run}`, { gymId: g2, gymIds: [g2] });
persona(5, 'gym_staff', { sub: st5, userType: 'gym_staff', gymId: g2, gymIds: [g2] }, 'Sees what the plan includes; no money, plans or enquiries.');

// 3 Multi-location owner (two gyms, designated at both).
const g3a = await gym('Multi A'); const g3b = await gym('Multi B');
const o3 = await user('gym_operator', `Multi-location owner ${run}`, { gymId: g3a, gymIds: [g3a, g3b] });
for (const g of [g3a, g3b]) await commercial('billing_owner_set', { gymId: g, ownerUserId: o3, commitmentsReviewed: true });
await tax('gym_owner', o3);
persona(3, 'multi_location_owner', { sub: o3, userType: 'gym_operator', gymIds: [g3a, g3b] }, 'One billing account for both gyms.');

// 6 Free trainer.
const t6 = await user('trainer', `Free trainer ${run}`); await tax('trainer', t6);
persona(6, 'free_trainer', { sub: t6, userType: 'trainer' }, 'Free plan.');

// 7 Trainer with add-ons (paid plan + one paid TEST add-on).
const t7 = await user('trainer', `Trainer with add-ons ${run}`); await tax('trainer', t7);
const s7 = await adminSubscribe('trainer', t7, PLAN.trainer); await pay(s7.invoice.id);
const o7 = ok(await api('POST', '/partner/addons/orders', { sub: t7, userType: 'trainer' }, { addOnVersionId: ADDON.trainer }), 'order trainer add-on');
const o7inv = o7.invoice?.id ?? (await db('PartnerInvoice').join('PartnerBillingAccount as a', 'a.id', 'PartnerInvoice.billingAccountId').where('a.subjectId', t7).where('PartnerInvoice.status', 'draft').first('PartnerInvoice.id'))?.id;
if (o7inv) await pay(o7inv);
persona(7, 'trainer_with_addons', { sub: t7, userType: 'trainer' }, 'Paid TEST plan and an active TEST add-on (extra clients).');

// 8 Free vendor; 9 vendor with extra capacity.
const v8 = await user('vendor', `Free vendor ${run}`); await tax('vendor', v8);
persona(8, 'free_vendor', { sub: v8, userType: 'vendor' }, 'Free plan.');
const v9 = await user('vendor', `Vendor extra capacity ${run}`); await tax('vendor', v9);
const s9 = await adminSubscribe('vendor', v9, PLAN.vendor); await pay(s9.invoice.id);
ok(await api('POST', '/partner/addons/orders', { sub: v9, userType: 'vendor' }, { addOnVersionId: ADDON.vendor, quantity: 2 }), 'order vendor add-on');
const v9inv = (await db('PartnerInvoice').join('PartnerBillingAccount as a', 'a.id', 'PartnerInvoice.billingAccountId').where('a.subjectId', v9).where('PartnerInvoice.status', 'draft').first('PartnerInvoice.id'))?.id;
if (v9inv) await pay(v9inv);
persona(9, 'vendor_extra_capacity', { sub: v9, userType: 'vendor' }, 'TEST plan with 20 products plus an active TEST capacity add-on (extra products, quantity 2).');

// 10 Protected benefits (a protected TEST plan grant by two people).
const t10 = await user('trainer', `Protected benefits ${run}`); await tax('trainer', t10);
await commercial('arrangement_create', { scope: 'account', subjectType: 'trainer', subjectId: t10, kind: 'plan_grant', terms: { planVersionId: PLAN.trainer }, startsAt: new Date(Date.now() - DAY).toISOString(), endsAt: new Date(Date.now() + 180 * DAY).toISOString(), title: `UAT protected grant ${run}`, protected: true, agreementRef: 'UAT-SYNTHETIC' });
persona(10, 'protected_benefits', { sub: t10, userType: 'trainer' }, 'Protected TEST plan grant: choosing that plan is "covered", nothing to buy.');

// 11 Outstanding invoice (issued, unpaid).
const t11 = await user('trainer', `Outstanding invoice ${run}`); await tax('trainer', t11);
const s11 = await adminSubscribe('trainer', t11, PLAN.trainer); await issue(s11.invoice.id);
persona(11, 'outstanding_invoice', { sub: t11, userType: 'trainer' }, 'One issued TEST invoice to pay.');

// 12 Account credit (overpaid by 5,000 TZS TEST: the extra becomes non-cash account credit).
const t12 = await user('trainer', `Account credit ${run}`); await tax('trainer', t12);
const s12 = await adminSubscribe('trainer', t12, PLAN.trainer); await pay(s12.invoice.id, { extraTzs: 5000 });
persona(12, 'account_credit', { sub: t12, userType: 'trainer' }, 'TEST account credit (not cash, not withdrawable).');

// 13 Unresolved payment ("I have paid" reported, not yet checked) and an open payment enquiry.
const t13 = await user('trainer', `Unresolved payment ${run}`); await tax('trainer', t13);
const s13 = await adminSubscribe('trainer', t13, PLAN.trainer); await pay(s13.invoice.id, { stopAfter: 'reported' });
ok(await api('POST', `${PC}/enquiries`, { sub: t13, userType: 'trainer' }, { category: 'payment_not_confirmed', message: 'UAT synthetic: I paid but it still shows unpaid.', relatedType: 'invoice', relatedId: s13.invoice.id }), 'enquiry');
persona(13, 'unresolved_payment', { sub: t13, userType: 'trainer' }, 'Payment reported and waiting for finance; an open payment enquiry (finance queue).');

// 14 Paid but not applied (the real P4 path: the payment is approved, the plan cannot be applied, the case opens).
const t14 = await user('trainer', `Paid not applied ${run}`); await tax('trainer', t14);
const s14 = await adminSubscribe('trainer', t14, PLAN.trainer); await issue(s14.invoice.id);
await db('PartnerSubscription').where({ id: s14.subscription.id }).update({ status: 'cancelled', updatedAt: new Date() }); // synthetic: the only direct write, so activation fails
await pay(s14.invoice.id);
await db('PartnerSubscription').where({ id: s14.subscription.id }).update({ status: 'payment_pending', updatedAt: new Date() }); // finance can now retry activation in UAT
persona(14, 'paid_not_applied', { sub: t14, userType: 'trainer' }, 'Money received, plan not applied: shown as paid, not applied; finance retries activation.');

// 15 Scheduled cancellation (paid plan, cancel at period end by the partner).
const t15 = await user('trainer', `Scheduled cancel ${run}`); await tax('trainer', t15);
const s15 = await adminSubscribe('trainer', t15, PLAN.trainer); await pay(s15.invoice.id);
ok(await api('POST', `${PC}/subscription/cancel`, { sub: t15, userType: 'trainer' }, { reason: 'UAT synthetic: trying the cancel path' }), 'schedule cancel');
persona(15, 'scheduled_cancel', { sub: t15, userType: 'trainer' }, 'Cancels at period end; paid period kept; can resume.');

persona(16, 'finance_maker', P16, 'Issues invoices, records and checks payments, files adjustments; cannot approve own requests.');
persona(17, 'finance_checker', P17, 'Approves finance, payment and commercial requests made by someone else.');
persona(18, 'commercial_support', P18, 'Answers enquiries, reviews billing details; finance queue first.');

// ── Sessions (short-lived) and the output file ─────────────────────────────────────────────────────────
const ttl = hours * 3600;
const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
const sessions = Object.fromEntries(Object.entries(P).map(([n, p]) => [n, { persona: p.key, note: p.note, user: { id: p.claims.sub, userType: p.claims.userType }, token: signSession(p.claims, ttl) }]));
fs.writeFileSync(out, JSON.stringify({ database: name, run, expiresAt, switchesUsedWhileSeeding: SWITCHES, taxConfiguration: TAX, plans: PLAN, addOns: ADDON, gyms: { g1, g2, g3a, g3b }, personas: sessions }, null, 2), { mode: 0o600 });
console.log(`Seeded ${Object.keys(P).length} UAT personas in ${name} (run ${run}); sessions expire ${expiresAt}.`);
for (const [n, p] of Object.entries(P)) console.log(`  ${String(n).padStart(2)}  ${p.key.padEnd(30)} ${p.claims.userType}`);
console.log(`Sessions written to ${out} (mode 600). Do not commit or share it.`);
server.close();
await db.destroy();
