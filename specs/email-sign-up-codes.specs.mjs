// Sign-up codes by email: what the emails say, which emails a real provider
// may send, and an account made earlier with somebody else's email.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { authFirebaseSession } from '../functions/auth.mjs';
import { pinLogin, pinResetStart, pinResetConfirm, pinResetComplete } from '../functions/pin-auth.mjs';
import { users, pinAuthService } from '../src/bootstrap/services.mjs';
import { db } from '../src/infra/knex-store.mjs';
import { emailSender, fakeOutbox, noticeEmailSender } from '../src/infra/verification-senders.mjs';
import { alreadyRegisteredEmail, codeEmail } from '../src/shared/code-emails.mjs';

const uniq = p => `${p}_${randomUUID().slice(0, 8)}`;
const devToken = payload => `dev:${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
const res = () => ({
  statusCode: 200, body: null,
  status(c) { this.statusCode = c; return this; },
  json(b) { this.body = b; return this; },
});
const runOctet = Math.floor(Math.random() * 200) + 20;
let n = 0;
async function post(route, body) {
  const out = res();
  n += 1;
  await route.onRequest({ body, headers: { 'x-forwarded-for': `10.${runOctet}.77.${(n % 250) + 1}` } }, out);
  return out;
}
const signIn = payload => post(authFirebaseSession, { idToken: devToken(payload) });
async function withEnv(env, fn) {
  const saved = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) { if (v === null) delete process.env[k]; else process.env[k] = v; }
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}
const ON = {
  IDENTITY_V2: 'true', V2_PIN_LOGIN: 'true', V2_RECOVERY: 'true', V2_PERSONAS: 'true', V2_LINKING: 'true',
  VERIFICATION_EMAIL_PROVIDER: 'fake', VERIFICATION_SMS_PROVIDER: 'fake',
};
async function makeUser(overrides = {}) {
  const row = { id: uniq('usr_esc'), userType: 'member', accountStatus: 'active', approvalStatus: 'approved', createdAt: new Date().toISOString(), ...overrides };
  await users.upsertAsync(u => u.id === row.id, row);
  return db('User').where({ id: row.id }).first();
}
const codeFor = to => fakeOutbox.filter(m => m.to === to).at(-1)?.text.match(/\b(\d{6})\b/)?.[1];
const mailsTo = to => fakeOutbox.filter(m => m.to === to).length;

test('the code email: both languages, the code in the text and the HTML, never in the subject', () => {
  for (const [locale, subject, why] of [['en', 'Your FitFlex verification code', /create your FitFlex account/], ['sw', 'Code yako ya FitFlex', /kufungua akaunti yako/]]) {
    const mail = codeEmail({ code: '048213', minutes: 10, purpose: 'register', locale });
    assert.equal(mail.subject, subject);
    for (const body of [mail.text, mail.html]) {
      assert.match(body, /048213/);
      assert.match(body, why);
      assert.match(body, /\b10\b/);
      assert.doesNotMatch(body, /https?:|<img|<a |\[SW/i, 'no links, pictures or review marks');
    }
  }
  assert.match(codeEmail({ code: '1', minutes: 10, purpose: 'pin_reset', locale: 'en' }).text, /choose a new FitFlex PIN/);
  assert.match(codeEmail({ code: '1', minutes: 10, purpose: 'verify_identifier' }).text, /confirm your email/);
  assert.match(alreadyRegisteredEmail({ locale: 'sw' }).text, /Tayari|akaunti yako/);
});

test('with a real provider only codes and invitations go out until EMAIL_NOTICES is true', async () => {
  const mailgun = { VERIFICATION_EMAIL_PROVIDER: 'mailgun', MAILGUN_API_KEY: ' "key"\n', MAILGUN_DOMAIN: 'mail.example.com', MAILGUN_API_URL: null, EMAIL_NOTICES: null, VERIFICATION_EMAIL_FROM: null, VERIFICATION_EMAIL_REPLY_TO: null };
  await withEnv(mailgun, async () => {
    assert.equal(emailSender().configured, true);
    assert.equal(noticeEmailSender().configured, false);
    await withEnv({ EMAIL_NOTICES: 'true' }, async () => assert.equal(noticeEmailSender().configured, true));
    const original = globalThis.fetch;
    let call;
    globalThis.fetch = async (url, init) => { call = init; return { ok: true, status: 200 }; };
    try { await emailSender().send('person@example.com', codeEmail({ code: '123456', minutes: 10, purpose: 'register' })); } finally { globalThis.fetch = original; }
    assert.equal(call.headers.Authorization, `Basic ${Buffer.from('api:key').toString('base64')}`, 'padding around a pasted key is removed');
    const form = new URLSearchParams(call.body);
    assert.match(form.get('html'), /123456/);
    assert.equal(form.get('h:Reply-To'), 'support@fitflex.africa');
    assert.equal(form.get('o:tracking'), 'no');
  });
  await withEnv({ VERIFICATION_EMAIL_PROVIDER: null }, async () => {
    assert.equal(emailSender().configured, false);
    assert.equal(noticeEmailSender().configured, false);
  });
});

test('Resend: needs a key and a domain, sends text and HTML, and reports a refusal', async () => {
  const env = { VERIFICATION_EMAIL_PROVIDER: 'resend', RESEND_API_KEY: ' re_key\n', RESEND_DOMAIN: 'mail.example.com', EMAIL_NOTICES: null, VERIFICATION_EMAIL_FROM: null, VERIFICATION_EMAIL_REPLY_TO: null, NODE_ENV: 'production' };
  await withEnv({ ...env, RESEND_DOMAIN: null }, async () => assert.equal(emailSender().configured, false));
  await withEnv({ ...env, RESEND_API_KEY: null }, async () => assert.equal(emailSender().configured, false));
  await withEnv(env, async () => {
    assert.equal(emailSender().configured, true);
    assert.equal(noticeEmailSender().configured, false, 'job emails stay off');
    const mail = codeEmail({ code: '123456', minutes: 10, purpose: 'register', locale: 'sw' });
    const original = { fetch: globalThis.fetch, warn: console.warn };
    const logged = [];
    let call;
    const answer = (status, body) => { globalThis.fetch = async (url, init) => { call = { url, ...init }; return { ok: status < 300, status, json: async () => body }; }; };
    console.warn = (...parts) => logged.push(parts.join(' '));
    try {
      answer(200, { id: 'e1' });
      assert.deepEqual(await emailSender().send('person@example.com', mail), { ok: true });
      assert.equal(call.url, 'https://api.resend.com/emails');
      assert.equal(call.headers.Authorization, 'Bearer re_key');
      assert.deepEqual(JSON.parse(call.body), { from: 'FitFlex <no-reply@mail.example.com>', to: ['person@example.com'], reply_to: 'support@fitflex.africa', ...mail });
      answer(429, { name: 'daily_quota_exceeded', message: 'for person@example.com' });
      assert.deepEqual(await emailSender().send('person@example.com', mail), { ok: false, error: 'provider_rejected' });
      globalThis.fetch = async () => { throw new Error('network down'); };
      assert.deepEqual(await emailSender().send('person@example.com', mail), { ok: false, error: 'provider_unreachable' });
    } finally { globalThis.fetch = original.fetch; console.warn = original.warn; }
    assert.match(logged[0], /daily_quota_exceeded/);
    assert.doesNotMatch(logged.join('\n'), /123456|person@example/, 'neither the code nor the address is logged');
  });
});

test('an account made earlier with someone else\'s email stops opening once the owner proves it', async () => {
  await withEnv(ON, async () => {
    const email = `${uniq('owner')}@example.com`;
    const uid = uniq('fb_early');
    const early = { uid, email, email_verified: false, sign_in_provider: 'password' };
    const first = await signIn(early);
    assert.equal(first.statusCode, 200, 'today anyone can sign up with an email nobody checked');

    await post(pinResetStart, { email });
    const confirmed = await post(pinResetConfirm, { email, code: codeFor(email) });
    const done = await post(pinResetComplete, { resetToken: confirmed.body.resetToken, pin: '5050' });
    assert.equal(done.statusCode, 200, JSON.stringify(done.body));
    assert.equal(done.body.user.id, first.body.user.id);

    const back = await signIn({ ...early, auth_time: Math.floor(Date.now() / 1000) + 5 });
    assert.deepEqual([back.statusCode, back.body.error], [409, 'email_verification_required']);
    // Moving the Firebase account to an email of their own does not help.
    const moved = await signIn({ ...early, email: `${uniq('other')}@example.com`, email_verified: true, auth_time: Math.floor(Date.now() / 1000) + 5 });
    assert.deepEqual([moved.statusCode, moved.body.error], [409, 'email_verification_required']);
    // The owner, once Firebase has verified the email too, still gets in both ways.
    const owner = await signIn({ ...early, email_verified: true, auth_time: Math.floor(Date.now() / 1000) + 5 });
    assert.equal(owner.statusCode, 200, JSON.stringify(owner.body));
    assert.equal(owner.body.user.id, first.body.user.id);
    assert.equal((await post(pinLogin, { email, pin: '5050' })).statusCode, 200);
  });
});

test('that check is asleep while FitFlex sends no email codes, and never touches people without a FitFlex PIN', async () => {
  await withEnv(ON, async () => {
    const uid = uniq('fb_pin');
    const email = `${uniq('pin')}@example.com`;
    const user = await makeUser({ firebaseUid: uid, email });
    const token = { uid, email, email_verified: false, sign_in_provider: 'password' };
    assert.equal((await signIn(token)).statusCode, 200, 'no FitFlex PIN: as before');
    await pinAuthService.setPin(user.personId, '4821');
    assert.equal((await signIn(token)).statusCode, 409);
    await withEnv({ VERIFICATION_EMAIL_PROVIDER: null }, async () => {
      assert.equal((await signIn(token)).statusCode, 200, 'email codes off: as before');
    });
  });
});

test('Google keeps opening an account that was made with a code for the same email', async () => {
  await withEnv(ON, async () => {
    const email = `${uniq('both')}@example.com`;
    const user = await makeUser({ email });
    await db('LoginIdentifier').insert({ id: uniq('lid'), personId: user.personId, type: 'email', value: email, normalizedValue: email, verifiedAt: new Date(), status: 'active' });
    await pinAuthService.setPin(user.personId, '4821');
    const google = await signIn({ uid: uniq('fb_g'), email, email_verified: true, sign_in_provider: 'google.com' });
    assert.equal(google.statusCode, 200, JSON.stringify(google.body));
    assert.equal(google.body.user.id, user.id, 'the same account, not a second one');
  });
});

test('forgot PIN is not sent to an email that was only typed in by someone who proved another one', async () => {
  await withEnv(ON, async () => {
    const typed = `${uniq('typo')}@example.com`;
    const proved = `${uniq('real')}@example.com`;
    const user = await makeUser({ firebaseUid: uniq('fb'), email: typed });
    await db('LoginIdentifier').insert({ id: uniq('lid'), personId: user.personId, type: 'email', value: proved, normalizedValue: proved, verifiedAt: new Date(), status: 'active' });
    const out = await post(pinResetStart, { email: typed });
    assert.equal(out.statusCode, 200, 'the answer does not say so');
    assert.equal(mailsTo(typed), 0);
    await post(pinResetStart, { email: proved });
    assert.equal(mailsTo(proved), 1);
  });
});
