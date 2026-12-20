// FitFlex Rewards (Loyalty) · M5 support — what one of MY visits did for my stamp cards, and asking FitFlex to check a
// missing stamp. docs/loyalty-m5-member-support.md.
//
// Reads the member's own check-ins and ledger; the decision for an unstamped visit is the stamp processor's own dry run
// (syncCheckin), so there is no second set of rules. Never writes a stamp or a check-in: a request only opens a
// missing_stamp item in the existing reconciliation queue. Reasons are mapped to member-safe codes; holds, investigations
// and item kinds are never shown.
import { randomUUID } from 'node:crypto';
import * as R from '../shared/loyalty-rules.mjs';
import { openItem } from './loyalty-items.mjs';
import { decodeCursor, encodeCursor } from './loyalty-enrolment-service.mjs';

const plain = row => (row ? JSON.parse(JSON.stringify(row)) : null);
const fail = (error, status, extra = {}) => ({ error, status, ...extra });
export const VISIT_WINDOW_DAYS = 90;
/** A stamp normally follows its visit within seconds; only an older pending visit can be reported as missing. */
export const REPORT_AFTER_MS = 60 * 60_000;

/** Processor reason → what a member may be told. Anything unknown is 'not_eligible'. */
export const MEMBER_VISIT_REASON = Object.freeze({
  daily_cap: 'day_already_counted', day_already_claimed: 'day_already_counted', card_complete: 'card_complete', not_enrolled_at_visit: 'not_joined_at_visit',
  campaign_not_active_at_visit: 'campaign_not_running', gym_restricted_at_visit: 'campaign_not_running', campaign_finalised: 'campaign_not_running',
  programme_disabled_at_visit: 'programme_not_running', gym_disabled_at_visit: 'programme_not_running', before_programme_activation: 'programme_not_running',
  gym_not_enabled_at_visit: 'programme_not_running', stamps_paused_at_visit: 'programme_not_running',
  source_not_qualifying: 'visit_type', category_not_eligible: 'visit_type', category_unknown: 'visit_type', trainer_excluded: 'visit_type',
});

