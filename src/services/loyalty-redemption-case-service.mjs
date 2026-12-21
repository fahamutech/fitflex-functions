// FitFlex Rewards (internal name Loyalty) · M6b — redemption correction requests, member disputes, FitFlex case
// management, decisions and appeals (docs/loyalty-m6b-redemption-cases.md; D-R52..D-R58, F-M6-5, F-M6-6).
//
//   intake     the issuing partner (owner, or staff with loyalty_redeem at that gym) inside the expedited window, the member
//              inside the dispute window (later = escalated straight away), or FitFlex staff. One ACTIVE case per
//              redemption: a second party's submission joins it; the same party cannot file twice (D-R56).
//   decision   one transaction: lock + re-check case, redemption, reward and the decider's CURRENT permissions and links;
//              write the decision, the compensating correction, the restore (same reward row = same inventory slot, the
//              old credential stays consumed, ≥ 7 days validity), audit and prepared notices — or nothing (D-R53).
//   appeal     one per rejected case within the appeal window, by a party who submitted on it; an independent reviewer
//              decides; FitFlex can open an exceptional one (D-R55).
//   SLA        due times only; a missed target escalates or flags, never decides (D-R57).
// Nothing here creates a payment, refund, payout adjustment, gym access or check-in, and nothing assumes a FitFlex
// financial liability. Members never see partner evidence or internal notes, and partners never see the member's.
import * as K from '../shared/loyalty-case-rules.mjs';
import { STAFF_SCOPE_REDEEM, memberDisplayName } from '../shared/loyalty-rules.mjs';
import { newLoyaltyId as newId } from './loyalty-items.mjs';
import { eatDayBounds } from '../shared/loyalty-rules.mjs';

const eatDayStart = at => { const d = new Date(+new Date(at) + 3 * 3_600_000).toISOString().slice(0, 10); return eatDayBounds(d).start; };

const SYSTEM = { id: 'system:loyalty-cases', role: 'system' };
const plain = r => (r ? { ...r } : r);
const iso = v => (v == null ? null : new Date(v).toISOString());
const fail = (error, status, extra = {}) => ({ error, status, ...extra });
const isUnique = (err, name) => err?.code === '23505' && (!name || String(err?.constraint ?? err?.message ?? '').includes(name));
const snap = r => (typeof r === 'string' ? JSON.parse(r) : (r ?? {}));
const KIND_OF = { partner: 'correction_request', member: 'dispute', fitflex: 'fitflex_report' };
const CORRECTION_KIND = { partner: 'partner_request', member: 'member_dispute', fitflex: 'admin' };

