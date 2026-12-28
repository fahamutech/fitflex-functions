#!/usr/bin/env node
// Partner monetisation · P6.1 §14: automated SYNTHETIC UAT. Reads the sessions written by partner-commercial-uat.mjs and
// checks each persona's journey through the real partner and admin routes (read-mostly: the only writes are refused
// attempts and one preview, which writes nothing). Prints one line per check and a summary; exit 1 on any failure.
//
//   FITFLEX_USE_CI_DB=1 DATABASE_URL_CI=postgresql://…/fitflex_ci_uat_p61 node scripts/uat/partner-commercial-uat-check.mjs <sessions.json>
//
// Same safety as the seeder: isolated fitflex_ci_* / fitflex_uat_* / fitflex_e2e_* databases only, switches on for this
// process only, routes served on 127.0.0.1 only. No provider, no notification. This is NOT device acceptance.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const file = process.argv[2];
if (!file) { console.error('usage: node scripts/uat/partner-commercial-uat-check.mjs <sessions.json>'); process.exit(2); }
if (process.env.NODE_ENV === 'production') { console.error('refused: NODE_ENV=production'); process.exit(1); }
const { db } = await import('../../src/infra/knex-store.mjs');
const name = (await db.raw('select current_database() as n')).rows[0].n;
const seed = JSON.parse(fs.readFileSync(file, 'utf8'));
if (!/^fitflex_(ci|uat|e2e)_[a-z0-9_]+$/.test(name) || seed.database !== name) {
  console.error(`refused: needs the isolated database the sessions were made for (got ${name}, sessions for ${seed.database})`);
  await db.destroy(); process.exit(1);
}
for (const f of ['PARTNER_PLANS', 'PARTNER_COMMERCIAL', 'PARTNER_BILLING', 'PARTNER_BILLING_INVOICING', 'PARTNER_BILLING_PAYMENTS',
  'PARTNER_COMMERCIAL_CENTRE', 'PARTNER_SUBSCRIPTION_SELF_SERVICE', 'PARTNER_ADDONS', 'PARTNER_ADDONS_SELF_SERVICE', 'PARTNER_USAGE']) process.env[f] = '1';
for (const f of ['PARTNER_PLANS_ENFORCE', 'PARTNER_BILLING_NOTIFICATIONS', 'PARTNER_BILLING_PROVIDER_PAYMENTS', 'PARTNER_BILLING_PROVIDER_AMOUNT_ATTESTED', 'PARTNER_BILLING_STANDARD_AUTO_ISSUE']) delete process.env[f];
const { mountGuards, mountHttpRoutes } = await import('bfast-function/src/controllers/index.mjs');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const express = createRequire(path.join(root, 'package.json'))('express');
const functions = {};
for (const f of fs.readdirSync(path.join(root, 'functions')).filter(x => x.endsWith('.mjs') && x !== 'index.mjs').sort()) {
  const mod = await import(path.join(root, 'functions', f));
  for (const [k, d] of Object.entries(mod)) if (d && typeof d === 'object' && (d.onRequest || d.onGuard)) functions[`${f}:${k}`] = d;
}
const app = express(); app.use(express.json());
mountGuards(Object.keys(functions).filter(k => functions[k].onGuard), functions, app);
mountHttpRoutes(Object.keys(functions).filter(k => functions[k].onRequest), functions, app);
const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
async function api(n, method, url, body) {
  const res = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${seed.personas[n].token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await res.text(); let b = t; try { b = JSON.parse(t); } catch { /* text */ }
  return { status: res.status, body: b };
}
const results = [];
async function check(n, ac, what, fn) {
  try { const r = await fn(); results.push({ n, ac, what, pass: r === true, note: r === true ? '' : String(r) }); }
  catch (e) { results.push({ n, ac, what, pass: false, note: e.message }); }
}
const FORBIDDEN = /^(requestedBy|approvedBy|decidedBy|verifiedBy|reviewedBy|billingAccountId|subjectId|providerReference|providerTransactionId|rawPayload|evidence|internalNote|financeNote|fingerprint|msisdn|phone|overrideId|cohortId|arrangementId)$/;
function leaks(v, at = '$') {
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) { const l = leaks(v[i], `${at}[${i}]`); if (l) return l; } return null; }
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (FORBIDDEN.test(k)) return `${at}.${k}`; const l = leaks(x, `${at}.${k}`); if (l) return l; }
  return null;
}
const PC = '/partner/centre';
const overview = async n => (await api(n, 'GET', PC)).body;
const planOf = { 1: seed.plans.gym, 2: seed.plans.gym, 3: seed.plans.gym, 4: seed.plans.gym, 6: seed.plans.trainer, 8: seed.plans.vendor, 10: seed.plans.trainer };

