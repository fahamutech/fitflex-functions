// Operator (gym-side) check-in + dashboard service — QR verification without
// consuming a visit, the actual scan-to-checkin flow, recent activity, and
// analytics for the owner/operator Home dashboard.
import { MEMBER_UTC_OFFSET_MINUTES, localDay } from '../shared/member-progress.mjs';
import { withoutDirectoryFields } from '../shared/gym-state.mjs';
import { GYM_PURPOSES, LEGACY_GYM_GATE, gymRefusal } from '../shared/gym-eligibility.mjs';
import { resolveOperatorGymSelection, operatorGymIds } from '../shared/operator-gym-selection.mjs';
import { CHECKIN_STATUS, publicCheckin } from '../shared/checkin-status.mjs';
import { validateCheckIn, pickSubscriptionForGym, validateTrainerHomeEntry, fundedBySubscription, passPlanFor, visitNeedsVerifiedGym, CHECKIN_FAILURE } from '../shared/check-in-rules.mjs';
import { issue as issueQr, verify as verifyQrToken, issueGymQr, verifyGymQr } from '../auth/qr-token.mjs';
import { looksLikePaymentQr } from '../shared/payment-qr.mjs';
import { extractQrPayload } from './web-gym-profile-service.mjs';
import { gymCustomPassesOn } from '../shared/feature-flags.mjs';
import { effectiveSubscriptionStatus } from '../shared/subscription-status.mjs';
import { daysLeft } from '../shared/member-status.mjs';
import { cycleUsageOf, higherLevelDrops, passLevelOf, passVisitSummary } from '../shared/pass-visits.mjs';

function sameEatDate(a, b) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Dar_es_Salaam',
    year: 'numeric', month: '2-digit', day: '2-digit'
  });
  return fmt.format(new Date(a)) === fmt.format(new Date(b));
}

