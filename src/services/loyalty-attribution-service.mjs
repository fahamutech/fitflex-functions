// FitFlex Rewards (Loyalty) · M5B — attribution data for one campaign (D-R42, D-R43). docs/loyalty-m5b-eligibility-expansion.md.
//
// READ ONLY, aggregates only (no member names or contacts): who joined and why, attendance before and after joining,
// conversion from FitFlex Pass visitor to direct member of the gym, completions by how members joined, the partner's
// estimated reward cost, and how many of the participants' visits after joining the settlement engine has recorded.
// It never computes, changes or duplicates a payout, payment, subscription or settlement figure. Dashboards are M8.
import { COMMITTED_REWARD_STATUSES } from '../shared/loyalty-rules.mjs';

const DAY = 86_400_000;
const median = xs => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

export function createLoyaltyAttributionService({ db, now = () => new Date() }) {
  async function campaignReport({ campaignId, windowDays = 30 }) {
    const days = [7, 14, 30, 60, 90].includes(Number(windowDays)) ? Number(windowDays) : 30;
    const c = await db('LoyaltyCampaign').where({ id: campaignId }).first('id', 'gymId', 'status', 'startsAt', 'endsAt');
    if (!c) return { error: 'campaign_not_found', status: 404 };
    const terms = await db('LoyaltyCampaignTerms').where({ campaignId, status: 'approved' }).first('estimatedCostTzs', 'eligibleCategories');
    const rows = await db('LoyaltyEnrolment').where({ campaignId }).whereNotNull('userId').select('id', 'userId', 'joinedVia', 'joinedAt', 'status');
    const at = now();
    const byVia = via => rows.filter(r => (r.joinedVia ?? 'direct_membership') === via);
    const out = { campaignId, gymId: c.gymId, windowDays: days, at, participants: {}, attendance: {}, conversion: null, completions: {}, rewards: {}, settledVisitsAfterJoining: null };
    for (const via of ['direct_membership', 'pass_visits']) {
      const group = byVia(via);
      out.participants[via] = { enrolments: group.length, members: new Set(group.map(r => r.userId)).size, active: group.filter(r => r.status === 'active').length };
      let before = 0; let after = 0; let observed = 0;
      for (const r of group) {
        const j = new Date(r.joinedAt);
        if (+at - +j < days * DAY) continue; // only members observed for a full window after joining
        observed += 1;
        const count = (from, to) => db('Checkin').where({ memberId: r.userId, gymId: c.gymId, status: 'valid' }).where('timestamp', '>=', from).where('timestamp', '<', to).count({ n: '*' }).first();
        before += Number((await count(new Date(+j - days * DAY), j)).n);
        after += Number((await count(j, new Date(+j + days * DAY))).n);
      }
      out.attendance[via] = { membersObserved: observed, visitsBefore: before, visitsAfter: after };
    }
    // D-R43: pass visitors who later took a direct membership at this gym.
    const visitors = byVia('pass_visits');
    const firstJoin = new Map();
    for (const r of visitors) if (!firstJoin.has(r.userId) || +new Date(r.joinedAt) < +firstJoin.get(r.userId)) firstJoin.set(r.userId, new Date(r.joinedAt));
    const converted = []; let retained = 0;
    for (const [userId, joined] of firstJoin) {
      const sub = await db('Subscription').where({ memberId: userId, homeGymId: c.gymId, type: 'direct_sub' }).where('startedAt', '>=', joined).orderBy('startedAt').first('startedAt');
      if (!sub) continue;
      converted.push(+new Date(sub.startedAt) - +joined);
      const active = await db('Subscription').where({ memberId: userId, homeGymId: c.gymId, type: 'direct_sub', status: 'active' }).where('expiresAt', '>', at).first('id');
      if (active) retained += 1;
    }
    out.conversion = { passVisitors: firstJoin.size, converted: converted.length, medianDaysToConvert: converted.length ? Math.round(median(converted) / DAY) : null, stillDirectMembers: retained };
    const comps = await db('LoyaltyCompletion as x').join('LoyaltyEnrolment as e', 'e.id', 'x.enrolmentId').where('x.campaignId', campaignId).whereNot('x.status', 'revoked').select('e.joinedVia');
    for (const via of ['direct_membership', 'pass_visits']) out.completions[via] = comps.filter(r => (r.joinedVia ?? 'direct_membership') === via).length;
    const issued = Number((await db('LoyaltyReward').where({ campaignId }).whereIn('status', ['issued', 'under_review', 'redeemed']).count({ n: '*' }).first()).n);
    const committed = Number((await db('LoyaltyReward').where({ campaignId }).whereIn('status', COMMITTED_REWARD_STATUSES).count({ n: '*' }).first()).n);
    out.rewards = { committed, issuedOrRedeemed: issued, estimatedPartnerCostTzs: terms ? issued * Number(terms.estimatedCostTzs) : null, note: 'partner-funded estimate from the approved terms; not a FitFlex cost' };
    // Read from the settlement engine's own records; never recomputed here.
    const settled = await db('SettlementVisit as s').join('Checkin as k', 'k.id', 's.checkinId').join('LoyaltyEnrolment as e', function joinOn() {
      this.on('e.userId', 'k.memberId').andOn('k.timestamp', '>=', 'e.joinedAt');
    }).where('e.campaignId', campaignId).where('k.gymId', c.gymId).where('s.active', true).countDistinct({ n: 's.checkinId' }).first();
    out.settledVisitsAfterJoining = Number(settled.n);
    return { report: out };
  }
  return { campaignReport };
}
