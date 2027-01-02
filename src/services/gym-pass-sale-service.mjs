// A pass sold in a gym owner's book (GYM_CASH_BOOK; docs/gym-cash-book.md) always belongs to somebody, so that they can
// scan at the door and be reminded before it ends. Selling one therefore starts or extends a membership, with the same
// records as adding or renewing a member:
//   - a member of the gym: their membership runs longer, or starts again;
//   - someone new: invited, and the membership starts when they accept (V2_INVITES), or given an account at once;
//   - new to the gym but on FitFlex already: the owner confirms it is them, and the pass goes to the account they have.
// The payment's id is made from the sale, so a sale sent twice is one payment and the book can tell it is its own.
import { createHash } from 'node:crypto';
import { FITFLEX_VISIT_TYPES } from '../shared/member-status.mjs';
import { GYM_PURPOSES, LEGACY_GYM_GATE, gymRefusal } from '../shared/gym-eligibility.mjs';
import { passExpiry } from '../shared/gym-pass-rules.mjs';
import { SCHEDULED, effectiveSubscriptionStatus } from '../shared/subscription-status.mjs';
import { eatDay } from '../shared/gym-cash-book.mjs';

const OPEN = ['pending', 'claimed'];
const UNIT = { days: 'D', weeks: 'W', months: 'M' };
const fail = (error, status, extra = {}) => ({ error, status, ...extra });
const iso = d => new Date(d).toISOString();
const hash = (...parts) => createHash('sha256').update(parts.join(':')).digest('hex');
/** A Tanzanian number as older accounts may hold it: +255…, 255… or 0…. */
const phoneForms = p => [p, p.slice(1), ...(p.startsWith('+255') ? [`0${p.slice(4)}`] : [])];
const DATES = ['status', 'cycleStartedAt', 'renewsAt', 'expiresAt'];

