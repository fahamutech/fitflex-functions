// Service messages on WhatsApp (WHATSAPP_SERVICE_MESSAGES): reminders by
// WhatsApp first with SMS as the way back, notices only when no phone took
// the push, Meta's receipts, the admin steps for going live, and that
// nothing changes while it is off. Runs on the fake providers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { createFakeWhatsAppProvider } from '../src/integrations/whatsapp/fake-provider.mjs';
import { createMetaWhatsAppProvider } from '../src/integrations/whatsapp/meta-provider.mjs';
import { createFakeSmsProvider } from '../src/integrations/sms/provider.mjs';
import { createSmsService } from '../src/services/sms-service.mjs';
import { createWhatsAppChannelService } from '../src/services/whatsapp-channel-service.mjs';
import { createWhatsAppServiceMessages } from '../src/services/whatsapp-service-messages.mjs';
import { createNotificationService } from '../src/services/notification-service.mjs';
import { NOTIFICATION_TEXTS, notificationText } from '../src/shared/notification-texts.mjs';
import { variablesIn } from '../src/shared/communications.mjs';
import { NOTICE_TEMPLATES, SERVICE_TEMPLATES, WHATSAPP_FOOTER, serviceTemplate, serviceWords } from '../src/shared/whatsapp-service-templates.mjs';
import { whatsappServiceMessagesOn } from '../src/shared/feature-flags.mjs';

const uid = (p) => `${p}_${randomUUID().slice(0, 8)}`;
const quiet = { warn() {}, error() {} };
const made = { users: [], phones: [], trainers: [] };
// A provider name of its own, so this file's registry rows never meet another's.
const PROVIDER = `fake_${randomUUID().slice(0, 8)}`;

// End digits 3-9 only: the fake provider gives …0000 to …0002 a meaning.
const phone = (end = '') => {
  const p = `07${String(Math.floor(Math.random() * 1e8)).padStart(8, '3').slice(0, 8 - (end.length || 1))}${end || '5'}`;
  made.phones.push(`+255${p.slice(1)}`);
  return p;
};
const e164 = (local) => `+255${local.slice(1)}`;
async function user(fields = {}, prefs = null) {
  const id = uid('usr');
  await db('User').insert({ id, userType: 'member', displayName: 'Asha Mrema', updatedAt: new Date(), ...fields });
  made.users.push(id);
  if (prefs) await db('CommunicationPreference').insert({ id, ...prefs, updatedAt: new Date() });
  return id;
}

/** One server: its clock, switch and providers. */
function server({ on = true, sms: smsOn = true } = {}) {
  const s = { on, at: null, killed: false };
  const now = () => new Date(s.at ?? Date.now());
  s.wa = Object.assign(createFakeWhatsAppProvider(), { name: PROVIDER });
  s.smsProvider = smsOn ? createFakeSmsProvider() : { configured: false, name: 'not_configured' };
  const channel = { provider: s.wa, available: () => !s.killed };
  s.messages = createWhatsAppServiceMessages({
    db, channel, enabled: () => s.on, now, logger: quiet,
    sendSms: async ({ phone: to, userId, text, dedupeKey }) =>
      (await s.sms.send({ category: 'reminder', text, recipients: [{ phone: to, userId, dedupeKey }] })).results[0],
  });
  s.sms = createSmsService({ db, provider: s.smsProvider, logger: quiet, whatsapp: () => s.messages });
  s.onWhatsApp = (n) => s.wa.sent.filter(x => x.to === e164(n));
  s.bySms = (n) => (s.smsProvider.sent || []).filter(x => x.to.includes(e164(n))).map(x => x.text);
  return s;
}
const logOf = (userId) => db('WhatsAppLog').where({ userId }).orderBy('createdAt');
const receipt = (s, n, status, error) => s.messages.applyStatus({ providerMessageId: s.onWhatsApp(n).at(-1).providerMessageId, status, error });

let trainer;
let gym;
async function booking(memberId, hours = 2) {
  const start = new Date(Date.now() + hours * 3_600_000 + 3 * 3_600_000); // EAT wall clock
  const id = uid('tbk');
  await db('TrainerBooking').insert({
    id, memberId, trainerId: trainer, gymId: gym, date: start.toISOString().slice(0, 10), slot: start.toISOString().slice(11, 16), amountTzs: 20000, status: 'confirmed',
  });
  return id;
}

