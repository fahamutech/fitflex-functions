// Device sync: daily step totals from the member's phone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActivityService, estimateWalkKm, stepLengthM } from '../src/services/activity-service.mjs';
import { createChallengeService } from '../src/services/challenge-service.mjs';

function store(rows = []) {
  const clone = (r) => JSON.parse(JSON.stringify(r));
  return {
    rows,
    async allAsync() { return rows.map(clone); },
    async filterAsync(pred) { return rows.filter(pred).map(clone); },
    async filterByColumnAsync(col, v) { return rows.filter(r => r[col] === v).map(clone); },
    async findByIdAsync(id) { const r = rows.find(x => x.id === id); return r ? clone(r) : null; },
    async insertAsync(row) { rows.push(clone(row)); return row; },
    async updateByIdAsync(id, patch) { const r = rows.find(x => x.id === id); Object.assign(r, clone(patch)); return clone(r); },
  };
}

// Thursday 24 Sep 2026, 12:00 EAT.
const NOW = new Date('2026-09-24T09:00:00.000Z');
const now = () => NOW;
// Local (EAT) midnight of 24 Sep.
const DAY = '2026-09-23T21:00:00.000Z';
const rec = (over = {}) => ({ devicePlatform: 'phone_sensor', externalId: 'steps:2026-09-24', type: 'walking', startedAt: DAY, steps: 4210, ...over });

test('a day of phone steps is saved once and only goes up', async () => {
  const activities = store();
  const svc = createActivityService({ activities, now });
  assert.deepEqual(await svc.syncDevice('m1', { records: [rec()] }), { created: 1, updated: 0, unchanged: 0 });
  const row = activities.rows[0];
  assert.equal(row.source, 'device');
  assert.equal(row.devicePlatform, 'phone_sensor');
  assert.equal(row.externalId, 'steps:2026-09-24');
  assert.equal(row.steps, 4210);

  assert.deepEqual(await svc.syncDevice('m1', { records: [rec({ steps: 6120 })] }), { created: 0, updated: 1, unchanged: 0 });
  assert.deepEqual(await svc.syncDevice('m1', { records: [rec({ steps: 900 })] }), { created: 0, updated: 0, unchanged: 1 }, 'a lower count (reinstall) never lowers the day');
  assert.equal(activities.rows.length, 1);
  assert.equal(activities.rows[0].steps, 6120);

  // Another member's same day is their own record.
  await svc.syncDevice('m2', { records: [rec()] });
  assert.equal(activities.rows.length, 2);
  // And the synced day shows in the member's list.
  assert.equal((await svc.list('m1')).activities[0].steps, 6120);
});

test('only genuine phone/health-platform readings are accepted', async () => {
  const svc = createActivityService({ activities: store(), now });
  const err = async (over, body) => (await svc.syncDevice('m1', body ?? { records: [rec(over)] })).error;
  assert.equal(await err({}, {}), 'invalid_records');
  assert.equal(await err({}, { records: [] }), 'invalid_records');
  assert.equal(await err({}, { records: Array.from({ length: 63 }, () => rec()) }), 'invalid_records');
  assert.equal(await err({ devicePlatform: 'fitbit' }), 'invalid_device_platform', 'wearables sync server to server');
  assert.equal(await err({ devicePlatform: undefined }), 'invalid_device_platform');
  assert.equal(await err({ externalId: '' }), 'invalid_external_id');
  assert.equal(await err({ type: 'running' }), 'invalid_type');
  assert.equal(await err({ startedAt: 'yesterday' }), 'invalid_started_at');
  assert.equal(await err({ startedAt: '2026-09-25T09:00:00.000Z' }), 'started_in_future');
  assert.equal(await err({ startedAt: '2026-08-01T00:00:00.000Z' }), 'too_old');
  assert.equal(await err({ steps: 100_001 }), 'invalid_steps');
  assert.equal(await err({ steps: 12.5 }), 'invalid_steps');
  assert.equal(await err({ steps: -1 }), 'invalid_steps');
  // Manual logging still can't claim to be a device.
  assert.equal((await svc.log('m1', { type: 'walking', source: 'device', startedAt: DAY, steps: 10 })).error, 'source_not_loggable');
});

