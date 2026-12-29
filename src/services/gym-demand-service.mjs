// Gym directory Phase 6 · what members say about a gym that is only listed (GYM_DEMAND, off by default; docs/gym-demand.md).
//   - "I want this gym on FitFlex": one request per member and gym, changed or taken back at any time. Staff see numbers,
//     never who asked. A member who ticked "tell me" gets one message when the gym opens as a partner.
//   - "something here is wrong": goes to a staff list. It never changes the listing by itself.
// Only listings the public can see can be asked for or reported; nothing here says whether a hidden one exists.
import { randomUUID } from 'node:crypto';
import { COMMERCIAL, LISTING } from '../shared/gym-state.mjs';
import { DIRECTORY, mayContributeListings, needsScope } from '../shared/directory-access.mjs';
import { notificationText } from '../shared/notification-texts.mjs';

export const INTERESTS = Object.freeze(['fitflex_pass', 'gym_plans', 'classes', 'personal_training', 'corporate_wellness']);
export const REPORT_KINDS = Object.freeze(['wrong_details', 'closed', 'moved', 'duplicate', 'other']);
export const REPORT_STATUSES = Object.freeze(['open', 'done', 'dismissed']);
const TEXT_MAX = 500; const PAGE = 25; const OPEN_REPORTS_MAX = 20;
const fail = (error, status, extra = {}) => ({ error, status, ...extra });
const iso = v => (v ? new Date(v).toISOString() : null);
const text = (raw, field) => {
  if (raw === undefined || raw === null) return { value: null };
  if (typeof raw !== 'string' || raw.trim().length > TEXT_MAX) return fail('invalid_field', 400, { field });
  return { value: raw.trim() || null };
};
const pageOf = q => Math.max(Number.parseInt(q.page, 10) || 1, 1);

