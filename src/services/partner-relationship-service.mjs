// Partner relationships P1 (PARTNER_RELATIONSHIPS, off by default; docs/partner-relationships.md).
// One record per business FitFlex wants to work with, before or after a gym, an account or an organisation exists for it.
//   - It never writes to a gym, claim, KYC case, payment or settlement: it links to them and reads them (partner-lifecycle-service).
//   - It sends nothing to anyone: an activity records what a person did.
//   - Every write locks the relationship, checks the caller and the version, and writes its history and AuditLog row in one transaction.
//   - AuditLog rows, errors and server logs carry ids, codes and field names only: never a name, phone, email or note.
//   - Someone else's relationship answers as if it did not exist.
import { createHash, randomUUID } from 'node:crypto';
import { LISTING, OPERATING, ORIGIN } from '../shared/gym-state.mjs';
import {
  ACTIVITY_KINDS, DECLINE_REASONS, DISPOSITIONS, PARTNER_TYPES, PRIORITIES, RELATIONS, RELATIONS_MANAGE, RESPONSES, SOURCES, STAGES, TASK_KINDS,
  bad, conversionOf, fail, mayManageRelations, maySee, mayUseRelations, mayWorkOn, nameKeyOf, readActivity, readAll, readChoice, readContact, REACHES_OUT, readDay, readRequestId, readText, readVersion, stageMove, todayEat,
} from '../shared/partner-relationship-rules.mjs';
import { ACTIVATED_SQL, COUNTS_SQL } from './partner-lifecycle-service.mjs';

const PAGE = 25; const BOARD_CARDS = 20; const HISTORY = 50; const MATCHES = 5; const MAX_BRANCHES = 100;
export const INBOX_KINDS = Object.freeze(['open_claim', 'owner_registration', 'published_listing', 'directory_draft', 'existing_partner']);
const CLOSED = ['declined', 'disqualified'];
const iso = v => (v ? new Date(v).toISOString() : null);
const like = q => `%${q.replace(/[\\%_]/g, c => `\\${c}`)}%`;
const pageOf = query => Math.min(Math.max(Number.parseInt(query.page, 10) || 1, 1), 10_000);
const NOT_FOUND = () => fail('relationship_not_found', 404);

