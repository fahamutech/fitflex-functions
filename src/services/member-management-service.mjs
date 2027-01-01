// Member-management service — owner-facing member CRUD + analytics.
// Pure DI: receives store collections + helpers via the factory, no direct imports of infra.
// Backs the Gym Owner app "Members Management Flow".

import { GYM_PURPOSES, LEGACY_GYM_GATE, gymRefusal } from '../shared/gym-eligibility.mjs';
import { strictGymScopeOn } from '../shared/feature-flags.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { effectiveSubscriptionStatus } from '../shared/subscription-status.mjs';
import {
  FITFLEX_VISIT_TYPES, daysLeft, directMembershipStatus, latestDirectSubscription, latestDirectSubscriptionsByMember, ownerGymIds,
} from '../shared/member-status.mjs';
import { toSessionUser } from '../shared/session-user.mjs';
import { normalizeEmail, sameEmail } from '../shared/identifiers.mjs';
import { CHECKIN_STATUS, CHECKIN_SOURCE, currentStatus, isDuplicateVisit, publicCheckin } from '../shared/checkin-status.mjs';
import { maskContact } from '../shared/gym-pass-rules.mjs';
import { MEMBER_UTC_OFFSET_MINUTES, addDays, localDay, weekStart } from '../shared/member-progress.mjs';

/** A renewal's client reference: 8 to 100 letters, digits, `_` or `-` (a UUID fits). */
const RENEW_REF_RE = /^[A-Za-z0-9_-]{8,100}$/;