export function createLoyaltyRedemptionCaseService({ db, flags, redemption, now = () => new Date(), env = process.env, log = console, hooks = {} }) {
  const settings = () => K.caseSettings(env);
  const on = () => Boolean(flags().corrections);

  async function event(q, { at, c, to, from = null, actor = SYSTEM, reason = null, data = {} }) {
    await q('LoyaltyEvent').insert({ id: newId('lev'), entityType: 'case', entityId: c.id, gymId: c.gymId, campaignId: c.campaignId, fromState: from, toState: to,
      actorId: actor.id, actorRole: actor.role ?? 'system', reason, data: JSON.stringify(data), at, requestId: actor.requestId ?? null });
  }
  /** M9 delivers these; nothing is sent in M6b and rewards never use SMS (F-M6-4). */
  async function notice(q, { at, c, kind, to, data = {} }) {
    await event(q, { at, c, to: c.status, from: c.status, reason: 'notification_prepared', data: { notification: { kind, audience: to, caseId: c.id, reference: c.reference, ...data }, delivered: false } });
  }
  /** D-R61: tell each party that filed (never FitFlex itself) that their case is with a senior reviewer. */
  async function escalationNotices(q, c, at) {
    const parties = await q('LoyaltyRedemptionCaseSubmission').where({ caseId: c.id }).whereNot({ source: 'fitflex' }).distinct('source').pluck('source');
    for (const p of parties) await notice(q, { at, c, kind: 'case_escalated', to: p });
  }
  async function audit(q, { at, actor, action, target, before = null, after = null, reason = null }) {
    await q('AuditLog').insert({ id: newId('aud'), at, actor: actor.id, action, target, before: before == null ? null : JSON.stringify(before), after: after == null ? null : JSON.stringify(after), reason });
  }
  async function act(q, { at, c, action, actor, from = null, to = null, outcome = null, reason = null, data = {}, key = null }) {
    await q('LoyaltyRedemptionCaseAction').insert({ id: newId('lka'), caseId: c.id, action, actorId: actor.id, actorRole: actor.role, fromStatus: from, toStatus: to,
      outcome, reason, data: JSON.stringify(data), idempotencyKey: key, at });
  }
  /** Every case change moves the version by one (the database insists); `expect` = the version the caller saw. */
  async function bump(q, c, patch, at) {
    const n = await q('LoyaltyRedemptionCase').where({ id: c.id, version: c.version }).update({ ...patch, version: c.version + 1, updatedAt: at });
    if (!n) throw Object.assign(new Error('case changed'), { conflict: true });
    return { ...c, ...patch, version: c.version + 1, updatedAt: at };
  }

  /** The gym's owner, or staff with loyalty_redeem at that gym, re-read now (a removed permission counts at once). */
  async function operator(q, actorId, gymId) {
    const u = plain(await q('User').where({ id: actorId }).first('id', 'userType', 'accountStatus', 'aclPermissions', 'gymId', 'gymIds'));
    if (!u || u.accountStatus !== 'active') return null;
    const gyms = Array.isArray(u.gymIds) && u.gymIds.length ? u.gymIds : (u.gymId ? [u.gymId] : []);
    if (!gyms.includes(gymId)) return null;
    if (u.userType === 'gym_operator') return { id: u.id, role: 'owner' };
    if (u.userType === 'gym_staff' && Array.isArray(u.aclPermissions) && u.aclPermissions.includes(STAFF_SCOPE_REDEEM)) return { id: u.id, role: 'staff' };
    return null;
  }

  // ── Intake ──────────────────────────────────────────────────────────────────
  /** Same idempotency key again: the same answer; another person's key: a conflict. */
  async function replaySubmission(key, actorId, view) {
    const prior = plain(await db('LoyaltyRedemptionCaseSubmission').where({ idempotencyKey: key }).first());
    if (!prior) return null;
    if (prior.submittedBy !== actorId) return fail('idempotency_conflict', 409);
    const c = plain(await db('LoyaltyRedemptionCase').where({ id: prior.caseId }).first());
    return { case: await view(db, c), idempotent: true };
  }

  /**
   * Open a case for the redemption or join the active one (D-R56). Locks the redemption row, so a member and a partner
   * submitting at the same moment end up on the same case. → { case, linked } | failure
   */
  async function openOrLink(trx, { d, source, actor, v, at, late = false, withinWindow = true, exceptional = false }) {
    const locked = plain(await trx('LoyaltyRedemption').where({ id: d.id }).forUpdate().first());
    if (locked.status === 'corrected') return fail('already_corrected', 409);
    const active = plain(await trx('LoyaltyRedemptionCase').where({ redemptionId: d.id }).whereNot({ status: 'resolved' }).forUpdate().first());
    const kind = KIND_OF[source];
    const submission = (caseId) => ({ id: newId('lks'), caseId, source, kind, submittedBy: actor.id, submittedRole: actor.role, reason: v.reason, explanation: v.explanation,
      evidenceRefs: JSON.stringify(v.evidenceRefs), withinWindow, idempotencyKey: v.idempotencyKey, at });
    if (active) {
      if (await trx('LoyaltyRedemptionCaseSubmission').where({ caseId: active.id, source, kind }).first('id')) return fail('duplicate_submission', 409, { caseId: active.id });
      await trx('LoyaltyRedemptionCaseSubmission').insert(submission(active.id));
      const c = await bump(trx, active, late && active.status !== 'escalated' ? { late: true } : {}, at);
      await act(trx, { at, c, action: 'submission_linked', actor, data: { source, kind, reason: v.reason, late } });
      await event(trx, { at, c, to: c.status, from: c.status, actor, reason: 'submission linked', data: { source } });
      return { case: c, linked: true };
    }
    // Decided before: the same party uses the appeal, not a new request (D-R55: no uncontrolled resubmission).
    const decided = await trx('LoyaltyRedemptionCase as c').join('LoyaltyRedemptionCaseSubmission as s', 's.caseId', 'c.id')
      .where({ 'c.redemptionId': d.id, 'c.status': 'resolved', 's.source': source }).whereIn('s.kind', [kind, 'appeal']).first('c.id');
    if (decided && source !== 'fitflex') return fail('already_decided', 409, { caseId: decided.id });
    const s = settings();
    const due = K.dueTimes(at, s);
    const row = { id: newId('lrk'), redemptionId: d.id, rewardId: d.rewardId, reference: d.reference, gymId: d.gymId, campaignId: d.campaignId, userId: d.userId,
      kind: 'standard', origin: source, status: late ? 'escalated' : 'open', late, exceptional, openedAt: at, ...due,
      escalatedAt: late ? at : null, escalationLevel: late ? 1 : 0, version: 1, createdAt: at, updatedAt: at };
    await trx('LoyaltyRedemptionCase').insert(row);
    await trx('LoyaltyRedemptionCaseSubmission').insert(submission(row.id));
    await act(trx, { at, c: row, action: 'opened', actor, to: 'open', data: { source, kind, reason: v.reason, late, exceptional, withinWindow } });
    if (late) await act(trx, { at, c: row, action: 'escalated', actor: SYSTEM, from: 'open', to: 'escalated', reason: 'submitted outside the standard window (D-R52)' });
    await event(trx, { at, c: row, to: row.status, actor, reason: 'case opened', data: { source, late } });
    await notice(trx, { at, c: row, kind: 'case_received', to: source === 'fitflex' ? 'fitflex' : source });
    return { case: row, linked: false };
  }

  async function intake({ actor, key, view, run }) {
    if (!on()) return fail('feature_disabled', 404);
    const again = await replaySubmission(key, actor.id, view);
    if (again) return again;
    try {
      const out = await db.transaction(run);
      if (out.error) return out;
      return { case: await view(db, out.case), ...(out.linked ? { linked: true } : {}) };
    } catch (err) {
      if (isUnique(err, 'idempotencykey')) { const r = await replaySubmission(key, actor.id, view); if (r) return r; }
      if (isUnique(err, 'loyaltycase_one_active_uq') || isUnique(err, 'loyaltysubmission_one_per_party_uq')) return fail('duplicate_submission', 409);
      if (err?.conflict) return fail('version_conflict', 409);
      throw err;
    }
  }

  /** M6B.1: the issuing gym asks FitFlex to correct a redemption, inside the expedited window (F-M6-5). Never reverses it. */
  async function partnerRequest({ actor, gymId, reference, body = {} }) {
    const who = await operator(db, actor.id, gymId);
    if (!who) return fail('not_allowed', 403);
    const v = K.readSubmission(body, { reasons: K.PARTNER_REASONS });
    if (!v.ok) return fail('validation_failed', 422, { fields: v.fields });
    const d = plain(await db('LoyaltyRedemption').where({ reference: String(reference || '').toUpperCase(), gymId }).first());
    if (!d) return fail('redemption_not_found', 404);
    const at = now();
    if (!K.partnerWithin(d, at)) return fail('correction_window_closed', 409, { windowEndedAt: iso(d.correctionWindowEndsAt) });
    const actorX = { ...who, requestId: actor.requestId ?? null };
    return intake({ actor: actorX, key: v.value.idempotencyKey, view: (q, c) => partnerView(q, c, gymId),
      run: trx => openOrLink(trx, { d, source: 'partner', actor: actorX, v: v.value, at, withinWindow: true }) });
  }

  /** M6B.2: the member reports a problem with their own redemption (D-R52). Late = escalated, never refused. */
  async function memberDispute({ actor, reference, body = {} }) {
    const v = K.readSubmission(body, { reasons: K.MEMBER_REASONS });
    if (!v.ok) return fail('validation_failed', 422, { fields: v.fields });
    const d = plain(await db('LoyaltyRedemption').where({ reference: String(reference || '').toUpperCase(), userId: actor.id }).first());
    if (!d) return fail('redemption_not_found', 404);
    const at = now();
    const w = K.memberWindow(d.confirmedAt, at, settings());
    const actorX = { id: actor.id, role: 'member', requestId: actor.requestId ?? null };
    return intake({ actor: actorX, key: v.value.idempotencyKey, view: (q, c) => memberView(q, c, actor.id),
      run: trx => openOrLink(trx, { d, source: 'member', actor: actorX, v: v.value, at, late: !w.within, withinWindow: w.within }) });
  }

  /** FitFlex staff log a case: for a member or partner who contacted support, or on their own finding (no window). */
  async function adminOpen({ actor, body = {} }) {
    const source = ['member', 'partner', 'fitflex'].includes(body.source) ? body.source : null;
    if (!source) return fail('validation_failed', 422, { fields: [{ path: 'source', code: 'invalid' }] });
    const v = K.readSubmission(body, { reasons: K.FITFLEX_REASONS });
    if (!v.ok) return fail('validation_failed', 422, { fields: v.fields });
    const d = plain(await db('LoyaltyRedemption').where({ reference: String(body.reference || '').toUpperCase() }).first());
    if (!d) return fail('redemption_not_found', 404);
    const at = now();
    const within = source === 'partner' ? K.partnerWithin(d, at) : source === 'member' ? K.memberWindow(d.confirmedAt, at, settings()).within : true;
    const actorX = { id: actor.id, role: 'admin', requestId: actor.requestId ?? null };
    return intake({ actor: actorX, key: v.value.idempotencyKey, view: (q, c) => adminView(q, c, actor),
      run: trx => openOrLink(trx, { d, source, actor: actorX, v: v.value, at, late: !within, withinWindow: within, exceptional: !within }) });
  }

  // ── More information and appeals (members and partners) ─────────────────────
  async function giveInformation({ party, actor, c, body }) {
    const v = K.readSubmission(body, { reasons: null });
    if (!v.ok) return fail('validation_failed', 422, { fields: v.fields });
    if (!(c.status !== 'resolved' && c.infoRequestedFrom === party)) return fail('information_not_requested', 409);
    const again = await replaySubmission(v.value.idempotencyKey, actor.id, party === 'member' ? (q, x) => memberView(q, x, actor.id) : (q, x) => partnerView(q, x, c.gymId));
    if (again) return again;
    return db.transaction(async (trx) => {
      const at = now();
      const cur = plain(await trx('LoyaltyRedemptionCase').where({ id: c.id }).forUpdate().first());
      if (!(cur.status !== 'resolved' && cur.infoRequestedFrom === party)) return fail('information_not_requested', 409);
      await trx('LoyaltyRedemptionCaseSubmission').insert({ id: newId('lks'), caseId: cur.id, source: party, kind: 'information', submittedBy: actor.id, submittedRole: actor.role,
        reason: null, explanation: v.value.explanation, evidenceRefs: JSON.stringify(v.value.evidenceRefs), withinWindow: true, idempotencyKey: v.value.idempotencyKey, at });
      // A4: an escalated case stays escalated; only "waiting for information" moves back to review.
      const to = cur.status === 'awaiting_information' ? 'in_review' : cur.status;
      const next = await bump(trx, cur, { status: to, infoRequestedFrom: null, infoRequestedAt: null, infoRequestedBy: null }, at);
      await act(trx, { at, c: next, action: 'information_received', actor, from: cur.status, to, data: { source: party, requestedAt: iso(cur.infoRequestedAt), requestedBy: cur.infoRequestedBy ?? null } });
      await event(trx, { at, c: next, from: cur.status, to, actor, reason: 'information received' });
      return { case: party === 'member' ? await memberView(trx, next, actor.id) : await partnerView(trx, next, cur.gymId) };
    });
  }

  /**
   * Is an appeal of `c` open to `party` at `at`? → { allowed, deadline, reason, joinCaseId?, appealCaseIds }
   * A5 (founder, 2026-12-21), the simplest extension of D-R55 when both a member and a partner filed:
   *  - each party that filed on the original case may appeal ONCE, within 7 days of the original decision;
   *  - while an appeal of the decision is being reviewed, another party's appeal JOINS it (one investigation,
   *    each party's evidence kept separately and never shown to the other);
   *  - after an appeal is decided: if it restored the reward, nothing is left to appeal (no second restore);
   *    if it was rejected, a party that has not yet appealed may still do so in its own window, and that opens a
   *    new appeal case reviewed by someone who decided neither the original nor any earlier appeal.
   */
  async function appealState(q, c, party, at) {
    if (c.kind !== 'standard' || c.status !== 'resolved') return { allowed: false, deadline: null, reason: 'not_decided', appealCaseIds: [] };
    const deadline = K.appealWindow(c.decidedAt, settings());
    const appeals = (await q('LoyaltyRedemptionCase').where({ appealOfCaseId: c.id }).orderBy('openedAt').select('id', 'status', 'outcome')).map(plain);
    const ids = appeals.map(a => a.id);
    const base = { deadline: iso(deadline), appealCaseIds: ids };
    if (K.RESTORING_OUTCOMES.includes(c.outcome) || appeals.some(a => K.RESTORING_OUTCOMES.includes(a.outcome))) return { allowed: false, ...base, reason: 'already_restored' };
    const filed = await q('LoyaltyRedemptionCaseSubmission').where({ caseId: c.id, source: party }).whereIn('kind', ['correction_request', 'dispute']).first('id');
    if (!filed) return { allowed: false, ...base, reason: 'not_a_party' };
    if (ids.length && await q('LoyaltyRedemptionCaseSubmission').whereIn('caseId', ids).where({ source: party, kind: 'appeal' }).first('id')) {
      return { allowed: false, ...base, reason: 'already_appealed' };
    }
    if (+new Date(at) > +deadline) return { allowed: false, ...base, reason: 'appeal_window_closed' };
    const active = appeals.find(a => a.status !== 'resolved');
    return { allowed: true, ...base, reason: null, joinCaseId: active?.id ?? null };
  }

  async function openAppeal({ party, actor, c, body, exceptional = false }) {
    const v = K.readSubmission(body, { reasons: null, minExplanation: 10 });
    if (!v.ok) return fail('validation_failed', 422, { fields: v.fields });
    const view = party === 'member' ? (q, x) => memberView(q, x, actor.id) : party === 'partner' ? (q, x) => partnerView(q, x, c.gymId) : (q, x) => adminView(q, x, actor);
    const again = await replaySubmission(v.value.idempotencyKey, actor.id, view);
    if (again) return again;
    try {
      return await db.transaction(async (trx) => {
        const at = now();
        const orig = plain(await trx('LoyaltyRedemptionCase').where({ id: c.id }).forUpdate().first());
        let joinCaseId = null;
        if (!exceptional) {
          const st = await appealState(trx, orig, party, at);
          if (!st.allowed) return fail(st.reason === 'already_appealed' ? 'appeal_exists' : st.reason === 'appeal_window_closed' ? 'appeal_window_closed' : 'appeal_not_allowed', 409, { reason: st.reason, deadline: st.deadline });
          joinCaseId = st.joinCaseId;
        } else {
          if (orig.status !== 'resolved' || K.RESTORING_OUTCOMES.includes(orig.outcome) || orig.kind !== 'standard') return fail('appeal_not_allowed', 409);
          const appeals = (await trx('LoyaltyRedemptionCase').where({ appealOfCaseId: orig.id }).select('status', 'outcome')).map(plain);
          if (appeals.some(a => a.status !== 'resolved')) return fail('appeal_exists', 409);
          if (appeals.some(a => K.RESTORING_OUTCOMES.includes(a.outcome))) return fail('appeal_not_allowed', 409, { reason: 'already_restored' });
        }
        const source = party === 'admin' ? 'fitflex' : party;
        if (joinCaseId) {
          // A5: a second party's appeal joins the investigation already under way (its evidence stays its own).
          const open = plain(await trx('LoyaltyRedemptionCase').where({ id: joinCaseId }).forUpdate().first());
          await trx('LoyaltyRedemptionCaseSubmission').insert({ id: newId('lks'), caseId: open.id, source, kind: 'appeal', submittedBy: actor.id, submittedRole: actor.role,
            reason: v.value.reason, explanation: v.value.explanation, evidenceRefs: JSON.stringify(v.value.evidenceRefs), withinWindow: true, idempotencyKey: v.value.idempotencyKey, at });
          const next = await bump(trx, open, {}, at);
          await act(trx, { at, c: next, action: 'submission_linked', actor, data: { source, kind: 'appeal' } });
          await notice(trx, { at, c: next, kind: 'appeal_received', to: source });
          return { case: await view(trx, next) };
        }
        const d = plain(await trx('LoyaltyRedemption').where({ id: orig.redemptionId }).forUpdate().first());
        if (d.status !== 'effective') return fail('already_corrected', 409);
        if (await trx('LoyaltyRedemptionCase').where({ redemptionId: d.id }).whereNot({ status: 'resolved' }).first('id')) return fail('case_open', 409);
        const due = K.dueTimes(at, settings());
        const row = { id: newId('lrk'), redemptionId: d.id, rewardId: d.rewardId, reference: d.reference, gymId: d.gymId, campaignId: d.campaignId, userId: d.userId,
          kind: 'appeal', appealOfCaseId: orig.id, origin: source, status: 'open', late: false, exceptional, openedAt: at, ...due, version: 1, createdAt: at, updatedAt: at };
        await trx('LoyaltyRedemptionCase').insert(row);
        await trx('LoyaltyRedemptionCaseSubmission').insert({ id: newId('lks'), caseId: row.id, source, kind: 'appeal', submittedBy: actor.id, submittedRole: actor.role,
          reason: v.value.reason, explanation: v.value.explanation, evidenceRefs: JSON.stringify(v.value.evidenceRefs), withinWindow: !exceptional, idempotencyKey: v.value.idempotencyKey, at });
        await act(trx, { at, c: row, action: 'opened', actor, to: 'open', data: { kind: 'appeal', appealOf: orig.id, exceptional } });
        await act(trx, { at, c: orig, action: 'appeal_opened', actor, data: { appealCaseId: row.id, exceptional } });
        await event(trx, { at, c: row, to: 'open', actor, reason: 'appeal opened', data: { appealOf: orig.id, exceptional } });
        await notice(trx, { at, c: row, kind: 'appeal_received', to: source });
        return { case: await view(trx, row) };
      });
    } catch (err) {
      if (isUnique(err, 'loyaltycase_one_active_uq')) return fail('case_open', 409);
      if (isUnique(err, 'idempotencykey')) { const r = await replaySubmission(v.value.idempotencyKey, actor.id, view); if (r) return r; }
      throw err;
    }
  }

  /** A4: the outstanding request to `party` (the latest one asked of that party). */
  const openRequest = async (q, c, party) => plain(await q('LoyaltyRedemptionCaseAction').where({ caseId: c.id, action: 'information_requested' })
    .whereRaw(`data->>'from' = ?`, [party]).orderBy('at', 'desc').first('data', 'at'));

  // ── Member views (own records only; no partner evidence, no internal notes) ─
  async function memberCaseRow(q, actorId, caseId) {
    const c = plain(await q('LoyaltyRedemptionCase').where({ id: caseId, userId: actorId }).first());
    if (!c) return null;
    const mine = await q('LoyaltyRedemptionCaseSubmission').where({ caseId: c.id, source: 'member' }).first('id');
    const asked = await q('LoyaltyRedemptionCaseAction').where({ caseId: c.id, action: 'information_requested' }).whereRaw(`data->>'from' = 'member'`).first('id');
    return mine || asked ? c : null;
  }
  async function memberView(q, c, actorId) {
    const at = now();
    const subs = (await q('LoyaltyRedemptionCaseSubmission').where({ caseId: c.id, source: 'member' }).orderBy('at'))
      .map(s => ({ kind: s.kind, reason: s.reason, explanation: s.explanation, evidenceRefs: snap(s.evidenceRefs), at: iso(s.at), loggedBySupport: s.submittedRole === 'admin' }));
    const d = plain(await q('LoyaltyRedemption').where({ id: c.redemptionId }).first('rewardSnapshot', 'confirmedAt'));
    const gym = await q('Gym').where({ id: c.gymId }).first('name');
    const ask = c.status !== 'resolved' && c.infoRequestedFrom === 'member' ? await openRequest(q, c, 'member') : null;
    const decided = c.status === 'resolved' ? plain(await q('LoyaltyRedemptionCaseAction').where({ caseId: c.id, action: 'decided' }).first('data')) : null;
    return {
      id: c.id, reference: c.reference, kind: c.kind, appealOf: c.appealOfCaseId ?? null, status: K.partyStatus(c, 'member'), outcome: K.partyOutcome(c.outcome),
      openedAt: iso(c.openedAt), decidedAt: iso(c.decidedAt), late: c.late,
      reward: { name: snap(d?.rewardSnapshot).rewardName ?? null, redeemedAt: iso(d?.confirmedAt) }, gym: { name: gym?.name ?? null },
      submissions: subs,
      informationRequest: ask ? { at: iso(ask.at), message: snap(ask.data).message ?? null } : null,
      message: decided ? (snap(decided.data).partyMessages?.member ?? null) : null,
      appeal: await appealState(q, c, 'member', at),
    };
  }
  async function myCases({ actor }) {
    if (!on()) return fail('feature_disabled', 404);
    const ids = await db('LoyaltyRedemptionCase as c').where('c.userId', actor.id)
      .where(b => b.whereExists(db('LoyaltyRedemptionCaseSubmission as s').whereRaw('s."caseId" = c.id').where('s.source', 'member'))
        .orWhereExists(db('LoyaltyRedemptionCaseAction as a').whereRaw('a."caseId" = c.id').where('a.action', 'information_requested').whereRaw(`a.data->>'from' = 'member'`)))
      .orderBy('c.openedAt', 'desc').limit(100).pluck('c.id');
    const cases = [];
    for (const id of ids) cases.push(await memberView(db, plain(await db('LoyaltyRedemptionCase').where({ id }).first()), actor.id));
    return { cases };
  }
  async function myCase({ actor, caseId }) {
    if (!on()) return fail('feature_disabled', 404);
    const c = await memberCaseRow(db, actor.id, caseId);
    return c ? { case: await memberView(db, c, actor.id) } : fail('case_not_found', 404);
  }
  async function memberInformation({ actor, caseId, body }) {
    if (!on()) return fail('feature_disabled', 404);
    const c = await memberCaseRow(db, actor.id, caseId);
    return c ? giveInformation({ party: 'member', actor: { id: actor.id, role: 'member' }, c, body }) : fail('case_not_found', 404);
  }
  async function memberAppeal({ actor, caseId, body }) {
    if (!on()) return fail('feature_disabled', 404);
    const c = await memberCaseRow(db, actor.id, caseId);
    return c ? openAppeal({ party: 'member', actor: { id: actor.id, role: 'member' }, c, body }) : fail('case_not_found', 404);
  }

  // ── Partner views (own gym; member shown as first name + initial; no member evidence) ─
  async function partnerCaseRow(q, gymId, caseId) {
    const c = plain(await q('LoyaltyRedemptionCase').where({ id: caseId, gymId }).first());
    if (!c) return null;
    const mine = await q('LoyaltyRedemptionCaseSubmission').where({ caseId: c.id, source: 'partner' }).first('id');
    const asked = await q('LoyaltyRedemptionCaseAction').where({ caseId: c.id, action: 'information_requested' }).whereRaw(`data->>'from' = 'partner'`).first('id');
    return mine || asked ? c : null;
  }
  async function partnerView(q, c, gymId) {
    const at = now();
    const subs = (await q('LoyaltyRedemptionCaseSubmission').where({ caseId: c.id, source: 'partner' }).orderBy('at'))
      .map(s => ({ kind: s.kind, reason: s.reason, explanation: s.explanation, evidenceRefs: snap(s.evidenceRefs), at: iso(s.at), submittedRole: s.submittedRole }));
    const d = plain(await q('LoyaltyRedemption').where({ id: c.redemptionId }).first('rewardSnapshot', 'confirmedAt', 'confirmedRole'));
    const member = await q('User').where({ id: c.userId }).first('displayName');
    const ask = c.status !== 'resolved' && c.infoRequestedFrom === 'partner' ? await openRequest(q, c, 'partner') : null;
    const decided = c.status === 'resolved' ? plain(await q('LoyaltyRedemptionCaseAction').where({ caseId: c.id, action: 'decided' }).first('data')) : null;
    return {
      id: c.id, gymId, reference: c.reference, kind: c.kind, appealOf: c.appealOfCaseId ?? null, status: K.partyStatus(c, 'partner'), outcome: K.partyOutcome(c.outcome),
      openedAt: iso(c.openedAt), decidedAt: iso(c.decidedAt),
      reward: { name: snap(d?.rewardSnapshot).rewardName ?? null, redeemedAt: iso(d?.confirmedAt) }, member: { displayName: memberDisplayName(member?.displayName) },
      submissions: subs,
      informationRequest: ask ? { at: iso(ask.at), message: snap(ask.data).message ?? null } : null,
      message: decided ? (snap(decided.data).partyMessages?.partner ?? null) : null,
      appeal: await appealState(q, c, 'partner', at),
    };
  }
  async function partnerCases({ actor, gymId, query = {} }) {
    if (!on()) return fail('feature_disabled', 404);
    if (!(await operator(db, actor.id, gymId))) return fail('not_allowed', 403);
    const limit = Math.min(Math.max(Number.parseInt(query.limit, 10) || 50, 1), 100);
    const ids = await db('LoyaltyRedemptionCase as c').where('c.gymId', gymId)
      .where(b => b.whereExists(db('LoyaltyRedemptionCaseSubmission as s').whereRaw('s."caseId" = c.id').where('s.source', 'partner'))
        .orWhereExists(db('LoyaltyRedemptionCaseAction as a').whereRaw('a."caseId" = c.id').where('a.action', 'information_requested').whereRaw(`a.data->>'from' = 'partner'`)))
      .orderBy('c.openedAt', 'desc').limit(limit).pluck('c.id');
    const cases = [];
    for (const id of ids) cases.push(await partnerView(db, plain(await db('LoyaltyRedemptionCase').where({ id }).first()), gymId));
    return { cases };
  }
  async function partnerCase({ actor, gymId, caseId }) {
    if (!on()) return fail('feature_disabled', 404);
    if (!(await operator(db, actor.id, gymId))) return fail('not_allowed', 403);
    const c = await partnerCaseRow(db, gymId, caseId);
    return c ? { case: await partnerView(db, c, gymId) } : fail('case_not_found', 404);
  }
  async function partnerInformation({ actor, gymId, caseId, body }) {
    if (!on()) return fail('feature_disabled', 404);
    const who = await operator(db, actor.id, gymId);
    if (!who) return fail('not_allowed', 403);
    const c = await partnerCaseRow(db, gymId, caseId);
    return c ? giveInformation({ party: 'partner', actor: who, c, body }) : fail('case_not_found', 404);
  }
  async function partnerAppeal({ actor, gymId, caseId, body }) {
    if (!on()) return fail('feature_disabled', 404);
    const who = await operator(db, actor.id, gymId);
    if (!who) return fail('not_allowed', 403);
    const c = await partnerCaseRow(db, gymId, caseId);
    return c ? openAppeal({ party: 'partner', actor: who, c, body }) : fail('case_not_found', 404);
  }

  // ── Separation of duties (D-R54), checked from the database at decision time ─
  async function decider(q, actorId, c, d) {
    const u = plain(await q('User').where({ id: actorId }).forShare().first('id', 'userType', 'accountStatus', 'aclPermissions', 'gymId', 'gymIds', 'vendorId'));
    if (!u || u.userType !== 'admin' || (u.accountStatus && u.accountStatus !== 'active')) return { ok: false, error: 'acl_forbidden', rule: 'not_an_active_admin' };
    if (!(Array.isArray(u.aclPermissions) && u.aclPermissions.includes(K.DECIDE_SCOPE))) return { ok: false, error: 'acl_forbidden', rule: 'missing_scope' };
    // The original case and every appeal of it (A5): whoever submitted on any of them is a requester.
    const family = c.appealOfCaseId ? [c.appealOfCaseId, ...(await q('LoyaltyRedemptionCase').where({ appealOfCaseId: c.appealOfCaseId }).pluck('id'))] : [c.id];
    const caseIds = [...new Set([c.id, ...family])];
    if (await q('LoyaltyRedemptionCaseSubmission').whereIn('caseId', caseIds).where({ submittedBy: u.id }).whereNot({ kind: 'information' }).first('id')) {
      return { ok: false, error: 'separation_of_duties', rule: 'requester' };
    }
    const gyms = Array.isArray(u.gymIds) && u.gymIds.length ? u.gymIds : (u.gymId ? [u.gymId] : []);
    const owner = await q('Gym').where({ id: c.gymId }).first('payoutOwnerId');
    if (gyms.includes(c.gymId) || owner?.payoutOwnerId === u.id) return { ok: false, error: 'separation_of_duties', rule: 'gym_linked' };
    if (gyms.length || u.vendorId) return { ok: false, error: 'separation_of_duties', rule: 'partner_role' };
    const val = await q('LoyaltyRedemptionValidation').where({ id: d.validationId }).first('staffId');
    if (d.confirmedBy === u.id || val?.staffId === u.id) return { ok: false, error: 'separation_of_duties', rule: 'fulfilment' };
    if (c.kind === 'appeal') {
      // Independent of the original decision AND of any earlier appeal decision (A5).
      const earlier = await q('LoyaltyRedemptionCase').whereIn('id', caseIds.filter(id => id !== c.id)).whereNotNull('decidedBy').pluck('decidedBy');
      if (earlier.includes(u.id)) return { ok: false, error: 'separation_of_duties', rule: 'independent_reviewer' };
    }
    return { ok: true };
  }

  // ── Admin case work (ACL loyalty) ─────────────────────────────────────────────
  async function caseFor(q, caseId, lock = false) {
    let x = q('LoyaltyRedemptionCase').where({ id: caseId });
    if (lock) x = x.forUpdate();
    return plain(await x.first());
  }
  const names = async (q, ids) => {
    const list = [...new Set(ids.filter(Boolean))];
    const rows = list.length ? await q('User').whereIn('id', list).select('id', 'displayName', 'userType') : [];
    return new Map(rows.map(r => [r.id, { id: r.id, displayName: r.displayName ?? null, userType: r.userType }]));
  };

  /** Everything FitFlex needs to decide, without credentials, hashes, secrets, phone numbers or e-mail addresses. */
  async function adminView(q, c, actor) {
    const at = now();
    const [d, reward, subs, notes, actions, corrections, adjustments, appeal, gym] = await Promise.all([
      q('LoyaltyRedemption').where({ id: c.redemptionId }).first(),
      q('LoyaltyReward').where({ id: c.rewardId }).first('id', 'status', 'issuedAt', 'expiresAt', 'originalExpiresAt', 'redeemedAt', 'campaignId'),
      q('LoyaltyRedemptionCaseSubmission').whereIn('caseId', [c.id, ...(c.appealOfCaseId ? [c.appealOfCaseId] : [])]).orderBy('at'),
      q('LoyaltyRedemptionCaseNote').where({ caseId: c.id }).orderBy('at'),
      q('LoyaltyRedemptionCaseAction').where({ caseId: c.id }).orderBy('at'),
      q('LoyaltyRedemptionCorrection').where({ rewardId: c.rewardId }).orderBy('requestedAt'),
      q('LoyaltyRewardExpiryAdjustment').where({ rewardId: c.rewardId }).orderBy('at'),
      q('LoyaltyRedemptionCase').where({ appealOfCaseId: c.id }).orderBy('openedAt').select('id', 'status', 'outcome', 'openedAt'),
      q('Gym').where({ id: c.gymId }).first('id', 'name'),
    ]);
    const [val, cred, campaign, original, earlier] = await Promise.all([
      q('LoyaltyRedemptionValidation').where({ id: d.validationId }).first('validatedAt', 'staffId', 'staffRole'),
      q('LoyaltyRedemptionCredential').where({ id: d.credentialId }).first('id', 'status', 'issuedAt', 'expiresAt', 'endedAt'),
      q('LoyaltyCampaign').where({ id: c.campaignId }).first('committedCount', 'inventoryTotal'),
      c.appealOfCaseId ? q('LoyaltyRedemptionCase').where({ id: c.appealOfCaseId }).first('id', 'outcome', 'decidedAt', 'decidedBy') : null,
      q('LoyaltyRedemptionCase').where({ redemptionId: c.redemptionId }).whereNot({ id: c.id }).orderBy('openedAt').select('id', 'kind', 'status', 'outcome', 'openedAt', 'decidedAt'),
    ]);
    const who = await names(q, [c.userId, d.confirmedBy, val?.staffId, c.assignedTo, c.decidedBy, original?.decidedBy, ...subs.map(s => s.submittedBy), ...notes.map(n => n.authorId),
      ...actions.map(a => a.actorId)]);
    const person = id => (id ? who.get(id) ?? { id, displayName: null } : null);
    const s = snap(d.rewardSnapshot);
    const can = actor?.id ? await decider(q, actor.id, c, d) : { ok: false };
    return {
      id: c.id, reference: c.reference, kind: c.kind, origin: c.origin, status: c.status, outcome: c.outcome, fault: c.fault, late: c.late, exceptional: c.exceptional,
      version: c.version, openedAt: iso(c.openedAt), decidedAt: iso(c.decidedAt), decidedBy: person(c.decidedBy), correctionId: c.correctionId ?? null,
      assignedTo: person(c.assignedTo), assignedAt: iso(c.assignedAt), infoRequestedFrom: c.infoRequestedFrom ?? null, infoRequestedAt: iso(c.infoRequestedAt),
      infoRequestedBy: person(c.infoRequestedBy), escalationLevel: c.escalationLevel,
      sla: { acknowledgedAt: iso(c.acknowledgedAt), firstReviewedAt: iso(c.firstReviewedAt), firstReviewDueAt: iso(c.firstReviewDueAt), resolutionDueAt: iso(c.resolutionDueAt),
        escalationDueAt: iso(c.escalationDueAt), complexDueAt: iso(c.complexDueAt), seniorReviewDueAt: iso(c.seniorReviewDueAt), escalatedAt: iso(c.escalatedAt),
        seniorReviewRequiredAt: iso(c.seniorReviewRequiredAt), overdue: K.overdue(c, at) },
      gym: gym ? { id: gym.id, name: gym.name } : { id: c.gymId, name: null }, member: person(c.userId),
      redemption: {
        id: d.id, reference: d.reference, status: d.status, confirmedAt: iso(d.confirmedAt), confirmedRole: d.confirmedRole, confirmedBy: person(d.confirmedBy),
        correctionWindowEndsAt: iso(d.correctionWindowEndsAt), correctedAt: iso(d.correctedAt),
        validation: val ? { at: iso(val.validatedAt), by: person(val.staffId), role: val.staffRole } : null,
        credential: cred ? { id: cred.id, status: cred.status, issuedAt: iso(cred.issuedAt), expiresAt: iso(cred.expiresAt), endedAt: iso(cred.endedAt) } : null,
        reward: { name: s.rewardName ?? null, description: s.rewardDescription ?? null, termsVersion: s.termsVersion ?? null, terms: s.terms ?? null, validityDays: s.rewardValidityDays ?? null },
      },
      reward: reward ? { id: reward.id, status: reward.status, issuedAt: iso(reward.issuedAt), expiresAt: iso(reward.expiresAt), originalExpiresAt: iso(reward.originalExpiresAt) } : null,
      inventory: campaign ? { committed: Number(campaign.committedCount), total: Number(campaign.inventoryTotal) } : null,
      submissions: subs.map(x => ({ id: x.id, caseId: x.caseId, source: x.source, kind: x.kind, submittedBy: person(x.submittedBy), submittedRole: x.submittedRole, reason: x.reason,
        explanation: x.explanation, evidenceRefs: snap(x.evidenceRefs), withinWindow: x.withinWindow, at: iso(x.at) })),
      notes: notes.map(n => ({ id: n.id, author: person(n.authorId), note: n.note, at: iso(n.at) })),
      history: actions.map(a => ({ id: a.id, action: a.action, actor: a.actorRole === 'system' ? { id: a.actorId, displayName: null } : person(a.actorId), actorRole: a.actorRole,
        from: a.fromStatus, to: a.toStatus, outcome: a.outcome, reason: a.reason, data: snap(a.data), at: iso(a.at) })),
      corrections: corrections.map(k => ({ id: k.id, kind: k.kind, status: k.status, caseId: k.caseId ?? null, requestedAt: iso(k.requestedAt), decidedAt: iso(k.decidedAt), appliedAt: iso(k.appliedAt) })),
      expiryAdjustments: adjustments.map(a => ({ previousExpiresAt: iso(a.previousExpiresAt), newExpiresAt: iso(a.newExpiresAt), reason: a.reason, at: iso(a.at) })),
      appealOf: original ? { id: original.id, outcome: original.outcome, decidedAt: iso(original.decidedAt), decidedBy: person(original.decidedBy) } : null,
      // A5: every appeal of this decision, oldest first; `appeal` is the latest (kept for existing clients).
      appeals: appeal.map(x => ({ id: x.id, status: x.status, outcome: x.outcome, openedAt: iso(x.openedAt) })),
      appeal: appeal.length ? (x => ({ id: x.id, status: x.status, outcome: x.outcome }))(appeal[appeal.length - 1]) : null,
      // Can FitFlex open an exceptional appeal now? (none active, nothing restored)
      canOpenExceptionalAppeal: c.kind === 'standard' && c.status === 'resolved' && !K.RESTORING_OUTCOMES.includes(c.outcome)
        && !appeal.some(x => x.status !== 'resolved' || K.RESTORING_OUTCOMES.includes(x.outcome)),
      otherCases: earlier.map(o => ({ id: o.id, kind: o.kind, status: o.status, outcome: o.outcome, openedAt: iso(o.openedAt), decidedAt: iso(o.decidedAt) })),
      can: { decide: can.ok, decideBlockedBy: can.ok ? null : (can.rule ?? can.error ?? null), outcomes: c.kind === 'appeal' ? K.APPEAL_OUTCOMES : K.STANDARD_OUTCOMES },
    };
  }

  /**
   * D-R59: are there enough independent decision-makers for live disputes? Counts active FitFlex admins holding the
   * decision scope with no gym or vendor role (the same rules the decision applies). Names nobody and assigns nothing;
   * who holds the scope is a super-admin's choice (A1). Required number: LOYALTY_CASE_MIN_DECIDERS (default 2).
   */
  async function decisionReadiness() {
    const required = Math.max(2, Number.parseInt(env.LOYALTY_CASE_MIN_DECIDERS, 10) || 2);
    const rows = await db('User').where({ userType: 'admin' }).where(b => b.whereNull('accountStatus').orWhere('accountStatus', 'active'))
      .whereRaw(`? = ANY("aclPermissions")`, [K.DECIDE_SCOPE]).select('gymId', 'gymIds', 'vendorId');
    const count = rows.map(plain).filter(u => !(u.gymId || (Array.isArray(u.gymIds) && u.gymIds.length) || u.vendorId)).length;
    return { count, required, ready: count >= required };
  }

  async function adminList({ actor, query = {} }) {
    if (!on()) return fail('feature_disabled', 404);
    const at = now();
    const limit = Math.min(Math.max(Number.parseInt(query.limit, 10) || 25, 1), 100);
    const page = Math.max(Number.parseInt(query.page, 10) || 1, 1);
    const base = () => {
      let x = db('LoyaltyRedemptionCase as c');
      if (query.status === 'active') x = x.whereNot('c.status', 'resolved');
      // A4: "waiting for information" includes escalated cases with an outstanding request.
      else if (query.status === 'awaiting_information') x = x.whereNot('c.status', 'resolved').whereNotNull('c.infoRequestedFrom');
      else if (K.CASE_STATUSES.includes(query.status)) x = x.where('c.status', query.status);
      if (['standard', 'appeal'].includes(query.kind)) x = x.where('c.kind', query.kind);
      if (['partner', 'member', 'fitflex'].includes(query.origin)) x = x.where('c.origin', query.origin);
      if (typeof query.gymId === 'string' && query.gymId) x = x.where('c.gymId', query.gymId);
      if (query.assigned === 'me') x = x.where('c.assignedTo', actor.id);
      else if (query.assigned === 'none') x = x.whereNull('c.assignedTo');
      if (query.late === 'true') x = x.where('c.late', true);
      if (query.overdue === 'true') {
        x = x.whereNot('c.status', 'resolved').where(b => b.where('c.resolutionDueAt', '<', at).orWhere(f => f.whereNull('c.firstReviewedAt').where('c.firstReviewDueAt', '<', at)));
      } else if (query.overdue === 'senior') x = x.whereNot('c.status', 'resolved').where('c.seniorReviewDueAt', '<', at);
      const q = typeof query.q === 'string' ? query.q.trim().toUpperCase() : '';
      if (q) x = x.where(b => b.where('c.reference', q).orWhere('c.id', query.q.trim()));
      return x;
    };
    const total = Number((await base().count({ n: '*' }))[0].n);
    const rows = (await base().leftJoin('Gym as g', 'g.id', 'c.gymId').orderBy([{ column: 'c.openedAt', order: query.sort === 'newest' ? 'desc' : 'asc' }, { column: 'c.id' }])
      .limit(limit).offset((page - 1) * limit).select('c.*', 'g.name as gymName')).map(plain);
    const who = await names(db, rows.map(r => r.assignedTo));
    const counts = Object.fromEntries((await db('LoyaltyRedemptionCase').groupBy('status').select('status').count({ n: '*' })).map(r => [r.status, Number(r.n)]));
    counts.overdue = Number((await db('LoyaltyRedemptionCase').whereNot('status', 'resolved')
      .where(b => b.where('resolutionDueAt', '<', at).orWhere(f => f.whereNull('firstReviewedAt').where('firstReviewDueAt', '<', at))).count({ n: '*' }))[0].n);
    const me = plain(await db('User').where({ id: actor.id }).first('aclPermissions'));
    return {
      items: rows.map(c => ({ id: c.id, reference: c.reference, kind: c.kind, origin: c.origin, status: c.status, outcome: c.outcome, late: c.late, exceptional: c.exceptional,
        gym: { id: c.gymId, name: c.gymName ?? null }, openedAt: iso(c.openedAt), decidedAt: iso(c.decidedAt), assignedTo: c.assignedTo ? who.get(c.assignedTo) ?? { id: c.assignedTo, displayName: null } : null,
        firstReviewDueAt: iso(c.firstReviewDueAt), resolutionDueAt: iso(c.resolutionDueAt), escalationLevel: c.escalationLevel, overdue: K.overdue(c, at), version: c.version })),
      total, page, limit, counts,
      can: { decide: Array.isArray(me?.aclPermissions) && me.aclPermissions.includes(K.DECIDE_SCOPE) },
      deciders: await decisionReadiness(),
    };
  }

  async function adminCase({ actor, caseId }) {
    if (!on()) return fail('feature_disabled', 404);
    const c = await caseFor(db, caseId);
    return c ? { case: await adminView(db, c, actor) } : fail('case_not_found', 404);
  }

  /** A case change that needs the version the person saw (409 version_conflict otherwise). */
  async function change({ actor, caseId, body, fn }) {
    if (!on()) return fail('feature_disabled', 404);
    try {
      return await db.transaction(async (trx) => {
        const at = now();
        const c = await caseFor(trx, caseId, true);
        if (!c) return fail('case_not_found', 404);
        if (c.status === 'resolved') return fail('case_already_decided', 409, { outcome: c.outcome });
        if (body?.version != null && Number(body.version) !== c.version) return fail('version_conflict', 409, { version: c.version });
        const out = await fn(trx, c, at);
        if (out?.error) return out;
        return { case: await adminView(trx, out, actor) };
      });
    } catch (err) {
      if (err?.conflict) return fail('version_conflict', 409);
      throw err;
    }
  }
  const reviewed = (c, at) => ({ ...(c.firstReviewedAt ? {} : { firstReviewedAt: at }), ...(c.status === 'open' ? { status: 'in_review' } : {}) });
  const adminActor = actor => ({ id: actor.id, role: 'admin', requestId: actor.requestId ?? null });

  async function assign({ actor, caseId, body = {} }) {
    const target = body.assigneeId === 'me' ? actor.id : (body.assigneeId ?? null);
    if (target) {
      const u = await db('User').where({ id: target }).first('userType', 'accountStatus');
      if (!u || u.userType !== 'admin' || (u.accountStatus && u.accountStatus !== 'active')) return fail('validation_failed', 422, { fields: [{ path: 'assigneeId', code: 'invalid' }] });
    }
    return change({ actor, caseId, body, fn: async (trx, c, at) => {
      const next = await bump(trx, c, { assignedTo: target, assignedAt: target ? at : null, ...(target ? reviewed(c, at) : {}) }, at);
      await act(trx, { at, c: next, action: target ? 'assigned' : 'unassigned', actor: adminActor(actor), from: c.status, to: next.status, data: { assigneeId: target } });
      return next;
    } });
  }

  async function addNote({ actor, caseId, body = {} }) {
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (note.length < 3 || note.length > 4000) return fail('validation_failed', 422, { fields: [{ path: 'note', code: 'required' }] });
    return change({ actor, caseId, body: { ...body, version: undefined }, fn: async (trx, c, at) => {
      await trx('LoyaltyRedemptionCaseNote').insert({ id: newId('lkn'), caseId: c.id, authorId: actor.id, note, at });
      const next = await bump(trx, c, reviewed(c, at), at);
      await act(trx, { at, c: next, action: 'note_added', actor: adminActor(actor), from: c.status, to: next.status });
      return next;
    } });
  }

  async function requestInformation({ actor, caseId, body = {} }) {
    const from = body.from;
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    const fields = [];
    if (!['member', 'partner'].includes(from)) fields.push({ path: 'from', code: 'invalid' });
    if (message.length < 10 || message.length > 1000) fields.push({ path: 'message', code: 'required' });
    if (fields.length) return fail('validation_failed', 422, { fields });
    return change({ actor, caseId, body, fn: async (trx, c, at) => {
      if (from === 'member' && !c.userId) return fail('validation_failed', 422, { fields: [{ path: 'from', code: 'no_member' }] });
      // A4: one outstanding request at a time; asking the same party again replaces the question, the other party waits.
      if (c.infoRequestedFrom && c.infoRequestedFrom !== from) return fail('information_request_open', 409, { from: c.infoRequestedFrom });
      const to = c.status === 'escalated' ? 'escalated' : 'awaiting_information';
      const next = await bump(trx, c, { ...reviewed(c, at), status: to, infoRequestedFrom: from, infoRequestedAt: at, infoRequestedBy: actor.id }, at);
      await act(trx, { at, c: next, action: 'information_requested', actor: adminActor(actor), from: c.status, to, data: { from, message } });
      await event(trx, { at, c: next, from: c.status, to, actor: adminActor(actor), reason: 'information requested', data: { from } });
      await notice(trx, { at, c: next, kind: 'case_information_needed', to: from });
      return next;
    } });
  }

  async function escalate({ actor, caseId, body = {} }) {
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 3 || reason.length > 1000) return fail('validation_failed', 422, { fields: [{ path: 'reason', code: 'required' }] });
    return change({ actor, caseId, body, fn: async (trx, c, at) => {
      // A4: escalation never closes an outstanding information request.
      const next = await bump(trx, c, { ...reviewed(c, at), status: 'escalated', escalatedAt: at, escalationLevel: c.escalationLevel + 1 }, at);
      await act(trx, { at, c: next, action: 'escalated', actor: adminActor(actor), from: c.status, to: 'escalated', reason, data: { level: next.escalationLevel, informationOutstandingFrom: c.infoRequestedFrom ?? null } });
      if (c.status !== 'escalated') await escalationNotices(trx, next, at);
      await event(trx, { at, c: next, from: c.status, to: 'escalated', actor: adminActor(actor), reason });
      return next;
    } });
  }

  async function adminAppeal({ actor, caseId, body = {} }) {
    if (!on()) return fail('feature_disabled', 404);
    const c = await caseFor(db, caseId);
    if (!c) return fail('case_not_found', 404);
    return openAppeal({ party: 'admin', actor: { id: actor.id, role: 'admin' }, c, body, exceptional: true });
  }

  /**
   * D-R53: decide a case in one transaction. Approving (or upholding an appeal) restores the entitlement with its
   * compensating correction; rejecting leaves the redemption exactly as it was. Same idempotency key → same answer.
   */
  async function decide({ actor, caseId, body = {} }) {
    if (!on()) return fail('feature_disabled', 404);
    const outcome = body.outcome;
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    const fault = body.fault;
    const key = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
    const message = m => (typeof m === 'string' && m.trim() ? m.trim().slice(0, 1000) : null);
    const partyMessages = { member: message(body.memberMessage), partner: message(body.partnerMessage) };
    const fields = [];
    if (![...K.STANDARD_OUTCOMES, ...K.APPEAL_OUTCOMES].includes(outcome)) fields.push({ path: 'outcome', code: 'invalid' });
    if (reason.length < 10 || reason.length > 2000) fields.push({ path: 'reason', code: 'required' });
    if (!K.FAULTS.includes(fault)) fields.push({ path: 'fault', code: 'invalid' });
    if (!Number.isInteger(Number(body.version))) fields.push({ path: 'version', code: 'required' });
    if (!/^[\w.:-]{8,100}$/.test(key)) fields.push({ path: 'idempotencyKey', code: 'required' });
    if (fields.length) return fail('validation_failed', 422, { fields });
    const dkey = `decide:${key}`;
    const replay = async () => {
      const prior = plain(await db('LoyaltyRedemptionCaseAction').where({ idempotencyKey: dkey }).first());
      if (!prior) return null;
      if (prior.caseId !== caseId || prior.actorId !== actor.id) return fail('idempotency_conflict', 409);
      return { case: await adminView(db, await caseFor(db, caseId), actor), idempotent: true };
    };
    const again = await replay();
    if (again) return again;
    try {
      return await db.transaction(async (trx) => {
        const at = now();
        // 1. lock and re-validate
        const c = await caseFor(trx, caseId, true);
        if (!c) return fail('case_not_found', 404);
        if (c.status === 'resolved') return fail('case_already_decided', 409, { outcome: c.outcome });
        if (Number(body.version) !== c.version) return fail('version_conflict', 409, { version: c.version });
        // 2. the outcome must fit the case
        if (!(c.kind === 'appeal' ? K.APPEAL_OUTCOMES : K.STANDARD_OUTCOMES).includes(outcome)) return fail('outcome_not_allowed', 422, { allowed: c.kind === 'appeal' ? K.APPEAL_OUTCOMES : K.STANDARD_OUTCOMES });
        const d = plain(await trx('LoyaltyRedemption').where({ id: c.redemptionId }).forUpdate().first());
        const reward = plain(await trx('LoyaltyReward').where({ id: c.rewardId }).forUpdate().first());
        // 3. separation of duties from the database, now
        const sep = await decider(trx, actor.id, c, d);
        if (!sep.ok) return fail(sep.error, 403, sep.error === 'acl_forbidden' ? { requiredScope: K.DECIDE_SCOPE, rule: sep.rule } : { rule: sep.rule });
        const restoring = K.RESTORING_OUTCOMES.includes(outcome);
        // 4. still effective?
        if (restoring && (d.status !== 'effective' || reward.status !== 'redeemed')) return fail('nothing_to_restore', 409);
        const inventoryBefore = plain(await trx('LoyaltyCampaign').where({ id: c.campaignId }).first('committedCount', 'inventoryTotal'));
        let correctionId = null;
        let restored = null;
        if (restoring) {
          // 6. the compensating record: approved now, applied in the same transaction (no approved-but-unapplied state)
          const first = plain(await trx('LoyaltyRedemptionCaseSubmission').where({ caseId: c.appealOfCaseId ?? c.id }).whereNot({ kind: 'information' }).orderBy('at').first());
          correctionId = newId('lrx');
          const k = { id: correctionId, redemptionId: d.id, rewardId: reward.id, kind: CORRECTION_KIND[first.source], status: 'approved', reason: first.reason ?? 'fitflex_finding',
            requestedBy: first.submittedBy, requestedRole: first.submittedRole, requestedAt: first.at, withinExpeditedWindow: first.source === 'partner' && first.withinWindow,
            decidedBy: actor.id, decidedAt: at, decisionReason: reason, caseId: c.id, createdAt: at, updatedAt: at };
          await trx('LoyaltyRedemptionCorrection').insert(k);
          // 7–10. corrected redemption, restored entitlement, protected expiry, same inventory slot
          restored = await redemption.restoreInTx(trx, { correction: k, redemption: d, reward, actor: { id: actor.id, requestId: actor.requestId ?? null }, at });
        }
        const inventoryAfter = plain(await trx('LoyaltyCampaign').where({ id: c.campaignId }).first('committedCount', 'inventoryTotal'));
        // 5. the decision
        // An outstanding information request ends with the decision, and the decision record says so (A4).
        const next = await bump(trx, c, { status: 'resolved', outcome, fault, decidedBy: actor.id, decidedAt: at, correctionId, infoRequestedFrom: null, infoRequestedAt: null, infoRequestedBy: null,
          ...(c.firstReviewedAt ? {} : { firstReviewedAt: at }) }, at);
        const evidence = { restored, inventory: { before: Number(inventoryBefore.committedCount), after: Number(inventoryAfter.committedCount), total: Number(inventoryAfter.inventoryTotal) },
          partyMessages, correctionId, closedInformationRequest: c.infoRequestedFrom ?? null };
        await act(trx, { at, c: next, action: 'decided', actor: adminActor(actor), from: c.status, to: 'resolved', outcome, reason, data: { ...evidence, fault }, key: dkey });
        // 11. immutable audit; 12. notices prepared (delivered by M9)
        await audit(trx, { at, actor, action: 'loyalty.redemption_case_decided', target: c.id, before: { status: c.status, redemption: d.status, reward: reward.status },
          after: { status: 'resolved', outcome, fault, correctionId, reward: restoring ? 'issued' : reward.status, expiresAt: restored?.expiresAt ?? null }, reason });
        await event(trx, { at, c: next, from: c.status, to: 'resolved', actor: adminActor(actor), reason: outcome, data: { correctionId } });
        const parties = await trx('LoyaltyRedemptionCaseSubmission').whereIn('caseId', [c.id, ...(c.appealOfCaseId ? [c.appealOfCaseId] : [])]).distinct('source').pluck('source'); // both parties hear an appeal outcome
        for (const p of parties.filter(x => x !== 'fitflex')) await notice(trx, { at, c: next, kind: 'case_decided', to: p, data: { outcome: K.partyOutcome(outcome) } });
        await hooks.beforeDecisionCommit?.(trx, { case: next, outcome });
        return { case: await adminView(trx, next, actor) };
      });
    } catch (err) {
      if (isUnique(err, 'idempotencykey')) { const r = await replay(); if (r) return r; }
      if (err?.conflict) return fail('version_conflict', 409);
      throw err;
    }
  }

  /**
   * D-R57 / D-R60: flag what is overdue. Three independent checks, each safe to rerun and to overlap:
   *  - `escalation`   escalate past the escalation target (proposed every 30 minutes)
   *  - `seniorReview` mark senior review past its target (proposed daily)
   *  - `infoFollowUp` prepare one reminder a day for an information request left unanswered (proposed daily)
   * Never approves, rejects, reverses or restores anything, and never clears an information request (A4).
   */
  const SLA_CHECKS = ['escalation', 'seniorReview', 'infoFollowUp'];
  async function slaRun({ actor = null, checks = ['escalation', 'seniorReview'] } = {}) {
    if (!on()) return fail('feature_disabled', 404);
    const want = new Set((Array.isArray(checks) ? checks : [checks]).filter(x => SLA_CHECKS.includes(x)));
    if (!want.size) return fail('validation_failed', 422, { fields: [{ path: 'checks', code: 'invalid' }] });
    const at = now();
    const out = { at: iso(at), checks: [...want], escalated: [], seniorReview: [], informationReminded: [] };
    const who = actor ? { id: actor.id, role: 'admin' } : SYSTEM;
    const s = settings();
    const followAfter = new Date(+at - s.infoFollowUpHours * 3_600_000);
    const due = await db('LoyaltyRedemptionCase').whereNot('status', 'resolved')
      .where(b => {
        if (want.has('escalation')) b.orWhere(e => e.whereNot('status', 'escalated').where('escalationDueAt', '<', at));
        if (want.has('seniorReview')) b.orWhere(x => x.whereNull('seniorReviewRequiredAt').where('seniorReviewDueAt', '<', at));
        if (want.has('infoFollowUp')) b.orWhere(x => x.whereNotNull('infoRequestedFrom').where('infoRequestedAt', '<', followAfter));
      })
      .orderBy('openedAt').limit(1000).pluck('id');
    const today = eatDayStart(at);
    for (const id of due) {
      try {
        await db.transaction(async (trx) => {
          const c = await caseFor(trx, id, true);
          if (!c || c.status === 'resolved') return;
          let next = c;
          if (want.has('escalation') && c.status !== 'escalated' && +new Date(c.escalationDueAt) < +at) {
            next = await bump(trx, next, { status: 'escalated', escalatedAt: at, escalationLevel: c.escalationLevel + 1 }, at);
            await act(trx, { at, c: next, action: 'escalated', actor: who, from: c.status, to: 'escalated', reason: 'escalation target passed (D-R57)', data: { informationOutstandingFrom: c.infoRequestedFrom ?? null } });
            await escalationNotices(trx, next, at);
            out.escalated.push(id);
          }
          if (want.has('seniorReview') && !next.seniorReviewRequiredAt && +new Date(next.seniorReviewDueAt) < +at) {
            next = await bump(trx, next, { seniorReviewRequiredAt: at, ...(next.status !== 'escalated' ? { status: 'escalated', escalatedAt: at } : {}), escalationLevel: Math.max(next.escalationLevel, 2) }, at);
            await act(trx, { at, c: next, action: 'senior_review_required', actor: who, reason: 'senior review target passed (D-R57)' });
            out.seniorReview.push(id);
          }
          if (want.has('infoFollowUp') && next.infoRequestedFrom && +new Date(next.infoRequestedAt) < +followAfter) {
            // Once per outstanding request per East Africa day; the request itself is untouched.
            const asked = iso(next.infoRequestedAt);
            const done = await trx('LoyaltyRedemptionCaseAction').where({ caseId: id, action: 'information_reminded' }).where('at', '>=', today)
              .whereRaw(`data->>'requestedAt' = ?`, [asked]).first('id');
            if (!done) {
              await act(trx, { at, c: next, action: 'information_reminded', actor: who, reason: 'information still outstanding (D-R60)', data: { from: next.infoRequestedFrom, requestedAt: asked } });
              await notice(trx, { at, c: next, kind: 'case_information_reminder', to: next.infoRequestedFrom });
              out.informationReminded.push(id);
            }
          }
        });
      } catch (err) {
        log.warn?.('[loyalty] SLA check failed for one case; it is retried next run:', err?.message);
      }
    }
    return out;
  }

  /** D-R58: what M8 will report per gym, never a penalty. Counts over the dates (opened). */
  async function partnerSummary({ query = {} }) {
    if (!on()) return fail('feature_disabled', 404);
    if (typeof query.gymId !== 'string' || !query.gymId) return fail('validation_failed', 422, { fields: [{ path: 'gymId', code: 'required' }] });
    const from = query.from ? new Date(query.from) : new Date(0);
    const to = query.to ? new Date(query.to) : now();
    const redemptions = Number((await db('LoyaltyRedemption').where({ gymId: query.gymId }).whereBetween('confirmedAt', [from, to]).count({ n: '*' }))[0].n);
    const cases = (await db('LoyaltyRedemptionCase').where({ gymId: query.gymId }).whereBetween('openedAt', [from, to])).map(plain);
    const subs = cases.length ? await db('LoyaltyRedemptionCaseSubmission').whereIn('caseId', cases.map(c => c.id)).whereNot({ kind: 'information' }).select('source', 'reason') : [];
    const resolved = cases.filter(c => c.status === 'resolved');
    const hours = resolved.map(c => (+new Date(c.decidedAt) - +new Date(c.openedAt)) / 3_600_000);
    const corrected = await db('LoyaltyRedemption').where({ gymId: query.gymId, status: 'corrected' }).whereBetween('confirmedAt', [from, to]).count({ n: '*' });
    return {
      gymId: query.gymId, from: iso(from), to: iso(to), redemptions,
      successfulFulfilmentRate: redemptions ? (redemptions - Number(corrected[0].n)) / redemptions : null,
      correctionRequests: subs.filter(s => s.source === 'partner').length,
      missingRewardComplaints: subs.filter(s => s.reason === 'reward_not_received').length,
      incorrectRewardComplaints: subs.filter(s => s.reason === 'incorrect_reward').length,
      confirmedPartnerFault: resolved.filter(c => c.fault === 'partner').length,
      outstandingCases: cases.length - resolved.length,
      medianResolutionHours: hours.length ? hours.sort((a, b) => a - b)[Math.floor(hours.length / 2)] : null,
      repeatFailures: (await db('LoyaltyRedemptionCase').where({ gymId: query.gymId, fault: 'partner' }).countDistinct({ n: 'userId' }))[0].n > 1,
      note: 'Unverified complaints are counted but never penalise a partner (D-R58). Dashboards are M8.',
    };
  }

  return {
    partnerRequest, memberDispute, adminOpen, myCases, myCase, memberInformation, memberAppeal, partnerCases, partnerCase, partnerInformation, partnerAppeal,
    adminList, adminCase, assign, addNote, requestInformation, escalate, adminAppeal, decide, slaRun, partnerSummary,
  };
}