test('walking distance is estimated from phone steps, using height when known', async () => {
  assert.equal(stepLengthM(null), 0.7);
  assert.equal(stepLengthM(170), 0.7);
  assert.equal(stepLengthM(183), 0.76);
  assert.equal(stepLengthM(40), 0.7, 'implausible height ignored');
  assert.equal(estimateWalkKm(3640, null), 2.55);

  const activities = store();
  const users = store([{ id: 'm1', memberProfile: { heightCm: 183 } }, { id: 'm2' }]);
  const svc = createActivityService({ activities, users, now });
  await svc.syncDevice('m1', { records: [rec({ steps: 5000 })] });
  assert.equal(activities.rows[0].distanceKm, 3.8);
  await svc.syncDevice('m1', { records: [rec({ steps: 6000 })] });
  assert.equal(activities.rows[0].distanceKm, 4.56, 'recomputed with the new total');
  await svc.syncDevice('m2', { records: [rec({ steps: 1000 })] });
  assert.equal(activities.rows[1].distanceKm, 0.7, 'default step length');

  // A record saved before distances existed gets one on its next sync.
  activities.rows[1].distanceKm = null;
  assert.equal((await svc.syncDevice('m2', { records: [rec({ steps: 1000 })] })).updated, 1);
  assert.equal(activities.rows[1].distanceKm, 0.7);
});

test('phone steps count toward a steps challenge', async () => {
  const activities = store();
  const act = createActivityService({ activities, now });
  const challenges = createChallengeService({
    challenges: store(), participants: store(), teams: store(), users: store([{ id: 'm1', userType: 'member' }]),
    trainers: store(), gyms: store(), relationships: store(), gymMemberSharing: store(), gymMemberIds: async () => new Map(),
    activities, checkins: store(), now,
  });
  const c = (await challenges.create({ creatorType: 'fitflex', createdBy: 'a' }, { name: '10K', type: 'steps', target: 10000, startDate: '2026-09-20', endDate: '2026-09-30' })).challenge;
  await challenges.join('m1', c.id);
  await act.syncDevice('m1', { records: [rec({ steps: 7000 }), rec({ externalId: 'steps:2026-09-23', startedAt: '2026-09-22T21:00:00.000Z', steps: 3500 })] });
  assert.equal(await challenges.progressFor(c, 'm1'), 10500);
});

// ── Health platforms (Health Connect, Apple Health) ─────────────────────────
const hc = (over = {}) => rec({ devicePlatform: 'health_connect', deviceName: 'Garmin', ...over });
const workout = (over = {}) => ({ devicePlatform: 'health_connect', externalId: 'uid-1', type: 'running', startedAt: '2026-09-24T03:00:00.000Z', durationMinutes: 30, distanceKm: 5.2, calories: 310, deviceName: 'Garmin', ...over });

test('a day counted by the phone and by a watch is one record: the higher count, never the sum', async () => {
  const activities = store();
  const svc = createActivityService({ activities, now });
  await svc.syncDevice('m1', { records: [rec({ steps: 4000 })] });
  assert.deepEqual(await svc.syncDevice('m1', { records: [hc({ steps: 5200, distanceKm: 3.9 })] }), { created: 0, updated: 1, unchanged: 0 });
  assert.equal(activities.rows.length, 1);
  assert.deepEqual([activities.rows[0].steps, activities.rows[0].distanceKm, activities.rows[0].devicePlatform, activities.rows[0].deviceName], [5200, 3.9, 'health_connect', 'Garmin']);

  // The phone's lower count changes nothing; a higher one takes over, with its estimated distance.
  assert.equal((await svc.syncDevice('m1', { records: [rec({ steps: 4500 })] })).unchanged, 1);
  await svc.syncDevice('m1', { records: [rec({ steps: 6000 })] });
  assert.equal(activities.rows.length, 1);
  assert.deepEqual([activities.rows[0].steps, activities.rows[0].distanceKm, activities.rows[0].devicePlatform], [6000, 4.2, 'phone_sensor']);

  // Both in one batch, on a day with no record yet.
  const day = { externalId: 'steps:2026-09-23', startedAt: '2026-09-22T21:00:00.000Z' };
  assert.deepEqual(await svc.syncDevice('m1', { records: [rec({ ...day, steps: 100 }), hc({ ...day, steps: 300 })] }), { created: 1, updated: 1, unchanged: 0 });
  assert.equal(activities.rows.filter(r => r.externalId === day.externalId).length, 1);
});