export function createMemberManagementService({
  usernames = null,
  users,
  gyms,
  subscriptions,
  checkins,
  paymentRequests,
  publicUserId,
  // A membership started or was renewed here (lifecycle automations).
  onMembershipActivated = async () => {},
  // A visit the owner recorded by hand (Programmes B3, PD-6). Fire-and-forget: never fails the visit.
  onManualVisit = async () => {},
  // May this gym sell a plan at the desk / record a visit now? (R-05, Phase 1 gate) Default: its status is 'active'.
  gymGate = LEGACY_GYM_GATE,
  initFirebaseAdmin,
  getAdminAuth,
}) {
  // ── helpers ──────────────────────────────────────────────────────────────
  const ownerGymIdsOf = ownerGymIds;
  // The gym as the database has it now (a suspension made elsewhere counts at once), else the in-memory copy.
  const gymFresh = async (id) => (id ? ((await gyms.findByIdAsync?.(id)) || gyms.find((g) => g.id === id) || null) : null);

  const toIso = (dateStr) => {
    if (!dateStr) return null;
    const s = String(dateStr);
    return s.length <= 10 ? new Date(`${s}T00:00:00.000Z`).toISOString() : new Date(s).toISOString();
  };

  // The instant a gym day ("YYYY-MM-DD", Dar es Salaam) begins. Weeks, months, years and streaks are counted in
  // gym days, as "today" is: a visit at 01:00 on the 1st belongs to the new month, not the old one.
  const startOfLocalDay = (day) => new Date(Date.parse(`${day}T00:00:00Z`) - MEMBER_UTC_OFFSET_MINUTES * 60_000);

  async function latestDirectSub(memberId, gymIds) {
    return latestDirectSubscription(await subscriptions.filterAsync((s) => s.memberId === memberId), gymIds);
  }

  /**
   * A member's payments that belong to the owner's gyms: memberships at
   * those gyms. Their FitFlex pass, trainer sessions and payments to other
   * gyms are theirs and those businesses', not this gym's (audit S1).
   */
  async function gymPayments(memberId, gymIds) {
    const own = new Set((await subscriptions.filterAsync((x) =>
      x.memberId === memberId && x.type === 'direct_sub' && gymIds.includes(x.homeGymId))).map((x) => x.id));
    return paymentRequests.filterAsync((p) => p.memberId === memberId && own.has(p.subscriptionId));
  }

  async function ownerCheckinsFor(memberId, gymIds) {
    const rows = (await checkins.filterAsync((c) => c.memberId === memberId && gymIds.includes(c.gymId))).map(publicCheckin);
    return rows.sort((a, b) => +new Date(b.timestamp) - +new Date(a.timestamp));
  }

  // "Today" is the gym's day (Dar es Salaam), as on the check-in itself: a visit at 01:00 belongs to that morning.
  async function hasCheckinToday(memberId, gymIds, now) {
    const today = localDay(now);
    const rows = await checkins.filterAsync(
      (c) => c.memberId === memberId && gymIds.includes(c.gymId) && localDay(c.timestamp) === today,
    );
    return rows.length > 0;
  }

  async function statusForDirect(member, sub, gymIds, now) {
    const status = directMembershipStatus({ accountStatus: member.accountStatus, sub, now });
    if (status === 'suspended') return status;
    if (await hasCheckinToday(member.id, gymIds, now)) return 'checked_in';
    return status;
  }

  async function statusForRoaming(member, gymIds, now) {
    if (member.accountStatus === 'suspended') return 'suspended';
    if (await hasCheckinToday(member.id, gymIds, now)) return 'checked_in';
    return 'active';
  }

  function computeStreak(sortedDesc, now) {
    const days = new Set(sortedDesc.map((c) => localDay(c.timestamp)));
    let cursor = localDay(now);
    if (!days.has(cursor)) {
      cursor = addDays(cursor, -1);
      if (!days.has(cursor)) return 0;
    }
    let streak = 0;
    while (days.has(cursor)) {
      streak += 1;
      cursor = addDays(cursor, -1);
    }
    return streak;
  }

  /** { username } for a partner view, or nothing when there is none (or the feature is off). */
  async function usernameField(userId) {
    const handle = await usernames?.handleOf(userId);
    return handle ? { username: handle } : {};
  }

  async function buildRow(member, memberType, sub, gymIds, now) {
    const status = memberType === 'direct'
      ? await statusForDirect(member, sub, gymIds, now)
      : await statusForRoaming(member, gymIds, now);
    const recent = await ownerCheckinsFor(member.id, gymIds);
    // A custom gym pass (GYM_CUSTOM_PASSES) attaches a person without their consent: until they have made one valid
    // visit at this gym the owner sees neither their full number nor their photo. Rows without a pass are unchanged.
    const hidden = Boolean(sub?.passPurchaseId) && !recent.some((c) => currentStatus(c) === CHECKIN_STATUS.VALID);
    return {
      id: member.id,
      publicId: await publicUserId(member, 'member'),
      displayName: member.displayName || null,
      ...(await usernameField(member.id)),
      phone: hidden ? maskContact('phone', member.phone) : (member.phone || null),
      photoUrl: hidden ? null : (member.photoUrl || null),
      memberType,
      tier: sub?.tier || null,
      status,
      lastCheckinAt: recent[0]?.timestamp || null,
      startDate: sub?.startedAt || null,
      expiresAt: sub?.expiresAt || null,
      daysLeft: sub ? daysLeft(sub.expiresAt, now) : null,
    };
  }

  async function membershipOwnership(memberId, gymIds) {
    const sub = await latestDirectSub(memberId, gymIds);
    const ownerCheckins = await checkins.filterAsync((c) => c.memberId === memberId && gymIds.includes(c.gymId));
    const hasOwnerCheckin = ownerCheckins.length > 0;
    return { sub, owns: Boolean(sub) || hasOwnerCheckin };
  }

  // Resolves the [start, end] window (end may be null = open-ended) for a named
  // period preset or an explicit custom from/to range. `to` is inclusive (EOD).
  function periodRange(period, from, to, now) {
    const today = localDay(now);
    if (period === 'week') {
      return { start: startOfLocalDay(weekStart(today)), end: null }; // Monday
    }
    if (period === 'year') {
      return { start: startOfLocalDay(`${today.slice(0, 4)}-01-01`), end: null };
    }
    if (period === 'custom') {
      return customRange(from, to);
    }
    // default: this month
    return { start: startOfLocalDay(`${today.slice(0, 7)}-01`), end: null };
  }

  function customRange(from, to) {
    const start = from ? new Date(toIso(from)) : null;
    const end = to
      ? new Date(String(to).length <= 10 ? `${to}T23:59:59.999Z` : to)
      : null;
    return { start, end };
  }

  function inWindow(ts, start, end) {
    const t = +new Date(ts);
    if (start && t < +start) return false;
    if (end && t > +end) return false;
    return true;
  }

  function paginate(rows, query) {
    const total = rows.length;
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 20, 1), 100);
    const offset = Math.max(parseInt(query.cursor, 10) || 0, 0);
    const items = rows.slice(offset, offset + limit);
    const nextCursor = offset + limit < total ? offset + limit : null;
    return { items, total, nextCursor };
  }

  // ── use-cases ──────────────────────────────────────────────────────────────
  async function createMember({ owner, body }) {
    const gymIds = ownerGymIdsOf(owner);
    if (gymIds.length === 0) return { error: 'owner_has_no_gyms', status: 400 };

    const { displayName, email: rawEmail, phone, gymId, paidAmount, durationUnit, startDate, endDate, tier, initialPassword } = body || {};
    const email = normalizeEmail(rawEmail);
    if (!displayName?.trim()) return { error: 'displayName_required', status: 400 };
    if (!email && !phone?.trim()) return { error: 'email_or_phone_required', status: 400 };
    if (!['D', 'W', 'M'].includes(durationUnit)) return { error: 'durationUnit_must_be_D_W_or_M', status: 400 };
    if (!startDate || !endDate) return { error: 'startDate_and_endDate_required', status: 400 };
    // B2: optional login credential for the member.
    if (initialPassword != null && String(initialPassword).length > 0) {
      if (String(initialPassword).length < 6) return { error: 'initialPassword_too_short', status: 400 };
      if (!email?.trim()) return { error: 'email_required_for_credentials', status: 400 };
    }

    // FBS-1.0b C (STRICT_GYM_SCOPE): a gym that is not the caller's is refused instead of replaced by their first gym.
    if (gymId && !gymIds.includes(gymId) && strictGymScopeOn()) return { error: 'not_your_gym', status: 403 };
    const assignedGymId = gymId && gymIds.includes(gymId) ? gymId : gymIds[0];
    // A suspended, closed or not-yet-partner gym sells no plan at the desk either; checked before anything is written.
    const saleGate = await gymGate.check(await gymFresh(assignedGymId), GYM_PURPOSES.DESK_SALE);
    if (!saleGate.allowed) return gymRefusal(saleGate);
    if (email) {
      const existing = await users.findAsync((u) => sameEmail(u.email, email) && u.userType === 'member');
      if (existing) return { error: 'email_already_registered', status: 409 };
    }

    // B2: create the Firebase login before persisting so the member row can
    // carry the linked firebaseUid. A Firebase outage must not block
    // registration — the owner can retry the credential later.
    let firebaseUid = null;
    let credentialCreated = false;
    if (initialPassword && email?.trim() && initFirebaseAdmin && getAdminAuth) {
      try {
        initFirebaseAdmin();
        const fbUser = await getAdminAuth().createUser({
          email: email.trim(),
          password: String(initialPassword),
          displayName: displayName.trim(),
        });
        firebaseUid = fbUser.uid;
        credentialCreated = true;
      } catch (fbErr) {
        console.warn('[owner-members] Firebase credential creation failed:', fbErr?.message);
      }
    }

    const memberId = `usr_${randomUUID().slice(0, 8)}`;
    const member = await registerMember({ id: memberId, displayName, email, phone, firebaseUid });

    const { subscription: sub, payment } = await activateDirectMembership({
      memberId, gymId: assignedGymId, tier, startDate, endDate, paidAmount,
    });

    return { member: toSessionUser(member), subscription: sub, payment, credentialCreated };
  }

  /** A new member's account, made by their gym. Shared by the desk form above and a pass sold in the owner's book. */
  async function registerMember({ id, displayName, email = null, phone = null, firebaseUid = null }) {
    const member = {
      id, displayName: displayName.trim(), email, phone: phone?.trim() || null, firebaseUid, userType: 'member',
      accountStatus: 'active', approvalStatus: 'approved', onboardingCompleted: true, createdAt: new Date().toISOString(),
    };
    await users.upsertAsync((u) => u.id === id, member);
    return member;
  }

  /**
   * A direct plan for `memberId` at `gymId`, with its desk payment if one was
   * taken. Shared by the desk sale above and by an accepted member invitation
   * (Identity V2 · I6), so both create exactly the same records.
   */
  async function activateDirectMembership({ memberId, gymId, tier, startDate, endDate, paidAmount, paidAt = null, paymentId = null }) {
    const nowIso = new Date().toISOString();
    const startIso = toIso(startDate);
    const endIso = toIso(endDate);
    const sub = {
      id: `sub_${randomUUID().slice(0, 8)}`,
      memberId,
      homeGymId: gymId,
      tier: tier || 'basic',
      type: 'direct_sub',
      status: 'active',
      startedAt: startIso,
      cycleStartedAt: startIso,
      renewsAt: endIso,
      expiresAt: endIso,
      createdAt: nowIso,
    };
    await subscriptions.insertAsync(sub);
    try { await onMembershipActivated(sub); } catch { /* best-effort */ }

    let payment = null;
    if (paidAmount && Number(paidAmount) > 0) {
      const paidIso = paidAt ? toIso(paidAt) : nowIso;
      payment = {
        id: paymentId || `pay_${randomUUID().slice(0, 8)}`,
        memberId,
        subscriptionId: sub.id,
        tier: tier || 'basic',
        amountTzs: Number(paidAmount),
        status: 'approved',
        provider: 'admin_manual',
        requestedAt: paidIso,
        decidedAt: paidIso,
      };
      await paymentRequests.insertAsync(payment);
    }
    return { subscription: sub, payment };
  }

  // Resolves the effective gym scope for a members/stats query: a single
  // owned gym when `requestedGymId` is provided and owned, otherwise every
  // gym the owner has (aggregate view).
  function scopedGymIds(owner, requestedGymId) {
    const ownedGymIds = ownerGymIdsOf(owner);
    const gymId = requestedGymId ? String(requestedGymId) : null;
    // FBS-1.0b C (STRICT_GYM_SCOPE): null = a gym that is not the caller's was asked for (the caller refuses).
    if (gymId && !ownedGymIds.includes(gymId) && strictGymScopeOn()) return null;
    return gymId && ownedGymIds.includes(gymId) ? [gymId] : ownedGymIds;
  }

  // Builds the member rows + summary stats for a given gym scope. Shared by
  // [listMembers] (owner Members screen) and [getMemberStats] (owner Home
  // dashboard "total members" card) so the two never disagree.
  async function computeRowsAndStats(gymIds, now) {
    if (gymIds.length === 0) {
      return { rows: [], stats: { totalMembers: 0, activeToday: 0, expiringSoon: 0 } };
    }

    const directByMember = latestDirectSubscriptionsByMember(
      await subscriptions.filterAsync((x) => x.type === 'direct_sub' && gymIds.includes(x.homeGymId)),
      gymIds,
    );

    const roamingCheckins = await checkins.filterAsync((c) => gymIds.includes(c.gymId) && FITFLEX_VISIT_TYPES.includes(c.subscriptionType));
    const roamingMemberIds = new Set(
      roamingCheckins
        .map((c) => c.memberId)
        .filter((id) => id && !directByMember.has(id)),
    );

    const rows = [];
    for (const [memberId, sub] of directByMember) {
      const member = await users.findByIdAsync(memberId);
      if (member) rows.push(await buildRow(member, 'direct', sub, gymIds, now));
    }
    for (const memberId of roamingMemberIds) {
      const member = await users.findByIdAsync(memberId);
      if (member) rows.push(await buildRow(member, 'fitflex', null, gymIds, now));
    }

    const stats = {
      totalMembers: rows.length,
      activeToday: rows.filter((r) => r.status === 'checked_in').length,
      expiringSoon: rows.filter((r) => r.status === 'expiring_soon').length,
    };
    return { rows, stats };
  }

  async function listMembers({ owner, query = {} }) {
    const gymIds = scopedGymIds(owner, query.gymId);
    if (!gymIds) return { error: 'not_your_gym', status: 403 };
    const now = new Date();
    const { rows, stats } = await computeRowsAndStats(gymIds, now);

    let filtered = rows;
    const memberType = query.memberType;
    if (memberType === 'direct') filtered = filtered.filter((r) => r.memberType === 'direct');
    else if (memberType === 'fitflex') filtered = filtered.filter((r) => r.memberType === 'fitflex');

    const status = query.status;
    if (status && status !== 'all') filtered = filtered.filter((r) => r.status === status);

    const search = String(query.search || '').trim().toLowerCase();
    if (search) {
      filtered = filtered.filter((r) =>
        (r.displayName || '').toLowerCase().includes(search) ||
        (r.phone || '').toLowerCase().includes(search) ||
        (r.publicId || '').toLowerCase().includes(search));
    }

    filtered.sort((a, b) => (+new Date(b.lastCheckinAt || 0)) - (+new Date(a.lastCheckinAt || 0)));
    return { members: filtered, stats };
  }

  // Gym-scoped member stats only (no row list) — used by the owner Home
  // dashboard to show the gym's real registered member count, independent
  // of the analytics date-range/period filters.
  async function getMemberStats({ owner, gymId }) {
    const gymIds = scopedGymIds(owner, gymId);
    if (!gymIds) return { error: 'not_your_gym', status: 403 };
    const { stats } = await computeRowsAndStats(gymIds, new Date());
    return stats;
  }

  async function getMemberDetail({ owner, memberId }) {
    const gymIds = ownerGymIdsOf(owner);
    const member = await users.findByIdAsync(memberId);
    if (!member) return { error: 'member_not_found', status: 404 };

    const { sub, owns } = await membershipOwnership(memberId, gymIds);
    if (!owns) return { error: 'not_your_member', status: 403 };

    const now = new Date();
    const memberType = sub ? 'direct' : 'fitflex';
    const status = sub ? await statusForDirect(member, sub, gymIds, now) : await statusForRoaming(member, gymIds, now);

    const sorted = await ownerCheckinsFor(memberId, gymIds);
    // Same rule as the Members list: a person attached by a custom pass stays masked until a first valid visit here.
    const hidden = Boolean(sub?.passPurchaseId) && !sorted.some((c) => currentStatus(c) === CHECKIN_STATUS.VALID);
    const recentCheckins = sorted.slice(0, 10).map((c) => {
      const gym = gyms.find((g) => g.id === c.gymId);
      return { id: c.id, timestamp: c.timestamp, gymId: c.gymId, gymName: gym?.name || null };
    });

    const startMonth = startOfLocalDay(`${localDay(now).slice(0, 7)}-01`);
    const visits = sorted.filter((c) => +new Date(c.timestamp) >= +startMonth).length;

    const allPayments = await gymPayments(memberId, gymIds);
    const paymentHistory = allPayments
      .sort((a, b) => +new Date(b.requestedAt) - +new Date(a.requestedAt))
      .map((p) => ({
        id: p.id,
        amountTzs: p.amountTzs,
        tier: p.tier,
        status: p.status,
        requestedAt: p.requestedAt,
      }));

    return {
      detail: {
        id: member.id,
        publicId: await publicUserId(member, 'member'),
        displayName: member.displayName || null,
        ...(await usernameField(member.id)),
        email: hidden ? maskContact('email', member.email) : (member.email || null),
        phone: hidden ? maskContact('phone', member.phone) : (member.phone || null),
        photoUrl: hidden ? null : (member.photoUrl || null),
        memberType,
        status,
        accountStatus: member.accountStatus || 'active',
        joinedAt: member.createdAt || null,
        checkInSummary: {
          visits,
          lastCheckinAt: sorted[0]?.timestamp || null,
          streakDays: computeStreak(sorted, now),
        },
        plan: sub
          ? {
              tier: sub.tier,
              startDate: sub.startedAt,
              expiresAt: sub.expiresAt,
              daysLeft: daysLeft(sub.expiresAt, now),
              status: sub.status,
            }
          : null,
        recentCheckins,
        paymentHistory,
      },
    };
  }

  async function getCheckInSummary({ owner, memberId, period = 'month', from, to }) {
    const gymIds = ownerGymIdsOf(owner);
    const member = await users.findByIdAsync(memberId);
    if (!member) return { error: 'member_not_found', status: 404 };
    const { owns } = await membershipOwnership(memberId, gymIds);
    if (!owns) return { error: 'not_your_member', status: 403 };

    const now = new Date();
    const sorted = await ownerCheckinsFor(memberId, gymIds);
    const { start, end } = periodRange(period, from, to, now);
    const visits = sorted.filter((c) => inWindow(c.timestamp, start, end)).length;

    return {
      summary: {
        period,
        from: start ? start.toISOString() : null,
        to: end ? end.toISOString() : null,
        visits,
        lastCheckinAt: sorted[0]?.timestamp || null,
        streakDays: computeStreak(sorted, now),
      },
    };
  }

  async function listMemberCheckins({ owner, memberId, query = {} }) {
    const gymIds = ownerGymIdsOf(owner);
    const member = await users.findByIdAsync(memberId);
    if (!member) return { error: 'member_not_found', status: 404 };
    const { owns } = await membershipOwnership(memberId, gymIds);
    if (!owns) return { error: 'not_your_member', status: 403 };

    const { start, end } = customRange(query.from, query.to);
    const search = String(query.search || '').trim().toLowerCase();

    let rows = (await ownerCheckinsFor(memberId, gymIds)).map((c) => {
      const gym = gyms.find((g) => g.id === c.gymId);
      return { id: c.id, timestamp: c.timestamp, gymId: c.gymId, gymName: gym?.name || null };
    });
    rows = rows.filter((r) => inWindow(r.timestamp, start, end));
    if (search) rows = rows.filter((r) => (r.gymName || '').toLowerCase().includes(search));

    return paginate(rows, query);
  }

  async function listMemberPayments({ owner, memberId, query = {} }) {
    const gymIds = ownerGymIdsOf(owner);
    const member = await users.findByIdAsync(memberId);
    if (!member) return { error: 'member_not_found', status: 404 };
    const { owns } = await membershipOwnership(memberId, gymIds);
    if (!owns) return { error: 'not_your_member', status: 403 };

    const { start, end } = customRange(query.from, query.to);
    const search = String(query.search || '').trim().toLowerCase();

    let rows = (await gymPayments(memberId, gymIds))
      .sort((a, b) => +new Date(b.requestedAt) - +new Date(a.requestedAt))
      .map((p) => ({
        id: p.id,
        amountTzs: p.amountTzs,
        tier: p.tier,
        status: p.status,
        requestedAt: p.requestedAt,
      }));
    rows = rows.filter((r) => inWindow(r.requestedAt, start, end));
    if (search) {
      rows = rows.filter((r) =>
        (r.tier || '').toLowerCase().includes(search) ||
        String(r.amountTzs).includes(search) ||
        (r.status || '').toLowerCase().includes(search));
    }

    return paginate(rows, query);
  }

  async function checkInMember({ owner, memberId, gymId }) {
    const gymIds = ownerGymIdsOf(owner);
    const member = await users.findByIdAsync(memberId);
    if (!member) return { error: 'member_not_found', status: 404 };

    // FBS-1.0b C (STRICT_GYM_SCOPE): never record the visit at a different branch than the one asked for.
    if (gymId && !gymIds.includes(gymId) && strictGymScopeOn()) return { error: 'not_your_gym', status: 403 };
    const targetGymId = gymId && gymIds.includes(gymId) ? gymId : gymIds[0];
    if (!targetGymId) return { error: 'owner_has_no_gyms', status: 400 };
    const gym = await gymFresh(targetGymId);
    if (!gym) return { error: 'gym_not_found', status: 404 };
    // R-05: no visit is recorded at a gym that cannot take visits, by hand either.
    const visitGate = await gymGate.check(gym, GYM_PURPOSES.MANUAL_VISIT);
    if (!visitGate.allowed) return gymRefusal(visitGate);

    const { sub, owns } = await membershipOwnership(memberId, gymIds);
    if (!owns) return { error: 'not_your_member', status: 403 };
    if (member.accountStatus === 'suspended') return { error: 'member_suspended', status: 409 };
    // Manual check-in is for the gym's own (direct) members. A FitFlex pass
    // member checks in by QR, where the visit allowance, tier and same-day
    // rules apply; recording them here as a direct visit would use up a pass
    // visit the gym is never paid for (settlement Phase 2, PR 1).
    if (!sub) return { error: 'direct_membership_required', status: 409 };
    // A1: direct memberships must not check in past their plan expiry.
    const membershipStatus = effectiveSubscriptionStatus(sub);
    if (membershipStatus === 'expired') {
      return { error: 'membership_expired', status: 409 };
    }
    // A plan the gym has paused can't be checked in by hand either (the QR
    // path already refuses it as inactive).
    if (membershipStatus === 'suspended') {
      return { error: 'member_suspended', status: 409 };
    }

    // One manual visit per member per East Africa Time day across the owner's gyms.
    const now = new Date();
    const today = localDay(now);
    const existing = await checkins.findAsync(
      (c) => c.memberId === memberId && gymIds.includes(c.gymId) && (c.businessDate || localDay(c.timestamp)) === today,
    );
    if (existing) return { ok: true, checkin: publicCheckin(existing), idempotent: true };

    const row = {
      id: randomUUID(),
      memberId,
      gymId: targetGymId,
      timestamp: now.toISOString(),
      method: 'gym_scanned',
      subscriptionType: sub.type || 'direct_sub',
      passTier: sub.tier || null,
      visitNumberInCycle: null,
      gymTier: gym.tier,
      creditsDeductedTzs: 0,
      visitConsumed: true,
      status: CHECKIN_STATUS.VALID,
      subscriptionId: sub.id ?? null,
      businessDate: today,
      source: CHECKIN_SOURCE.OWNER_MANUAL,
      // A visit on a custom pass's child subscription is attributed to that pass and person (as the QR path does).
      ...(sub.passPurchaseId ? { passPurchaseId: sub.passPurchaseId, beneficiaryId: sub.passBeneficiaryId ?? null } : {}),
    };
    try {
      await checkins.insertAsync(row);
    } catch (err) {
      // Recorded a moment ago by another request: return that visit.
      if (!isDuplicateVisit(err)) throw err;
      const first = await checkins.findAsync(
        (c) => c.memberId === memberId && c.gymId === targetGymId && (c.businessDate || localDay(c.timestamp)) === today && c.status !== CHECKIN_STATUS.VOIDED,
      );
      if (!first) throw err;
      return { ok: true, checkin: publicCheckin(first), idempotent: true };
    }
    Promise.resolve().then(() => onManualVisit(row)).catch(() => {});
    return { ok: true, checkin: publicCheckin(row) };
  }

  async function renewMember({ owner, memberId, body }) {
    const gymIds = ownerGymIdsOf(owner);
    const member = await users.findByIdAsync(memberId);
    if (!member) return { error: 'member_not_found', status: 404 };

    const sub = await latestDirectSub(memberId, gymIds);
    if (!sub) return { error: 'not_your_member', status: 403 };
    const renewGate = await gymGate.check(await gymFresh(sub.homeGymId), GYM_PURPOSES.DESK_SALE);
    if (!renewGate.allowed) return gymRefusal(renewGate);

    const { tier, paidAmount, startDate, endDate, clientRef } = body || {};
    if (!startDate || !endDate) return { error: 'startDate_and_endDate_required', status: 400 };
    // Optional: the caller's name for this one renewal. With it, the payment gets an id derived from the membership
    // and the ref, so the same renewal sent twice (a retry, a second click) records its payment once and the second
    // answer is the first one's, marked `replayed`. Without it (older apps) the renewal behaves as it always has.
    if (clientRef !== undefined && (typeof clientRef !== 'string' || !RENEW_REF_RE.test(clientRef))) {
      return { error: 'invalid_client_ref', status: 400 };
    }
    const paying = Boolean(paidAmount && Number(paidAmount) > 0);
    const refPaymentId = clientRef && paying
      ? `pay_r_${createHash('sha256').update(`${sub.id}:${clientRef}`).digest('hex').slice(0, 24)}`
      : null;
    if (refPaymentId) {
      const recorded = await paymentRequests.findByIdAsync(refPaymentId);
      if (recorded) return { subscription: await subscriptions.findByIdAsync(sub.id), payment: recorded, replayed: true };
    }

    const startIso = toIso(startDate);
    const endIso = toIso(endDate);
    await subscriptions.updateByIdAsync(sub.id, {
      status: 'active',
      cycleStartedAt: startIso,
      renewsAt: endIso,
      expiresAt: endIso,
      tier: tier || sub.tier,
    });
    const updatedSub = await subscriptions.findByIdAsync(sub.id);
    try { await onMembershipActivated(updatedSub); } catch { /* best-effort */ }

    let payment = null;
    if (paying) {
      const nowIso = new Date().toISOString();
      payment = {
        id: refPaymentId || `pay_${randomUUID().slice(0, 8)}`,
        memberId,
        subscriptionId: sub.id,
        tier: tier || sub.tier,
        amountTzs: Number(paidAmount),
        status: 'approved',
        provider: 'admin_manual',
        requestedAt: nowIso,
        decidedAt: nowIso,
      };
      try {
        await paymentRequests.insertAsync(payment);
      } catch (err) {
        // Two copies of the same renewal at once: the other one recorded the payment a moment ago.
        const recorded = refPaymentId ? await paymentRequests.findByIdAsync(refPaymentId) : null;
        if (!recorded) throw err;
        return { subscription: updatedSub, payment: recorded, replayed: true };
      }
    }

    // Renewing re-opens the membership at this gym only. A suspended FitFlex
    // account is FitFlex's to lift, never the gym's.
    return { subscription: updatedSub, payment };
  }

  async function updateMember({ owner, memberId, body }) {
    const gymIds = ownerGymIdsOf(owner);
    const member = await users.findByIdAsync(memberId);
    if (!member) return { error: 'member_not_found', status: 404 };

    // Only the gym's own direct members, and only their membership here:
    // a member who signs in themselves keeps control of their own details.
    const { sub, owns } = await membershipOwnership(memberId, gymIds);
    if (!owns) return { error: 'not_your_member', status: 403 };
    if (!sub) return { error: 'direct_membership_required', status: 409 };
    if (member.firebaseUid) return { error: 'member_manages_own_details', status: 409 };

    const { displayName, phone, tier } = body || {};
    if (!displayName?.trim()) return { error: 'displayName_required', status: 400 };

    const userPatch = {
      displayName: displayName.trim(),
      phone: phone?.trim() || member.phone || null,
    };
    await users.updateByIdAsync(memberId, userPatch);

    if (tier && sub) {
      await subscriptions.updateByIdAsync(sub.id, { tier });
    }

    const updated = await users.findByIdAsync(memberId);
    return { member: { id: memberId, displayName: updated.displayName, phone: updated.phone } };
  }

  async function setMemberStatus({ owner, memberId, suspend }) {
    const gymIds = ownerGymIdsOf(owner);
    const member = await users.findByIdAsync(memberId);
    if (!member) return { error: 'member_not_found', status: 404 };

    const { sub, owns } = await membershipOwnership(memberId, gymIds);
    if (!owns) return { error: 'not_your_member', status: 403 };
    // A gym can pause a member's plan at its own gym, never their whole
    // FitFlex account (Terms of Use 17): Pass members aren't the gym's to suspend.
    if (!sub) return { error: 'direct_membership_required', status: 409 };

    await subscriptions.updateByIdAsync(sub.id, { status: suspend ? 'suspended' : 'active' });
    const membershipStatus = suspend ? 'suspended' : effectiveSubscriptionStatus({ ...sub, status: 'active' });
    return { member: { id: memberId, accountStatus: member.accountStatus || 'active', membershipStatus } };
  }

  return {
    createMember,
    registerMember,
    activateDirectMembership,
    listMembers,
    getMemberStats,
    getMemberDetail,
    getCheckInSummary,
    listMemberCheckins,
    listMemberPayments,
    checkInMember,
    renewMember,
    updateMember,
    setMemberStatus,
  };
}