export function createGymPassSaleService({ db, registerMember, invitations, invitesOn = () => false, gymGate = LEGACY_GYM_GATE, onMembershipActivated = async () => {} }) {
  /** The newest invitation that carries a sale's payment (one sent again after it lapsed carries it on). */
  const invitationOf = (q, gymId, paymentId) => q('Invitation').where({ gymId }).whereRaw(`payload->'payment'->>'id' = ?`, [paymentId]).orderBy('createdAt', 'desc').first();

  /**
   * The side of a sale of someone new to the gym, before anything is written in the book → { memberId } | { invited } |
   * error. `on_fitflex` { maskedName }: they have an account already, and the owner has not yet said that it is them.
   */
  async function welcome({ owner, gym, buyer, pass, amountTzs, from, paymentId }) {
    const contact = buyer.phone ? { phone: buyer.phone } : { email: buyer.email };
    const same = await db('User as u').where({ 'u.userType': 'member' }).where(w => (buyer.phone ? w.whereIn('u.phone', phoneForms(buyer.phone)) : w.where({ 'u.email': buyer.email })))
      .whereExists(db('Subscription as s').whereRaw('s."memberId" = u.id').where({ 's.homeGymId': gym.id, 's.type': 'direct_sub' })).first('u.id');
    if (invitesOn()) {
      if (same) return fail('already_a_member', 409);
      if (!buyer.existing) {
        // They still have to accept, so a wrong number gives nothing away: with no answers left, the sale just goes on.
        const known = await invitations.recognise({ actor: owner, orgType: 'gym', orgId: gym.id, body: contact });
        if (known && !known.error) return fail('on_fitflex', 409, { maskedName: known.maskedName });
      }
      const end = iso(passExpiry(from, pass.durationValue, pass.durationUnit));
      const r = await invitations.create({ actor: owner, orgType: 'gym', orgId: gym.id, paymentId, body: { role: 'member', ...contact, durationUnit: UNIT[pass.durationUnit], startDate: iso(from), endDate: end, paidAmount: amountTzs } });
      if (r.error) return r;
      // An invitation already waiting for this person was paid for by another sale; ours is the same tap sent again.
      if (!r.created && !(await db('Invitation').where({ id: r.invitation.id }).whereRaw(`payload->'payment'->>'id' = ?`, [paymentId]).first('id'))) return fail('already_invited', 409);
      return { invited: { id: r.invitation.id, token: r.token ?? null }, expiresAt: end };
    }
    const memberId = `usr_${hash('member', paymentId).slice(0, 12)}`;
    if (same && same.id !== memberId) return fail('already_a_member', 409);
    if (same) return { memberId };
    // One person has one account: someone who is a member elsewhere, or only has the app, keeps theirs.
    const has = await db('User').where({ userType: 'member' }).where(w => (buyer.phone ? w.whereIn('phone', phoneForms(buyer.phone)) : w.where({ email: buyer.email }))).orderBy('createdAt').first('id', 'displayName');
    if (has?.id === memberId) return { memberId };
    if (!has) { await registerMember({ id: memberId, displayName: buyer.name, ...contact }); return { memberId }; }
    if (!buyer.existing) {
      const known = await invitations.recognise({ actor: owner, orgType: 'gym', orgId: gym.id, body: contact, name: has.displayName ?? null });
      return known.error ? known : fail('on_fitflex', 409, { maskedName: known.maskedName });
    }
    return { memberId: has.id };
  }

  /** The membership and its payment, in the book's own transaction → { membership, sub } | error. */
  async function grant(q, { gym, memberId, isNew, pass, amountTzs, onDate, from, paymentId, at }) {
    await q.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [`gym-pass-sale:${gym.id}:${memberId}`]);
    const member = await q('User').where({ id: memberId, userType: 'member' }).first('id', 'accountStatus');
    const subs = await q('Subscription').where({ memberId, type: 'direct_sub', homeGymId: gym.id }).orderBy('startedAt', 'desc').forUpdate();
    const visited = () => q('Checkin').where({ memberId, gymId: gym.id }).whereIn('subscriptionType', FITFLEX_VISIT_TYPES).first('id');
    if (!member || (!isNew && !subs.length && !(await visited()))) return fail('not_your_member', 403);
    if (member.accountStatus === 'suspended') return fail('member_suspended', 409);

    // Days already paid for are never lost: a pass sold while one runs begins when that one ends.
    const running = subs.filter(s => s.status === SCHEDULED || effectiveSubscriptionStatus(s, at) === 'active').filter(s => +new Date(s.expiresAt) > +from)
      .sort((a, b) => +new Date(b.expiresAt) - +new Date(a.expiresAt))[0] ?? null;
    const start = running ? new Date(running.expiresAt) : from;
    const end = iso(passExpiry(start, pass.durationValue, pass.durationUnit));
    // The gym's own row is carried on, as a renewal does. One that came with a pass bought in the app is never touched.
    const own = s => s && !s.passPurchaseId && ['active', 'expired', 'suspended', 'cancelled'].includes(s.status);
    const row = running ? (own(running) ? running : null) : subs.find(own) ?? null;
    let sub; let before = null;
    if (row) {
      before = Object.fromEntries(DATES.map(k => [k, k === 'status' ? row[k] : iso(row[k])]));
      const until = +new Date(row.expiresAt) > +new Date(end) ? iso(row.expiresAt) : end;
      const patch = { status: 'active', renewsAt: until, expiresAt: until, ...(running ? {} : { cycleStartedAt: iso(start) }) };
      await q('Subscription').where({ id: row.id }).update(patch);
      sub = { ...row, ...patch };
    } else {
      const later = running && +start > +at;
      sub = {
        id: `sub_${hash('sub', paymentId).slice(0, 12)}`, memberId, homeGymId: gym.id, tier: 'basic', type: 'direct_sub', status: later ? SCHEDULED : 'active',
        startedAt: iso(start), cycleStartedAt: iso(start), renewsAt: end, expiresAt: end, createdAt: at,
      };
      await q('Subscription').insert(sub);
    }
    const paidAt = onDate === eatDay(at) ? at : new Date(`${onDate}T12:00:00+03:00`);
    await q('PaymentRequest').insert({
      id: paymentId, memberId, subscriptionId: sub.id, gymId: gym.id, plan: pass.kind, tier: sub.tier || 'basic', amountTzs,
      status: 'approved', provider: 'admin_manual', requestedAt: paidAt, decidedAt: paidAt,
    });
    return { sub, membership: { subscriptionId: sub.id, before, expiresAt: iso(sub.expiresAt) } };
  }

  return {
    paymentId: (gymId, clientRef) => `pay_c_${hash(gymId, clientRef).slice(0, 24)}`,
    invitationOf,

    /** May this gym sell a pass now? null, or the refusal. */
    async refusal(gym) {
      const gate = await gymGate.check(gym, GYM_PURPOSES.DESK_SALE);
      return gate.allowed ? null : gymRefusal(gate);
    },

    welcome, grant,

    /** After the sale is saved (best effort). */
    async started(sub) {
      if (sub?.status !== 'active') return;
      try { await onMembershipActivated(sub); } catch { /* the sale stands */ }
    },

    /** What a sale paid changed: on the payment, or on the invitation that will make it. */
    async reprice(q, { gymId, paymentId, amountTzs }) {
      if (await q('PaymentRequest').where({ id: paymentId }).update({ amountTzs })) return;
      const inv = await invitationOf(q, gymId, paymentId);
      if (inv) await q('Invitation').where({ id: inv.id }).update({ payload: q.raw(`jsonb_set(payload, '{payment,amountTzs}', to_jsonb(?::int))`, [amountTzs]) });
    },

    /** Before a sale to someone invited is removed: an invitation still open is withdrawn. null, or the refusal. */
    async withdraw({ owner, gymId, paymentId }) {
      if (await db('PaymentRequest').where({ id: paymentId }).first('id')) return null;
      const inv = await invitationOf(db, gymId, paymentId);
      if (!inv) return null;
      const call = { actor: owner, orgType: 'gym', orgId: gymId, invitationId: inv.id };
      if (OPEN.includes(inv.status)) { const r = await invitations.cancel(call); return r.error ? fail('sale_in_progress', 409) : null; }
      if (inv.status === 'accepting') return fail('sale_in_progress', 409);
      // Lapsed unaccepted: removing the sale says the money went back, so the gym is not asked about it again.
      if (inv.status === 'expired') await invitations.markRefunded({ ...call, note: 'Removed from the gym\'s book' });
      return null;
    },

    /**
     * Take a sale back, in the book's own transaction: its payment is cancelled, and the membership is put back as it was
     * if nothing changed it since → 'ended' | 'restored' | 'kept' | 'not_started'.
     */
    async undo(q, { paymentId, membership, at }) {
      const pay = await q('PaymentRequest').where({ id: paymentId }).forUpdate().first('id', 'subscriptionId');
      if (!pay) return 'not_started';
      await q('PaymentRequest').where({ id: pay.id }).update({ status: 'cancelled' });
      const sub = await q('Subscription').where({ id: pay.subscriptionId }).forUpdate().first();
      if (!sub || iso(sub.expiresAt) !== membership?.expiresAt) return 'kept';
      if (membership.before) { await q('Subscription').where({ id: sub.id }).update(membership.before); return 'restored'; }
      // Started by this sale. With no visit on it, it never was; otherwise it ends now and the visits stay.
      if (!(await q('Checkin').where({ subscriptionId: sub.id }).first('id'))) await q('Subscription').where({ id: sub.id }).del();
      else await q('Subscription').where({ id: sub.id }).update({ status: 'cancelled', expiresAt: at, renewsAt: at });
      return 'ended';
    },
  };
}