export function createLoyaltyVisitService({ db, stamps, cards, now = () => new Date() }) {
  const ownVisit = async (userId, checkinId) => (typeof checkinId === 'string' && checkinId.length <= 100
    ? plain(await db('Checkin').where({ id: checkinId, memberId: userId }).first('id', 'gymId', 'timestamp', 'businessDate', 'status')) : null);

  /** → { status: stamped | reversed | under_review | pending | not_counted, reason, enrolmentId, reference } */
  async function outcome(userId, visit, again = true) {
    const entries = (await db('LoyaltyStampEntry').where({ checkinId: visit.id, userId })).map(plain);
    const standing = R.standingEntries(entries)[0];
    if (standing) return { status: 'stamped', reason: null, enrolmentId: standing.enrolmentId, reference: null };
    const item = plain(await db('LoyaltyReconcileItem').where({ checkinId: visit.id, userId, status: 'open' }).orderBy('openedAt').first('id', 'enrolmentId'));
    if (item) return { status: 'under_review', reason: null, enrolmentId: item.enrolmentId, reference: item.id };
    const valid = (visit.status || 'valid') === 'valid';
    if (entries.length && !valid) return { status: 'reversed', reason: 'visit_not_valid', enrolmentId: entries[0].enrolmentId, reference: null };
    if (!valid) return { status: 'not_counted', reason: 'visit_not_valid', enrolmentId: null, reference: null };
    const r = await stamps.syncCheckin(visit.id, { dryRun: true });
    const results = r?.results || [];
    // The dry run waits for a stamp being written at this moment and then finds it: read the ledger again.
    if (again && results.some(x => x.reason === 'already_stamped')) return outcome(userId, visit, false);
    const earn = results.find(x => x.action === 'earn' || x.action === 'restore'); // restore: reinstated, not processed yet
    if (earn) return { status: 'pending', reason: null, enrolmentId: earn.enrolmentId, reference: null };
    // Waiting for a person to establish what happened that day, or a qualifying visit found after its campaign closed.
    const open = results.find(x => x.item === 'uncertain_availability' || x.item === 'post_final_correction');
    if (open) return { status: 'pending', reason: null, enrolmentId: open.enrolmentId, reference: null };
    const first = results[0];
    return { status: 'not_counted', reason: MEMBER_VISIT_REASON[first?.reason] || 'not_eligible', enrolmentId: first?.enrolmentId ?? null, reference: null };
  }

  /** The member's latest request about this visit, in member terms (never the item kind or the reviewer's note). */
  async function requestOf(userId, visitId) {
    const r = plain(await db('LoyaltyReconcileItem').where({ checkinId: visitId, userId }).whereIn('kind', ['missing_stamp', 'post_final_correction'])
      .whereRaw(`detail->>'source' = 'member_request'`).orderBy('openedAt', 'desc').first('id', 'status', 'resolution', 'openedAt', 'resolvedAt'));
    if (!r) return null;
    const outcome = r.status === 'open' ? null : ({ stamp_allocated: 'stamp_added', member_claim_upheld: 'claim_upheld', no_stamp: 'no_stamp' })[r.resolution] ?? 'closed';
    return { reference: r.id, status: r.status === 'open' ? 'open' : 'answered', outcome, requestedAt: r.openedAt, answeredAt: r.resolvedAt ?? null };
  }

  const overdue = visit => +now() - +new Date(visit.timestamp) >= REPORT_AFTER_MS;
  const view = (visit, o) => ({ checkinId: visit.id, gymId: visit.gymId, visitAt: visit.timestamp, businessDate: visit.businessDate || R.eatDay(visit.timestamp),
    status: o.status, reason: o.reason, reference: o.reference, canReport: o.status === 'pending' && overdue(visit),
    // When a pending visit may be reported: stamps normally follow within seconds (one-hour grace).
    reportableFrom: o.status === 'pending' ? new Date(+new Date(visit.timestamp) + REPORT_AFTER_MS).toISOString() : null });

  /** One visit and, when it belongs to a card, that card as it is now. */
  async function visit({ userId, checkinId }) {
    const v = await ownVisit(userId, checkinId);
    if (!v) return fail('visit_not_found', 404);
    const o = await outcome(userId, v);
    // D-R37: a member who visited without taking part is invited to a campaign there they can join now. Never joined
    // for them: the app shows the invitation, the member decides.
    let invitation = null;
    if (!o.enrolmentId && o.status === 'not_counted' && o.reason === 'not_joined_at_visit' && cards.discover) {
      const offer = (await cards.discover({ userId, gymId: v.gymId })).campaigns.find(c => c.eligibility === 'eligible');
      if (offer) invitation = { campaignId: offer.id, gymName: offer.gymName, rewardName: offer.terms?.rewardName ?? null };
    }
    return { invitation, visit: { ...view(v, o), request: await requestOf(userId, v.id) }, card: o.enrolmentId ? await cards.cardById({ userId, enrolmentId: o.enrolmentId }) : null };
  }

  /** My recent visits at gyms where I have a stamp card (or one gym), newest first. */
  async function visits({ userId, gymId = null, limit = 30, cursor = null }) {
    const since = new Date(+now() - VISIT_WINDOW_DAYS * 86_400_000);
    const gyms = await db('LoyaltyEnrolment as e').join('LoyaltyCampaign as c', 'c.id', 'e.campaignId').where('e.userId', userId).distinct('c.gymId').pluck('c.gymId');
    const ids = gymId ? gyms.filter(g => g === gymId) : gyms;
    if (!ids.length) return { visits: [] };
    const size = Math.min(Math.max(Number(limit) || 30, 1), 50);
    const after = decodeCursor(cursor);
    const rows = (await db('Checkin').where({ memberId: userId }).whereIn('gymId', ids).where('timestamp', '>=', since)
      .modify(q => { if (after) q.where(b => b.where('timestamp', '<', after.at).orWhere(w => w.where('timestamp', after.at).where('id', '<', after.id))); })
      .orderBy([{ column: 'timestamp', order: 'desc' }, { column: 'id', order: 'desc' }]).limit(size + 1).select('id', 'gymId', 'timestamp', 'businessDate', 'status')).map(plain);
    const more = rows.length > size;
    rows.splice(size);
    const names = new Map((await db('Gym').whereIn('id', ids).select('id', 'name')).map(g => [g.id, g.name]));
    const out = [];
    for (const v of rows) out.push({ ...view(v, await outcome(userId, v)), request: await requestOf(userId, v.id), gymName: names.get(v.gymId) ?? null });
    const last = rows[rows.length - 1];
    return { visits: out, next: more ? encodeCursor(last.timestamp, last.id) : null };
  }

  /** Ask FitFlex to check a visit that should have earned a stamp. Idempotent: one open request per visit. */
  async function report({ actor, checkinId }) {
    const v = await ownVisit(actor.id, checkinId);
    if (!v) return fail('visit_not_found', 404);
    const o = await outcome(actor.id, v);
    if (o.status === 'under_review') return { reference: o.reference, status: 'under_review', idempotent: true };
    if (o.status !== 'pending') return fail(o.status === 'stamped' ? 'already_stamped' : 'visit_not_eligible', 409, { reason: o.reason });
    if (!overdue(v)) return fail('visit_still_processing', 409);
    const at = now();
    return db.transaction(async (trx) => {
      // The same locks as the stamp processor, in the same order: this request cannot cross a stamp being written for the
      // visit, nor slip between the finaliser's last check and its release (the finaliser holds the campaign row).
      await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [`loyalty:checkin:${v.id}`]);
      const e = await trx('LoyaltyEnrolment').where({ id: o.enrolmentId, userId: actor.id }).first('id', 'campaignId');
      const c = await trx('LoyaltyCampaign').where({ id: e.campaignId }).forShare().first('id', 'status');
      const entries = (await trx('LoyaltyStampEntry').where({ checkinId: v.id, userId: actor.id })).map(plain);
      if (R.standingEntries(entries).length) return fail('already_stamped', 409, { reason: null });
      // A finalised campaign's ledger and inventory stay closed: the claim becomes a correction for a person (D-R24).
      const closed = R.FINAL_CAMPAIGN_STATUSES.includes(c.status);
      const item = await openItem(trx, { kind: closed ? 'post_final_correction' : 'missing_stamp', dedupeKey: closed ? `postfinal:${c.id}:${v.id}` : `member:${v.id}`, campaignId: c.id,
        gymId: v.gymId, checkinId: v.id, enrolmentId: e.id, userId: actor.id, detail: { source: 'member_request' }, openedBy: actor.id }, at);
      if (item.created) {
        await trx('AuditLog').insert({ id: `aud_${randomUUID().slice(0, 12)}`, at, actor: actor.id, action: 'loyalty.missing_stamp_requested', target: item.id, before: null,
          after: JSON.stringify({ checkinId: v.id, gymId: v.gymId, campaignId: c.id, role: 'member', requestId: actor.requestId ?? null }), reason: null });
      }
      return { reference: item.id, status: 'under_review', ...(item.created ? {} : { idempotent: true }) };
    });
  }

  return { visit, visits, report };
}
