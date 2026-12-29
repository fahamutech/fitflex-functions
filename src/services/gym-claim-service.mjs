// Gym directory Phase 4 · owner claims (GYM_CLAIMS, off by default; docs/gym-claims.md).
//
// A gym owner finds the listing of their gym, says it is theirs and sends papers. A FitFlex supervisor (`directory_manage`)
// checks it and decides.
//   - A claim is its own record pointing at the gym. While it is open the gym changes in nothing but its ownershipStatus
//     (the database keeps that in step), so a refused or withdrawn claim leaves nothing to undo.
//   - Approval links the claimant's account to the existing gym. It never makes the gym a partner: nothing can be sold there
//     until FitFlex activates it (the next phase), and no prices, tier or payment details are set.
//   - Only a listing that is shown to the public can be found or claimed here, with only the details already shown.
//   - Papers are kept in this database, never in the shared file storage. Every look at one is recorded.
//
// Lock order, everywhere: the gym, then its claims.
import { randomUUID } from 'node:crypto';
import { COMMERCIAL, LISTING, OWNERSHIP, isDirectoryOnly } from '../shared/gym-state.mjs';
import {
  CLAIM_CHECKS, EVIDENCE_KINDS, INFO_REASONS, MAX_EVIDENCE, MAX_OPEN_CLAIMS, OPEN_CLAIM, REJECT_REASONS, CLAIM_STATUSES, approvalProblem, coolOffUntil, readClaim, readText,
} from '../shared/gym-claim-rules.mjs';
import { DIRECTORY_MANAGE, mayManageListings, needsScope } from '../shared/directory-access.mjs';
import { displayFileName, prepareDocumentFile } from '../infra/document-file.mjs';
import { notificationText } from '../shared/notification-texts.mjs';

const fail = (error, status, extra = {}) => ({ error, status, ...extra });
const iso = v => (v ? new Date(v).toISOString() : null);
const newId = prefix => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
const PAGE = 25;
/** Accounts that may open a gym owner role here to claim a gym. FitFlex and portal staff never can. */
const MAY_START = new Set(['member', 'trainer', 'vendor', 'event_organizer']);