export function createGymDemandService({ db, enabled = () => false, notify = async () => {}, now = () => new Date(), logger = console }) {
  const off = () => fail('feature_disabled', 404);
  const shown = q => q('Gym as g').where({ 'g.commercialStatus': COMMERCIAL.NONE, 'g.listingVisibility': LISTING.PUBLISHED }).whereNull('g.mergedIntoGymId').whereNull('g.archivedAt').whereRaw(`gym_effective_permission(g.id) = 'granted'`);
  const view = r => ({ gymId: r.gymId, interests: r.interests ?? [], notify: r.notify, createdAt: iso(r.createdAt) });

  // ── The member ────────────────────────────────────────────────────────────
  async function mine({ actor }) {
    if (!enabled()) return off();
    // A request made on a record that was merged away now stands for the gym that was kept.
    const rows = await db('GymRequest as r').join('Gym as g', 'g.id', 'r.gymId').where({ 'r.userId': actor.sub }).orderBy('r.createdAt', 'desc').limit(200).select('r.*', 'g.mergedIntoGymId');
    return { requests: rows.map(r => view({ ...r, gymId: r.mergedIntoGymId ?? r.gymId })) };
  }
  async function ask({ id, body = {}, actor }) {
    if (!enabled()) return off();
    const interests = body.interests ?? [];
    if (!Array.isArray(interests) || interests.some(i => !INTERESTS.includes(i))) return fail('invalid_field', 400, { field: 'interests', allowed: INTERESTS });
    if (body.notify !== undefined && typeof body.notify !== 'boolean') return fail('invalid_field', 400, { field: 'notify' });
    if (!await shown(db).where('g.id', String(id)).first('g.id')) return fail('not_found', 404);
    const at = now(); const row = { interests: [...new Set(interests)], notify: body.notify ?? false, updatedAt: at };
    const [saved] = await db('GymRequest').insert({ id: `grq_${randomUUID().replace(/-/g, '').slice(0, 20)}`, gymId: String(id), userId: actor.sub, createdAt: at, ...row }).onConflict(['gymId', 'userId']).merge(row).returning('*');
    return { request: view(saved) };
  }
  /** Taking it back works for any gym, whatever became of it. */
  async function takeBack({ id, actor }) {
    if (!enabled()) return off();
    await db('GymRequest').where({ userId: actor.sub }).whereIn('gymId', db('Gym').where({ id: String(id) }).orWhere({ mergedIntoGymId: String(id) }).select('id')).del();
    return { ok: true };
  }
  async function report({ id, body = {}, actor }) {
    if (!enabled()) return off();
    if (!REPORT_KINDS.includes(body.kind)) return fail('invalid_field', 400, { field: 'kind', allowed: REPORT_KINDS });
    const message = text(body.message, 'message');
    if (message.error) return message;
    if (body.kind === 'other' && !message.value) return fail('invalid_field', 400, { field: 'message', reason: 'required' });
    if (!await shown(db).where('g.id', String(id)).first('g.id')) return fail('not_found', 404);
    const [{ n }] = await db('GymListingReport').where({ userId: actor.sub, status: 'open' }).count({ n: '*' });
    if (Number(n) >= OPEN_REPORTS_MAX) return fail('too_many_reports', 409, { max: OPEN_REPORTS_MAX });
    await db('GymListingReport').insert({ id: `glr_${randomUUID().replace(/-/g, '').slice(0, 20)}`, gymId: String(id), userId: actor.sub, kind: body.kind, message: message.value, createdAt: now() })
      .onConflict(db.raw(`("gymId", "userId", kind) WHERE status = 'open'`)).merge({ message: message.value });
    return { ok: true };
  }

  // ── Staff ─────────────────────────────────────────────────────────────────
  const staff = actor => (!enabled() ? off() : mayContributeListings(actor) ? null : needsScope(DIRECTORY));
  /** Most wanted first. Counts only: no list of who asked exists, here or in any export. */
  async function demand({ query = {}, actor }) {
    const no = staff(actor);
    if (no) return no;
    const page = pageOf(query);
    const base = () => db('GymRequest as r').join('Gym as w', 'w.id', 'r.gymId').join('Gym as g', 'g.id', db.raw('COALESCE(w."mergedIntoGymId", w.id)'))
      .modify(b => { if (query.area) b.where(x => x.where('g.adminRegionId', String(query.area)).orWhere('g.adminDistrictId', String(query.area))); });
    const [rows, totals] = await Promise.all([
      base().leftJoin('AdminArea as a', 'a.id', 'g.adminRegionId').leftJoin('AdminArea as d', 'd.id', 'g.adminDistrictId').groupBy('g.id', 'a.name', 'd.name').orderBy('requests', 'desc').orderBy('g.name').orderBy('g.id').limit(PAGE).offset((page - 1) * PAGE)
        .select('g.id', 'g.name', 'g.commercialStatus', 'g.ownershipStatus', 'a.name as region', 'd.name as district', db.raw('count(DISTINCT r."userId")::int AS requests'), db.raw('count(DISTINCT r."userId") FILTER (WHERE r.notify)::int AS "wantToKnow"'),
          ...INTERESTS.map(i => db.raw(`count(DISTINCT r."userId") FILTER (WHERE ? = ANY(r.interests))::int AS ??`, [i, `i_${i}`]))),
      base().first(db.raw('count(DISTINCT g.id)::int AS gyms'), db.raw('count(DISTINCT (g.id, r."userId"))::int AS requests')),
    ]);
    return {
      gyms: rows.map(g => ({ id: g.id, name: g.name, area: { region: g.region ?? null, district: g.district ?? null }, claimed: g.ownershipStatus === 'claimed', stage: { none: 'listed', onboarding: 'setup', active: 'live', suspended: 'paused' }[g.commercialStatus], requests: g.requests, wantToKnow: g.wantToKnow, interests: Object.fromEntries(INTERESTS.map(i => [i, g[`i_${i}`]])) })),
      total: totals.gyms, requests: totals.requests, page, limit: PAGE,
    };
  }
  async function reports({ query = {}, actor }) {
    const no = staff(actor);
    if (no) return no;
    const status = query.status ? String(query.status) : 'open';
    if (!REPORT_STATUSES.includes(status)) return fail('invalid_filter', 400, { field: 'status', allowed: REPORT_STATUSES });
    const page = pageOf(query);
    const [rows, counts] = await Promise.all([
      db('GymListingReport as p').join('Gym as g', 'g.id', 'p.gymId').leftJoin('User as h', 'h.id', 'p.handledBy').where('p.status', status).orderBy('p.createdAt', status === 'open' ? 'asc' : 'desc').orderBy('p.id').limit(PAGE).offset((page - 1) * PAGE)
        .select('p.*', 'g.name as gymName', 'h.displayName as by'),
      db('GymListingReport').groupBy('status').select('status').count({ n: '*' }),
    ]);
    const n = Object.fromEntries(REPORT_STATUSES.map(s => [s, Number(counts.find(c => c.status === s)?.n ?? 0)]));
    // Who sent it is not shown: a report is about the listing.
    return { reports: rows.map(p => ({ id: p.id, gym: { id: p.gymId, name: p.gymName }, kind: p.kind, message: p.message, status: p.status, staffNote: p.staffNote, handledBy: p.by ?? null, handledAt: iso(p.handledAt), createdAt: iso(p.createdAt) })), total: n[status], page, limit: PAGE, counts: n };
  }
  async function handle({ id, body = {}, actor }) {
    const no = staff(actor);
    if (no) return no;
    if (!['done', 'dismissed'].includes(body.status)) return fail('invalid_field', 400, { field: 'status', allowed: ['done', 'dismissed'] });
    const note = text(body.note, 'note');
    if (note.error) return note;
    const at = now();
    return db.transaction(async (q) => {
      const [p] = await q('GymListingReport').where({ id: String(id), status: 'open' }).update({ status: body.status, staffNote: note.value, handledBy: actor.sub, handledAt: at }).returning('*');
      if (!p) return await q('GymListingReport').where({ id: String(id) }).first('id') ? fail('report_closed', 409) : fail('report_not_found', 404);
      await q('AuditLog').insert({ id: randomUUID(), at, actor: actor.sub, action: 'gym_listing_report_handled', target: p.id, reason: note.value, before: JSON.stringify({ status: 'open' }), after: JSON.stringify({ status: p.status, gymId: p.gymId, kind: p.kind }) });
      return { ok: true };
    });
  }

  // ── When the gym opens as a partner ───────────────────────────────────────
  /** One message each, only to those who asked for it. Marked first, so running it twice never tells anyone twice. */
  async function opened(gym) {
    if (!enabled() || !gym?.id) return 0;
    const rows = await db('GymRequest').whereIn('gymId', db('Gym').where({ id: gym.id }).orWhere({ mergedIntoGymId: gym.id }).select('id')).where({ notify: true }).whereNull('notifiedAt').update({ notifiedAt: now() }).returning(['userId']);
    const people = [...new Set(rows.map(r => r.userId))];
    for (const userId of people) {
      try { await notify(userId, { id: `ntf_gym_opened_${gym.id}_${userId}`, type: 'gym_opened', data: { gymId: gym.id }, ...notificationText('gym_opened', { gym: gym.name ?? null }) }); } catch (err) { logger.warn?.('[gym-demand] a member was not told:', err?.message); }
    }
    return people.length;
  }

  return { mine, ask, takeBack, report, demand, reports, handle, opened };
}
