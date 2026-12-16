// "Today" on the gym owner's screens is the Dar es Salaam day, not the UTC one: a visit between midnight and 03:00
// belongs to that day, and yesterday evening's does not. CI database, synthetic data, removed afterwards.
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { users, gyms, checkins } from '../src/bootstrap/collections.mjs';
import { memberManagement, operatorService } from '../src/bootstrap/services.mjs';

const uid = p => `${p}_today_${randomUUID().slice(0, 8)}`;
const gymId = uid('gym'); const ownerId = uid('usr');
const members = { early: uid('usr'), evening: uid('usr'), never: uid('usr'), periods: uid('usr') };
const at = '2026-01-01T00:00:00.000Z';

after(async () => {
  mock.timers.reset();
  for (const [t, c] of [['Checkin', 'gymId'], ['Subscription', 'homeGymId'], ['OrgMembership', 'gymId']]) await db(t).where(c, gymId).del();
  for (const id of [ownerId, ...Object.values(members)]) await users.removeAsync(u => u.id === id).catch(() => {});
  await db('User').whereIn('id', [ownerId, ...Object.values(members)]).del();
  await gyms.removeAsync(g => g.id === gymId).catch(() => {});
  await db('Gym').where({ id: gymId }).del();
});

test('a visit at 01:30 counts as today all day long; one at 23:30 the evening before does not', async () => {
  await gyms.ready;
  await gyms.insertAsync({ id: gymId, name: gymId, tier: 'standard', location: 'Dar es Salaam', status: 'active', venueType: 'physical', accessMode: 'paid_visit', ratePerDay: 5000, perVisitRate: 5000, createdAt: at, updatedAt: at });
  await users.insertAsync({ id: ownerId, userType: 'gym_operator', displayName: 'Owner', gymId, gymIds: [gymId], accountStatus: 'active', createdAt: at, updatedAt: at });
  for (const id of Object.values(members)) {
    await users.insertAsync({ id, userType: 'member', displayName: 'Member', accountStatus: 'active', createdAt: at, updatedAt: at });
    await memberManagement.activateDirectMembership({ memberId: id, gymId, tier: 'standard', startDate: '2026-06-01', endDate: '2026-12-31' });
  }
  const visit = (memberId, timestamp, businessDate) => checkins.insertAsync({ id: uid('chk'), memberId, gymId, timestamp, businessDate, method: 'qr', subscriptionType: 'direct_sub', gymTier: 'standard', visitConsumed: false, status: 'valid' });
  await visit(members.early, '2026-06-09T22:30:00.000Z', '2026-06-10'); // 01:30 on the 10th in Dar es Salaam
  await visit(members.evening, '2026-06-09T20:30:00.000Z', '2026-06-09'); // 23:30 on the 9th

  const owner = await users.findByIdAsync(ownerId);
  const read = async (now) => {
    mock.timers.enable({ apis: ['Date'], now: new Date(now) });
    try {
      const list = await memberManagement.listMembers({ owner, query: { gymId } });
      const dashboard = await operatorService.dashboard({ operator: owner, query: { gymId } });
      return { counted: list.stats.activeToday, dashboard: [dashboard.todayCount, dashboard.activeTodayMembers], here: list.members.filter(m => m.status === 'checked_in').map(m => m.id) };
    } finally { mock.timers.reset(); }
  };
  const tenth = { counted: 1, dashboard: [1, 1], here: [members.early] };
  assert.deepEqual(await read('2026-06-09T23:00:00.000Z'), tenth, '02:00: the UTC day is still the 9th');
  assert.deepEqual(await read('2026-06-10T18:00:00.000Z'), tenth, '21:00 the same day');
  assert.deepEqual(await read('2026-06-09T20:45:00.000Z'), { counted: 1, dashboard: [1, 1], here: [members.evening] }, '23:45 on the 9th');
  assert.deepEqual(await read('2026-06-10T21:30:00.000Z'), { counted: 0, dashboard: [0, 0], here: [] }, '00:30 on the 11th');
});