export function createOperatorService({
  users, gyms, subscriptions, checkins, checkInService, publicUserId, settingsService, memberManagement,
  b2bFunding = null,
  settlementSummary = null,
  // (gymId) → boolean: is the gym open to FitFlex Pass / sponsored visitors
  // (owner verified)? The same check the check-in itself makes.
  gymOpenToPass = null,
  // (purchaseIds) → Map id → { name, category }: the custom pass a visit was made with (GYM_CUSTOM_PASSES), one batched lookup.
  passLabels = null,
  // Is this account suspended (itself, or its Person)? (user) → boolean. The same check the check-in itself makes.
  accountSuspended = async (user) => user?.accountStatus === 'suspended',
  // May this gym take a visit / print its entrance QR now? (R-05) Same gate as the check-in.
  gymGate = LEGACY_GYM_GATE,
  // Payment QRs staff linked to a gym (GYM_PAYMENT_QR): { find(scannedText) → { gymId, id } | null }, and the switch.
  paymentQrs = null,
  paymentQrOn = () => false,
}) {
  // B2B lookups must never break scanning: on any error, behave as before.
  const sponsored = async (fn) => {
    if (!b2bFunding) return false;
    try { return !!(await fn(b2bFunding)); } catch (err) { console.warn('[operator] B2B benefit lookup failed:', err?.message); return false; }
  };

  /** Member self-service QR issuance — requires an active subscription, or a sponsor's gym benefit. */
  async function issueMemberQr(memberId) {
    const allSubs = await subscriptions.filterAsync(s => s.memberId === memberId && s.status === 'active');
    const active = allSubs.sort((a, b) => +new Date(b.startedAt) - +new Date(a.startedAt))[0];
    // T5: trainers linked to a gym get in free, so they need a QR without a pass.
    const homeTrainer = (checkInService.homeGymIds?.(memberId) || []).length > 0;
    if (!active && !homeTrainer && !(await sponsored(b => b.hasBenefit({ userId: memberId, serviceType: 'gym_access' })))) {
      return { error: 'active_subscription_required', status: 403 };
    }
    return { qr: issueQr(memberId) };
  }

  /**
   * GYM_CUSTOM_PASSES: what the door may show about a custom pass — its name, category and dates, never the buyer,
   * the other people on it or any contact. Undefined (key omitted) while the flag is off; null for a non-pass holder.
   */
  async function doorPass(sub) {
    if (!passLabels || !gymCustomPassesOn()) return undefined;
    if (!sub?.passPurchaseId) return null;
    const label = (await passLabels([sub.passPurchaseId])).get(sub.passPurchaseId) || {};
    return {
      name: label.name ?? null,
      category: label.category ?? null,
      expiresAt: sub.expiresAt ?? null,
      daysLeft: daysLeft(sub.expiresAt),
      status: effectiveSubscriptionStatus(sub),
    };
  }

  async function verifyQr({ operator, gymId, qrToken }) {
    const claim = verifyQrToken(qrToken);
    if (!claim) return { status: 401, body: { ok: false, failure: 'invalid_or_expired_qr' } };
    const gymSelection = resolveOperatorGymSelection(operator, gymId);
    const operatorGymIdList = gymSelection.ids;
    const gym = gymSelection.ok ? gyms.find(g => g.id === gymSelection.gymId) || null : null;
    if (gymSelection.failure === 'not_your_gym') return { status: 403, body: { error: 'not_your_gym' } };
    const member = await users.findByIdAsync(claim.userId);
    if (!member) return { status: 404, body: { error: 'member_not_found' } };
    const memberSubs = await subscriptions.filterAsync(s => s.memberId === member.id && ['active', 'expired', 'suspended'].includes(s.status));
    const allSubs = memberSubs.filter(s => s.status === 'active');
    const sub = gym
      ? pickSubscriptionForGym(allSubs, gym)
      : allSubs.sort((a, b) => +new Date(b.startedAt) - +new Date(a.startedAt))[0] || null;
    // Who counts as the gym's own member is decided on the same plans the
    // check-in looks at (an expired plan still in its grace period included).
    const checkInSub = gym ? pickSubscriptionForGym(memberSubs, gym) : null;
    let eligible = false;
    let reason = 'no_active_pass';
    let visitsUsed = 0;
    let visitCap = null;
    let everyGym = {};   // PASS_ALL_GYMS: { passVisits, passLevel, drops }
    if (gymSelection.requiresGymSelection) {
      reason = 'select_gym';
    } else if (!gym) {
      return { status: 400, body: { error: 'operator_not_assigned_to_gym' } };
    } else if (!(await gymGate.check(gym, GYM_PURPOSES.CHECKIN)).allowed) {
      // The check-in would refuse a suspended, closed or not-yet-partner gym (R-05): the preview says so first.
      reason = 'gym_not_available';
    } else if (await accountSuspended(member)) {
      // The check-in refuses a suspended account before anything else (check-in-service): the preview says the same.
      reason = CHECKIN_FAILURE.SUBSCRIPTION_INACTIVE;
    } else if (checkInService.isHomeGymTrainer?.(member.id, gym.id)) {
      const validation = validateTrainerHomeEntry({ gym });
      eligible = validation.ok;
      reason = validation.ok ? 'trainer_home_gym' : validation.failure;
    } else if (gymOpenToPass && visitNeedsVerifiedGym({ subscription: checkInSub, gym }) && !(await gymOpenToPass(gym.id))) {
      // The check-in would be refused (check-in-service): say so before staff tap Check in.
      reason = 'gym_not_verified';
    } else if (validateTrainerHomeEntry({ gym }).ok && await sponsored(b => b.wouldCoverGymVisit({ memberId: member.id, gym }))) {
      // Same order as the check-in itself: a sponsor's benefit before the member's own pass.
      eligible = true;
      reason = 'sponsor_benefit';
    } else if (!sub && checkInSub?.passPurchaseId && effectiveSubscriptionStatus(checkInSub) === 'suspended') {
      // A custom pass the owner or buyer has paused: the check-in refuses it as inactive, so the preview says the same (not "no pass").
      reason = 'subscription_inactive';
    } else if (sub) {
      const since = +new Date(sub.cycleStartedAt);
      const own = fundedBySubscription(sub);
      const allCheckins = await checkins.filterAsync(c => c.memberId === member.id && c.visitConsumed && c.status !== CHECKIN_STATUS.VOIDED && +new Date(c.timestamp) >= since && own(c));
      const cycleUsage = cycleUsageOf(allCheckins);
      const tierConfig = settingsService.getTierConfig(sub.tier);
      visitsUsed = cycleUsage.visitsUsedInCycle;
      visitCap = settingsService.visitCapForTier(sub.tier);
      const plan = passPlanFor(sub, tierConfig);
      const passLevel = plan ? passLevelOf(gym) : null;
      if (passLevel) {
        const passVisits = passVisitSummary(plan, cycleUsage);
        everyGym = { passVisits, passLevel, drops: higherLevelDrops(passVisits, passLevel) };
        // Older scanners show visitCap - visitsUsed: the visits left at THIS gym.
        visitCap = visitsUsed + passVisits.levels.find(l => l.level === passLevel).left;
      }
      const now = new Date();
      const allTodaysCheckins = await checkins.filterAsync(c => c.memberId === member.id && sameEatDate(c.timestamp, now) && c.status !== CHECKIN_STATUS.VOIDED && own(c));
      const validation = validateCheckIn({
        subscription: sub,
        gym,
        todaysCheckins: allTodaysCheckins,
        cycleUsage,
        now,
        tierConfig,
      });
      if (validation.ok) {
        eligible = true;
        reason = 'pass_valid';
      } else {
        reason = validation.failure;
      }
    }
    const passInfo = await doorPass(sub || checkInSub);
    return {
      status: 200,
      body: {
        ok: true,
        member: { id: member.id, publicId: await publicUserId(member), userCode: await publicUserId(member), photoUrl: member.photoUrl },
        subscription: sub ? { tier: sub.tier, status: sub.status } : (reason === 'subscription_inactive' && checkInSub?.passPurchaseId ? { tier: null, status: 'suspended' } : null),
        ...(passInfo !== undefined ? { pass: passInfo } : {}),
        gym: gym ? { id: gym.id, name: gym.name, tier: gym.tier } : null,
        requiresGymSelection: !gym && operatorGymIdList.length > 1,
        eligible,
        reason,
        visitsUsed,
        visitCap,
        ...everyGym,
      },
    };
  }

  async function checkIn({ operator, gymId, qrToken }) {
    const claim = verifyQrToken(qrToken);
    if (!claim) return { status: 401, body: { ok: false, failure: 'invalid_or_expired_qr' } };
    const gymSelection = resolveOperatorGymSelection(operator, gymId);
    if (gymSelection.requiresGymSelection) return { status: 400, body: { ok: false, failure: 'gym_required' } };
    if (gymSelection.failure === 'not_your_gym') return { status: 403, body: { error: 'not_your_gym' } };
    const gym = gymSelection.ok ? gyms.find(g => g.id === gymSelection.gymId) || null : null;
    if (!gym) return { status: 400, body: { error: 'operator_not_assigned_to_gym' } };

    const { b2b, ...result } = await checkInService.perform({ memberId: claim.userId, gymId: gym.id, method: 'gym_scanned' });
    if (!result.ok) return { status: 409, body: result };
    const passInfo = result.checkin?.passPurchaseId
      ? await doorPass(await subscriptions.findByIdAsync(result.checkin.subscriptionId))
      : await doorPass(null);
    return {
      status: 200,
      body: {
        ...result,
        ...(passInfo !== undefined ? { pass: passInfo } : {}),
        // true when the scan repeated a visit already recorded today at this gym (no new visit used);
        // always present so the scanner can show "already checked in" without guessing.
        idempotent: result.idempotent === true,
        // Gym staff learn that a sponsor covers the visit, not who the sponsor is or what it pays.
        ...(b2b ? { b2b: { covered: true } } : {}),
        checkin: result.checkin
          ? { ...publicCheckin(result.checkin), memberPublicId: await publicUserId(claim.userId) }
          : result.checkin,
      },
    };
  }

  /**
   * GYM_CUSTOM_PASSES: `pass: { name, category } | null` on each row, from ONE lookup of the page's purchase ids.
   * Null for every visit that was not made with a custom pass. Off: no key is added.
   */
  async function attachPass(list) {
    if (!passLabels || !gymCustomPassesOn()) return;
    const labels = await passLabels(list.map(c => c.passPurchaseId));
    for (const c of list) c.pass = (c.passPurchaseId && labels.get(c.passPurchaseId)) || null;
  }

  async function recentCheckIns(operator) {
    const ids = operatorGymIds(operator);
    const allCheckins = await checkins.filterAsync(c => ids.includes(c.gymId));
    const list = allCheckins
      .sort((a, b) => +new Date(b.timestamp) - +new Date(a.timestamp))
      .slice(0, 50)
      .map(c => ({ ...publicCheckin(c), memberId: c.memberId }));
    for (let i = 0; i < list.length; i++) {
      list[i].memberPublicId = await publicUserId(list[i].memberId);
      list[i].memberPhone = null;
      list[i].memberEmail = null;
    }
    await attachPass(list);
    return list;
  }

  /**
   * @param {{ operator: Object, query?: Object, includeSettlement?: boolean }} args
   *   includeSettlement: the caller may see what FitFlex pays the gym (the
   *   owner, or staff with the payments permission).
   */
  async function dashboard({ operator, query, includeSettlement = false }) {
    const ownedGymIds = operator?.gymIds || (operator?.gymId ? [operator.gymId] : []);
    const ownedGyms = [];
    for (const id of ownedGymIds) {
      const gym = await gyms.findByIdAsync(id);
      if (gym) ownedGyms.push(gym);
    }
    const requestedGymId = query?.gymId ? String(query.gymId) : null;
    const gym = (requestedGymId && ownedGymIds.includes(requestedGymId)
      ? await gyms.findByIdAsync(requestedGymId)
      : ownedGyms[0]) || null;
    if (!gym) return { error: 'gym_not_found', status: 404 };

    const now = new Date();
    const today = localDay(now); // the gym's day (Dar es Salaam), the same as on the Members screen
    // Days on this dashboard are Dar es Salaam days, like "today" above: "this month" starts at midnight on the 1st
    // there, and a picked period runs from 00:00 on its first day to 23:59:59 on its last, in that time.
    const localTime = (day, clock) => new Date(Date.parse(`${day}T${clock}Z`) - MEMBER_UTC_OFFSET_MINUTES * 60_000);
    const startOfLocalMonth = localTime(`${today.slice(0, 7)}-01`, '00:00:00');
    const periodStart = query?.periodStart
      ? localTime(String(query.periodStart).slice(0, 10), '00:00:00')
      : startOfLocalMonth;
    const periodEnd = query?.periodEnd
      ? localTime(String(query.periodEnd).slice(0, 10), '23:59:59')
      : now;
    const memberType = ['all', 'direct', 'fitflex'].includes(String(query?.memberType || ''))
      ? String(query.memberType)
      : 'all';
    const inPeriod = c => {
      const t = +new Date(c.timestamp);
      return t >= +periodStart && t <= +periodEnd;
    };
    const isFitFlexVisit = c => ['platform_pass', 'roaming_topup', 'b2b_benefit'].includes(c.subscriptionType);
    const isDirectVisit = c => !isFitFlexVisit(c);
    const matchesMemberType = c => memberType === 'all' || (memberType === 'fitflex' ? isFitFlexVisit(c) : isDirectVisit(c));
    const allCheckins = await checkins.allAsync();
    const selectedGymPeriodCheckins = allCheckins.filter(c => c.gymId === gym.id && inPeriod(c));
    const selectedGymFilteredCheckins = selectedGymPeriodCheckins.filter(matchesMemberType);
    const ownedPeriodCheckins = allCheckins.filter(c => ownedGymIds.includes(c.gymId) && inPeriod(c));
    const ownedFilteredCheckins = ownedPeriodCheckins.filter(matchesMemberType);
    const unique = rows => new Set(rows.map(c => c.memberId).filter(Boolean)).size;
    // GYM_CUSTOM_PASSES: visits made with a custom pass (never voided), from the same rows. Off: no new keys.
    const withPass = gymCustomPassesOn();
    const isPassVisit = c => Boolean(c.passPurchaseId) && c.status !== CHECKIN_STATUS.VOIDED;
    const passFields = rows => (withPass ? { passVisits: rows.filter(isPassVisit).length, passMembers: unique(rows.filter(isPassVisit)) } : {});

    // ── Previous period (same duration, immediately before current period) ──
    const periodDurationMs = +periodEnd - +periodStart;
    const prevPeriodEnd = new Date(+periodStart - 1); // 1 ms before current start
    const prevPeriodStart = new Date(+prevPeriodEnd - periodDurationMs);
    const inPrevPeriod = c => {
      const t = +new Date(c.timestamp);
      return t >= +prevPeriodStart && t <= +prevPeriodEnd;
    };
    const selectedGymPrevCheckins = allCheckins.filter(c => c.gymId === gym.id && inPrevPeriod(c));
    const selectedGymPrevFiltered = selectedGymPrevCheckins.filter(matchesMemberType);

    // ── Time-series chart data: split period into up to 5 equal buckets ──
    const BUCKETS = 5;
    const bucketMs = Math.max(Math.floor(periodDurationMs / BUCKETS), 1);
    const chartSeries = Array.from({ length: BUCKETS }, (_, i) => {
      const bucketStart = new Date(+periodStart + i * bucketMs);
      const bucketEnd = new Date(Math.min(+periodStart + (i + 1) * bucketMs - 1, +periodEnd));
      const inBucket = c => {
        const t = +new Date(c.timestamp);
        return t >= +bucketStart && t <= +bucketEnd && c.gymId === gym.id;
      };
      const bucketRows = selectedGymPeriodCheckins.filter(inBucket);
      const bucketDay = localDay(bucketStart);
      const label = `${Number(bucketDay.slice(5, 7))}/${Number(bucketDay.slice(8, 10))}`;
      return {
        label,
        direct: unique(bucketRows.filter(isDirectVisit)),
        fitflex: unique(bucketRows.filter(isFitFlexVisit)),
      };
    });

    const todayCount = allCheckins.filter(c => c.gymId === gym.id && localDay(c.timestamp) === today).length;
    const monthVisits = allCheckins.filter(c => c.gymId === gym.id && +new Date(c.timestamp) >= +startOfLocalMonth && isFitFlexVisit(c)).length;
    const gymSummaries = ownedGyms.map(g => {
      const rows = ownedPeriodCheckins.filter(c => c.gymId === g.id);
      const fitflexRows = rows.filter(isFitFlexVisit);
      const directRows = rows.filter(isDirectVisit);
      return {
        gymId: g.id,
        gymName: g.name,
        tier: g.tier,
        totalVisits: rows.length,
        uniqueMembers: unique(rows),
        directVisits: directRows.length,
        directMembers: unique(directRows),
        fitflexVisits: fitflexRows.length,
        fitflexMembers: unique(fitflexRows),
        ...passFields(rows),
      };
    });
    // What FitFlex pays this gym, from the settlement engine. A failure
    // here must not take the dashboard down.
    let settlement = null;
    if (includeSettlement && settlementSummary) {
      try {
        settlement = await settlementSummary({ owner: operator, gymId: gym.id });
      } catch (err) {
        console.warn('[operator] settlement summary failed:', err?.message);
      }
    }

    // Real registered-member count for the selected gym (independent of the
    // period/date filters above) — backs the Home dashboard "Total Members" card.
    const memberStats = await memberManagement.getMemberStats({ owner: operator, gymId: gym.id });

    return {
      gym: withoutDirectoryFields(gym),
      gyms: ownedGyms.map(withoutDirectoryFields),
      todayCount,
      monthVisits,
      periodStart: localDay(periodStart),
      periodEnd: localDay(periodEnd),
      memberType,
      totalMembers: memberStats.totalMembers,
      activeTodayMembers: memberStats.activeToday,
      expiringSoonMembers: memberStats.expiringSoon,
      periodVisits: selectedGymFilteredCheckins.length,
      periodMembers: unique(selectedGymFilteredCheckins),
      prevPeriodVisits: selectedGymPrevFiltered.length,
      prevPeriodMembers: unique(selectedGymPrevFiltered),
      directVisits: selectedGymPeriodCheckins.filter(isDirectVisit).length,
      directMembers: unique(selectedGymPeriodCheckins.filter(isDirectVisit)),
      fitflexVisits: selectedGymPeriodCheckins.filter(isFitFlexVisit).length,
      fitflexMembers: unique(selectedGymPeriodCheckins.filter(isFitFlexVisit)),
      ...passFields(selectedGymPeriodCheckins),
      overall: {
        gymCount: ownedGyms.length,
        totalVisits: ownedFilteredCheckins.length,
        uniqueMembers: unique(ownedFilteredCheckins),
        directVisits: ownedPeriodCheckins.filter(isDirectVisit).length,
        directMembers: unique(ownedPeriodCheckins.filter(isDirectVisit)),
        fitflexVisits: ownedPeriodCheckins.filter(isFitFlexVisit).length,
        fitflexMembers: unique(ownedPeriodCheckins.filter(isFitFlexVisit)),
        ...passFields(ownedPeriodCheckins),
      },
      gymSummaries,
      settlement,
      chartSeries,
    };
  }

  /**
   * Member-scans-gym mode (Tech Brief §5): the member scans the static QR
   * posted at the entrance. Same BL-012 validation and logging as a staff
   * scan, recorded as method 'member_scanned'. With `preview`, nothing is
   * recorded: only what the visit would do (check-in-service probe).
   */
  async function memberScanGym({ memberId, gymQr, preview = false, confirmGymId = null }) {
    if (paymentQrOn() && looksLikePaymentQr(gymQr)) return memberScanPaymentQr({ memberId, qr: gymQr, preview, confirmGymId });
    // The signed payload itself (printed before) or the https URL carrying it as ?q= (web QR). Old codes keep working.
    const claim = verifyGymQr(extractQrPayload(gymQr));
    if (!claim) return { status: 400, body: { ok: false, failure: 'invalid_gym_qr' } };
    const gym = gyms.find(g => g.id === claim.gymId);
    if (!gym) return { status: 404, body: { ok: false, failure: 'gym_not_found' } };
    return preview ? previewVisit({ memberId, gym }) : recordVisit({ memberId, gym });
  }

  const shortGym = gym => ({ id: gym.id, name: gym.name, tier: gym.tier });

  async function previewVisit({ memberId, gym, extra = {} }) {
    const seen = await checkInService.probe({ memberId, gymId: gym.id });
    return { status: seen.ok ? 200 : 409, body: { ...seen, preview: true, gym: { ...shortGym(gym), ...extra } } };
  }

  async function recordVisit({ memberId, gym, meta }) {
    const performed = await checkInService.perform({ memberId, gymId: gym.id, method: 'member_scanned', ...(meta ? { meta } : {}) });
    // An idempotent repeat can return a web check-in row: strip its bookkeeping like every other response.
    const result = performed.checkin ? { ...performed, checkin: publicCheckin(performed.checkin) } : performed;
    return { status: result.ok ? 200 : 409, body: { ...result, gym: shortGym(gym) } };
  }

  /**
   * GYM_PAYMENT_QR: the member scanned the payment QR on the gym's counter. It says which gym it was linked to, not where
   * the member is, and it can be moved or copied, so a visit is recorded only for a gym the member has seen and named back:
   * preview first ({ gym with its place }), then the same scan with confirmGymId. Every check-in rule stays the same.
   */
  async function memberScanPaymentQr({ memberId, qr, preview, confirmGymId }) {
    const link = await paymentQrs.find(qr);
    const gym = link && ((await gyms.findByIdAsync?.(link.gymId)) || gyms.find(g => g.id === link.gymId));
    if (!gym) return { status: 404, body: { ok: false, failure: 'payment_qr_unknown' } };
    if (preview) {
      const lat = Number.parseFloat(gym.coordinates?.lat); const lng = Number.parseFloat(gym.coordinates?.lng);
      return previewVisit({ memberId, gym, extra: { location: gym.location ?? null, coordinates: Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null } });
    }
    if (confirmGymId !== gym.id) return { status: 409, body: { ok: false, failure: 'confirm_gym', gym: shortGym(gym) } };
    return recordVisit({ memberId, gym, meta: { clientMeta: { channel: 'app', code: 'payment_qr', paymentQrId: link.id } } });
  }

  /** The printable entrance QR for a gym the operator manages (or any gym, for admins). */
  async function gymEntranceQr({ operator, gymId, isAdmin = false }) {
    const gym = (await gyms.findByIdAsync?.(gymId)) || gyms.find(g => g.id === gymId);
    if (!gym) return { status: 404, body: { error: 'gym_not_found' } };
    if (!isAdmin && !operatorGymIds(operator).includes(gym.id)) return { status: 403, body: { error: 'not_your_gym' } };
    // No entrance QR for a gym that cannot take visits, admins included (R-05). One printed before still refuses at scan time.
    const eligibility = await gymGate.check(gym, GYM_PURPOSES.ENTRANCE_QR);
    if (!eligibility.allowed) {
      const { status, ...body } = gymRefusal(eligibility);
      return { status, body };
    }
    const payload = issueGymQr(gym.id);
    // The URL form for the printed web QR, only once the permanent portal host is set (PORTAL_PUBLIC_URL).
    const base = String(process.env.PORTAL_PUBLIC_URL || '').trim().replace(/\/+$/, '');
    return { status: 200, body: { gymId: gym.id, gymName: gym.name, payload, ...(base ? { webUrl: `${base}/g/?q=${encodeURIComponent(payload)}` } : {}) } };
  }

  return { issueMemberQr, verifyQr, checkIn, recentCheckIns, dashboard, memberScanGym, gymEntranceQr };
}
