// Admin people-profile scope D1 (docs/design/admin-people-profile-scope.md in the parent repo):
// GET /admin/members/:id/personal-details shows a member's own profile details to admins with the
// `members` scope and writes `personal_details_viewed` to the audit log for every read, without values.
// Not behind PARTNER_DOB_REQUIRED. Runs against the CI database.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { ensureInit } from '../functions/index.mjs';
import { adminMemberPersonalDetails } from '../functions/personal-details.mjs';
import { eatToday } from '../src/shared/date-of-birth.mjs';
import { guardList } from '../src/shared/route-guard.mjs';

await ensureInit();

const uid = p => `${p}_${randomUUID().slice(0, 8)}`;
const made = [];

function res() {
  return {
    statusCode: 200, body: null, headers: {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    set(k, v) { this.headers[k] = v; return this; },
  };
}
async function call(route, claims, { params = {} } = {}) {
  const req = { headers: claims ? { authorization: `Bearer ${sign(claims)}` } : {}, params, query: {}, body: {}, get: () => null };
  const out = res();
  for (const guard of guardList(route.onGuard)) {
    let passed = false;
    await guard(req, out, () => { passed = true; });
    if (!passed) return out;
  }
  await route.onRequest(req, out);
  return out;
}
async function user(userType, extra = {}) {
  const id = uid('usr');
  await db('User').insert({
    id, userType, displayName: `Pd ${userType}`, accountStatus: 'active', approvalStatus: 'approved',
    createdAt: new Date(), updatedAt: new Date(), ...extra,
  });
  made.push(id);
  return id;
}
const as = (sub, userType, extra = {}) => ({ sub, userType, ...extra });
const staff = async scopes => {
  const id = await user('admin', { portalUser: true, aclPermissions: scopes });
  return as(id, 'admin', { portalUser: true, aclPermissions: scopes });
};
function yearsAgo(n) {
  const [y, m, d] = eatToday().split('-').map(Number);
  const dt = new Date(Date.UTC(y - n, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) dt.setUTCDate(0);
  return dt.toISOString().slice(0, 10);
}

after(async () => {
  await db('AuditLog').whereIn('target', made).del();
  await db('AuditLog').whereIn('actor', made).del();
  await db('User').whereIn('id', made).del();
  await db.destroy();
});

test('a member\'s details with age; each read is audited without the values', async () => {
  const dob = yearsAgo(34);
  const member = await user('member', {
    memberProfile: JSON.stringify({ dateOfBirth: dob, gender: 'female', heightCm: 168, weightKg: 61.5, fitnessLevel: 'beginner' }),
  });
  const adminId = await user('admin');
  const r = await call(adminMemberPersonalDetails, as(adminId, 'admin'), { params: { id: member } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, {
    memberId: member,
    personalDetails: { dateOfBirth: dob, age: 34, gender: 'female', heightCm: 168, weightKg: 61.5 },
  });

  await call(adminMemberPersonalDetails, as(adminId, 'admin'), { params: { id: member } });
  const views = await db('AuditLog').where({ actor: adminId, action: 'personal_details_viewed', target: member });
  assert.equal(views.length, 2, 'one audit entry per read');
  // The entry names who looked at whom, and nothing else.
  for (const v of views) {
    assert.equal(v.before, null);
    assert.deepEqual(v.after, { subject: { type: 'member', id: member } });
  }
  // No value may appear anywhere else in it. The entry's own id, time and the two people's ids are random or
  // clock-derived and can contain "168" by chance (e.g. a time ending .168Z), so they are left out of this check.
  const text = JSON.stringify(views.map(({ id, at, actor, target, ...rest }) => ({ ...rest, after: { subject: { type: rest.after?.subject?.type } } })));
  for (const value of [dob, 'female', '168', '61.5']) assert.ok(!text.includes(value), `audit must not hold ${value}`);
});

test('a member with nothing given, or bad stored values, reads as nulls, not an error', async () => {
  const adminId = await user('admin');
  const empty = await user('member');
  const none = await call(adminMemberPersonalDetails, as(adminId, 'admin'), { params: { id: empty } });
  assert.equal(none.statusCode, 200);
  assert.deepEqual(none.body.personalDetails, { dateOfBirth: null, age: null, gender: null, heightCm: null, weightKg: null });

  const bad = await user('member', { memberProfile: JSON.stringify({ dateOfBirth: '31/02/1990', gender: '  ', heightCm: -1, weightKg: 'heavy' }) });
  const r = await call(adminMemberPersonalDetails, as(adminId, 'admin'), { params: { id: bad } });
  assert.deepEqual(r.body.personalDetails, { dateOfBirth: null, age: null, gender: null, heightCm: null, weightKg: null });
});

test('unknown ids and non-member accounts are 404, and nothing is audited for them', async () => {
  const adminId = await user('admin');
  const trainer = await user('trainer');
  for (const id of ['usr_missing', trainer]) {
    const r = await call(adminMemberPersonalDetails, as(adminId, 'admin'), { params: { id } });
    assert.deepEqual([r.statusCode, r.body.error], [404, 'not_found'], id);
  }
  assert.equal((await db('AuditLog').where({ actor: adminId, action: 'personal_details_viewed' })).length, 0);
});

test('only super-admins and staff with the members scope; never members, partners or anonymous; not behind the partner flag', async () => {
  const member = await user('member', { memberProfile: JSON.stringify({ gender: 'male' }) });
  delete process.env.PARTNER_DOB_REQUIRED;

  assert.equal((await call(adminMemberPersonalDetails, await staff(['members']), { params: { id: member } })).statusCode, 200);
  for (const claims of [await staff(['trainers']), await staff(['owners', 'payments'])]) {
    const r = await call(adminMemberPersonalDetails, claims, { params: { id: member } });
    assert.deepEqual([r.statusCode, r.body.error], [403, 'acl_forbidden']);
  }
  for (const [type] of [['member'], ['trainer'], ['gym_operator']]) {
    const other = await user(type);
    assert.equal((await call(adminMemberPersonalDetails, as(other, type), { params: { id: member } })).statusCode, 403, type);
  }
  assert.equal((await call(adminMemberPersonalDetails, null, { params: { id: member } })).statusCode, 401);
  assert.equal(adminMemberPersonalDetails.method, 'get');
});