before(async () => {
  gym = uid('gym');
  await db('Gym').insert({ id: gym, name: 'Kilele Gym', tier: 'standard', status: 'active', location: uid('Moshi'), updatedAt: new Date() });
  trainer = uid('trn');
  await db('TrainerProfile').insert({ id: trainer, displayName: 'Baraka Mushi', updatedAt: new Date() });
  for (const t of SERVICE_TEMPLATES) for (const language of ['en', 'sw']) {
    await db('WhatsAppTemplate').insert({
      id: uid('wat'), provider: PROVIDER, providerTemplateName: t.name, language, category: 'utility',
      variables: t.variables, approvalStatus: 'approved', createdAt: new Date(), updatedAt: new Date(),
    });
  }
});
after(async () => {
  await db('WhatsAppTemplate').where({ provider: PROVIDER }).del();
  if (made.phones.length) {
    await db('WhatsAppLog').whereIn('phone', made.phones).del();
    await db('SmsLog').whereIn('phone', made.phones).del();
  }
  await db('TrainerBooking').where({ trainerId: trainer }).del();
  await db('TrainerProfile').where({ id: trainer }).del();
  await db('Gym').where({ id: gym }).del();
  if (made.users.length) await db('User').whereIn('id', made.users).del();
});

// ── the texts ──────────────────────────────────────────────────────────────

test('every template keeps to Meta\'s rules, in both languages, and sells nothing', () => {
  for (const t of SERVICE_TEMPLATES) {
    assert.match(t.name, /^fitflex_[a-z_]+$/);
    assert.equal(t.category, 'utility');
    for (const language of ['en', 'sw']) {
      const body = t.bodies[language];
      assert.deepEqual([...variablesIn(body)].sort(), [...t.variables].sort(), `${t.key} ${language}: same variables`);
      assert.ok(!body.startsWith('{{') && !/\}\}\W*$/.test(body), `${t.key} ${language}: no variable at either end`);
      assert.ok(body.length <= 1024 && !/—|\bSW:|review/i.test(body));
      assert.ok(!/renew now|lipia tena|discount|punguzo|offer|ofa\b/i.test(body), `${t.key} ${language}: reads as marketing`);
    }
    for (const v of t.variables) assert.ok(t.examples[v], `${t.key}: an example for ${v}`);
  }
  for (const f of Object.values(WHATSAPP_FOOTER)) assert.ok(f.length <= 60);
});

test('each notice with a WhatsApp version exists, and fills every value even when names are missing', () => {
  for (const [noticeKey, entry] of Object.entries(NOTICE_TEMPLATES)) {
    assert.ok(NOTIFICATION_TEXTS[noticeKey], noticeKey);
    const values = entry.values({ slots: '2027-01-29 17:00', ref: 'FF-1' }, serviceWords('sw'), null);
    for (const v of serviceTemplate(entry.key).variables) assert.ok(values[v], `${noticeKey}: ${v}`);
  }
  const values = NOTICE_TEMPLATES.shop_parcel_at_gym.values({ ref: 'FF-1', gym: 'Kilele', code: '123456' }, serviceWords('en'), null);
  assert.ok(!Object.values(values).includes('123456'), 'the pickup code stays in the app');
});

test('the switch is off unless set', () => {
  const before = process.env.WHATSAPP_SERVICE_MESSAGES;
  delete process.env.WHATSAPP_SERVICE_MESSAGES;
  assert.equal(whatsappServiceMessagesOn(), false);
  process.env.WHATSAPP_SERVICE_MESSAGES = 'true';
  assert.equal(whatsappServiceMessagesOn(), true);
  if (before === undefined) delete process.env.WHATSAPP_SERVICE_MESSAGES; else process.env.WHATSAPP_SERVICE_MESSAGES = before;
});

// ── reminders ──────────────────────────────────────────────────────────────

