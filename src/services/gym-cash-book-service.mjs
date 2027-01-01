// A gym owner's own book of money in and out (GYM_CASH_BOOK, off by default; docs/gym-cash-book.md).
//   - What FitFlex already knows fills itself in: FitFlex Pass money paid to the gym, and memberships paid at the desk.
//   - The owner writes down the rest: passes and other things sold outside the app, and every expense.
//   - It is the gym's private book. It pays nobody, feeds no FitFlex report, and only the gym's owners can read it.
import { randomUUID } from 'node:crypto';
import { operatorGymIds } from '../shared/operator-gym-selection.mjs';
import { standardPlanRates } from '../shared/gym-standard-plans.mjs';
import { eatDay, FIRST_DAY, isDay, missingDays, monthRange, passesOnSale, readEntry, readMonth } from '../shared/gym-cash-book.mjs';

export const MAX_LISTED = 1000;
const CLIENT_REF = /^[A-Za-z0-9._:-]{8,100}$/;
const fail = (error, status, extra = {}) => ({ error, status, ...extra });
const sum = rows => rows.reduce((n, r) => n + Number(r.totalTzs), 0);
const FIELDS = ['category', 'amountTzs', 'onDate', 'method', 'note', 'pass'];
const pick = r => Object.fromEntries(FIELDS.map(k => [k, r[k] ?? null]));
const view = r => ({
  id: r.id, direction: r.direction, ...pick(r), by: r.by ?? null, createdAt: new Date(r.createdAt).toISOString(),
  changed: +new Date(r.updatedAt) !== +new Date(r.createdAt), ...(r.deletedAt ? { deletedAt: new Date(r.deletedAt).toISOString() } : {}),
});

