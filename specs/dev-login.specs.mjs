import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDevRole, buildDevIdentity } from '../src/shared/dev-login.mjs';

test('normalizeDevRole maps owner aliases to gym_operator', () => {
  assert.equal(normalizeDevRole('owner'), 'gym_operator');
  assert.equal(normalizeDevRole('gym_owner'), 'gym_operator');
  assert.equal(normalizeDevRole('gym_operator'), 'gym_operator');
  assert.equal(normalizeDevRole('Member'), 'member');
  assert.equal(normalizeDevRole('TRAINER'), 'trainer');
});

test('normalizeDevRole rejects unknown roles', () => {
  assert.equal(normalizeDevRole('admin'), null);
  assert.equal(normalizeDevRole(''), null);
  assert.equal(normalizeDevRole(undefined), null);
});

test('buildDevIdentity returns deterministic identities per role', () => {
  const member = buildDevIdentity('member');
  assert.equal(member.userType, 'member');
  assert.equal(member.id, 'usr_dev_member');
  assert.match(member.email, /@fitflex\.test$/);

  const owner = buildDevIdentity('owner');
  assert.equal(owner.userType, 'gym_operator');
  assert.equal(owner.id, 'usr_dev_owner');

  const trainer = buildDevIdentity('trainer');
  assert.equal(trainer.userType, 'trainer');
  assert.equal(trainer.id, 'usr_dev_trainer');

  // Deterministic across calls (same ids for reuse between blackbox launches).
  assert.deepEqual(buildDevIdentity('member'), member);
});

test('buildDevIdentity returns null for unknown role', () => {
  assert.equal(buildDevIdentity('hacker'), null);
});

test('normalizeDevRole maps the staff roles', () => {
  assert.equal(normalizeDevRole('gym_staff'), 'gym_staff');
  assert.equal(normalizeDevRole('staff'), 'gym_staff');
  assert.equal(normalizeDevRole('vendor_staff'), 'vendor_staff');
  assert.equal(buildDevIdentity('gym_staff').id, 'usr_dev_gym_staff');
  assert.equal(buildDevIdentity('vendor_staff').id, 'usr_dev_vendor_staff');
  assert.match(buildDevIdentity('vendor_staff').email, /@fitflex\.test$/);
});

// In-memory stores: just what devLogin touches.
function store() {
  const rows = new Map();
  return {
    rows,
    async upsertAsync(match, row) {
      const key = [...rows.keys()].find(k => match(rows.get(k))) ?? row.id;
      rows.set(key, { ...(rows.get(key) || {}), ...row });
      return rows.get(key);
    },
  };
}

async function devWorld() {
  const { createAuthService } = await import('../src/services/auth-service.mjs');
  const world = { users: store(), gyms: store(), subscriptions: store(), trainers: store(), products: store(), claims: [] };
  const auth = createAuthService({
    users: world.users, gyms: world.gyms, subscriptions: world.subscriptions, trainers: world.trainers,
    products: world.products, otps: store(),
    signJwt: claims => { world.claims.push(claims); return `jwt-${world.claims.length}`; },
    verifyFirebaseIdToken: async () => null,
    publicUserId: async () => 'FF-DEV',
    gymService: { normalizeGymPayload: g => g },
    trainerService: { normalizeTrainerPayload: t => t },
  });
  return { world, auth };
}

test('dev login: gym staff of the dev owner gym with members and check-ins only', async () => {
  const { world, auth } = await devWorld();
  const res = await auth.devLogin({ role: 'gym_staff' });
  assert.equal(res.user.userType, 'gym_staff');
  const row = world.users.rows.get('usr_dev_gym_staff');
  assert.deepEqual(row.aclPermissions, ['members', 'checkins']);
  assert.deepEqual(row.gymIds, ['gym_dev_owner']);
  assert.ok(world.gyms.rows.get('gym_dev_owner'), 'the dev owner gym exists');
  const claims = world.claims.at(-1);
  assert.equal(claims.sub, 'usr_dev_gym_staff');
  assert.deepEqual(claims.aclPermissions, ['members', 'checkins']);
  assert.equal(claims.gymId, 'gym_dev_owner');
});

test('dev login: vendor staff of the dev vendor, orders only, vendorId in the token', async () => {
  const { world, auth } = await devWorld();
  const res = await auth.devLogin({ role: 'vendor_staff' });
  assert.equal(res.user.userType, 'vendor_staff');
  const row = world.users.rows.get('usr_dev_vendor_staff');
  assert.equal(row.vendorId, 'usr_dev_vendor');
  assert.equal(row.vendorRole, 'orders_manager');
  assert.deepEqual(row.vendorPermissions, ['orders']);
  assert.equal(world.users.rows.get('usr_dev_vendor').userType, 'vendor', 'the dev vendor exists');
  const claims = world.claims.at(-1);
  assert.equal(claims.vendorId, 'usr_dev_vendor');
  assert.deepEqual(claims.vendorPermissions, ['orders']);
});

test('dev login: the vendor and owner sessions keep their old token shape', async () => {
  const { world, auth } = await devWorld();
  await auth.devLogin({ role: 'vendor' });
  assert.deepEqual(Object.keys(world.claims.at(-1)).sort(), ['email', 'gymId', 'sub', 'userType']);
  assert.equal(world.users.rows.get('usr_dev_vendor').vendorProfile.vendorId, 'usr_dev_vendor');
});

test('dev login stays refused in production for the staff roles', async () => {
  const { auth } = await devWorld();
  const before = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    for (const role of ['gym_staff', 'vendor_staff']) {
      assert.equal((await auth.devLogin({ role })).status, 403);
    }
  } finally {
    process.env.NODE_ENV = before;
  }
});
