// Check-in service: orchestrates BL-012 validation + BL-010/011 visit counting + logging.
// Pure DI: receives repos via constructor.

import { validateCheckIn, pickSubscriptionForGym, validateTrainerHomeEntry, fundedBySubscription, passPlanFor, visitNeedsVerifiedGym, CHECKIN_FAILURE } from '../shared/check-in-rules.mjs';
import { CHECKIN_STATUS, sourceForMethod, isDuplicateVisit, isDuplicateIntent } from '../shared/checkin-status.mjs';
import { localDay } from '../shared/member-progress.mjs';
import { cycleUsageOf, higherLevelDrops, passLevelOf, passVisitSummary } from '../shared/pass-visits.mjs';
import { randomUUID } from 'node:crypto';
import { GYM_PURPOSES, LEGACY_GYM_GATE, gymRefusal } from '../shared/gym-eligibility.mjs';

export function createCheckInService({ users, gyms, subscriptions, checkins, getTierConfig, trainers = null, b2bFunding = null, gymOpenToPass = null,
  // A visit was recorded: (checkin) → void. Told to the gym; never allowed to fail the check-in.
  onCheckin = async () => {},
  // A renewal paid early becomes active when its start comes: (subs, now) → subs with started ones promoted.
  promoteStarted = async (subs) => subs,
  // May this gym take a visit now? (R-05) { check(gym, purpose) → { allowed, code } }. Default: the gym's status is 'active'.
  gymGate = LEGACY_GYM_GATE,
  // Is this account suspended (itself, or its Person)? (user) → boolean. The same test sign-in applies.
  accountSuspended = async (user) => user?.accountStatus === 'suspended' }) {
  const recorded = row => { Promise.resolve().then(() => onCheckin(row)).catch(() => {}); };
  /** T5: the user is an active trainer linked to this gym (trains there free). */
  function homeGymIds(userId) {
    const t = trainers?.find?.(r => (r.userId === userId || r.id === userId) && r.status !== 'inactive' && r.status !== 'suspended');
    return t?.gymIds || [];
  }
  const isHomeGymTrainer = (userId, gymId) => homeGymIds(userId).includes(gymId);

  function todayBoundsUTC(now = new Date()) {
    // EAT (UTC+3) day window expressed in UTC
    const eatNow = new Date(now.getTime() + 3 * 3_600_000);
    const dayStart = new Date(Date.UTC(eatNow.getUTCFullYear(), eatNow.getUTCMonth(), eatNow.getUTCDate()));
    const startUtc = new Date(dayStart.getTime() - 3 * 3_600_000);
    const endUtc   = new Date(startUtc.getTime() + 86_400_000);
    return { startUtc, endUtc };
  }

  // A voided visit never happened as far as the member is concerned: it does not use an
  // allowance, count toward today's gyms, or answer a rescan as the same-day repeat.
  const live = (c) => c.status !== CHECKIN_STATUS.VOIDED;

  async function usageInCycle(memberId, sub) {
    if (!sub) return cycleUsageOf([]);
    const since = +new Date(sub.cycleStartedAt || sub.startedAt);
    const own = fundedBySubscription(sub);
    const rows = await checkins.filterAsync(c => c.memberId === memberId && +new Date(c.timestamp) >= since && c.visitConsumed && live(c) && own(c));
    return cycleUsageOf(rows);
  }

  /**
   * PASS_ALL_GYMS: what the member's pass has left at each gym level, for the answer to a scan or a preview
   * ({ passVisits }), or {} when this visit is not on such a pass.
   */
  function passVisitsAfter({ sub, homeTrainer, cycleUsage }) {
    const plan = homeTrainer ? null : passPlanFor(sub, getTierConfig?.(sub?.tier));
    return plan ? { passVisits: passVisitSummary(plan, cycleUsage) } : {};
  }

  async function todaysCheckins(memberId, now = new Date()) {
    const { startUtc, endUtc } = todayBoundsUTC(now);
    return checkins.filterAsync(c =>
      c.memberId === memberId &&
      new Date(c.timestamp) >= startUtc &&
      new Date(c.timestamp) <  endUtc &&
      live(c)
    );
  }

  /** The member's live visit at this gym today, after the database refused a second one. */
  async function visitAlreadyRecorded(memberId, gymId, now) {
    const existing = (await todaysCheckins(memberId, now)).find(c => c.gymId === gymId && c.status !== CHECKIN_STATUS.VOIDED);
    return existing ? { ok: true, checkin: existing, visitNumberInCycle: existing.visitNumberInCycle, idempotent: true } : null;
  }

  /**
   * Web check-in metadata (S2) as columns: only the three known keys, only when given, so rows from the
   * other methods are unchanged. clientMeta is whatever the caller already reduced to non-identifying fields.
   */
  const metaColumns = (meta) => (meta && typeof meta === 'object'
    ? Object.fromEntries(['intentId', 'authSessionId', 'clientMeta'].filter(k => meta[k] != null).map(k => [k, meta[k]]))
    : {});

  /** The visit an earlier confirm of the same intent recorded, as an idempotent success. */
  async function visitForIntent(intentId) {
    if (!intentId) return null;
    const existing = await checkins.findAsync(c => c.intentId === intentId && c.status !== CHECKIN_STATUS.VOIDED);
    return existing ? { ok: true, checkin: existing, visitNumberInCycle: existing.visitNumberInCycle, idempotent: true } : null;
  }

  /** An insert that lost a race: the same member's visit at this gym today, or the same intent's visit. */
  async function lostRace(err, { memberId, gymId, now, meta }) {
    if (isDuplicateIntent(err)) return visitForIntent(meta?.intentId);
    if (isDuplicateVisit(err)) return visitAlreadyRecorded(memberId, gymId, now);
    return null;
  }

  /**
   * Check in on a B2B benefit: reserve the allowance, record the visit, then
   * confirm. Returns null when no benefit covers the visit. The member's own
   * pass is not consulted and no pass visit is used.
   *
   * The three steps are separate writes. Whatever fails, the ledger ends up
   * right: a hold whose visit was never recorded is cancelled, and a hold
   * whose visit exists is approved, here or by the reconciler
   * (b2bFunding.reconcileHolds) a few minutes later.
   */
  async function performWithBenefit({ memberId, gym, method, now, meta }) {
    const checkinId = randomUUID();
    let hold = null;
    try {
      hold = await b2bFunding.holdGymVisit({ memberId, gym, checkinId, now, method });
    } catch (err) {
      console.warn('[check-in] B2B benefit evaluation failed, using the member\'s own pass:', err?.message);
      return null;
    }
    if (!hold) return null;

    const row = {
      id: checkinId,
      memberId,
      gymId: gym.id,
      timestamp: now.toISOString(),
      method,
      subscriptionType: 'b2b_benefit',
      passTier: null,
      visitNumberInCycle: null,
      gymTier: gym.tier,
      creditsDeductedTzs: 0,
      visitConsumed: false,                    // no visit taken from a personal pass
      status: CHECKIN_STATUS.VALID,
      subscriptionId: null,
      businessDate: localDay(now),
      source: sourceForMethod(method),
      ...metaColumns(meta)
    };
    try {
      await checkins.insertAsync(row);
    } catch (err) {
      const duplicate = isDuplicateVisit(err) || isDuplicateIntent(err);
      await b2bFunding.cancel({ consumptionId: hold.consumption.id, reason: duplicate ? 'duplicate_scan' : 'checkin_not_recorded' })
        .catch(e => console.warn('[check-in] could not release a B2B hold (the reconciler will):', e?.message));
      // Another scan recorded this visit a moment ago: one visit, one charge.
      const existing = duplicate ? await lostRace(err, { memberId, gymId: gym.id, now, meta }) : null;
      if (existing) return existing;
      // The intent's earlier visit was voided since: final, this intent cannot make another.
      if (isDuplicateIntent(err)) return { ok: false, failure: 'intent_used' };
      throw err;
    }
    recorded(row);
    // The visit is recorded, so the member is in. A confirmation that fails
    // must not turn that into an error; the reconciler approves the hold.
    try {
      await b2bFunding.confirm({ consumptionId: hold.consumption.id });
    } catch (err) {
      console.warn('[check-in] B2B hold not confirmed yet (the reconciler will):', err?.message);
    }
    const c = hold.consumption;
    return {
      ok: true,
      checkin: row,
      visitNumberInCycle: null,
      b2b: {
        consumptionId: c.id,
        organization: hold.organization ?? null,
        program: hold.program ?? null,
        benefit: hold.benefit ?? null,
        grossTzs: c.grossTzs,
        sponsorTzs: c.sponsorTzs,
        beneficiaryTzs: c.beneficiaryTzs,
        remaining: hold.remaining ?? null,
      },
    };
  }

  /**
   * Everything perform() and probe() decide before the sponsor step, read-only. `done` carries a final answer
   * (member/gym missing, a repeat visit today, a gym not yet verified); otherwise the facts validation needs.
   */
  async function assess({ memberId, gymId, now }) {
    const member = await users.findByIdAsync(memberId);
    if (!member) return { done: true, result: { ok: false, failure: 'member_not_found' } };
    // The gym as the database has it now: a suspension or closure made on another server counts at once (R-05).
    const gym = (gyms.findByIdAsync ? await gyms.findByIdAsync(gymId) : null) || gyms.find(g => g.id === gymId);
    if (!gym) return { done: true, result: { ok: false, failure: 'gym_not_found' } };
    // A suspended, closed or not-yet-partner gym takes no visit, by any route and with any QR printed before (R-05).
    // Checked before the same-day repeat below, so a visit made earlier today is not handed back as a new one either.
    const eligibility = await gymGate.check(gym, GYM_PURPOSES.CHECKIN);
    if (!eligibility.allowed) return { done: true, result: gymRefusal(eligibility, { asCheckin: true }) };
    // A suspended account gets no visit by any route: not on its own plan, not on a sponsor's benefit, not as
    // the gym's home trainer, and not as a repeat of a visit made earlier today. Decided here, before any of
    // those are looked at. Refused with the code every client already shows ("plan inactive").
    if (await accountSuspended(member)) return { done: true, result: { ok: false, failure: CHECKIN_FAILURE.SUBSCRIPTION_INACTIVE } };

    const subs = await promoteStarted(await subscriptions.filterAsync(s => s.memberId === memberId), now);
    const sub  = pickSubscriptionForGym(
      subs.filter(s => ['active', 'expired', 'suspended'].includes(s.status)),
      gym,
    );

    const cycleUsage = await usageInCycle(memberId, sub);
    const todays = await todaysCheckins(memberId, now);

    // Idempotency: re-entering the SAME gym on the same EAT day returns the
    // existing record. A different gym still goes through validation, so
    // Basic's one-gym-per-day rule applies and that gym gets its own
    // check-in row (its payout depends on it). A second gym the same day
    // consumes a second visit (classifyVisit), so it needs one left.
    const existingToday = todays.find(c => c.gymId === gymId);
    if (existingToday) {
      return { done: true, result: {
        ok: true,
        ...passVisitsAfter({ sub, homeTrainer: existingToday.subscriptionId !== sub?.id, cycleUsage }),
        checkin: existingToday,
        visitNumberInCycle: existingToday.visitNumberInCycle,
        idempotent: true
      } };
    }

    const homeTrainer = isHomeGymTrainer(memberId, gymId);

    // Until the gym's owner is verified, only the gym's own people get in:
    // its direct members and its home trainers. FitFlex Pass members, and
    // visits a sponsor would pay for through FitFlex, wait for verification.
    // (Same rule as the scanner preview: visitNeedsVerifiedGym.)
    if (gymOpenToPass && visitNeedsVerifiedGym({ subscription: sub, gym, homeTrainer }) && !(await gymOpenToPass(gymId))) {
      return { done: true, result: { ok: false, failure: 'gym_not_verified' } };
    }
    return { done: false, gym, sub, homeTrainer, cycleUsage, todays };
  }

  /** What a member hears with visits_exhausted on an every-gym pass: this gym's level, and what is left elsewhere. */
  function exhausted({ gym, sub, homeTrainer, cycleUsage }) {
    const left = passVisitsAfter({ sub, homeTrainer, cycleUsage });
    return left.passVisits ? { ...left, passLevel: passLevelOf(gym) } : {};
  }
  const withVisit = (usage, row) => {
    const one = cycleUsageOf([row]);
    return { visitsUsedInCycle: usage.visitsUsedInCycle + 1, budgetUsedInCycle: usage.budgetUsedInCycle + one.budgetUsedInCycle };
  };

  /** The member's own entitlement (home trainer, or pass + gym + cap + hours) for this visit. */
  function validateOwn({ gym, sub, homeTrainer, todays, cycleUsage, now }) {
    return homeTrainer
      ? validateTrainerHomeEntry({ gym, now })
      : validateCheckIn({
        subscription: sub,
        gym,
        // Only this subscription's visits today: a company-funded visit or a
        // visit on another membership earlier in the day doesn't make this
        // one a "second gym".
        todaysCheckins: todays.filter(fundedBySubscription(sub)),
        cycleUsage,
        now,
        tierConfig: getTierConfig?.(sub?.tier),
      });
  }

  return {
    homeGymIds,
    isHomeGymTrainer,

    /**
     * Perform a check-in for memberId at gymId, scanned by operator.
     * `meta` ({ intentId, authSessionId, clientMeta }) is the browser check-in's record of how it happened.
     * @returns { ok, failure?, checkin?, visitNumberInCycle? }
     */
    async perform({ memberId, gymId, method = 'gym_scanned', now = new Date(), meta = null }) {
      const a = await assess({ memberId, gymId, now });
      if (a.done) return a.result;
      const { gym, sub, homeTrainer, cycleUsage, todays } = a;

      // The same intent already recorded its visit (a replayed confirm): idempotent, nothing new.
      const replay = await visitForIntent(meta?.intentId);
      if (replay) return replay;

      // A sponsor's B2B benefit pays for the visit before the member's own
      // pass is touched. When none applies (no benefit, wrong gym, allowance
      // used up, anything going wrong) the normal validation below decides,
      // exactly as it always has.
      if (b2bFunding && !homeTrainer && validateTrainerHomeEntry({ gym, now }).ok) {
        const funded = await performWithBenefit({ memberId, gym, method, now, meta });
        if (funded) return funded;
      }

      const result = validateOwn({ gym, sub, homeTrainer, todays, cycleUsage, now });
      // A level that is used up says what the pass still opens.
      if (!result.ok) return result.failure === CHECKIN_FAILURE.VISITS_EXHAUSTED ? { ...result, ...exhausted({ gym, sub, homeTrainer, cycleUsage }) } : result;

      // Log check-in (all 8 BL-015 fields)
      const visitNumber = result.visitConsumed
        ? cycleUsage.visitsUsedInCycle + 1
        : cycleUsage.visitsUsedInCycle;
      const row = {
        id: randomUUID(),
        memberId,
        gymId,
        timestamp: now.toISOString(),
        method,
        // 'platform_pass' | 'direct_sub' | 'roaming_topup' | 'trainer_pass' | 'trainer_home'
        subscriptionType: homeTrainer ? 'trainer_home' : sub.type,
        passTier: homeTrainer ? null : (sub.tier ?? null),
        visitNumberInCycle: Number.isFinite(visitNumber) ? visitNumber : null,
        gymTier: gym.tier,
        creditsDeductedTzs: 0,                 // roaming wired separately
        visitConsumed: !!result.visitConsumed,
        // PASS_ALL_GYMS: the level this visit counted as and the limits it was accepted under, frozen for settlement.
        ...(result.passVisit ? { passVisit: result.passVisit } : {}),
        // Settlement inputs: lifecycle, the member cycle (subscription) this
        // visit was validated against, its EAT day, and how it was recorded.
        status: CHECKIN_STATUS.VALID,
        subscriptionId: homeTrainer ? null : (sub.id ?? null),
        businessDate: localDay(now),
        source: sourceForMethod(method),
        // Custom gym passes: a visit on a pass's own child subscription says which sale and which person it was.
        ...(!homeTrainer && sub?.passPurchaseId ? { passPurchaseId: sub.passPurchaseId, beneficiaryId: sub.passBeneficiaryId ?? null } : {}),
        ...metaColumns(meta)
      };
      try {
        await checkins.insertAsync(row);
      } catch (err) {
        // Another scan recorded this visit a moment ago: return that one.
        const existing = await lostRace(err, { memberId, gymId, now, meta });
        if (existing) return existing;
        // The intent's visit exists but was voided since: a voided visit is final, this intent cannot make another.
        if (isDuplicateIntent(err)) return { ok: false, failure: 'intent_used' };
        throw err;
      }
      recorded(row);
      const usageNow = row.visitConsumed ? withVisit(cycleUsage, row) : cycleUsage;
      return { ok: true, checkin: row, visitNumberInCycle: row.visitNumberInCycle, ...passVisitsAfter({ sub, homeTrainer, cycleUsage: usageNow }) };
    },

    /**
     * Read-only eligibility probe for the browser preview: the same decisions perform() makes, with no write,
     * no B2B hold and no visit consumed. → { ok: false, failure } | { ok: true, alreadyCheckedIn, funding, visitsLeft }
     * (`visitsLeft` is null when the visit is not counted against a cap). On an every-gym pass also { passVisits, passLevel, drops }.
     */
    async probe({ memberId, gymId, now = new Date() }) {
      const a = await assess({ memberId, gymId, now });
      if (a.done) return a.result.ok ? { ok: true, alreadyCheckedIn: true, funding: 'existing', visitsLeft: null } : a.result;
      const { gym, sub, homeTrainer, cycleUsage, todays } = a;
      if (b2bFunding && !homeTrainer && validateTrainerHomeEntry({ gym, now }).ok) {
        let covered = false;
        try { covered = !!(await b2bFunding.wouldCoverGymVisit({ memberId, gym })); } catch { covered = false; }
        if (covered) return { ok: true, alreadyCheckedIn: false, funding: 'sponsor_benefit', visitsLeft: null };
      }
      const result = validateOwn({ gym, sub, homeTrainer, todays, cycleUsage, now });
      if (!result.ok) return result.failure === CHECKIN_FAILURE.VISITS_EXHAUSTED ? { ...result, ...exhausted({ gym, sub, homeTrainer, cycleUsage }) } : result;
      const { passVisits } = passVisitsAfter({ sub, homeTrainer, cycleUsage });
      if (passVisits) {
        const level = passLevelOf(gym);
        return {
          ok: true, alreadyCheckedIn: false, funding: 'pass', visitsLeft: passVisits.levels.find(l => l.level === level).left,
          passVisits, passLevel: level, drops: higherLevelDrops(passVisits, level),
        };
      }
      const cap = homeTrainer ? null : getTierConfig?.(sub?.tier)?.visitCap;
      const visitsLeft = result.visitConsumed && Number.isFinite(cap) ? Math.max(0, cap - cycleUsage.visitsUsedInCycle) : null;
      return { ok: true, alreadyCheckedIn: false, funding: homeTrainer ? 'trainer_home' : 'pass', visitsLeft };
    }
  };
}