export function createPartnerRelationshipService({ db, lifecycle, enabled = () => false, now = () => new Date() }) {
  const guard = actor => (!enabled() ? fail('feature_disabled', 404) : mayUseRelations(actor) ? null : fail('acl_forbidden', 403, { requiredScope: RELATIONS }));
  const managersOnly = actor => guard(actor) ?? (mayManageRelations(actor) ? null : fail('acl_forbidden', 403, { requiredScope: RELATIONS_MANAGE }));
  /** The same person sending the same request twice gets the same row. */
  const idFor = (prefix, actor, requestId) => `${prefix}_${createHash('sha256').update(`${actor.sub}|${requestId}`).digest('hex').slice(0, 28)}`;
  const audit = (q, actor, action, id, before, after) => q('AuditLog').insert({ id: randomUUID(), at: now(), actor: actor.sub, action: `partner_relationship_${action}`, target: id, before: before && JSON.stringify(before), after: after && JSON.stringify(after) });
  const log = (q, actor, r, kind, row = {}) => q('PartnerActivity').insert({ id: row.id ?? `pra_${randomUUID().replaceAll('-', '').slice(0, 28)}`, relationshipId: r.id, kind, at: row.at ?? now(), recordedAt: now(), by: actor.sub, ...row, data: JSON.stringify(row.data ?? {}) });
  const names = async (q, ids) => new Map((ids.length ? await q('User').whereIn('id', ids).select('id', 'displayName') : []).map(u => [u.id, u.displayName ?? null]));

  // ── Reading ───────────────────────────────────────────────────────────────
  const visible = (q, actor) => q('PartnerRelationship as r').modify((b) => { if (!mayManageRelations(actor)) b.where(x => x.where('r.officerId', actor.sub).orWhereNull('r.officerId')); });
  const branchesOf = (q, ids) => (ids.length ? q('PartnerRelationshipLink as l').join('Gym as g', 'g.id', 'l.gymId').leftJoin('AdminArea as a', 'a.id', 'g.adminRegionId').leftJoin('AdminArea as d', 'd.id', 'g.adminDistrictId')
    .whereIn('l.relationshipId', ids).whereNull('l.endedAt').orderBy('l.linkedAt').orderBy('l.id')
    .select('l.id as linkId', 'l.relationshipId', 'l.method', 'l.linkedAt', 'g.id', 'g.name', 'g.location', 'a.name as region', 'd.name as district', db.raw(`${ACTIVATED_SQL} as activated`), db.raw(`${COUNTS_SQL} as counts`)) : []);
  const conversion = (r, gyms) => conversionOf({ linked: gyms.filter(g => g.counts).length, activated: gyms.filter(g => g.counts && g.activated).length, knownBranches: r.knownBranches });

  /** A row in lists and on the board: no contacts, no notes. */
  async function cards(rows) {
    const ids = rows.map(r => r.id);
    const [gyms, due, areas] = await Promise.all([branchesOf(db, ids),
      ids.length ? db('PartnerFollowUp').whereIn('relationshipId', ids).where('status', 'open').groupBy('relationshipId').select('relationshipId').min({ on: 'dueOn' }) : [],
      areaNames(db, rows)]);
    const people = await names(db, [...new Set(rows.map(r => r.officerId).filter(Boolean))]);
    const today = todayEat(now());
    return rows.map((r) => {
      const mine = gyms.filter(g => g.relationshipId === r.id); const next = due.find(d => d.relationshipId === r.id)?.on ?? null;
      const place = mine[0] && (mine[0].region || mine[0].district) ? { region: mine[0].region ?? null, district: mine[0].district ?? null } : areas(r);
      return {
        id: r.id, partnerType: r.partnerType, name: r.name ?? mine[0]?.name ?? null, area: place, areaText: r.areaText ?? null, stage: r.stage, disposition: r.disposition, responseStatus: r.responseStatus, priority: r.priority, reviewOn: r.reviewOn ?? null,
        officer: r.officerId ? { id: r.officerId, name: people.get(r.officerId) ?? null } : null, source: r.source, branches: mine.length, conversion: conversion(r, mine), convertedAt: iso(r.convertedAt),
        nextFollowUp: next && { dueOn: next, overdue: next < today }, updatedAt: iso(r.updatedAt), version: r.version,
      };
    });
  }
  async function areaNames(q, rows) {
    const ids = [...new Set(rows.flatMap(r => [r.adminRegionId, r.adminDistrictId]).filter(Boolean))];
    const m = new Map((ids.length ? await q('AdminArea').whereIn('id', ids).select('id', 'name') : []).map(a => [a.id, a.name]));
    return r => ({ region: m.get(r.adminRegionId) ?? null, district: m.get(r.adminDistrictId) ?? null });
  }

  /** The filters shared by the list and the board, or an error naming the one that is wrong. */
  function filters(query, actor) {
    for (const [f, allowed] of [['partnerType', PARTNER_TYPES], ['stage', STAGES], ['disposition', [...DISPOSITIONS, 'all']], ['priority', PRIORITIES], ['responseStatus', RESPONSES]]) {
      if (query[f] && !allowed.includes(query[f])) return fail('invalid_filter', 400, { field: f, allowed });
    }
    const q = typeof query.q === 'string' ? query.q.trim().slice(0, 100) : '';
    const branch = where => function linked() { where(this.select(db.raw('1')).from('PartnerRelationshipLink as l').join('Gym as g', 'g.id', 'l.gymId').whereRaw('l."relationshipId" = r.id').whereNull('l.endedAt')); };
    return { apply: (b) => {
      const disposition = query.disposition || 'open';
      if (disposition !== 'all') b.where('r.disposition', disposition);
      for (const f of ['partnerType', 'priority', 'responseStatus', 'stage']) if (query[f]) b.where(`r.${f}`, query[f]);
      if (query.officer === 'none') b.whereNull('r.officerId'); else if (query.officer) b.where('r.officerId', query.officer === 'me' ? actor.sub : String(query.officer));
      // The place staff wrote down, or the place of any gym linked to it.
      for (const [f, column] of [['region', 'adminRegionId'], ['district', 'adminDistrictId']]) if (query[f]) b.where(x => x.where(`r.${column}`, String(query[f])).orWhereExists(branch(g => g.where(`g.${column}`, String(query[f])))));
      if (q) b.where(x => x.whereRaw(`r.name ILIKE ? ESCAPE '\\'`, [like(q)]).orWhereExists(branch(g => g.whereRaw(`g.name ILIKE ? ESCAPE '\\'`, [like(q)]))));
    } };
  }
  const ORDER = `CASE r.priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END`;

  async function list({ query = {}, actor }) {
    const no = guard(actor); if (no) return no;
    const f = filters(query, actor); if (f.error) return f;
    const page = pageOf(query);
    const [{ n }] = await visible(db, actor).modify(f.apply).count({ n: '*' });
    const rows = await visible(db, actor).modify(f.apply).orderByRaw(ORDER).orderBy('r.updatedAt', 'desc').orderBy('r.id').limit(PAGE).offset((page - 1) * PAGE).select('r.*');
    return { relationships: await cards(rows), total: Number(n), page, limit: PAGE };
  }
  /** One column per stage: how many, and the first cards. */
  async function board({ query = {}, actor }) {
    const no = guard(actor); if (no) return no;
    const f = filters({ ...query, stage: undefined }, actor); if (f.error) return f;
    const counts = await visible(db, actor).modify(f.apply).groupBy('r.stage').select('r.stage').count({ n: '*' });
    const ranked = visible(db, actor).modify(f.apply).select('r.*', db.raw(`row_number() OVER (PARTITION BY r.stage ORDER BY ${ORDER}, r."updatedAt" DESC, r.id) as place`)).as('x');
    const shown = await cards(await db.from(ranked).where('place', '<=', BOARD_CARDS).orderBy('place'));
    return { columns: STAGES.map(stage => ({ stage, total: Number(counts.find(c => c.stage === stage)?.n ?? 0), relationships: shown.filter(r => r.stage === stage) })), limit: BOARD_CARDS };
  }

  async function detail(r, actor, query = {}) {
    const open = mayWorkOn(actor, r); const page = pageOf(query);
    const [[card], branches, accounts, contacts, activities, tasks, answers] = await Promise.all([
      cards([r]), branchesOf(db, [r.id]),
      db('PartnerRelationshipLink as l').leftJoin('User as u', 'u.id', 'l.userId').leftJoin('B2BOrganization as o', 'o.id', 'l.organizationId').where('l.relationshipId', r.id).whereNull('l.gymId').whereNull('l.endedAt').orderBy('l.linkedAt')
        .select('l.id as linkId', 'l.userId', 'l.organizationId', 'l.linkedAt', 'u.displayName', 'u.userType', 'o.legalName as orgName'),
      open ? db('PartnerContact').where({ relationshipId: r.id }).orderBy('createdAt').orderBy('id') : [],
      db('PartnerActivity').where({ relationshipId: r.id }).orderBy('at', 'desc').orderBy('recordedAt', 'desc').orderBy('id').limit(HISTORY + 1).offset((page - 1) * HISTORY),
      db('PartnerFollowUp').where({ relationshipId: r.id }).orderByRaw(`CASE status WHEN 'open' THEN 0 ELSE 1 END`).orderBy('dueOn').orderBy('id').limit(100),
      // What the business answered, corrected entries read as corrected.
      db('PartnerActivity as a').leftJoin('PartnerActivity as c', 'c.correctsId', 'a.id').where('a.relationshipId', r.id).whereNull('c.id').whereNotNull('a.responseStatus').select('a.at', 'a.responseStatus'),
    ]);
    const live = await lifecycle.forGyms(branches.map(b => b.id), lifecycle.heardFrom(answers));
    const shown = activities.slice(0, HISTORY);
    const corrected = new Map((shown.length ? await db('PartnerActivity').whereIn('correctsId', shown.map(a => a.id)).select('id', 'correctsId') : []).map(c => [c.correctsId, c.id]));
    const who = await names(db, [...new Set([...shown.map(a => a.by), ...tasks.flatMap(t => [t.assignedTo, t.createdBy, t.closedBy]), ...shown.flatMap(a => [a.data?.officerId, a.data?.fromOfficerId]), r.openedBy].filter(Boolean))]);
    const person = id => (id ? { id, name: who.get(id) ?? null } : null);
    return { relationship: {
      ...card, ownName: r.name ?? null, adminRegionId: r.adminRegionId ?? null, adminDistrictId: r.adminDistrictId ?? null, knownBranches: r.knownBranches ?? null, priorityReason: open ? r.priorityReason ?? null : null, sourceRef: open ? r.sourceRef ?? null : null, closeReason: r.closeReason ?? null, closeNote: open ? r.closeNote ?? null : null,
      openedAt: iso(r.openedAt), openedBy: person(r.openedBy), closedAt: iso(r.closedAt),
      gyms: branches.map(b => ({ id: b.id, linkId: b.linkId, name: b.name, address: b.location || null, area: { region: b.region ?? null, district: b.district ?? null }, linkedAt: iso(b.linkedAt), ...live.get(b.id) })),
      accounts: accounts.map(a => ({ linkId: a.linkId, kind: a.userId ? 'account' : 'organization', id: a.userId ?? a.organizationId, name: a.userId ? a.displayName ?? null : a.orgName ?? null, accountType: a.userType ?? null, linkedAt: iso(a.linkedAt) })),
      contacts: contacts.map(contactView), contactsHidden: !open,
      activities: shown.map(a => ({ id: a.id, kind: a.kind, channel: a.channel ?? null, at: iso(a.at), recordedAt: iso(a.recordedAt), by: person(a.by), contactId: open ? a.contactId ?? null : null, responseStatus: a.responseStatus ?? null, note: open ? a.note ?? null : null, noteHidden: !open && Boolean(a.note), noteErased: Boolean(a.noteErasedAt),
        data: { ...a.data, ...(a.data?.officerId ? { officer: person(a.data.officerId) } : {}) }, correctsId: a.correctsId ?? null, correctedBy: corrected.get(a.id) ?? null })),
      moreActivities: activities.length > HISTORY, activityPage: page,
      followUps: tasks.map(t => taskView(t, person, open)),
      can: { work: open, manage: mayManageRelations(actor), take: !r.officerId && mayUseRelations(actor) && !CLOSED.includes(r.disposition), convert: open && r.disposition === 'open' && r.stage !== 'converted' && card.conversion.state === 'full' },
    } };
  }
  const contactView = c => ({ id: c.id, role: c.role, name: c.name ?? null, phone: c.phone ?? null, email: c.email ?? null, preferredLanguage: c.preferredLanguage ?? null, mayContact: c.mayContact, mayContactBasis: c.mayContactBasis ?? null, source: c.source, erased: Boolean(c.erasedAt), version: c.version });
  const taskView = (t, person, open) => ({ id: t.id, dueOn: t.dueOn, kind: t.kind, note: open ? t.note ?? null : null, status: t.status, overdue: t.status === 'open' && t.dueOn < todayEat(now()), assignedTo: person(t.assignedTo), closedAt: iso(t.closedAt), closedBy: person(t.closedBy) });

  async function get({ id, query = {}, actor }) {
    const no = guard(actor); if (no) return no;
    const r = await db('PartnerRelationship').where({ id: String(id) }).first();
    return r && maySee(actor, r) ? detail(r, actor, query) : NOT_FOUND();
  }

  // ── Writing ───────────────────────────────────────────────────────────────
  /**
   * Lock the relationship, check the caller, let `fn(q, r)` do the work → an error (everything is undone) or anything else,
   * then answer the fresh detail. `version`: the change replaces something, so the caller must have seen the latest.
   */
  async function change({ id, actor, body = {}, version = false, allow = mayWorkOn }, fn) {
    const no = guard(actor); if (no) return no;
    const v = version ? readVersion(body) : { value: null }; if (v.error) return v;
    let refused = null;
    await db.transaction(async (q) => {
      const r = await q('PartnerRelationship').where({ id: String(id) }).forUpdate().first();
      if (!r || !maySee(actor, r)) refused = NOT_FOUND();
      else if (!allow(actor, r)) refused = r.officerId ? fail('acl_forbidden', 403, { requiredScope: RELATIONS_MANAGE }) : fail('take_it_first', 409);
      else if (v.value && r.version !== v.value) refused = fail('version_conflict', 409, { version: r.version });
      else { const out = await fn(q, r); if (out?.error) refused = out; else if (!out?.repeated) await q('PartnerRelationship').where({ id: r.id }).update({ ...(out?.patch ?? {}), updatedAt: now(), version: r.version + 1 }); }
      if (refused) throw new Refused();
    }).catch((err) => { if (!(err instanceof Refused)) throw err; });
    return refused ?? get({ id, actor });
  }
  const working = r => (CLOSED.includes(r.disposition) ? fail('relationship_closed', 409) : null);

  /** Region and district, checked against each other. */
  async function readPlace(q, body) {
    const id = f => (body[f] === undefined || body[f] === null || body[f] === '' ? null : String(body[f]));
    const region = id('adminRegionId'); const district = id('adminDistrictId');
    const rows = await q('AdminArea').whereIn('id', [region, district].filter(Boolean)).select('id', 'level', 'parentId');
    if (region && rows.find(a => a.id === region)?.level !== 'region') return bad('adminRegionId');
    const d = district && rows.find(a => a.id === district);
    if (district && (d?.level !== 'district' || d.parentId !== region)) return bad('adminDistrictId');
    return { fields: { adminRegionId: region, adminDistrictId: district } };
  }
  function readBranches(body) {
    const v = body.knownBranches;
    if (v === undefined || v === null || v === '') return { value: null };
    return Number.isInteger(v) && v >= 1 && v <= 500 ? { value: v } : bad('knownBranches');
  }

  /**
   * Relationships and unlinked gyms that may be this business: the same name (small wording differences aside) in the same
   * region, or with no region on one side. A colleague's relationship is named only by its officer: enough to go and ask.
   */
  async function possibleDuplicates(q, { nameKey, partnerType, adminRegionId, actor, exceptGymId = null }) {
    if (!nameKey) return { relationships: [], gyms: [] };
    const samePlace = region => !adminRegionId || !region || region === adminRegionId;
    const rs = (await q('PartnerRelationship as r').leftJoin('User as u', 'u.id', 'r.officerId').where({ 'r.nameKey': nameKey, 'r.partnerType': partnerType }).orderBy('r.openedAt').limit(50).select('r.id', 'r.name', 'r.officerId', 'r.adminRegionId', 'r.stage', 'r.disposition', 'u.displayName as officer')).filter(r => samePlace(r.adminRegionId));
    const gyms = partnerType === 'gym' ? (await q('Gym as g').leftJoin('PartnerRelationshipLink as l', j => j.on('l.gymId', 'g.id').andOnNull('l.endedAt')).leftJoin('PartnerRelationship as r', 'r.id', 'l.relationshipId').leftJoin('User as u', 'u.id', 'r.officerId')
      .leftJoin('AdminArea as a', 'a.id', 'g.adminRegionId').whereNull('g.mergedIntoGymId').select('g.id', 'g.name', 'g.location', 'g.adminRegionId', 'a.name as region', 'r.id as relationshipId', 'r.officerId', 'u.displayName as officer'))
      .filter(g => g.id !== exceptGymId && nameKeyOf(g.name) === nameKey && samePlace(g.adminRegionId)) : [];
    const mine = r => maySee(actor, r);
    return {
      relationships: rs.slice(0, MATCHES).map(r => ({ id: mine(r) ? r.id : null, name: r.name, officer: r.officer ?? null, stage: mine(r) ? r.stage : null, disposition: mine(r) ? r.disposition : null })),
      gyms: gyms.slice(0, MATCHES).map(g => ({ id: g.id, name: g.name, address: g.location || null, region: g.region ?? null, linked: Boolean(g.relationshipId), relationshipId: g.relationshipId && mine(g) ? g.relationshipId : null, officer: g.relationshipId ? g.officer ?? null : null })),
    };
  }

  /** The gym row, locked, if it can be linked. */
  async function linkable(q, gymId) {
    const gym = await q('Gym').where({ id: String(gymId) }).forUpdate().first('id', 'name', 'mergedIntoGymId', 'archivedAt', 'adminRegionId', 'listingOrigin');
    if (!gym) return fail('gym_not_found', 404);
    if (gym.mergedIntoGymId) return fail('gym_merged', 409, { mergedIntoGymId: gym.mergedIntoGymId });
    return gym.archivedAt ? fail('gym_archived', 409) : { gym };
  }
  async function alreadyLinked(q, gymId, actor) {
    const r = await q('PartnerRelationshipLink as l').join('PartnerRelationship as r', 'r.id', 'l.relationshipId').leftJoin('User as u', 'u.id', 'r.officerId').where('l.gymId', gymId).whereNull('l.endedAt').first('r.id', 'r.officerId', 'u.displayName as officer');
    return r && { id: r.id, error: fail('gym_already_linked', 409, { relationshipId: maySee(actor, r) ? r.id : null, officer: r.officer ?? null }) };
  }
  const addLink = (q, actor, r, target, method) => q('PartnerRelationshipLink').insert({ id: `prl_${randomUUID().replaceAll('-', '').slice(0, 28)}`, relationshipId: r.id, ...target, method, linkedAt: now(), linkedBy: actor.sub });
  /** Another server linked the gym between our check and our write: the index refuses, and the person is told the same thing. */
  const taken = err => err?.code === '23505' && err?.constraint === 'partner_link_one_per_gym';

  async function create({ body = {}, actor }) {
    const no = guard(actor); if (no) return no;
    const gymId = body.gymId ? String(body.gymId) : null;
    const read = readAll({ requestId: readRequestId(body), partnerType: readChoice(body, 'partnerType', PARTNER_TYPES, { required: true }), name: readText(body, 'name', { required: !gymId }), areaText: readText(body, 'areaText'), knownBranches: readBranches(body),
      priority: readChoice(body, 'priority', PRIORITIES, { fallback: 'normal' }), priorityReason: readText(body, 'priorityReason'), source: readChoice(body, 'source', SOURCES, { required: true }), sourceRef: readText(body, 'sourceRef', { required: body.source === 'other' }) });
    if (read.error) return read;
    const { requestId, ...fields } = read.fields;
    if (gymId && fields.partnerType !== 'gym') return bad('gymId', 'not_a_gym_relationship');
    const id = idFor('prel', actor, requestId);
    const answer = async (repeated = false) => { const out = await get({ id, actor }); return out.error ? out : { ...out, repeated, status: repeated ? 200 : 201 }; };
    let refused = null; let again = false;
    try {
      await db.transaction(async (q) => {
        const nameKey = nameKeyOf(fields.name);
        // Two people adding the same business at once: the second waits here, then finds the first.
        for (const key of [`request:${id}`, `name:${nameKey ?? gymId}`]) await q.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [`partner_relationship:${key}`]);
        if (await q('PartnerRelationship').where({ id }).first('id')) { again = true; return; }
        const place = await readPlace(q, body);
        const target = !place.error && gymId ? await linkable(q, gymId) : {};
        refused = place.error ? place : target.error ? target : gymId ? (await alreadyLinked(q, gymId, actor))?.error ?? null : null;
        if (!refused && body.notDuplicate !== true) {
          const found = await possibleDuplicates(q, { nameKey: nameKey ?? nameKeyOf(target.gym?.name), partnerType: fields.partnerType, adminRegionId: place.fields.adminRegionId ?? target.gym?.adminRegionId ?? null, actor, exceptGymId: gymId });
          if (found.relationships.length || (!gymId && found.gyms.length)) refused = fail('possible_duplicate', 409, { matches: { relationships: found.relationships, gyms: gymId ? [] : found.gyms } });
        }
        if (refused) throw new Refused();
        const at = now();
        // Someone with no account row here (a configured super-admin) can add one; it starts unassigned.
        const officerId = (await q('User').where({ id: actor.sub }).first('id'))?.id ?? null;
        const r = { id, ...fields, ...place.fields, nameKey, officerId, openedAt: at, openedBy: actor.sub, updatedAt: at };
        await q('PartnerRelationship').insert(r);
        await log(q, actor, r, 'created', { at, data: { source: fields.source, officerId } });
        if (gymId) { await addLink(q, actor, r, { gymId }, 'created_from'); await log(q, actor, r, 'link', { at, data: { gymId } }); }
        await audit(q, actor, 'created', id, null, { partnerType: fields.partnerType, source: fields.source, officerId, ...(gymId ? { gymId } : {}), ...(body.notDuplicate === true ? { duplicateCheck: 'answered' } : {}) });
      });
    } catch (err) {
      if (taken(err)) return (await alreadyLinked(db, gymId, actor))?.error ?? fail('gym_already_linked', 409);
      if (!(err instanceof Refused)) throw err;
    }
    return refused ?? answer(again);
  }

  const EDITABLE = ['name', 'areaText', 'priority', 'priorityReason', 'knownBranches', 'adminRegionId', 'adminDistrictId'];
  const edit = ({ id, body = {}, actor }) => change({ id, actor, body, version: true }, async (q, r) => {
    const fixed = ['source', 'sourceRef', 'partnerType'].find(f => body[f] !== undefined);
    if (fixed) return bad(fixed, 'cannot_change');
    const given = EDITABLE.filter(f => body[f] !== undefined);
    if (!given.length) return fail('nothing_to_change', 400);
    const linked = await q('PartnerRelationshipLink').where({ relationshipId: r.id }).whereNotNull('gymId').whereNull('endedAt').first('id');
    const merged = { ...r, ...body };
    const read = readAll({ name: readText(merged, 'name', { required: !linked }), areaText: readText(merged, 'areaText'), knownBranches: readBranches(merged), priority: readChoice(merged, 'priority', PRIORITIES, { required: true }), priorityReason: readText(merged, 'priorityReason') });
    if (read.error) return read;
    const place = await readPlace(q, merged); if (place.error) return place;
    const next = { ...read.fields, ...place.fields };
    const changed = EDITABLE.filter(f => (next[f] ?? null) !== (r[f] ?? null));
    if (!changed.length) return fail('nothing_to_change', 400);
    await log(q, actor, r, 'edited', { data: { fields: changed } });
    await audit(q, actor, 'edited', r.id, null, { fields: changed });
    return { patch: { ...next, nameKey: nameKeyOf(next.name) } };
  });

  const setStage = ({ id, body = {}, actor }) => change({ id, actor, body, version: true }, async (q, r) => {
    if (r.disposition !== 'open') return fail('relationship_not_open', 409, { disposition: r.disposition });
    const read = readAll({ to: readChoice(body, 'stage', STAGES, { required: true }), reason: readText(body, 'reason') }); if (read.error) return read;
    const { to, reason } = read.fields; const move = stageMove(r.stage, to);
    if (!move) return fail('nothing_to_change', 400);
    if (to === 'converted') {
      const c = conversion(r, await branchesOf(q, [r.id]));
      if (c.state !== 'full') return fail('not_activated', 409, { conversion: c });
    }
    if (r.stage === 'converted' && !mayManageRelations(actor)) return fail('acl_forbidden', 403, { requiredScope: RELATIONS_MANAGE });
    if (move.needsReason && !reason) return bad('reason', 'required');
    await log(q, actor, r, 'stage_change', { note: reason, data: { from: r.stage, to } });
    await audit(q, actor, 'stage_changed', r.id, { stage: r.stage }, { stage: to });
    return { patch: { stage: to, ...(to === 'converted' && !r.convertedAt ? { convertedAt: now() } : {}) } };
  });

  const setDisposition = ({ id, body = {}, actor }) => change({ id, actor, body, version: true }, async (q, r) => {
    const d = readChoice(body, 'disposition', DISPOSITIONS, { required: true }); if (d.error) return d;
    const to = d.value; const reopening = CLOSED.includes(r.disposition);
    if (to === r.disposition && to !== 'on_hold') return fail('nothing_to_change', 400);
    if (reopening && !mayManageRelations(actor)) return fail('acl_forbidden', 403, { requiredScope: RELATIONS_MANAGE });
    if (reopening && to !== 'open') return fail('reopen_first', 409);
    const read = readAll({ reviewOn: to === 'on_hold' ? readDay(body, 'reviewOn', { from: todayEat(now()) }) : { value: null }, closeReason: to === 'declined' ? readChoice(body, 'closeReason', DECLINE_REASONS, { required: true }) : { value: null },
      closeNote: readText(body, 'closeNote', { required: to === 'disqualified' || reopening || body.closeReason === 'other' }) });
    if (read.error) return read;
    const { closeNote, ...rest } = read.fields; const closing = CLOSED.includes(to);
    const cancelled = closing ? await q('PartnerFollowUp').where({ relationshipId: r.id, status: 'open' }).update({ status: 'cancelled', closedAt: now(), closedBy: actor.sub }) : 0;
    await log(q, actor, r, 'disposition_change', { note: closeNote, data: { from: r.disposition, to, ...(rest.reviewOn ? { reviewOn: rest.reviewOn } : {}), ...(rest.closeReason ? { reason: rest.closeReason } : {}), ...(cancelled ? { followUpsCancelled: cancelled } : {}) } });
    await audit(q, actor, reopening ? 'reopened' : closing ? 'closed' : 'disposition_changed', r.id, { disposition: r.disposition }, { disposition: to, ...(rest.closeReason ? { reason: rest.closeReason } : {}) });
    return { patch: { disposition: to, ...rest, closeNote: to === 'open' ? null : closeNote, closedAt: closing ? now() : null } };
  });

  // ── People ────────────────────────────────────────────────────────────────
  const staff = q => q('User').where({ userType: 'admin' }).where(b => b.whereNull('accountStatus').orWhereNotIn('accountStatus', ['suspended', 'deleted', 'closed']))
    .whereRaw(`(COALESCE("portalUser", false) = false OR COALESCE("aclPermissions", ARRAY[]::text[]) && ARRAY['${RELATIONS}', '${RELATIONS_MANAGE}'])`);
  async function officers({ actor }) {
    const no = managersOnly(actor); if (no) return no;
    return { officers: (await staff(db).orderBy('displayName').orderBy('id').limit(200).select('id', 'displayName')).map(u => ({ id: u.id, name: u.displayName ?? null })) };
  }
  /** A manager gives it to anyone who works with partners, or to nobody; an officer takes one that has nobody. */
  const assign = ({ id, body = {}, actor }) => change({ id, actor, body, version: true, allow: maySee }, async (q, r) => {
    const to = body.officerId === null ? null : body.officerId === undefined || body.officerId === 'me' ? actor.sub : String(body.officerId);
    if (!mayManageRelations(actor) && (r.officerId || to !== actor.sub)) return fail('acl_forbidden', 403, { requiredScope: RELATIONS_MANAGE });
    const closed = working(r); if (closed) return closed;
    if (to === (r.officerId ?? null)) return fail('nothing_to_change', 400);
    if (to && !(await staff(q).where({ id: to }).first('id'))) return bad('officerId', 'not_a_partner_officer');
    // Open tasks follow the relationship: the last officer can no longer see it.
    await q('PartnerFollowUp').where({ relationshipId: r.id, status: 'open' }).where(b => (r.officerId ? b.where('assignedTo', r.officerId).orWhereNull('assignedTo') : b.whereNull('assignedTo'))).update({ assignedTo: to });
    await log(q, actor, r, 'assignment', { data: { officerId: to, fromOfficerId: r.officerId ?? null } });
    await audit(q, actor, 'assigned', r.id, { officerId: r.officerId ?? null }, { officerId: to });
    return { patch: { officerId: to } };
  });

  // ── Contacts ──────────────────────────────────────────────────────────────
  /** Someone who asked FitFlex to stop is not added again, here or elsewhere, as if they had not: keep the "no", or say where they changed their mind. */
  async function askedToStop(q, { phone, email, mayContact }, exceptId = null) {
    if (mayContact !== 'unknown' || (!phone && !email)) return null;
    const found = await q('PartnerContact').where({ mayContact: 'no' }).whereNull('erasedAt').modify(b => { if (exceptId) b.whereNot({ id: exceptId }); })
      .where((b) => { if (phone) b.orWhere({ phone }); if (email) b.orWhere({ email }); }).first('id');
    return found ? bad('mayContact', 'asked_to_stop') : null;
  }
  const addContact = ({ id, body = {}, actor }) => change({ id, actor }, async (q, r) => {
    const req = readRequestId(body); if (req.error) return req;
    const contactId = idFor('prc', actor, `${r.id}|${req.value}`);
    if (await q('PartnerContact').where({ id: contactId }).first('id')) return { repeated: true };
    const read = readContact(body); if (read.error) return read;
    const stop = await askedToStop(q, read.fields); if (stop) return stop;
    await q('PartnerContact').insert({ id: contactId, relationshipId: r.id, ...read.fields, createdAt: now(), createdBy: actor.sub, updatedAt: now() });
    await log(q, actor, r, 'contact_change', { data: { contactId, change: 'added' } });
    await audit(q, actor, 'contact_added', r.id, null, { contactId, role: read.fields.role });
    return {};
  });
  /** A contact, activity or follow-up named by its own id: find its relationship, then go through change(). */
  const owned = (table, notFound) => async ({ id, childId, ...rest }, fn) => {
    const no = guard(rest.actor); if (no) return no;
    const row = await db(table).where({ id: String(childId), relationshipId: String(id) }).first('id');
    return row ? change({ id, ...rest }, async (q, r) => fn(q, r, await q(table).where({ id: row.id }).forUpdate().first())) : (await get({ id, actor: rest.actor })).error ? NOT_FOUND() : fail(notFound, 404);
  };
  const onContact = owned('PartnerContact', 'contact_not_found');
  const editContact = ({ id, childId, body = {}, actor }) => onContact({ id, childId, actor }, async (q, r, c) => {
    const v = readVersion(body); if (v.error) return v;
    if (c.erasedAt) return fail('contact_erased', 409);
    if (c.version !== v.value) return fail('version_conflict', 409, { version: c.version });
    if (body.source !== undefined && body.source !== c.source) return bad('source', 'cannot_change');
    const read = readContact({ ...contactView(c), ...body }); if (read.error) return read;
    // A "no" is lifted only by a "yes" with its basis, never by "not known".
    if (c.mayContact === 'no' && read.fields.mayContact === 'unknown') return bad('mayContact', 'asked_to_stop');
    const stop = await askedToStop(q, read.fields, c.id); if (stop) return stop;
    const changed = Object.keys(read.fields).filter(k => (read.fields[k] ?? null) !== (c[k] ?? null));
    if (!changed.length) return fail('nothing_to_change', 400);
    await q('PartnerContact').where({ id: c.id }).update({ ...read.fields, updatedAt: now(), version: c.version + 1 });
    await log(q, actor, r, 'contact_change', { data: { contactId: c.id, change: 'edited', fields: changed } });
    await audit(q, actor, 'contact_edited', r.id, null, { contactId: c.id, fields: changed });
    return {};
  });
  /** A person asked FitFlex to forget them: the details go, the fact that someone was spoken to stays. */
  const eraseContact = ({ id, childId, actor }) => (managersOnly(actor) ?? onContact({ id, childId, actor }, async (q, r, c) => {
    if (c.erasedAt) return { repeated: true };
    await q('PartnerContact').where({ id: c.id }).update({ name: null, phone: null, email: null, mayContactBasis: null, mayContact: 'no', erasedAt: now(), erasedBy: actor.sub, updatedAt: now(), version: c.version + 1 });
    await log(q, actor, r, 'contact_change', { data: { contactId: c.id, change: 'erased' } });
    await audit(q, actor, 'contact_erased', r.id, null, { contactId: c.id });
    return {};
  }));

  // ── History ───────────────────────────────────────────────────────────────
  /** The person who answered, when the relationship has people to choose from. "Refused" also means: do not contact them again. */
  async function readPerson(q, r, body, responseStatus) {
    const contactId = body.contactId ? String(body.contactId) : null;
    const people = await q('PartnerContact').where({ relationshipId: r.id }).whereNull('erasedAt').select('id');
    if (contactId && !people.some(c => c.id === contactId)) return bad('contactId');
    if (responseStatus === 'refused' && !contactId && people.length) return bad('contactId', 'required');
    return { contactId };
  }
  async function refusal(q, actor, r, contactId, responseStatus) {
    if (responseStatus !== 'refused' || !contactId) return;
    if (await q('PartnerContact').where({ id: contactId }).whereNot({ mayContact: 'no' }).update({ mayContact: 'no', mayContactBasis: null, updatedAt: now(), version: q.raw('version + 1') })) await audit(q, actor, 'contact_edited', r.id, null, { contactId, fields: ['mayContact'] });
  }
  /** The answer that counts now: the latest one that was not corrected. */
  const currentResponse = async (q, r) => (await q('PartnerActivity as a').leftJoin('PartnerActivity as c', 'c.correctsId', 'a.id').where('a.relationshipId', r.id).whereNull('c.id').whereNotNull('a.responseStatus').orderBy('a.at', 'desc').orderBy('a.recordedAt', 'desc').first('a.responseStatus'))?.responseStatus ?? 'none';

  const addActivity = ({ id, body = {}, actor }) => change({ id, actor }, async (q, r) => {
    const req = readRequestId(body); if (req.error) return req;
    const activityId = idFor('pra', actor, `${r.id}|${req.value}`);
    if (await q('PartnerActivity').where({ id: activityId }).first('id')) return { repeated: true };
    const closed = working(r); if (closed) return closed;
    const read = readActivity(body, now()); if (read.error) return read;
    const who = await readPerson(q, r, body, read.fields.responseStatus); if (who.error) return who;
    // Finishing a task and writing down how it went is one step.
    const task = body.followUpId ? await q('PartnerFollowUp').where({ id: String(body.followUpId), relationshipId: r.id }).forUpdate().first() : null;
    if (body.followUpId && task?.status !== 'open') return bad('followUpId', task ? 'not_open' : 'invalid');
    const { kind, ...row } = read.fields;
    await log(q, actor, r, kind, { id: activityId, ...row, contactId: who.contactId, data: task ? { followUpId: task.id } : {} });
    if (task) await q('PartnerFollowUp').where({ id: task.id }).update({ status: 'done', closedAt: now(), closedBy: actor.sub });
    await refusal(q, actor, r, who.contactId, row.responseStatus);
    await audit(q, actor, 'activity_added', r.id, null, { activityId, kind, responseStatus: row.responseStatus ?? null });
    return { patch: { responseStatus: await currentResponse(q, r) } };
  });
  const onActivity = owned('PartnerActivity', 'activity_not_found');
  /** The first entry stays as it was; the correction is a new entry that points at it. */
  const correctActivity = ({ id, childId, body = {}, actor }) => onActivity({ id, childId, actor }, async (q, r, a) => {
    const req = readRequestId(body); if (req.error) return req;
    const correctionId = idFor('pra', actor, `${r.id}|${req.value}`);
    if (await q('PartnerActivity').where({ id: correctionId }).first('id')) return { repeated: true };
    if (!ACTIVITY_KINDS.includes(a.kind) && a.kind !== 'correction') return fail('activity_not_correctable', 409);
    if (await q('PartnerActivity').where({ correctsId: a.id }).first('id')) return fail('already_corrected', 409);
    const kind = a.data?.kind ?? a.kind;
    const read = readActivity({ kind, at: body.at ?? iso(a.at), note: body.note, channel: body.channel ?? a.channel, responseStatus: body.responseStatus === undefined ? a.responseStatus : body.responseStatus }, now()); if (read.error) return read;
    if (!read.fields.note) return bad('note', 'required');
    const who = await readPerson(q, r, { contactId: body.contactId === undefined ? a.contactId : body.contactId }, read.fields.responseStatus); if (who.error) return who;
    const { kind: _k, ...row } = read.fields;
    await log(q, actor, r, 'correction', { id: correctionId, ...row, contactId: who.contactId, correctsId: a.id, data: { kind } });
    await refusal(q, actor, r, who.contactId, row.responseStatus);
    await audit(q, actor, 'activity_corrected', r.id, null, { activityId: correctionId, correctsId: a.id });
    return { patch: { responseStatus: await currentResponse(q, r) } };
  });
  const eraseNote = ({ id, childId, actor }) => (managersOnly(actor) ?? onActivity({ id, childId, actor }, async (q, r, a) => {
    if (a.noteErasedAt) return { repeated: true };
    if (!a.note) return fail('nothing_to_erase', 409);
    await q('PartnerActivity').where({ id: a.id }).update({ note: null, noteErasedAt: now(), noteErasedBy: actor.sub });
    await audit(q, actor, 'note_erased', r.id, null, { activityId: a.id });
    return {};
  }));

  // ── What to do next ───────────────────────────────────────────────────────
  const addFollowUp = ({ id, body = {}, actor }) => change({ id, actor }, async (q, r) => {
    const req = readRequestId(body); if (req.error) return req;
    const taskId = idFor('prf', actor, `${r.id}|${req.value}`);
    if (await q('PartnerFollowUp').where({ id: taskId }).first('id')) return { repeated: true };
    const closed = working(r); if (closed) return closed;
    const read = readAll({ kind: readChoice(body, 'kind', TASK_KINDS, { required: true }), dueOn: readDay(body, 'dueOn', { from: todayEat(now()) }), note: readText(body, 'note') }); if (read.error) return read;
    // Nobody left who may be contacted: planning to contact them would break the promise.
    if (REACHES_OUT.includes(read.fields.kind)) {
      const people = await q('PartnerContact').where({ relationshipId: r.id }).whereNull('erasedAt').select('mayContact');
      if (people.length && people.every(c => c.mayContact === 'no')) return fail('do_not_contact', 409);
    }
    await q('PartnerFollowUp').insert({ id: taskId, relationshipId: r.id, ...read.fields, assignedTo: r.officerId ?? null, createdAt: now(), createdBy: actor.sub });
    await log(q, actor, r, 'follow_up', { data: { followUpId: taskId, change: 'planned', dueOn: read.fields.dueOn, task: read.fields.kind } });
    await audit(q, actor, 'follow_up_added', r.id, null, { followUpId: taskId, dueOn: read.fields.dueOn });
    return {};
  });
  const onTask = owned('PartnerFollowUp', 'follow_up_not_found');
  const closeFollowUp = ({ id, childId, body = {}, actor }) => onTask({ id, childId, actor }, async (q, r, t) => {
    const to = readChoice(body, 'status', ['done', 'cancelled'], { required: true }); if (to.error) return to;
    if (t.status === to.value) return { repeated: true };
    if (t.status !== 'open') return fail('follow_up_closed', 409, { followUpStatus: t.status });
    await q('PartnerFollowUp').where({ id: t.id }).update({ status: to.value, closedAt: now(), closedBy: actor.sub });
    await log(q, actor, r, 'follow_up', { data: { followUpId: t.id, change: to.value, task: t.kind } });
    await audit(q, actor, 'follow_up_closed', r.id, null, { followUpId: t.id, status: to.value });
    return {};
  });
  /** ?when = overdue | today | upcoming (default: all open). ?who = me (default) | all (manager). */
  async function followUps({ query = {}, actor }) {
    const no = guard(actor); if (no) return no;
    if (query.when && !['overdue', 'today', 'upcoming'].includes(query.when)) return fail('invalid_filter', 400, { field: 'when', allowed: ['overdue', 'today', 'upcoming'] });
    if (query.who && !['me', 'all'].includes(query.who)) return fail('invalid_filter', 400, { field: 'who', allowed: ['me', 'all'] });
    const all = query.who === 'all'; if (all && !mayManageRelations(actor)) return managersOnly(actor);
    const today = todayEat(now()); const page = pageOf(query);
    // A task of someone whose relationship was closed or given away never shows: both close or move it.
    const mine = () => db('PartnerFollowUp as f').join('PartnerRelationship as r', 'r.id', 'f.relationshipId').where('f.status', 'open').modify((b) => { if (!all) b.where('f.assignedTo', actor.sub); if (!mayManageRelations(actor)) b.where('r.officerId', actor.sub); });
    const when = { overdue: b => b.where('f.dueOn', '<', today), today: b => b.where('f.dueOn', today), upcoming: b => b.where('f.dueOn', '>', today) };
    const [c] = await mine().select(db.raw('count(*) FILTER (WHERE f."dueOn" < ?)::int as overdue, count(*) FILTER (WHERE f."dueOn" = ?)::int as today, count(*) FILTER (WHERE f."dueOn" > ?)::int as upcoming', [today, today, today]));
    const rows = await mine().modify(b => { if (query.when) when[query.when](b); }).orderBy('f.dueOn').orderBy('f.id').limit(PAGE).offset((page - 1) * PAGE).select('f.*');
    const rs = new Map((await cards(rows.length ? await db('PartnerRelationship').whereIn('id', rows.map(t => t.relationshipId)) : [])).map(r => [r.id, r]));
    const who = await names(db, [...new Set(rows.map(t => t.assignedTo).filter(Boolean))]);
    return { followUps: rows.map(t => ({ ...taskView(t, x => (x ? { id: x, name: who.get(x) ?? null } : null), true), relationship: (({ id, name, area, areaText, stage, priority }) => ({ id, name, area, areaText, stage, priority }))(rs.get(t.relationshipId)) })), total: query.when ? c[query.when] : c.overdue + c.today + c.upcoming, counts: c, page, limit: PAGE };
  }

  // ── Links ─────────────────────────────────────────────────────────────────
  async function link({ id, body = {}, actor }) {
    const given = ['gymId', 'userId', 'organizationId'].filter(k => body[k]);
    try {
      return await change({ id, actor }, async (q, r) => {
        if (given.length !== 1) return bad('gymId', 'exactly_one');
        const closed = working(r); if (closed) return closed;
        const [key] = given; const value = String(body[key]);
        if (key === 'gymId') {
          if (r.partnerType !== 'gym') return bad('gymId', 'not_a_gym_relationship');
          const target = await linkable(q, value); if (target.error) return target;
          const other = await alreadyLinked(q, value, actor);
          if (other) return other.id === r.id ? { repeated: true } : other.error;
          const [{ n }] = await q('PartnerRelationshipLink').where({ relationshipId: r.id }).whereNull('endedAt').count({ n: '*' });
          if (Number(n) >= MAX_BRANCHES) return fail('too_many_links', 409, { max: MAX_BRANCHES });
        } else {
          // An account or organisation may belong to several businesses; choosing one means looking accounts up, so a manager does it.
          if (!mayManageRelations(actor)) return fail('acl_forbidden', 403, { requiredScope: RELATIONS_MANAGE });
          if (!(await q(key === 'userId' ? 'User' : 'B2BOrganization').where({ id: value }).modify((b) => { if (key === 'userId') b.whereIn('userType', ['gym_operator', 'trainer', 'vendor', 'corporate']); }).first('id'))) return fail(key === 'userId' ? 'account_not_found' : 'organization_not_found', 404);
          if (await q('PartnerRelationshipLink').where({ relationshipId: r.id, [key]: value }).whereNull('endedAt').first('id')) return { repeated: true };
        }
        await addLink(q, actor, r, { [key]: value }, 'manual');
        await log(q, actor, r, 'link', { data: { [key]: value } });
        await audit(q, actor, 'linked', r.id, null, { [key]: value });
        return {};
      });
    } catch (err) {
      if (taken(err)) return (await alreadyLinked(db, String(body.gymId), actor))?.error ?? fail('gym_already_linked', 409);
      throw err;
    }
  }
  const onLink = owned('PartnerRelationshipLink', 'link_not_found');
  const unlink = ({ id, childId, body = {}, actor }) => onLink({ id, childId, actor }, async (q, r, l) => {
    const reason = readText(body, 'reason', { required: true }); if (reason.error) return reason;
    if (l.endedAt) return { repeated: true };
    if (!l.gymId && !mayManageRelations(actor)) return fail('acl_forbidden', 403, { requiredScope: RELATIONS_MANAGE });
    await q('PartnerRelationshipLink').where({ id: l.id }).update({ endedAt: now(), endedBy: actor.sub, endReason: reason.value });
    const key = ['gymId', 'userId', 'organizationId'].find(k => l[k]);
    await log(q, actor, r, 'unlink', { note: reason.value, data: { [key]: l[key] } });
    await audit(q, actor, 'unlinked', r.id, { [key]: l[key] }, null);
    // A relationship shown under its gym's name needs one of its own once it has no gym.
    if (r.name || !l.gymId || (await q('PartnerRelationshipLink').where({ relationshipId: r.id }).whereNotNull('gymId').whereNull('endedAt').first('id'))) return {};
    const gym = await q('Gym').where({ id: l.gymId }).first('name');
    return { patch: { name: gym?.name?.slice(0, 160) || '–', nameKey: nameKeyOf(gym?.name) } };
  });

  // ── Inbox: gyms nobody has a relationship with. Looking changes nothing. ──
  const KIND = `CASE WHEN EXISTS (SELECT 1 FROM "GymClaim" c WHERE c."gymId" = g.id AND c.status IN ('submitted', 'info_requested')) THEN 'open_claim'
    WHEN g."listingOrigin" = '${ORIGIN.PARTNER_SIGNUP}' THEN 'owner_registration' WHEN g."listingOrigin" <> '${ORIGIN.DIRECTORY}' OR g."commercialStatus" <> 'none' THEN 'existing_partner'
    WHEN g."listingVisibility" = '${LISTING.PUBLISHED}' THEN 'published_listing' ELSE 'directory_draft' END`;
  const waiting = q => q('Gym as g').whereNull('g.mergedIntoGymId').whereNull('g.archivedAt').whereNot('g.operatingStatus', OPERATING.PERMANENTLY_CLOSED)
    .whereNotExists(function linked() { this.select(db.raw('1')).from('PartnerRelationshipLink as l').whereRaw('l."gymId" = g.id').whereNull('l.endedAt'); });
  const SOURCE_FOR = { open_claim: 'claim', owner_registration: 'self_registration', published_listing: 'directory_listing', directory_draft: 'directory_listing', existing_partner: 'existing_partner' };
  const inboxView = g => ({ id: g.id, name: g.name, address: g.location || null, area: { region: g.region ?? null, district: g.district ?? null }, kind: g.kind, source: SOURCE_FOR[g.kind], since: iso(g.createdAt),
    status: { origin: g.listingOrigin, listing: g.listingVisibility, commercial: g.commercialStatus, ownership: g.ownershipStatus, operating: g.operatingStatus }, ownerVerified: g.ownerVerified });
  const VERIFIED = `EXISTS (SELECT 1 FROM "User" o JOIN "PartnerKycCase" k ON k."userId" = o.id AND k."partnerType" = 'gym_owner' AND k.status = 'approved' WHERE o."userType" = 'gym_operator' AND COALESCE(o."accountStatus", 'active') NOT IN ('suspended', 'deleted') AND (o."gymId" = g.id OR g.id = ANY(COALESCE(o."gymIds", ARRAY[]::text[]))))`;
  const inboxRows = q => waiting(q).leftJoin('AdminArea as a', 'a.id', 'g.adminRegionId').leftJoin('AdminArea as d', 'd.id', 'g.adminDistrictId')
    .select('g.id', 'g.name', 'g.location', 'g.createdAt', 'g.listingOrigin', 'g.listingVisibility', 'g.commercialStatus', 'g.ownershipStatus', 'g.operatingStatus', 'g.adminRegionId', 'a.name as region', 'd.name as district', db.raw(`${KIND} as kind`), db.raw(`${VERIFIED} as "ownerVerified"`));
  async function inbox({ query = {}, actor }) {
    const no = guard(actor); if (no) return no;
    if (query.kind && !INBOX_KINDS.includes(query.kind)) return fail('invalid_filter', 400, { field: 'kind', allowed: INBOX_KINDS });
    const page = pageOf(query); const q = typeof query.q === 'string' ? query.q.trim().slice(0, 100) : '';
    const where = (b) => {
      if (query.region) b.where('g.adminRegionId', String(query.region)); if (query.district) b.where('g.adminDistrictId', String(query.district));
      if (q) b.whereRaw(`g.name ILIKE ? ESCAPE '\\'`, [like(q)]);
    };
    const n = await waiting(db).modify(where).select(db.raw(`${KIND} as kind`)).count({ n: '*' }).groupByRaw('1');
    const counts = Object.fromEntries(INBOX_KINDS.map(k => [k, Number(n.find(x => x.kind === k)?.n ?? 0)]));
    const rows = await inboxRows(db).modify(where).modify((b) => { if (query.kind) b.whereRaw(`${KIND} = ?`, [query.kind]); }).orderByRaw(`CASE ${KIND} WHEN 'open_claim' THEN 0 WHEN 'owner_registration' THEN 1 WHEN 'published_listing' THEN 2 WHEN 'directory_draft' THEN 3 ELSE 4 END`)
      .orderBy('g.createdAt', 'desc').orderBy('g.id').limit(PAGE).offset((page - 1) * PAGE);
    return { gyms: rows.map(inboxView), counts, total: query.kind ? counts[query.kind] : Object.values(counts).reduce((a, b) => a + b, 0), page, limit: PAGE };
  }
  /** One gym in the inbox, its milestones, and relationships it may belong to. */
  async function inboxGym({ id, actor }) {
    const no = guard(actor); if (no) return no;
    const g = await inboxRows(db).where('g.id', String(id)).first();
    if (!g) return (await alreadyLinked(db, String(id), actor))?.error ?? fail('gym_not_found', 404);
    const live = (await lifecycle.forGyms([g.id])).get(g.id);
    const { relationships } = await possibleDuplicates(db, { nameKey: nameKeyOf(g.name), partnerType: 'gym', adminRegionId: g.adminRegionId, actor });
    return { gym: { ...inboxView(g), milestones: live.milestones, activated: live.activated }, matches: relationships };
  }
  /** Regions and districts for the forms and filters. */
  async function areas({ actor }) {
    const no = guard(actor); if (no) return no;
    return { areas: await db('AdminArea').where({ active: true }).whereIn('level', ['region', 'district']).orderBy('name').select('id', 'level', 'name', 'parentId', 'zone') };
  }

  return { list, board, get, create, edit, setStage, setDisposition, assign, officers, addContact, editContact, eraseContact, addActivity, correctActivity, eraseNote, addFollowUp, closeFollowUp, followUps, link, unlink, inbox, inboxGym, areas };
}
class Refused extends Error {}