test('off: reminders go by SMS exactly as before', async () => {
  const s = server({ on: false });
  const n = phone();
  const id = await user({ phone: n });
  await booking(id);
  await s.sms.sendDueReminders();
  assert.equal(s.bySms(n).length, 1);
  assert.equal(s.onWhatsApp(n).length, 0);
  assert.equal((await logOf(id)).length, 0);

  // Switched on an hour later: the one already texted is not sent again.
  s.on = true;
  await s.sms.sendDueReminders();
  assert.equal(s.onWhatsApp(n).length, 0);
});

test('on: a session reminder goes by WhatsApp once, in the member\'s language, and no SMS follows when it is delivered', async () => {
  const s = server();
  const [n1, n2] = [phone(), phone()];
  const sw = await user({ phone: n1 });
  const en = await user({ phone: n2, displayName: 'Peter Shayo' }, { locale: 'en' });
  await booking(sw); await booking(en);
  await s.sms.sendDueReminders();
  const [m] = s.onWhatsApp(n1);
  assert.equal(m.templateName, 'fitflex_session_reminder');
  assert.equal(m.language, 'sw');
  assert.deepEqual(m.parameterNames, ['member_name', 'trainer_name', 'session_time', 'gym_name']);
  assert.equal(m.parameters[0], 'Asha');
  assert.equal(m.parameters[3], 'Kilele Gym');
  assert.equal(s.onWhatsApp(n2)[0].language, 'en');

  assert.equal(await receipt(s, n1, 'delivered'), true);
  await s.sms.sendDueReminders();
  s.at = Date.now() + 2 * 3_600_000;
  await s.messages.runFallbacks();
  assert.equal(s.onWhatsApp(n1).length, 1);
  assert.deepEqual(s.bySms(n1), []);

  // Turned off later the same day: still not sent a second time.
  s.on = false; s.at = null;
  await s.sms.sendDueReminders();
  assert.deepEqual(s.bySms(n1), []);
});

test('a number WhatsApp refuses gets the SMS at once; one Meta reports as failed gets it from the job, once', async () => {
  const s = server();
  const [refused, later] = [phone('0000'), phone()];
  await booking(await user({ phone: refused }));
  const id = await user({ phone: later });
  await booking(id);
  const r = await s.sms.sendDueReminders();
  assert.ok(r.bookings.sent >= 2);
  assert.match(s.bySms(refused)[0], /^FitFlex: Habari Asha, kipindi chako/);
  assert.deepEqual(s.bySms(later), []);

  await receipt(s, later, 'failed', '131026: Message undeliverable');
  await s.messages.runFallbacks();
  await s.messages.runFallbacks();
  assert.equal(s.bySms(later).length, 1);
  const [row] = await logOf(id);
  assert.deepEqual([row.status, row.smsState, row.error], ['failed', 'sent', '131026: Message undeliverable']);
  assert.equal(s.bySms(refused).length, 1);
});

test('not delivered within 45 minutes: the SMS goes, unless the member switched SMS off', async () => {
  const s = server();
  const [n1, n2] = [phone(), phone()];
  await booking(await user({ phone: n1 }));
  const noSms = await user({ phone: n2 }, { smsTransactional: false });
  await booking(noSms);
  await s.sms.sendDueReminders();
  assert.equal(s.onWhatsApp(n2).length, 1, 'WhatsApp is their own switch');
  await s.messages.runFallbacks();
  assert.deepEqual(s.bySms(n1), [], 'too early');
  s.at = Date.now() + 46 * 60_000;
  await s.messages.runFallbacks();
  assert.equal(s.bySms(n1).length, 1);
  assert.deepEqual(s.bySms(n2), []);
  assert.equal((await logOf(noSms))[0].smsState, 'not_sent');
});

test('a busy SMS provider is tried again on the next run', async () => {
  const s = server();
  const n = phone();
  const id = await user({ phone: n });
  await booking(id);
  await s.sms.sendDueReminders();
  await receipt(s, n, 'failed');
  const real = s.smsProvider.send;
  s.smsProvider.send = async () => ({ ok: false, error: 'provider_unreachable', retryable: true });
  await s.messages.runFallbacks();
  assert.equal((await logOf(id))[0].smsState, null);
  s.smsProvider.send = real;
  await s.messages.runFallbacks();
  assert.equal(s.bySms(n).length, 1);
  assert.equal((await logOf(id))[0].smsState, 'sent');
});