export function createGymClaimService({
  db, gyms, enabled = () => false, verifiedContactsOf = async () => [],
  users = null, identityLink = null, assertPartnerAge = async () => null,
  notify = async () => {}, afterLink = async () => {}, now = () => new Date(), logger = console,
}) {
  const off = () => fail('feature_disabled', 404);
  const audit = (q, { actorId, action, claim, before = null, after = null, reason = null }) => q('AuditLog').insert({
    id: randomUUID(), at: now(), actor: actorId ?? 'system', action, target: claim.id, reason,
    before: before && JSON.stringify(before), after: JSON.stringify({ gymId: claim.gymId, ...(after ?? {}) }),
  });
  async function tell(claim, gym, key) {
    if (!claim.claimantUserId) return;
    try {
      await notify(claim.claimantUserId, {
        id: `ntf_${key}_${claim.id}_${new Date(claim.updatedAt).getTime()}`, type: key, data: { claimId: claim.id, gymId: claim.gymId },
        ...notificationText(key, { gym: gym?.name ?? null, note: claim.claimantNote ?? null }),
      });
    } catch (err) { logger.warn?.(`[gym-claims] ${key} not sent: ${err?.message}`); }
  }

  // ── Someone with no gym owner role yet ────────────────────────────────────
  /**
   * Gives a signed-in person a gym owner role with no gym, so that they can claim one that is already listed. Registering in
   * the app always adds a new gym, which would be a second copy of the listing. The role holds nothing until a claim is
   * approved. Asking again gives back the same role. → { personaId, created }
   */
  async function start({ actor }) {
    if (!enabled()) return off();
    const caller = await users.findByIdAsync(actor.sub);
    if (!caller) return fail('user_not_found', 404);
    if (caller.userType === 'gym_operator') return { personaId: caller.id, created: false };
    if (!MAY_START.has(caller.userType) || caller.portalUser === true || !caller.personId || !identityLink) return fail('persona_not_allowed', 403);
    if ((await identityLink.personOf(caller.personId))?.status !== 'active') return fail('persona_not_allowed', 403);
    const mine = async () => (await identityLink.personasOf(caller.personId)).find(p => p.userType === 'gym_operator') ?? null;
    let persona = await mine(); let created = false;
    if (!persona) {
      const young = await assertPartnerAge({ user: caller });
      if (young) return young;
      const made = await identityLink.createPersona({ person: { id: caller.personId }, source: caller, userType: 'gym_operator', approvalStatus: 'approved' });
      // Pressed twice: the other request made it. Otherwise another person's gym owner account holds this email.
      persona = made.error ? await mine() : made.row;
      if (!persona) return fail('persona_identifier_in_use', 409);
      created = !made.error;
    }
    if (['suspended', 'deleted', 'closed'].includes(persona.accountStatus)) return fail('account_not_allowed', 403);
    if (created) {
      // Without this the app would send them to the registration that asks for a new gym.
      await users.updateByIdAsync(persona.id, { onboardingCompleted: true, updatedAt: now().toISOString() });
      await db('AuditLog').insert({ id: randomUUID(), at: now(), actor: caller.id, action: 'persona_added', target: persona.id, before: null, after: JSON.stringify({ personId: caller.personId, userType: 'gym_operator', via: 'gym_claim' }) });
    }
    return { personaId: persona.id, created };
  }

  // ── What an owner can find ────────────────────────────────────────────────
  /** Listings shown to the public that nobody runs yet. The owner's permission is asked of the database, as publishing does. */
  const claimable = q => q('Gym as g').where({ 'g.commercialStatus': COMMERCIAL.NONE, 'g.listingVisibility': LISTING.PUBLISHED })
    .whereNot('g.ownershipStatus', OWNERSHIP.CLAIMED).whereNull('g.mergedIntoGymId').whereNull('g.archivedAt').whereRaw(`gym_effective_permission(g.id) = 'granted'`);
  const withArea = q => q.leftJoin('AdminArea as r', 'r.id', 'g.adminRegionId').leftJoin('AdminArea as d', 'd.id', 'g.adminDistrictId')
    .select('g.id', 'g.name', 'g.location', 'g.neighbourhood', 'r.name as region', 'd.name as district', 'g.commercialStatus');
  const placeOf = g => ({ id: g.id, name: g.name, address: g.location || null, area: { region: g.region ?? null, district: g.district ?? null, neighbourhood: g.neighbourhood ?? null } });

  async function search({ query = {}, actor }) {
    if (!enabled()) return off();
    const words = String(query.q ?? '').trim().slice(0, 80);
    if (words.length < 2) return fail('invalid_filter', 400, { field: 'q', reason: 'too_short' });
    const like = `%${words.replace(/[\\%_]/g, c => `\\${c}`)}%`;
    const rows = await withArea(claimable(db)).where(b => {
      for (const c of ['g.name', 'g.location', 'g.neighbourhood', 'd.name', 'r.name']) b.orWhere(c, 'ilike', like);
    }).orderBy('g.name').orderBy('g.id').limit(PAGE);
    const mine = new Set(rows.length ? (await db('GymClaim').where({ claimantUserId: actor.sub }).whereIn('gymId', rows.map(g => g.id)).whereIn('status', OPEN_CLAIM).select('gymId')).map(c => c.gymId) : []);
    // Someone else's claim is never mentioned: only the person's own.
    return { gyms: rows.map(g => ({ ...placeOf(g), claimedByMe: mine.has(g.id) })) };
  }

  // ── The claimant's side ───────────────────────────────────────────────────
  const evidenceView = (e, { staff = false } = {}) => ({
    id: e.id, kind: e.kind, fileName: e.fileName, mimeType: e.mimeType, sizeBytes: e.sizeBytes, status: e.status, createdAt: iso(e.createdAt),
    ...(staff ? { reviewNote: e.reviewNote ?? null, reviewedAt: iso(e.reviewedAt) } : {}),
  });
  /** A claim as the claimant sees it: no internal note, nothing about other claims or who decided. */
  const ownView = (c, gym, evidence) => ({
    id: c.id, status: c.status, role: c.role, contactPhone: c.contactPhone, contactEmail: c.contactEmail, message: c.message,
    reasonCode: c.reasonCode ?? null, note: c.claimantNote ?? null, createdAt: iso(c.createdAt), updatedAt: iso(c.updatedAt), decidedAt: iso(c.decidedAt),
    gym: gym ? placeOf(gym) : { id: c.gymId, name: null, address: null, area: {} },
    // Once approved: linked (FitFlex has not started) → setup → live, or paused (Phase 5).
    stage: c.status === 'approved' && gym ? { none: 'linked', onboarding: 'setup', active: 'live', suspended: 'paused' }[gym.commercialStatus] ?? null : null,
    evidence: evidence.map(e => evidenceView(e)), can: { addEvidence: OPEN_CLAIM.includes(c.status) && evidence.length < MAX_EVIDENCE, withdraw: OPEN_CLAIM.includes(c.status), reply: c.status === 'info_requested' },
  });
  async function ownClaims(q, where) {
    const claims = await q('GymClaim').where(where).orderBy('createdAt', 'desc').limit(50);
    if (!claims.length) return [];
    const [places, papers] = await Promise.all([
      withArea(q('Gym as g')).whereIn('g.id', claims.map(c => c.gymId)),
      q('GymClaimEvidence').whereIn('claimId', claims.map(c => c.id)).orderBy('createdAt'),
    ]);
    const byId = new Map(places.map(g => [g.id, g]));
    return claims.map(c => ownView(c, byId.get(c.gymId), papers.filter(p => p.claimId === c.id)));
  }
  const mine = async ({ actor }) => (enabled() ? { claims: await ownClaims(db, { claimantUserId: actor.sub }) } : off());
  const one = async (id, actor) => ({ claim: (await ownClaims(db, { id, claimantUserId: actor.sub }))[0] });

  async function submit({ body, actor }) {
    if (!enabled()) return off();
    const read = readClaim(body);
    if (read.error) return read;
    // The person answers for the claim, so FitFlex must be able to reach them: a verified phone or email on their account.
    if (!(await verifiedContactsOf(actor.sub)).length) return fail('contact_not_verified', 403);
    const id = newId('gcl');
    const out = await db.transaction(async (q) => {
      const user = await q('User').where({ id: actor.sub, userType: 'gym_operator' }).first('id', 'accountStatus');
      if (!user || ['suspended', 'deleted'].includes(user.accountStatus)) return fail('account_not_allowed', 403);
      await q('Gym').where({ id: read.row.gymId }).forUpdate().first('id');
      if (!await claimable(q).where('g.id', read.row.gymId).first('g.id')) return fail('gym_not_claimable', 404);
      const before = await q('GymClaim').where({ claimantUserId: actor.sub }).select('id', 'gymId', 'status', 'decidedAt');
      if (before.some(c => c.gymId === read.row.gymId && OPEN_CLAIM.includes(c.status))) return fail('claim_already_open', 409);
      if (before.filter(c => OPEN_CLAIM.includes(c.status)).length >= MAX_OPEN_CLAIMS) return fail('too_many_claims', 409, { max: MAX_OPEN_CLAIMS });
      const refused = before.filter(c => c.gymId === read.row.gymId && c.status === 'rejected').map(c => c.decidedAt).sort((a, b) => new Date(b) - new Date(a))[0];
      const until = coolOffUntil(refused, now());
      if (until) return fail('claim_cool_off', 409, { until: iso(until) });
      const at = now();
      await q('GymClaim').insert({ id, ...read.row, claimantUserId: actor.sub, status: 'submitted', createdAt: at, updatedAt: at });
      await audit(q, { actorId: actor.sub, action: 'gym_claim_submitted', claim: { id, gymId: read.row.gymId }, after: { role: read.row.role } });
      return {};
    }).catch((err) => {
      if (err?.code === '23505') return fail('claim_already_open', 409); // the same claim, sent twice at once
      throw err;
    });
    if (out.error) return out;
    await gyms.refreshByIdAsync?.(read.row.gymId);
    return one(id, actor);
  }

  /** Lock the claimant's own open claim and run `fn(q, claim)`. */
  async function onOwn(id, actor, fn) {
    if (!enabled()) return off();
    const seen = await db('GymClaim').where({ id: String(id), claimantUserId: actor.sub }).first('gymId');
    if (!seen) return fail('claim_not_found', 404);
    const out = await db.transaction(async (q) => {
      await q('Gym').where({ id: seen.gymId }).forUpdate().first('id');
      const claim = await q('GymClaim').where({ id: String(id), claimantUserId: actor.sub }).forUpdate().first();
      if (!claim) return fail('claim_not_found', 404);
      if (!OPEN_CLAIM.includes(claim.status)) return fail('claim_closed', 409, { claimStatus: claim.status });
      return (await fn(q, claim)) ?? {};
    });
    if (out.error) return out;
    await gyms.refreshByIdAsync?.(seen.gymId);
    return one(String(id), actor);
  }
  const withdraw = ({ id, actor }) => onOwn(id, actor, async (q, claim) => {
    await q('GymClaim').where({ id: claim.id }).update({ status: 'withdrawn', updatedAt: now() });
    await audit(q, { actorId: actor.sub, action: 'gym_claim_withdrawn', claim, before: { status: claim.status } });
  });
  /** The answer to "we need more": the claim goes back to the queue. */
  const reply = ({ id, body = {}, actor }) => onOwn(id, actor, async (q, claim) => {
    if (claim.status !== 'info_requested') return fail('nothing_asked', 409);
    const message = readText(body.message, 'message');
    if (message.error) return message;
    await q('GymClaim').where({ id: claim.id }).update({ status: 'submitted', reasonCode: null, claimantNote: null, ...(message.value ? { message: message.value } : {}), updatedAt: now() });
    await audit(q, { actorId: actor.sub, action: 'gym_claim_answered', claim, before: { status: claim.status } });
    return undefined;
  });

  async function addEvidence({ id, kind, file, actor }) {
    if (!enabled()) return off();
    if (!EVIDENCE_KINDS.includes(kind)) return fail('invalid_field', 400, { field: 'kind', allowed: EVIDENCE_KINDS });
    if (!file?.buffer) return fail('no_file_provided', 400);
    const open = await db('GymClaim').where({ id: String(id), claimantUserId: actor.sub }).first('id', 'status');
    if (!open) return fail('claim_not_found', 404);
    if (!OPEN_CLAIM.includes(open.status)) return fail('claim_closed', 409, { claimStatus: open.status });
    const count = async q => Number((await q('GymClaimEvidence').where({ claimId: open.id }).count({ n: '*' }))[0].n);
    if (await count(db) >= MAX_EVIDENCE) return fail('too_many_documents', 409, { max: MAX_EVIDENCE });
    const clean = await prepareDocumentFile(file.buffer, { truncated: file.truncated });
    if (clean.error) return fail(clean.error, clean.error === 'file_too_large' ? 413 : 400);
    const fileName = displayFileName(file.filename, clean.ext);
    return onOwn(open.id, actor, async (q, claim) => {
      if (await count(q) >= MAX_EVIDENCE) return fail('too_many_documents', 409, { max: MAX_EVIDENCE });
      const evidenceId = newId('gce');
      await q('GymClaimEvidence').insert({ id: evidenceId, claimId: claim.id, kind, fileName, mimeType: clean.mimeType, sizeBytes: clean.sizeBytes, sha256: clean.sha256, storageProvider: 'database', storageKey: evidenceId, createdAt: now() });
      await q('GymClaimEvidenceFile').insert({ evidenceId, data: clean.buffer });
      await q('GymClaim').where({ id: claim.id }).update({ updatedAt: now() });
      await audit(q, { actorId: actor.sub, action: 'gym_claim_document_added', claim, after: { evidenceId, kind } });
      return undefined;
    });
  }

  // ── The reviewer's side ───────────────────────────────────────────────────
  const staffOnly = actor => (!enabled() ? off() : mayManageListings(actor) ? null : needsScope(DIRECTORY_MANAGE));

  async function queue({ query = {}, actor }) {
    const no = staffOnly(actor);
    if (no) return no;
    const status = query.status ? String(query.status) : 'open';
    if (status !== 'open' && !CLAIM_STATUSES.includes(status)) return fail('invalid_filter', 400, { field: 'status', allowed: ['open', ...CLAIM_STATUSES] });
    const page = Math.max(Number.parseInt(query.page, 10) || 1, 1);
    const picked = () => db('GymClaim as c').modify(b => { if (status === 'open') b.whereIn('c.status', OPEN_CLAIM); else b.where('c.status', status); });
    const [rows, [{ n }], counts] = await Promise.all([
      picked().join('Gym as g', 'g.id', 'c.gymId').leftJoin('User as u', 'u.id', 'c.claimantUserId')
        // Open ones oldest first (the queue); closed ones newest first.
        .orderBy('c.createdAt', status === 'open' ? 'asc' : 'desc').orderBy('c.id').limit(PAGE).offset((page - 1) * PAGE)
        .select('c.id', 'c.status', 'c.role', 'c.reasonCode', 'c.createdAt', 'c.updatedAt', 'c.gymId', 'g.name as gymName', 'g.ownershipStatus', 'u.displayName',
          db.raw('(SELECT count(*)::int FROM "GymClaimEvidence" e WHERE e."claimId" = c.id) AS documents')),
      picked().count({ n: '*' }),
      db('GymClaim').groupBy('status').select('status').count({ n: '*' }),
    ]);
    return {
      claims: rows.map(c => ({
        id: c.id, status: c.status, role: c.role, reasonCode: c.reasonCode ?? null, createdAt: iso(c.createdAt), updatedAt: iso(c.updatedAt), documents: c.documents,
        gym: { id: c.gymId, name: c.gymName }, claimant: c.displayName ?? null, contested: c.ownershipStatus === OWNERSHIP.DISPUTED,
      })),
      total: Number(n), page, limit: PAGE, counts: Object.fromEntries(CLAIM_STATUSES.map(s => [s, Number(counts.find(c => c.status === s)?.n ?? 0)])),
    };
  }

  async function detail(q, id) {
    const c = await q('GymClaim').where({ id: String(id) }).first();
    if (!c) return fail('claim_not_found', 404);
    const [gym, user, papers, others, trail] = await Promise.all([
      withArea(q('Gym as g')).where('g.id', c.gymId).select('g.publicPhone', 'g.publicEmail', 'g.ownershipStatus', 'g.commercialStatus', 'g.listingVisibility').first(),
      c.claimantUserId ? q('User').where({ id: c.claimantUserId }).first('id', 'displayName', 'phone', 'email', 'accountStatus', 'createdAt') : null,
      q('GymClaimEvidence').where({ claimId: c.id }).orderBy('createdAt'),
      q('GymClaim as o').leftJoin('User as u', 'u.id', 'o.claimantUserId').where('o.gymId', c.gymId).whereNot('o.id', c.id).orderBy('o.createdAt', 'desc').limit(20).select('o.id', 'o.status', 'o.role', 'o.createdAt', 'u.displayName'),
      q('AuditLog as a').leftJoin('User as u', 'u.id', 'a.actor').where('a.target', c.id).orderBy('a.at', 'desc').limit(50).select('a.at', 'a.action', 'a.reason', 'u.displayName'),
    ]);
    return {
      claim: {
        id: c.id, status: c.status, role: c.role, contactPhone: c.contactPhone, contactEmail: c.contactEmail, message: c.message, reasonCode: c.reasonCode ?? null, note: c.claimantNote ?? null,
        internalNote: c.internalNote ?? null, checks: c.checks ?? [], createdAt: iso(c.createdAt), updatedAt: iso(c.updatedAt), decidedAt: iso(c.decidedAt),
        gym: { ...placeOf(gym), publicPhone: gym.publicPhone ?? null, publicEmail: gym.publicEmail ?? null, ownershipStatus: gym.ownershipStatus, listingVisibility: gym.listingVisibility },
        claimant: user ? { id: user.id, name: user.displayName ?? null, phone: user.phone ?? null, email: user.email ?? null, accountStatus: user.accountStatus ?? null, since: iso(user.createdAt) } : null,
        evidence: papers.map(e => evidenceView(e, { staff: true })),
        otherClaims: others.map(o => ({ id: o.id, status: o.status, role: o.role, claimant: o.displayName ?? null, createdAt: iso(o.createdAt) })),
        history: trail.map(t => ({ at: iso(t.at), action: t.action, by: t.displayName ?? null, reason: t.reason ?? null })),
        can: { decide: OPEN_CLAIM.includes(c.status) },
      },
    };
  }
  const get = async ({ id, actor }) => staffOnly(actor) ?? detail(db, id);

  async function evidenceFile({ id, evidenceId, actor }) {
    const no = staffOnly(actor);
    if (no) return no;
    const e = await db('GymClaimEvidence as e').join('GymClaim as c', 'c.id', 'e.claimId').where({ 'e.id': String(evidenceId), 'c.id': String(id) }).first('e.*', 'c.gymId');
    if (!e) return fail('document_not_found', 404);
    const kept = await db('GymClaimEvidenceFile').where({ evidenceId: e.id }).first('data');
    if (!kept) return fail('document_not_found', 404);
    await audit(db, { actorId: actor.sub, action: 'gym_claim_document_viewed', claim: { id: String(id), gymId: e.gymId }, after: { evidenceId: e.id } });
    return { file: { buffer: kept.data, mimeType: e.mimeType, fileName: e.fileName } };
  }

  /** Lock an open claim and its gym, run `fn(q, claim, gym)`, and answer with the claim as saved. `fn` may return { after }, run once everything is saved (never named `then`: an async function that returns one waits for it forever). */
  async function onOpen(id, actor, fn) {
    const no = staffOnly(actor);
    if (no) return no;
    const seen = await db('GymClaim').where({ id: String(id) }).first('gymId');
    if (!seen) return fail('claim_not_found', 404);
    let after = null;
    const out = await db.transaction(async (q) => {
      const gym = await q('Gym').where({ id: seen.gymId }).forUpdate().first();
      const claim = await q('GymClaim').where({ id: String(id) }).forUpdate().first();
      if (!claim) return fail('claim_not_found', 404);
      if (!OPEN_CLAIM.includes(claim.status)) return fail('claim_closed', 409, { claimStatus: claim.status });
      const r = await fn(q, claim, gym);
      if (r?.error) return r;
      after = r?.after ?? null;
      return detail(q, claim.id);
    });
    if (out.error) return out;
    await gyms.refreshByIdAsync?.(seen.gymId);
    await after?.();
    return out;
  }

  const reviewEvidence = ({ id, evidenceId, body = {}, actor }) => onOpen(id, actor, async (q, claim) => {
    if (!['accept', 'reject'].includes(body.decision)) return fail('invalid_field', 400, { field: 'decision', allowed: ['accept', 'reject'] });
    const note = readText(body.note, 'note');
    if (note.error) return note;
    if (body.decision === 'reject' && !note.value) return fail('invalid_field', 400, { field: 'note', reason: 'required' });
    const status = body.decision === 'accept' ? 'accepted' : 'rejected';
    const done = await q('GymClaimEvidence').where({ id: String(evidenceId), claimId: claim.id }).update({ status, reviewNote: note.value, reviewedBy: actor.sub, reviewedAt: now() });
    if (!done) return fail('document_not_found', 404);
    await audit(q, { actorId: actor.sub, action: 'gym_claim_document_reviewed', claim, after: { evidenceId: String(evidenceId), status }, reason: note.value });
    return undefined;
  });

  async function approve(q, claim, gym, { checks, internal, actor }) {
    if (!isDirectoryOnly(gym) || gym.mergedIntoGymId || gym.archivedAt) return fail('gym_not_claimable', 409);
    const [{ n }] = await q('GymClaimEvidence').where({ claimId: claim.id, status: 'accepted' }).count({ n: '*' });
    const problem = approvalProblem({ checks, acceptedDocuments: Number(n), listedPhone: gym.publicPhone });
    if (problem) return fail(problem, 409, { allowed: CLAIM_CHECKS });
    // Whoever is already linked to it (an admin may have done it by hand) settles it: never two owners by accident.
    const owner = await q('User').where({ userType: 'gym_operator' }).whereRaw('("gymId" = ? OR ? = ANY(COALESCE("gymIds", ARRAY[]::text[])))', [gym.id, gym.id]).first('id');
    if (owner || gym.ownershipStatus === OWNERSHIP.CLAIMED) return fail('gym_has_owner', 409);
    const user = claim.claimantUserId ? await q('User').where({ id: claim.claimantUserId, userType: 'gym_operator' }).forUpdate().first('id', 'gymId', 'gymIds', 'accountStatus') : null;
    if (!user || ['suspended', 'deleted'].includes(user.accountStatus)) return fail('claimant_not_allowed', 409);
    const at = now();
    await q('GymClaim').where({ id: claim.id }).update({ status: 'approved', checks, reasonCode: null, claimantNote: null, internalNote: internal, decidedBy: actor.sub, decidedAt: at, updatedAt: at });
    // Everyone else who asked for this gym gets an answer too.
    const others = await q('GymClaim').where({ gymId: gym.id }).whereIn('status', OPEN_CLAIM)
      .update({ status: 'rejected', reasonCode: 'another_owner_approved', claimantNote: null, decidedBy: actor.sub, decidedAt: at, updatedAt: at }).returning('*');
    await q('Gym').where({ id: gym.id }).update({ ownershipStatus: OWNERSHIP.CLAIMED });
    const gymIds = [...new Set([...(user.gymIds ?? []), user.gymId, gym.id].filter(Boolean))];
    await q('User').where({ id: user.id }).update({ gymIds, gymId: user.gymId ?? gym.id, onboardingCompleted: true, updatedAt: at });
    await audit(q, { actorId: actor.sub, action: 'gym_claim_approved', claim, before: { status: claim.status }, after: { ownerId: user.id, checks }, reason: internal });
    for (const o of others) await audit(q, { actorId: actor.sub, action: 'gym_claim_rejected', claim: o, after: { reasonCode: o.reasonCode, approvedClaimId: claim.id } });
    return {
      after: async () => {
        try { await afterLink(user.id); } catch (err) { logger.warn?.('[gym-claims] membership sync skipped:', err?.message); }
        await tell({ ...claim, updatedAt: at, claimantNote: null }, gym, 'gym_claim_approved');
        for (const o of others) await tell(o, gym, 'gym_claim_rejected');
      },
    };
  }

  const decide = ({ id, body = {}, actor }) => onOpen(id, actor, async (q, claim, gym) => {
    const internal = readText(body.internalNote, 'internalNote');
    if (internal.error) return internal;
    if (claim.claimantUserId === actor.sub) return fail('own_claim', 403);
    if (body.decision === 'approve') return approve(q, claim, gym, { checks: Array.isArray(body.checks) ? [...new Set(body.checks.map(String))] : [], internal: internal.value, actor });
    if (!['reject', 'request_info'].includes(body.decision)) return fail('invalid_field', 400, { field: 'decision', allowed: ['approve', 'reject', 'request_info'] });
    const reject = body.decision === 'reject';
    const allowed = reject ? REJECT_REASONS.filter(r => r !== 'another_owner_approved') : INFO_REASONS;
    if (!allowed.includes(body.reasonCode)) return fail('invalid_field', 400, { field: 'reasonCode', allowed });
    const note = readText(body.note, 'note');
    if (note.error) return note;
    // The claimant has to know what to send.
    if (!reject && !note.value) return fail('invalid_field', 400, { field: 'note', reason: 'required' });
    const at = now();
    const patch = { status: reject ? 'rejected' : 'info_requested', reasonCode: body.reasonCode, claimantNote: note.value, internalNote: internal.value ?? claim.internalNote, updatedAt: at, ...(reject ? { decidedBy: actor.sub, decidedAt: at } : {}) };
    await q('GymClaim').where({ id: claim.id }).update(patch);
    await audit(q, { actorId: actor.sub, action: reject ? 'gym_claim_rejected' : 'gym_claim_info_requested', claim, before: { status: claim.status }, after: { reasonCode: body.reasonCode }, reason: internal.value });
    return { after: () => tell({ ...claim, ...patch }, gym, reject ? 'gym_claim_rejected' : 'gym_claim_info_requested') };
  });

  return { start, search, mine, submit, withdraw, reply, addEvidence, queue, get, evidenceFile, reviewEvidence, decide };
}