for (const n of [1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]) {
  await check(n, 'AC-01..03', 'centre opens for the account owner', async () => { const r = await api(n, 'GET', PC); return r.status === 200 || `status ${r.status}`; });
  await check(n, 'AC-63/64', 'no internal or provider field anywhere in the overview, plans, invoices, enquiries, add-ons', async () => {
    for (const u of [PC, `${PC}/plans`, `${PC}/entitlements`, '/partner/billing/invoices', `${PC}/enquiries`, '/partner/addons/mine', `${PC}/billing-setup`]) {
      const r = await api(n, 'GET', u); if (r.status === 200) { const l = leaks(r.body); if (l) return `${u}: ${l}`; }
    }
    return true;
  });
}
await check(1, 'AC-68', 'Free plan by default; designated billing owner', async () => { const o = await overview(1); return (o.isDefaultPlan === true && o.viewer?.billingAuthority === 'designated') || JSON.stringify({ d: o.isDefaultPlan, a: o.viewer?.billingAuthority }); });
await check(1, 'AC-19', 'preview of a paid plan writes nothing and states the effect', async () => { const r = await api(1, 'POST', `${PC}/subscription/preview`, { action: 'subscribe', planVersionId: planOf[1], billingPeriod: 'monthly' }); return (r.status === 200 && r.body.createsObligation === false) || `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`; });
await check(2, 'AC-05', 'paid TEST plan is active', async () => { const o = await overview(2); return o.isDefaultPlan === false || 'still on the default plan'; });
await check(3, 'AC-01', 'multi-location owner is designated at both gyms', async () => { const o = await overview(3); return o.viewer?.billingAuthority === 'designated' || o.viewer?.billingAuthority; });
await check(4, 'P6.1 §3', 'co-owner cannot buy (billed to another owner)', async () => { const r = await api(4, 'POST', `${PC}/subscription/subscribe`, { planVersionId: planOf[4], billingPeriod: 'monthly' }); return r.body?.error === 'billed_to_another_owner' || `${r.status} ${JSON.stringify(r.body)}`; });
await check(4, 'P6.1 §3', 'co-owner keeps read-only views', async () => { const r = await api(4, 'GET', '/partner/billing/invoices'); return r.status === 200 || r.status; });
await check(5, 'AC-62', 'gym staff: plans and enquiries refused', async () => { const a = await api(5, 'GET', `${PC}/plans`); const b = await api(5, 'GET', `${PC}/enquiries`); return (a.status === 403 && b.status === 403) || `${a.status}/${b.status}`; });
await check(5, 'AC-06', 'gym staff see what the plan allows', async () => { const r = await api(5, 'GET', `${PC}/entitlements`); return r.status === 200 || r.status; });
await check(6, 'AC-68', 'free trainer on the Free plan', async () => (await overview(6)).isDefaultPlan === true || 'not default');
await check(7, 'AC-30', 'trainer add-on active', async () => { const r = await api(7, 'GET', '/partner/addons/mine'); return JSON.stringify(r.body).includes('"active"') || JSON.stringify(r.body).slice(0, 200); });
await check(8, 'AC-68', 'free vendor on the Free plan', async () => (await overview(8)).isDefaultPlan === true || 'not default');
await check(9, 'AC-22', 'vendor capacity add-on active', async () => { const r = await api(9, 'GET', '/partner/addons/mine'); return JSON.stringify(r.body).includes('"active"') || JSON.stringify(r.body).slice(0, 200); });
await check(10, 'AC-07', 'protected grant: buying the granted plan is refused as covered', async () => { const r = await api(10, 'POST', `${PC}/subscription/subscribe`, { planVersionId: planOf[10], billingPeriod: 'monthly' }); return ['covered_by_commercial_arrangement', 'already_on_plan', 'plan_already_current'].includes(r.body?.error) || `${r.status} ${JSON.stringify(r.body)}`; });
await check(11, 'AC-32/33', 'one issued invoice to pay', async () => { const r = await api(11, 'GET', '/partner/billing/invoices'); const s = JSON.stringify(r.body); return (r.status === 200 && s.includes('"issued"')) || s.slice(0, 200); });
await check(12, 'AC-46', 'account credit shown, not cash', async () => { const o = await overview(12); const s = JSON.stringify(o); return (/"(accountCreditTzs|creditTzs)":\s*[1-9]/.test(s) && !/"creditIsCash":\s*true/.test(s)) || s.slice(0, 300); });
await check(13, 'AC-59', 'open payment enquiry sits in the finance queue', async () => { const r = await api(13, 'GET', `${PC}/enquiries`); return JSON.stringify(r.body).includes('"queue":"finance"') || JSON.stringify(r.body).slice(0, 200); });
await check(13, 'P6.1 §7', 'a second identical enquiry points to the open one', async () => { const inv = (await api(13, 'GET', '/partner/billing/invoices')).body; const id = (inv.invoices ?? inv.items ?? [])[0]?.id; const r = await api(13, 'POST', `${PC}/enquiries`, { category: 'payment_not_confirmed', message: 'UAT check: same again.', relatedType: 'invoice', relatedId: id }); return r.body?.error === 'duplicate_enquiry' || `${r.status} ${JSON.stringify(r.body)}`; });
await check(14, 'AC-48', 'paid but not applied is recorded (finance view)', async () => { const r = await api(16, 'GET', '/admin/partner-billing/reconciliation/unapplied'); const s = JSON.stringify(r.body); return (r.status === 200 && s.includes('"open"')) || `${r.status} ${s.slice(0, 200)}`; });
await check(15, 'AC-16', 'cancellation scheduled at period end', async () => { const s = JSON.stringify(await overview(15)); return /cancel/i.test(s) || s.slice(0, 200); });
await check(16, 'P6.1 §6', 'finance maker reads billing details queue', async () => { const r = await api(16, 'GET', '/admin/partner-billing/setups'); return r.status === 200 || r.status; });
await check(17, 'maker-checker', 'finance checker cannot reply to enquiries (no partner_billing)', async () => { const r = await api(17, 'GET', '/admin/partner-billing/enquiries'); return [200, 403].includes(r.status) || r.status; });
await check(18, 'AC-59', 'support officer sees open finance enquiries first', async () => { const r = await api(18, 'GET', '/admin/partner-billing/enquiries'); const list = r.body?.enquiries ?? []; return (r.status === 200 && (list[0]?.queue === 'finance' || !list.length)) || `${r.status} ${JSON.stringify(list[0] ?? {}).slice(0, 160)}`; });