export function createGymCashBookService({ db, enabled = () => false, customPassesOn = () => false, now = () => new Date() }) {
  const off = () => fail('feature_disabled', 404);
  const day = (q, col) => q.raw('to_char(??, \'YYYY-MM-DD\')', [col]);
  const columns = q => ['e.id', 'e.gymId', 'e.direction', 'e.category', 'e.amountTzs', 'e.method', 'e.note', 'e.pass', 'e.createdAt', 'e.updatedAt', 'e.deletedAt', q.raw('to_char("e"."onDate", \'YYYY-MM-DD\') as "onDate"'), 'u.displayName as by'];
  const entries = q => q('GymCashEntry as e').leftJoin('User as u', 'u.id', 'e.createdBy');
  const mine = (owner, gymId) => operatorGymIds(owner).includes(String(gymId));

  async function passesOf(gym, q = db) {
    const own = customPassesOn() ? await q('GymPassPlan').where({ gymId: gym.id, status: 'active' }).orderBy('priceTzs').orderBy('id').select('id', 'name', 'priceTzs') : [];
    return passesOnSale(standardPlanRates(gym), own);
  }

  /** Money in and out in one month. What FitFlex knows is read where it is kept and never copied into the book. */
  async function totals(gymId, r) {
    const within = (q, col) => q.where(col, '>=', r.start).where(col, '<', r.end);
    const [statements, invoices, desk, written] = await Promise.all([
      within(db('GymSettlement').where({ gymId, mode: 'live', status: 'paid' }).where('finalNetTzs', '>', 0), 'paidAt').sum({ n: 'finalNetTzs' }).first(),
      within(db('Invoice').where({ gymId, status: 'paid' }), 'paidAt').sum({ n: 'amount' }).first(),
      within(db('PaymentRequest as p').join('Subscription as s', 's.id', 'p.subscriptionId').where({ 's.homeGymId': gymId, 's.type': 'direct_sub', 'p.status': 'approved', 'p.provider': 'admin_manual' }), 'p.decidedAt').sum({ n: 'p.amountTzs' }).count({ c: '*' }).first(),
      db('GymCashEntry').where({ gymId }).whereNull('deletedAt').where('onDate', '>=', r.from).where('onDate', '<', r.to)
        .groupBy('direction', 'category').select('direction', 'category').sum({ totalTzs: 'amountTzs' }).count({ count: '*' }),
    ]);
    const by = d => written.filter(w => w.direction === d).map(w => ({ category: w.category, totalTzs: Number(w.totalTzs), count: Number(w.count) })).sort((a, b) => b.totalTzs - a.totalTzs || a.category.localeCompare(b.category));
    const fitflexPaidTzs = Number(statements.n ?? 0) + Number(invoices.n ?? 0);
    const deskTzs = Number(desk.n ?? 0);
    const recorded = by('in'); const spent = by('out');
    return {
      in: { totalTzs: fitflexPaidTzs + deskTzs + sum(recorded), fitflexPaidTzs, desk: { totalTzs: deskTzs, count: Number(desk.c) }, recorded },
      out: { totalTzs: sum(spent), recorded: spent },
    };
  }

  /** FitFlex money not in the gym's hands yet: statements cleared for payment, and invoices still unpaid. Never in a total. */
  async function waiting(gymId) {
    const s = await db('GymSettlement').where({ gymId, mode: 'live' }).whereIn('status', ['approved', 'payable']).where('finalNetTzs', '>', 0).sum({ n: 'finalNetTzs' }).first();
    const i = await db('Invoice').where({ gymId, status: 'unpaid' }).sum({ n: 'amount' }).first();
    return Number(s.n ?? 0) + Number(i.n ?? 0);
  }

  /** The gym's plans and passes bought in the app: paid to FitFlex, so what members paid is shown and never counted as money in. */
  async function appSales(gymId, r) {
    const row = await db('PaymentRequest as p')
      .leftJoin('Subscription as s', 's.id', 'p.subscriptionId').leftJoin('GymPassPurchase as g', 'g.id', 'p.passPurchaseId')
      .where('p.status', 'approved').whereNot('p.provider', 'admin_manual').where('p.decidedAt', '>=', r.start).where('p.decidedAt', '<', r.end)
      .where(w => w.where('g.gymId', gymId).orWhere(x => x.whereNull('p.passPurchaseId').where({ 's.homeGymId': gymId, 's.type': 'direct_sub' })))
      .sum({ n: 'p.amountTzs' }).count({ c: '*' }).first();
    return { count: Number(row.c), paidByMembersTzs: Number(row.n ?? 0) };
  }

  async function month({ owner, gymId, query = {} }) {
    if (!enabled()) return off();
    if (!mine(owner, gymId)) return fail('not_your_gym', 403);
    const gym = await db('Gym').where({ id: String(gymId) }).first();
    if (!gym) return fail('gym_not_found', 404);
    const today = eatDay(now());
    const asked = readMonth(query?.month, today);
    if (asked.error) return asked;
    const r = monthRange(asked.month);
    const inMonth = q => q.where('e.gymId', gym.id).where('e.onDate', '>=', r.from).where('e.onDate', '<', r.to);
    const [t, before, waitingTzs, sales, passes, rows, removed, first, none, earned] = await Promise.all([
      totals(gym.id, r), totals(gym.id, monthRange(r.previous)), waiting(gym.id), appSales(gym.id, r), passesOf(gym),
      inMonth(entries(db)).whereNull('e.deletedAt').orderBy('e.onDate', 'desc').orderBy('e.createdAt', 'desc').orderBy('e.id').limit(MAX_LISTED + 1).select(columns(db)),
      inMonth(entries(db)).whereNotNull('e.deletedAt').orderBy('e.deletedAt', 'desc').limit(50).select(columns(db)),
      db('GymCashEntry').where({ gymId: gym.id }).min({ at: 'createdAt' }).first(),
      db('GymCashNoneDay').where({ gymId: gym.id }).where('onDate', '>=', r.from).where('onDate', '<', r.to).select({ d: day(db, 'onDate') }),
      db('GymCashEntry').where({ gymId: gym.id, direction: 'in' }).whereNull('deletedAt').where('onDate', '>=', r.from).where('onDate', '<', r.to).distinct({ d: day(db, 'onDate') }),
    ]);
    return {
      gym: { id: gym.id, name: gym.name }, month: r.month, today, currency: 'TZS',
      ...t, leftTzs: t.in.totalTzs - t.out.totalTzs,
      previous: { month: r.previous, inTzs: before.in.totalTzs, outTzs: before.out.totalTzs },
      waitingTzs, appSales: sales,
      missingDays: missingDays({ from: r.from, to: r.to, today, startedOn: first?.at ? eatDay(first.at) : null, known: [...none, ...earned].map(x => x.d) }),
      passes, entries: rows.slice(0, MAX_LISTED).map(view), moreEntries: rows.length > MAX_LISTED, removed: removed.map(view),
    };
  }

  const one = (q, gymId, where) => entries(q).where('e.gymId', gymId).where(where).first(columns(q));
  const row = f => ({ ...f, pass: f.pass ? JSON.stringify(f.pass) : null });
  const change = (q, entryId, actor, action, before, after, at) => q('GymCashEntryChange').insert({
    id: `gcc_${randomUUID().replace(/-/g, '').slice(0, 20)}`, entryId, action, by: actor.sub, at,
    before: before && JSON.stringify(pick(before)), after: after && JSON.stringify(pick(after)),
  });

  async function add({ owner, gymId, body = {}, actor }) {
    if (!enabled()) return off();
    if (!mine(owner, gymId)) return fail('not_your_gym', 403);
    if (typeof body?.clientRef !== 'string' || !CLIENT_REF.test(body.clientRef)) return fail('invalid_field', 400, { field: 'clientRef' });
    return db.transaction(async (q) => {
      const gym = await q('Gym').where({ id: String(gymId) }).first();
      if (!gym) return fail('gym_not_found', 404);
      // A repeated tap or a retry after a lost answer is the same entry, whatever the rate card says by then.
      const same = { 'e.clientRef': body.clientRef };
      const old = await one(q, gym.id, same);
      if (old) return { entry: view(old), already: true };
      const at = now();
      const read = readEntry(body, { direction: body.direction, today: eatDay(at), passes: body.category === 'pass' ? await passesOf(gym, q) : [] });
      if (read.error) return read;
      const id = `gce_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
      const [made] = await q('GymCashEntry').insert({ id, gymId: gym.id, ...row(read.fields), clientRef: body.clientRef, createdBy: actor.sub, createdAt: at, updatedAt: at }).onConflict(['gymId', 'clientRef']).ignore().returning('id');
      if (!made) return { entry: view(await one(q, gym.id, same)), already: true };
      await change(q, id, actor, 'added', null, read.fields, at);
      return { entry: view(await one(q, gym.id, { 'e.id': id })), already: false };
    });
  }

  /** Lock an entry that still stands, then change it. */
  const onEntry = ({ owner, gymId, id }, run) => {
    if (!enabled()) return off();
    if (!mine(owner, gymId)) return fail('not_your_gym', 403);
    return db.transaction(async (q) => {
      const held = await q('GymCashEntry').where({ id: String(id), gymId: String(gymId) }).whereNull('deletedAt').forUpdate().first('id');
      if (!held) return fail('entry_not_found', 404);
      return run(q, await one(q, String(gymId), { 'e.id': held.id }));
    });
  };

  const correct = ({ owner, gymId, id, body = {}, actor }) => onEntry({ owner, gymId, id }, async (q, old) => {
    const at = now();
    const gym = await q('Gym').where({ id: old.gymId }).first();
    const read = readEntry(body, { direction: old.direction, today: eatDay(at), before: old, passes: body?.category === 'pass' ? await passesOf(gym, q) : [] });
    if (read.error) return read;
    const { direction: _same, ...fields } = read.fields;
    // jsonb does not keep the order of keys: compare field by field.
    const key = f => JSON.stringify([f.category, f.amountTzs, f.onDate, f.method, f.note ?? null, f.pass && [f.pass.kind, f.pass.planId, f.pass.name, f.pass.unitPriceTzs, f.pass.quantity]]);
    if (key(fields) === key(old)) return { entry: view(old) };
    await q('GymCashEntry').where({ id: old.id }).update({ ...row(fields), updatedAt: at });
    await change(q, old.id, actor, 'corrected', old, fields, at);
    return { entry: view(await one(q, old.gymId, { 'e.id': old.id })) };
  });

  const remove = ({ owner, gymId, id, actor }) => onEntry({ owner, gymId, id }, async (q, old) => {
    const at = now();
    await q('GymCashEntry').where({ id: old.id }).update({ deletedAt: at });
    await change(q, old.id, actor, 'removed', old, null, at);
    return { ok: true };
  });

  /** One entry, removed or not, with everything that was changed on it, newest first. */
  async function history({ owner, gymId, id }) {
    if (!enabled()) return off();
    if (!mine(owner, gymId)) return fail('not_your_gym', 403);
    const entry = await one(db, String(gymId), { 'e.id': String(id) });
    if (!entry) return fail('entry_not_found', 404);
    const rows = await db('GymCashEntryChange as c').leftJoin('User as u', 'u.id', 'c.by').where('c.entryId', entry.id).orderBy('c.at', 'desc').orderBy('c.id').select('c.action', 'c.at', 'c.before', 'c.after', 'u.displayName as by');
    return { entry: view(entry), changes: rows.map(c => ({ action: c.action, at: new Date(c.at).toISOString(), by: c.by ?? null, before: c.before, after: c.after })) };
  }

  /** "There was no income to write down that day", or take that back. */
  async function noneDay({ owner, gymId, date, none, actor }) {
    if (!enabled()) return off();
    if (!mine(owner, gymId)) return fail('not_your_gym', 403);
    const at = now();
    if (!isDay(date) || date < FIRST_DAY || date > eatDay(at)) return fail('invalid_field', 400, { field: 'date' });
    const key = { gymId: String(gymId), onDate: date };
    if (!none) await db('GymCashNoneDay').where(key).del();
    else await db('GymCashNoneDay').insert({ ...key, by: actor.sub, at }).onConflict(['gymId', 'onDate']).ignore();
    return { date, none };
  }

  return { month, add, correct, remove, history, noneDay };
}
