// Identity V2 · I7b — register with a number or email: a code, then a PIN.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerStart, registerConfirm, registerComplete, pinLogin } from '../functions/pin-auth.mjs';
import { gymCreateInvitation, myInvitations } from '../functions/invitations.mjs';
import { users } from '../src/bootstrap/services.mjs';
import { db } from '../src/infra/knex-store.mjs';
import { requireAuth, sign } from '../src/auth/jwt.mjs';
import { registrationLimits } from '../src/services/registration-service.mjs';
import { fakeOutbox } from '../src/infra/verification-senders.mjs';
import { guardList } from '../src/shared/route-guard.mjs';

const uniq = p => `${p}_${randomUUID().slice(0, 8)}`;
const localPhone = () => `07${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const e164 = local => `+255${local.slice(1)}`;

function res() {
  return {
    statusCode: 200, body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}
const runOctet = Math.floor(Math.random() * 200) + 20; // per run: AuthAttempt rows outlive the run
let addressCounter = 0;
const freshAddress = () => `10.${runOctet}.${Math.floor(addressCounter / 250)}.${(addressCounter++ % 250) + 1}`;
async function post(route, body, ip = freshAddress()) {
  const out = res();
  await route.onRequest({ body, headers: { 'x-forwarded-for': ip } }, out);
  return out;
}
async function withEnv(env, fn) {
  const names = ['IDENTITY_V2', 'V2_PIN_LOGIN', 'V2_PERSONAS', 'V2_INVITES', 'V2_LINKING', 'VERIFICATION_EMAIL_PROVIDER', 'VERIFICATION_SMS_PROVIDER', ...Object.keys(env)];
  const saved = Object.fromEntries(names.map(n => [n, process.env[n]]));
  Object.assign(process.env, env);
  for (const [k, v] of Object.entries(env)) if (v === null) delete process.env[k];
  try { return await fn(); } finally {
    for (const n of names) { if (saved[n] === undefined) delete process.env[n]; else process.env[n] = saved[n]; }
  }
}
const ON = { IDENTITY_V2: 'true', V2_PIN_LOGIN: 'true', V2_PERSONAS: 'true', V2_INVITES: 'true', V2_LINKING: null, VERIFICATION_EMAIL_PROVIDER: 'fake', VERIFICATION_SMS_PROVIDER: 'fake' };
const on = (fn, extra = {}) => withEnv({ ...ON, ...extra }, fn);

const codeFor = to => fakeOutbox.filter(m => m.to === to).at(-1)?.text.match(/\b(\d{6})\b/)?.[1];
/** start + confirm; returns the registration token. */
async function verified(contact) {
  const started = await post(registerStart, contact);
  assert.equal(started.statusCode, 200, JSON.stringify(started.body));
  const to = started.body.identifierValue;
  const confirmed = await post(registerConfirm, { ...contact, code: codeFor(to) });
  assert.equal(confirmed.statusCode, 200, JSON.stringify(confirmed.body));
  return { token: confirmed.body.registrationToken, to };
}
async function makeUser(overrides = {}) {
  const row = {
    id: uniq('usr_i7b'), userType: 'member', accountStatus: 'active', approvalStatus: 'approved',
    createdAt: new Date().toISOString(), ...overrides,
  };
  await users.upsertAsync(u => u.id === row.id, row);
  return db('User').where({ id: row.id }).first();
}

test('flag off: the registration routes do not exist', async () => {
  await withEnv({ IDENTITY_V2: null, V2_PIN_LOGIN: null }, async () => {
    for (const route of [registerStart, registerConfirm, registerComplete]) {
      assert.equal((await post(route, { phone: '0712345678' })).statusCode, 404);
    }
  });
});

test('register with a mobile number: code, then a four-digit PIN, then signed in', async () => {
  await on(async () => {
    const local = localPhone();
    const started = await post(registerStart, { phone: local, locale: 'sw' });
    assert.equal(started.statusCode, 200, JSON.stringify(started.body));
    assert.equal(started.body.channel, 'sms');
    assert.equal(started.body.identifierValue, e164(local));
    const code = codeFor(e164(local));
    assert.equal(JSON.stringify(started.body).includes(code), false, 'the code is never returned');
    assert.equal((await db('User').whereRaw("regexp_replace(phone, '\\D', '', 'g') LIKE ?", [`%${local.slice(1)}`])).length, 0, 'no account yet');

    assert.equal((await post(registerConfirm, { phone: local, code: '000000' })).body.error, 'code_incorrect');
    const confirmed = await post(registerConfirm, { phone: local, code });
    assert.equal(confirmed.statusCode, 200);
    assert.ok(confirmed.body.registrationToken);
    assert.equal((await db('User').whereRaw("regexp_replace(phone, '\\D', '', 'g') LIKE ?", [`%${local.slice(1)}`])).length, 0, 'still no account: the PIN comes first');

    const token = confirmed.body.registrationToken;
    assert.equal((await post(registerComplete, { registrationToken: token, role: 'member', pin: '12345' })).body.error, 'pin_must_be_4_digits');
    assert.equal((await post(registerComplete, { registrationToken: token, role: 'member' })).body.error, 'pin_must_be_4_digits');
    assert.equal((await post(registerComplete, { registrationToken: token, role: 'gym_staff', pin: '4821' })).body.error, 'role_not_allowed');
    assert.equal((await post(registerComplete, { registrationToken: token, role: 'admin', pin: '4821' })).body.error, 'role_not_allowed');
    assert.equal((await post(registerComplete, { registrationToken: 'nonsense', role: 'member', pin: '4821' })).statusCode, 401);

    const done = await post(registerComplete, { registrationToken: token, role: 'member', pin: '4821', displayName: 'Neema Abdallah' });
    assert.equal(done.statusCode, 200, JSON.stringify(done.body));
    assert.ok(done.body.token);
    assert.equal(done.body.user.userType, 'member');
    assert.equal(done.body.user.displayName, 'Neema Abdallah');
    assert.equal(done.body.user.phone, e164(local));
    assert.equal(done.body.user.onboardingCompleted, false, 'onboarding follows, as for any new account');

    const user = await db('User').where({ id: done.body.user.id }).first();
    assert.equal(user.firebaseUid, null, 'no Firebase account is involved');
    const identifier = await db('LoginIdentifier').where({ personId: user.personId, type: 'phone', normalizedValue: e164(local) }).first();
    assert.ok(identifier.verifiedAt);
    assert.equal(identifier.provider, 'fitflex_sms');
    assert.match((await db('Person').where({ id: user.personId }).first()).pinHash, /^scrypt:/);

    // The session works, and so does signing in again with number + PIN.
    let passed = false;
    await requireAuth()({ headers: { authorization: `Bearer ${done.body.token}` } }, res(), () => { passed = true; });
    assert.equal(passed, true);
    const again = await post(pinLogin, { phone: local, pin: '4821' });
    assert.equal(again.statusCode, 200);
    assert.equal(again.body.user.id, user.id);

    // The token works once, and the number is now taken.
    assert.equal((await post(registerComplete, { registrationToken: token, role: 'trainer', pin: '4821' })).body.error, 'already_registered');
    const retry = await post(registerStart, { phone: local });
    assert.deepEqual([retry.statusCode, retry.body.error], [409, 'already_registered']);
    assert.equal((await db('User').where({ personId: user.personId })).length, 1);
  });
});

test('register with an email; each role gets its usual starting state', async () => {
  await on(async () => {
    const expected = { member: ['member', 'approved'], trainer: ['trainer', 'approved'], gym_owner: ['gym_operator', 'approved'], vendor: ['vendor', 'pending_approval'] };
    for (const [role, [userType, approvalStatus]] of Object.entries(expected)) {
      const email = `${uniq(role)}@Example.com`;
      const started = await post(registerStart, { email });
      assert.equal(started.body.channel, 'email');
      const { token } = await verified({ email: `${uniq(role)}@example.com` });
      const done = await post(registerComplete, { registrationToken: token, role, pin: '7310' });
      assert.equal(done.statusCode, 200, JSON.stringify(done.body));
      assert.deepEqual([done.body.user.userType, done.body.user.approvalStatus], [userType, approvalStatus]);
      assert.equal(done.body.pendingApproval, approvalStatus === 'pending_approval');
      const identifier = await db('LoginIdentifier').where({ type: 'email', normalizedValue: done.body.user.email }).first();
      assert.equal(identifier.provider, 'fitflex_email');
      assert.equal((await post(pinLogin, { email: done.body.user.email.toUpperCase(), pin: '7310' })).statusCode, 200);
    }
  });
});

test('an email that already has an account gets the same answer as a new one; its owner is told by email', async () => {
  await on(async () => {
    // Today's app user: an email with a Firebase sign-in. And one who registered with a FitFlex code.
    const firebaseEmail = `${uniq('fb')}@example.com`;
    await makeUser({ firebaseUid: uniq('fb'), email: firebaseEmail });
    const { token, to: codeEmailAddress } = await verified({ email: `${uniq('code')}@example.com` });
    assert.equal((await post(registerComplete, { registrationToken: token, role: 'member', pin: '4821' })).statusCode, 200);
    await db('VerificationCode').where({ identifierValue: codeEmailAddress }).update({ createdAt: new Date(Date.now() - 120e3) });

    const freshEmail = `${uniq('new')}@example.com`;
    const strip = body => ({ ...body, identifierValue: null });
    const unknown = await post(registerStart, { email: freshEmail });
    assert.equal(unknown.statusCode, 200);
    for (const [email, locale, subject] of [[firebaseEmail, 'en', 'You already have a FitFlex account'], [codeEmailAddress, 'sw', 'Tayari una akaunti ya FitFlex']]) {
      const out = await post(registerStart, { email, locale });
      assert.equal(out.statusCode, 200, JSON.stringify(out.body));
      assert.deepEqual(strip(out.body), strip(unknown.body), 'nothing in the answer says the account exists');
      const mail = fakeOutbox.filter(m => m.to === email).at(-1);
      assert.equal(mail.subject, subject);
      assert.doesNotMatch(mail.text + mail.html, /\b\d{6}\b(?!;|")/, 'no code goes out');
      // A guess and a second request look the same too.
      const guess = await post(registerConfirm, { email, code: '000000' });
      const freshGuess = await post(registerConfirm, { email: freshEmail, code: '000000' });
      assert.equal(guess.body.error, 'code_incorrect');
      assert.equal(freshGuess.body.error, 'code_incorrect');
      assert.equal((await post(registerStart, { email })).body.error, 'code_resend_too_soon');
    }
    assert.equal((await post(registerStart, { email: freshEmail })).body.error, 'code_resend_too_soon');

    assert.equal((await post(registerStart, {})).body.error, 'one_phone_or_email_required');
    assert.equal((await post(registerStart, { email: freshEmail, phone: '0712345678' })).body.error, 'one_phone_or_email_required');
    assert.equal((await post(registerConfirm, { email: `${uniq('none')}@example.com`, code: '123456' })).body.error, 'code_not_found_or_expired');
  });
});

test('wrong codes sent at the same moment are all counted, and a right one works once', async () => {
  await on(async () => {
    const email = `${uniq('race')}@example.com`;
    await post(registerStart, { email });
    const code = codeFor(email);
    const wrong = code === '000000' ? '111111' : '000000';
    const tries = await Promise.all(Array.from({ length: 12 }, () => post(registerConfirm, { email, code: wrong })));
    assert.equal(tries.filter(t => t.body.error === 'code_incorrect').length, 4, 'four misses, then the limit');
    assert.equal((await post(registerConfirm, { email, code })).body.error, 'code_attempts_exceeded');

    const other = `${uniq('twice')}@example.com`;
    await post(registerStart, { email: other });
    const both = await Promise.all([1, 2].map(() => post(registerConfirm, { email: other, code: codeFor(other) })));
    assert.equal(both.filter(t => t.statusCode === 200).length, 1, 'the same code cannot be used twice');
  });
});

test('a profile a gym created earlier is reused, not duplicated, and its invitation follows', async () => {
  await on(async () => {
    const local = localPhone();
    // Created at the desk before invitations: a phone, no sign-in of its own.
    const desk = await makeUser({ userType: 'member', phone: local, displayName: 'Desk Member' });
    const gymId = uniq('gym_i7b');
    await db('Gym').insert({ id: gymId, name: 'Iron Paradise', tier: 'standard', location: 'Dar es Salaam', status: 'active', updatedAt: new Date() });
    const owner = await makeUser({ userType: 'gym_operator', gymIds: [gymId], gymId });
    const invited = res();
    const ownerClaims = { sub: owner.id, userType: 'gym_operator' };
    for (const guard of guardList(gymCreateInvitation.onGuard)) await guard({ headers: { authorization: `Bearer ${sign(ownerClaims)}` }, params: { gymId } }, invited, () => {});
    await gymCreateInvitation.onRequest({ user: ownerClaims, headers: { authorization: `Bearer ${sign(ownerClaims)}` }, params: { gymId }, body: { role: 'staff', phone: local, aclPermissions: ['members'] } }, invited);
    assert.equal(invited.statusCode, 201, JSON.stringify(invited.body));

    const { token } = await verified({ phone: local });
    const done = await post(registerComplete, { registrationToken: token, role: 'member', pin: '2468' });
    assert.equal(done.statusCode, 200, JSON.stringify(done.body));
    assert.equal(done.body.user.id, desk.id, 'the same profile, same id, same history');
    assert.equal((await db('User').whereRaw("regexp_replace(phone, '\\D', '', 'g') LIKE ?", [`%${local.slice(1)}`])).length, 1);

    // The invitation sent to that number is now theirs.
    const mine = res();
    await myInvitations.onRequest({ user: { sub: desk.id } }, mine);
    assert.equal(mine.body.invitations.length, 1);
    assert.equal(mine.body.invitations[0].role, 'staff');
  });
});

test('requests are limited per network address and capped per day', async () => {
  await on(async () => {
    const ip = `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`; // AuthAttempt outlives the run
    for (let i = 0; i < 2; i += 1) assert.equal((await post(registerStart, { phone: localPhone() }, ip)).statusCode, 200);
    const outbox = fakeOutbox.length;
    const limited = await post(registerStart, { phone: localPhone() }, ip);
    assert.deepEqual([limited.statusCode, limited.body.error], [429, 'too_many_attempts']);
    assert.equal(fakeOutbox.length, outbox, 'nothing is sent once limited');
    assert.equal((await post(registerStart, { phone: localPhone() })).statusCode, 200, 'another address is unaffected');
  }, { REGISTER_STARTS_PER_ADDRESS_PER_HOUR: '2' });
  await on(async () => {
    const sentToday = Number((await db('VerificationCode').where({ purpose: 'register', outcome: 'sent' }).count({ n: '*' }).first()).n);
    await withEnv({ REGISTER_CODES_PER_DAY: String(sentToday) }, async () => {
      const outbox = fakeOutbox.length;
      const capped = await post(registerStart, { phone: localPhone() });
      assert.deepEqual([capped.statusCode, capped.body.error], [503, 'registration_busy']);
      assert.equal(fakeOutbox.length, outbox);
    });
  });
});

test('a provider that is not configured sends nothing and creates nothing', async () => {
  await on(async () => {
    const out = await post(registerStart, { phone: localPhone() });
    assert.deepEqual([out.statusCode, out.body.error], [503, 'sms_not_configured']);
  }, { VERIFICATION_SMS_PROVIDER: null });
});

test('the per-address default is 30 an hour and a limited request says when the oldest attempt expires', async () => {
  await withEnv({ REGISTER_STARTS_PER_ADDRESS_PER_HOUR: null }, async () => {
    assert.equal(registrationLimits().startsPerAddressPerHour, 30);
  });
  await withEnv({ REGISTER_STARTS_PER_ADDRESS_PER_HOUR: '5' }, async () => {
    assert.equal(registrationLimits().startsPerAddressPerHour, 5, 'still overridable');
  });
  await on(async () => {
    const ip = `198.19.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
    const mk = (minutesAgo, n) => ({
      id: `aat_t${randomUUID().replace(/-/g, '').slice(0, 10)}${n}`, kind: 'register_start', identifierHash: 'x', ip, outcome: 'ok',
      createdAt: new Date(Date.now() - minutesAgo * 60e3),
    });
    // Three attempts in the hour (oldest 40 min ago) and one outside it that must not count.
    await db('AuthAttempt').insert([mk(40, 1), mk(20, 2), mk(5, 3), mk(90, 4)]);
    const limited = await post(registerStart, { phone: localPhone() }, ip);
    assert.deepEqual([limited.statusCode, limited.body.error], [429, 'too_many_attempts']);
    assert.ok(limited.body.retryAfterSeconds >= 19 * 60 && limited.body.retryAfterSeconds <= 20 * 60 + 5, String(limited.body.retryAfterSeconds));

    // Minimum 60 seconds, even when the oldest attempt is about to expire.
    const ip2 = `198.19.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
    await db('AuthAttempt').insert([{ ...mk(59.9, 5), ip: ip2 }, { ...mk(1, 6), ip: ip2 }, { ...mk(1, 7), ip: ip2 }]);
    const soon = await post(registerStart, { phone: localPhone() }, ip2);
    assert.equal(soon.statusCode, 429);
    assert.equal(soon.body.retryAfterSeconds, 60);
  }, { REGISTER_STARTS_PER_ADDRESS_PER_HOUR: '3' });
});

test('an already-registered attempt counts toward the address limit like any other (no enumeration gap)', async () => {
  await on(async () => {
    const local = localPhone();
    await verifiedAndRegister(local);
    const ip = `198.19.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
    const first = await post(registerStart, { phone: local }, ip);
    assert.deepEqual([first.statusCode, first.body.error], [409, 'already_registered']);
    const second = await post(registerStart, { phone: local }, ip);
    assert.equal(second.statusCode, 409);
    const third = await post(registerStart, { phone: local }, ip);
    assert.deepEqual([third.statusCode, third.body.error], [429, 'too_many_attempts']);
  }, { REGISTER_STARTS_PER_ADDRESS_PER_HOUR: '2' });
});
async function verifiedAndRegister(local) {
  const { token } = await verified({ phone: local });
  const done = await post(registerComplete, { registrationToken: token, role: 'member', pin: '2468' });
  assert.equal(done.statusCode, 200, JSON.stringify(done.body));
}