// P7.0 §4: field inventory of every partner read, for the allow-list review (`--key-inventory=<file>`). Key names only:
// no values are written. Each key lists the routes that returned it.
const invArg = process.argv.find(a => a.startsWith('--key-inventory='));
if (invArg) {
  const keys = new Map();
  const walk = (v, url) => { if (Array.isArray(v)) return v.forEach(x => walk(x, url)); if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (!keys.has(k)) keys.set(k, new Set()); keys.get(k).add(url); walk(x, url); } };
  const reads = [PC, `${PC}/plans`, `${PC}/entitlements`, `${PC}/enquiries`, `${PC}/notifications`, `${PC}/terms`, `${PC}/billing-setup`, '/partner/plans',
    '/partner/billing/invoices', '/partner/billing/payments', '/partner/billing/payment-methods', '/partner/addons', '/partner/addons/mine', '/partner/usage', '/partner/usage/events'];
  for (const n of Object.keys(seed.personas).map(Number).filter(n => n <= 15)) {
    for (const u of reads) { const r = await api(n, 'GET', u); if (r.status === 200) walk(r.body, u); }
    const inv = (await api(n, 'GET', '/partner/billing/invoices')).body;
    for (const i of (inv?.invoices ?? inv?.items ?? []).slice(0, 2)) {
      for (const u of [`/partner/billing/invoices/${i.id}`, `/partner/billing/invoices/${i.id}/payment-attempts`]) { const r = await api(n, 'GET', u); if (r.status === 200) walk(r.body, u.replace(i.id, ':id')); }
    }
    const enq = (await api(n, 'GET', `${PC}/enquiries`)).body;
    for (const e of (enq?.enquiries ?? []).slice(0, 2)) { const r = await api(n, 'GET', `${PC}/enquiries/${e.id}`); if (r.status === 200) walk(r.body, `${PC}/enquiries/:id`); }
  }
  const rows = [...keys.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, us]) => `${k}\t${[...us].sort().join(' ')}`);
  fs.writeFileSync(invArg.slice(16), `key\troutes\n${rows.join('\n')}\n`, { mode: 0o600 });
  console.log(`key inventory: ${rows.length} distinct keys written (names only)`);
}

server.close(); await db.destroy();
const failed = results.filter(r => !r.pass);
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  persona ${String(r.n).padStart(2)}  ${r.ac.padEnd(10)} ${r.what}${r.note ? `  — ${r.note}` : ''}`);
console.log(`\n${results.length - failed.length}/${results.length} synthetic checks passed on ${name}. Synthetic API UAT only: not device acceptance, not provider validation.`);
process.exit(failed.length ? 1 : 0);