test('a measured day distance is kept as measured, and left empty when there is none', async () => {
  const activities = store();
  const svc = createActivityService({ activities, now });
  await svc.syncDevice('m1', { records: [hc({ steps: 3000 })] });
  assert.equal(activities.rows[0].distanceKm, null, 'never estimated for a health platform');
  await svc.syncDevice('m1', { records: [hc({ steps: 3000, distanceKm: 2.4 })] });
  assert.equal(activities.rows[0].distanceKm, 2.4);
  // A workout arriving later takes its distance out of the day's.
  await svc.syncDevice('m1', { records: [hc({ steps: 3000, distanceKm: 1.1 })] });
  assert.equal(activities.rows[0].distanceKm, 1.1);
  // An older, lower reading doesn't bring its distance along.
  assert.equal((await svc.syncDevice('m1', { records: [hc({ steps: 900, distanceKm: 9 })] })).unchanged, 1);
});

test('a watch workout is saved once, private, and corrected when the watch corrects it', async () => {
  const activities = store();
  const svc = createActivityService({ activities, now, resolveShare: async () => ({ share: { friends: true, groups: ['g1'] } }) });
  assert.deepEqual(await svc.syncDevice('m1', { records: [workout()] }), { created: 1, updated: 0, unchanged: 0 });
  const row = activities.rows[0];
  assert.deepEqual([row.type, row.source, row.durationMinutes, row.activeMinutes, row.distanceKm, row.calories, row.steps], ['running', 'device', 30, 30, 5.2, 310, null]);
  assert.equal(row.shareWith, null);
  assert.equal((await svc.syncDevice('m1', { records: [workout()] })).unchanged, 1);
  assert.equal((await svc.syncDevice('m1', { records: [workout({ durationMinutes: 34 })] })).updated, 1);
  assert.equal(activities.rows.length, 1);
  assert.equal(activities.rows[0].activeMinutes, 34);
});

test('a workout that overlaps a run recorded in FitFlex is that run, not a second one', async () => {
  const activities = store([{ id: 'r1', userId: 'm1', type: 'running', source: 'fitflex', startedAt: '2026-09-24T03:05:00.000Z', durationMinutes: 28 }]);
  const svc = createActivityService({ activities, now });
  assert.deepEqual(await svc.syncDevice('m1', { records: [workout()] }), { created: 0, updated: 0, unchanged: 1 });
  assert.equal((await svc.syncDevice('m1', { records: [workout({ externalId: 'uid-2', startedAt: '2026-09-24T05:00:00.000Z' })] })).created, 1);
  // Someone else's run doesn't matter.
  assert.equal((await svc.syncDevice('m2', { records: [workout()] })).created, 1);
});

test('workouts are checked like everything else', async () => {
  const svc = createActivityService({ activities: store(), now });
  const err = async (over) => (await svc.syncDevice('m1', { records: [workout(over)] })).error;
  assert.equal(await err({ devicePlatform: 'phone_sensor' }), 'invalid_type', 'the step sensor can\'t see a workout');
  assert.equal(await err({ devicePlatform: 'garmin' }), 'invalid_device_platform');
  assert.equal(await err({ type: 'flying' }), 'invalid_type');
  assert.equal(await err({ durationMinutes: undefined }), 'invalid_duration');
  assert.equal(await err({ durationMinutes: 1500 }), 'invalid_duration');
  assert.equal(await err({ distanceKm: -1 }), 'invalid_distance');
  assert.equal(await err({ distanceKm: '5' }), 'invalid_distance');
  assert.equal(await err({ calories: 1e9 }), 'invalid_calories');
  assert.equal(await err({ steps: 4000 }), 'invalid_steps', 'already in the day\'s total');
  assert.equal(await err({ externalId: 'steps:2026-09-24' }), 'invalid_type', 'a day total is walking');
});