test('opted out of WhatsApp, a template not approved, or the admin switch off: SMS as before', async () => {
  const s = server();
  const [n1, n2, n3] = [phone(), phone(), phone()];
  await booking(await user({ phone: n1 }, { whatsappOptedOutAt: new Date(), whatsappTransactional: false }));
  await s.sms.sendDueReminders();
  assert.deepEqual([s.onWhatsApp(n1).length, s.bySms(n1).length], [0, 1]);

  const row = () => db('WhatsAppTemplate').where({ provider: PROVIDER, providerTemplateName: 'fitflex_session_reminder', language: 'sw' });
  await row().update({ approvalStatus: 'paused' });
  await booking(await user({ phone: n2 }));
  await s.sms.sendDueReminders();
  await row().update({ approvalStatus: 'approved' });
  assert.deepEqual([s.onWhatsApp(n2).length, s.bySms(n2).length], [0, 1]);

  s.killed = true;
  await booking(await user({ phone: n3 }));
  await s.sms.sendDueReminders();
  assert.deepEqual([s.onWhatsApp(n3).length, s.bySms(n3).length], [0, 1]);
});

test('reminders still go by WhatsApp on a server with no SMS provider', async () => {
  const s = server({ sms: false });
  const n = phone();
  await booking(await user({ phone: n }));
  await s.sms.sendDueReminders();
  assert.equal(s.onWhatsApp(n).length, 1);
  s.on = false;
  assert.ok((await s.sms.sendDueReminders()).skipped);
});

// ── notices ────────────────────────────────────────────────────────────────

test('a notice goes by WhatsApp only when no phone took the push, and only for the notices listed', async () => {
  const s = server();
  const n = phone();
  const id = await user({ phone: n }, { locale: 'sw' });
  const rows = new Map();
  let devices = [{ userId: id, token: 't1' }];
  const notifier = createNotificationService({
    users: {}, logger: quiet,
    deviceTokens: { filterByColumnAsync: async () => devices, removeAsync: async () => {} },
    notifications: { insertAsync: async (r) => { if (rows.has(r.id)) throw new Error('taken'); rows.set(r.id, r); }, findByIdAsync: async (x) => rows.get(x) ?? null },
    getMessaging: () => ({ sendEachForMulticast: async ({ tokens }) => ({ successCount: tokens.length, failureCount: 0, responses: tokens.map(() => ({ success: true, messageId: 'm' })) }) }),
    onPushMissed: (userId, notice) => s.messages.notice(userId, notice),
  });
  const confirmed = { type: 'trainer_booking_confirmed', ...notificationText('trainer_booking_confirmed_member', { trainerName: 'Baraka', count: 1, slots: '2027-01-29 17:00' }) };
  await notifier.notify(id, { id: uid('ntf'), ...confirmed });
  assert.equal(s.onWhatsApp(n).length, 0, 'the free push was enough');

  devices = [];
  const key = uid('ntf');
  await notifier.notify(id, { id: key, ...confirmed });
  await notifier.notify(id, { id: key, ...confirmed });
  assert.equal(s.onWhatsApp(n).length, 1, 'once');
  assert.deepEqual(s.onWhatsApp(n)[0].parameters, ['Baraka', '2027-01-29 17:00']);
  await notifier.notify(id, { type: 'social_kudos', ...notificationText('social_kudos', {}) });
  assert.equal(s.onWhatsApp(n).length, 1, 'kudos has no WhatsApp version');

  // No SMS version: a failure ends there.
  await receipt(s, n, 'failed');
  await s.messages.runFallbacks();
  assert.deepEqual(s.bySms(n), []);
});

test('receipts only move a message forward', async () => {
  const s = server();
  const n = phone();
  const id = await user({ phone: n });
  await booking(id);
  await s.sms.sendDueReminders();
  const status = async () => (await logOf(id))[0].status;
  await receipt(s, n, 'read'); await receipt(s, n, 'delivered'); await receipt(s, n, 'failed');
  assert.equal(await status(), 'read');
  assert.equal(await s.messages.applyStatus({ providerMessageId: 'someone-else', status: 'delivered' }), false);
});

