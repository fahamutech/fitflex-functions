// Website intake against the CI database: leads and button counts are stored, rate-limited and alerted;
// the routes stay closed while WEBSITE_INTAKE is off.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/infra/knex-store.mjs';
import { createWebsiteIntakeService } from '../src/services/website-intake-service.mjs';
import { websiteLead, websiteEvent } from '../functions/website-intake.mjs';

const ids = [];
const pages = new Set();
after(async () => {
  if (ids.length) await db('WebsiteLead').whereIn('id', ids).del();
  if (pages.size) await db('WebsiteEvent').whereIn('page', [...pages]).del();
});

function service({ smsResult = { outcome: 'sent' }, env = {} } = {}) {
  const calls = { alerts: [], sms: [] };
  const fetchImpl = async (url, init) => { calls.alerts.push({ url, body: JSON.parse(init.body) }); return { ok: true, status: 200 }; };
  const sms = { send: async (m) => { calls.sms.push(m); return { results: [smsResult] }; } };
  return { calls, svc: createWebsiteIntakeService({ db, sms, fetchImpl, env: { WEBSITE_LEAD_ALERT_WEBHOOK: 'https://hooks.example/alert', ...env } }) };
}
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;

test('a lead is stored with a hashed address, alerted, and never keeps the address itself', async () => {
  const { svc, calls } = service();
  const address = ip();
  const out = await svc.submitLead({ ip: address, userAgent: 'spec', body: { type: 'gym_application', fields: { gym_name: 'Spec Gym', owner_name: 'Spec Owner', phone: '0712345678', consent: 'yes' }, page: '/partners/gyms/', lang: 'sw' } });
  assert.equal(out.ok, true);
  ids.push(out.id);
  const row = await db('WebsiteLead').where({ id: out.id }).first();
  assert.equal(row.type, 'gym_application');
  assert.equal(row.phone, '+255712345678');
  assert.equal(row.name, 'Spec Owner');
  assert.equal(row.lang, 'sw');
  assert.equal(row.status, 'new');
  assert.equal(row.fields.gym_name, 'Spec Gym');
  assert.equal(row.ipHash, svc.ipHashOf(address));
  assert.ok(!JSON.stringify(row).includes(address));
  assert.equal(row.alertStatus, 'alert_sent');
  assert.equal(calls.alerts.length, 1);
  assert.match(calls.alerts[0].body.text, /New gym application: Spec Gym/);
  assert.equal(calls.sms.length, 0);
});

test('an app-link request texts the link once a day, under the app_link category', async () => {
  const { svc, calls } = service();
  const out = await svc.submitLead({ ip: ip(), body: { type: 'sms_link', fields: { phone: '0712000111' }, lang: 'en' } });
  ids.push(out.id);
  assert.equal(calls.sms.length, 1);
  assert.equal(calls.sms[0].category, 'app_link');
  assert.equal(calls.sms[0].recipients[0].phone, '+255712000111');
  assert.match(calls.sms[0].recipients[0].dedupeKey, /^app_link:\+255712000111:\d{4}-\d{2}-\d{2}$/);
  assert.equal((await db('WebsiteLead').where({ id: out.id }).first()).alertStatus, 'alert_sent,sms_sent');
  assert.equal(out.sms, 'accepted');
});

test('the app-link answer tells the website whether the text went: accepted, duplicate or failed', async () => {
  const dup = service({ smsResult: { outcome: 'skipped', reason: 'duplicate' } });
  const a = await dup.svc.submitLead({ ip: ip(), body: { type: 'sms_link', fields: { phone: '0712000222' } } });
  ids.push(a.id);
  assert.equal(a.sms, 'duplicate');
  const off = service({ smsResult: { outcome: 'skipped', reason: 'not_configured' } });
  const b = await off.svc.submitLead({ ip: ip(), body: { type: 'sms_link', fields: { phone: '0712000333' } } });
  ids.push(b.id);
  assert.equal(b.sms, 'failed');
  const c = await off.svc.submitLead({ ip: ip(), body: { type: 'contact', fields: { name: 'No sms', consent: 'yes' } } });
  ids.push(c.id);
  assert.equal(c.sms, undefined);
});

test('a bot (honeypot) is told it worked, and nothing is stored', async () => {
  const { svc } = service();
  const before = Number((await db('WebsiteLead').count({ n: '*' }))[0].n);
  assert.deepEqual(await svc.submitLead({ ip: ip(), body: { type: 'contact', fields: { consent: 'yes', website: 'x' } } }), { ok: true });
  assert.equal(Number((await db('WebsiteLead').count({ n: '*' }))[0].n), before);
});

test('one address can send 5 leads in 10 minutes; the sixth is refused', async () => {
  const { svc } = service({ env: { WEBSITE_LEAD_ALERT_WEBHOOK: '' } });
  const address = ip();
  for (let i = 0; i < 5; i += 1) {
    const out = await svc.submitLead({ ip: address, body: { type: 'contact', fields: { name: `Spec ${i}`, consent: 'yes' } } });
    assert.equal(out.ok, true); ids.push(out.id);
  }
  assert.deepEqual(await svc.submitLead({ ip: address, body: { type: 'contact', fields: { name: 'Spec 6', consent: 'yes' } } }), { error: 'rate_limited', status: 429 });
  const other = await svc.submitLead({ ip: ip(), body: { type: 'contact', fields: { name: 'Spec other', consent: 'yes' } } });
  assert.equal(other.ok, true); ids.push(other.id);
  assert.equal((await db('WebsiteLead').where({ id: other.id }).first()).alertStatus, 'alert_not_configured');
});

test('a body that is too large or invalid is refused before anything is stored', async () => {
  const { svc } = service();
  assert.deepEqual(await svc.submitLead({ ip: ip(), rawSize: 20_000, body: { type: 'contact' } }), { error: 'too_large', status: 413 });
  assert.deepEqual(await svc.submitLead({ ip: ip(), body: { type: 'contact', fields: {} } }), { error: 'consent_required', status: 422 });
});

test('a button count stores only event, label, page and language', async () => {
  const { svc } = service();
  const page = `/spec-${Date.now()}/`;
  pages.add(page);
  assert.deepEqual(await svc.recordEvent({ body: { event: 'choose_pass', label: 'Pro', page, lang: 'sw', visitor: 'x' } }), { stored: true });
  assert.deepEqual(await svc.recordEvent({ body: { event: 'nope', page } }), { stored: false });
  const rows = await db('WebsiteEvent').where({ page });
  assert.equal(rows.length, 1);
  assert.deepEqual({ event: rows[0].event, label: rows[0].label, lang: rows[0].lang }, { event: 'choose_pass', label: 'pro', lang: 'sw' });
});

test('both routes answer 404 feature_disabled while WEBSITE_INTAKE is off', async () => {
  const was = process.env.WEBSITE_INTAKE;
  delete process.env.WEBSITE_INTAKE;
  try {
    for (const route of [websiteLead, websiteEvent]) {
      const guards = [].concat(route.onGuard);
      let status = null; let body = null; let passed = false;
      const res = { status(s) { status = s; return this; }, json(b) { body = b; return this; } };
      for (const g of guards) await g({ method: 'POST' }, res, () => { passed = true; });
      assert.equal(passed, false, route.path);
      assert.deepEqual([status, body], [404, { error: 'feature_disabled' }], route.path);
    }
  } finally { if (was !== undefined) process.env.WEBSITE_INTAKE = was; }
});