test('week, month, year and streak are counted in gym days too', async () => {
  const visit = (timestamp, businessDate) => checkins.insertAsync({ id: uid('chk'), memberId: members.periods, gymId, timestamp, businessDate, method: 'qr', subscriptionType: 'direct_sub', gymTier: 'standard', visitConsumed: false, status: 'valid' });
  await visit('2025-12-31T21:30:00.000Z', '2026-01-01'); // 00:30 on 1 January 2026 in Dar es Salaam: this year
  await visit('2026-06-30T21:30:00.000Z', '2026-07-01'); // 00:30 on 1 July: this month
  await visit('2026-07-05T22:00:00.000Z', '2026-07-06'); // 01:00 on Monday 6 July: this week
  await visit('2026-07-07T10:00:00.000Z', '2026-07-07'); // 13:00 on Tuesday: the day after, though two UTC days later

  const owner = await users.findByIdAsync(ownerId);
  mock.timers.enable({ apis: ['Date'], now: new Date('2026-07-07T12:00:00.000Z') }); // Tuesday 15:00
  try {
    const summary = async (period) => (await memberManagement.getCheckInSummary({ owner, memberId: members.periods, period })).summary;
    const [week, month, year] = [await summary('week'), await summary('month'), await summary('year')];
    assert.deepEqual([week.visits, month.visits, year.visits], [2, 3, 4]);
    assert.deepEqual([week.from, month.from, year.from], ['2026-07-05T21:00:00.000Z', '2026-06-30T21:00:00.000Z', '2025-12-31T21:00:00.000Z'], 'each period starts at midnight in Dar es Salaam');
    assert.equal(week.streakDays, 2, 'Monday 01:00 and Tuesday 13:00 are two gym days in a row');
    const detail = await memberManagement.getMemberDetail({ owner, memberId: members.periods });
    assert.deepEqual([detail.detail.checkInSummary.visits, detail.detail.checkInSummary.streakDays], [3, 2], 'the member page counts the 00:30 visit on the 1st in this month');
  } finally { mock.timers.reset(); }
});

test('the dashboard month visits card counts from the 1st in Dar es Salaam', async () => {
  const visit = (timestamp, businessDate) => checkins.insertAsync({ id: uid('chk'), memberId: members.never, gymId, timestamp, businessDate, method: 'qr', subscriptionType: 'platform_pass', gymTier: 'standard', visitConsumed: true, status: 'valid' });
  const owner = await users.findByIdAsync(ownerId);
  const monthVisits = async (now) => {
    mock.timers.enable({ apis: ['Date'], now: new Date(now) });
    try { return (await operatorService.dashboard({ operator: owner, query: { gymId } })).monthVisits; } finally { mock.timers.reset(); }
  };
  await visit('2026-08-31T21:30:00.000Z', '2026-09-01'); // 00:30 on 1 September in Dar es Salaam
  await visit('2026-09-10T10:00:00.000Z', '2026-09-10');
  assert.equal(await monthVisits('2026-09-15T12:00:00.000Z'), 2, 'the 00:30 visit on the 1st belongs to September');
  await visit('2026-09-30T21:30:00.000Z', '2026-10-01'); // 00:30 on 1 October
  assert.equal(await monthVisits('2026-09-30T22:00:00.000Z'), 1, '01:00 on 1 October: a new month, though the UTC day is still 30 September');
});

test('the dashboard period filter counts Dar es Salaam days, and names them back', async () => {
  // Platform Pass visits from the test above: 00:30 on 1 September, 13:00 on 10 September, 00:30 on 1 October.
  const owner = await users.findByIdAsync(ownerId);
  const read = async (now, query = {}) => {
    mock.timers.enable({ apis: ['Date'], now: new Date(now) });
    try {
      const d = await operatorService.dashboard({ operator: owner, query: { gymId, ...query } });
      return { visits: d.periodVisits, from: d.periodStart, to: d.periodEnd, firstLabel: d.chartSeries[0].label };
    } finally { mock.timers.reset(); }
  };
  const day = (d) => read('2026-10-20T12:00:00.000Z', { periodStart: d, periodEnd: d });
  assert.deepEqual(await day('2026-08-31'), { visits: 0, from: '2026-08-31', to: '2026-08-31', firstLabel: '8/31' }, 'the 00:30 visit on 1 September is not on 31 August');
  assert.deepEqual(await day('2026-09-01'), { visits: 1, from: '2026-09-01', to: '2026-09-01', firstLabel: '9/1' });
  assert.deepEqual(await day('2026-09-30'), { visits: 0, from: '2026-09-30', to: '2026-09-30', firstLabel: '9/30' }, 'nor is the 00:30 visit on 1 October on 30 September');
  assert.deepEqual(await day('2026-10-01'), { visits: 1, from: '2026-10-01', to: '2026-10-01', firstLabel: '10/1' });
  // No dates picked: this month so far, by the Dar es Salaam calendar. 01:00 on 1 October is still 30 September in UTC.
  assert.deepEqual(await read('2026-09-30T22:00:00.000Z'), { visits: 1, from: '2026-10-01', to: '2026-10-01', firstLabel: '10/1' });
});