// ── going live ─────────────────────────────────────────────────────────────

function metaChannel(answers) {
  const calls = [];
  const audits = [];
  const provider = createMetaWhatsAppProvider({
    env: { WHATSAPP_META_ACCESS_TOKEN: 'tok', WHATSAPP_META_PHONE_NUMBER_ID: '111', WHATSAPP_META_BUSINESS_ACCOUNT_ID: '222' },
    fetchImpl: async (url, opts) => {
      const path = url.replace(/^https:\/\/graph\.facebook\.com\/v[\d.]+/, '');
      const body = opts.body ? JSON.parse(opts.body) : null;
      calls.push({ method: opts.method, path, body });
      const a = answers({ method: opts.method, path, body });
      return { ok: (a.status ?? 200) < 400, status: a.status ?? 200, json: async () => a.json };
    },
  });
  provider.name = PROVIDER;
  const channel = createWhatsAppChannelService({ db, provider, logger: quiet, auditLog: { insertAsync: async (r) => { audits.push(r); } } });
  return { calls, audits, channel };
}

test('connecting the number registers it with the PIN and turns receipts on; the PIN is kept nowhere', async () => {
  const { calls, audits, channel } = metaChannel(({ path }) => ({
    json: path.includes('fields=') ? { display_phone_number: '+255 700 000 001', verified_name: 'FitFlex', status: 'CONNECTED', quality_rating: 'GREEN' } : { success: true },
  }));
  for (const pin of [undefined, '12345', 123456, '12345a']) assert.equal((await channel.connectNumber('adm', { pin })).error, 'invalid_pin');
  assert.equal(calls.length, 0);
  const r = await channel.connectNumber('adm', { pin: '482913' });
  assert.deepEqual(r, { ok: true, webhook: true, number: { number: '+255 700 000 001', name: 'FitFlex', status: 'CONNECTED', quality: 'GREEN' } });
  assert.deepEqual(calls.slice(0, 2), [
    { method: 'POST', path: '/111/register', body: { messaging_product: 'whatsapp', pin: '482913' } },
    { method: 'POST', path: '/222/subscribed_apps', body: null },
  ]);
  assert.ok(!JSON.stringify([r, audits]).includes('482913'));
  assert.equal(audits.length, 1);
});

test('submitting sends Meta only the templates it does not have, and a refusal does not stop the rest', async () => {
  const has = SERVICE_TEMPLATES[0];
  const refuse = SERVICE_TEMPLATES[1];
  await db('WhatsAppTemplate').where({ provider: PROVIDER }).del();
  const { calls, channel } = metaChannel(({ method, body }) => {
    if (method === 'GET') return { json: { data: [{ name: has.name, language: 'en', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: has.bodies.en }] }] } };
    if (body.name === refuse.name && body.language === 'sw') return { status: 400, json: { error: { code: 100, message: 'Invalid parameter' } } };
    return { json: { id: '9', status: 'PENDING', category: 'UTILITY' } };
  });
  const r = await channel.submitServiceTemplates('adm');
  const posts = calls.filter(c => c.method === 'POST');
  assert.equal(posts.length, SERVICE_TEMPLATES.length * 2 - 1);
  assert.ok(posts.every(c => c.path === '/222/message_templates'));
  const first = posts.find(c => c.body.name === has.name).body;
  assert.deepEqual([first.language, first.category, first.parameter_format], ['sw', 'UTILITY', 'named']);
  assert.deepEqual(first.components[0].example.body_text_named_params[0], { param_name: 'member_name', example: 'Amina' });
  assert.deepEqual(first.components[1], { type: 'FOOTER', text: WHATSAPP_FOOTER.sw });
  assert.deepEqual(r.failed.map(f => [f.name, f.language]), [[refuse.name, 'sw']]);
  const row = (name, language) => r.service.find(x => x.providerTemplateName === name && x.language === language).registered;
  assert.equal(row(has.name, 'en').approvalStatus, 'approved');
  assert.equal(row(has.name, 'sw').approvalStatus, 'pending');
  assert.equal(row(refuse.name, 'sw'), null);
});
