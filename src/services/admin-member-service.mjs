// Admin member management — list/upsert/status + per-member payments/check-ins/QR.
// List responses are kept lean (lean subscription + pendingPayment projections)
// so the admin members table gets a fast first paint even with many rows.
import { publicCheckin } from '../shared/checkin-status.mjs';
import { randomUUID } from 'node:crypto';
import { toSessionUser } from '../shared/session-user.mjs';
import { normalizeEmail, sameEmail } from '../shared/identifiers.mjs';
import { parseDateOfBirthInput } from '../shared/date-of-birth.mjs';
import { userAuditSnapshot } from '../shared/audit-redact.mjs';
import { checkReason } from '../shared/admin-reason.mjs';
import { currentSubscription, effectiveSubscriptionStatus, SCHEDULED } from '../shared/subscription-status.mjs';
import { productTypeOfPayment, isMemberPayment } from '../shared/payment-product.mjs';

export function createAdminMemberService({ users, subscriptions, paymentRequests, checkins, gyms, auditLog, issueQr, transaction = null }) {
  async function latestMemberSubscription(memberId) {
    const subs = await subscriptions.filterByColumnAsync('memberId', memberId);
    return subs.sort((a, b) => +new Date(b.startedAt) - +new Date(a.startedAt))[0] || null;
  }

  /** Lean subscription projection for list rows — drops internal payment refs. */
  function slimSub(sub) {
    if (!sub) return null;
    return { id: sub.id, tier: sub.tier, type: sub.type, status: sub.status, expiresAt: sub.expiresAt };
  }

  function slimPendingPayment(p) {
    if (!p) return null;
    return { id: p.id, amountTzs: p.amountTzs, tier: p.tier, status: p.status, requestedAt: p.requestedAt };
  }

  /** The plan the member's account runs on (paid, not ended if one is running), with its status derived from its dates. */
  function slimCurrentPlan(sub) {
    if (!sub) return null;
    return { id: sub.id, tier: sub.tier ?? null, type: sub.type, plan: sub.plan ?? null, status: effectiveSubscriptionStatus(sub), expiresAt: sub.expiresAt ?? null };
  }

  /** A paid renewal waiting for the current plan to end. */
  function slimScheduledPlan(sub) {
    if (!sub) return null;
    return { id: sub.id, tier: sub.tier ?? null, type: sub.type, plan: sub.plan ?? null, startsAt: sub.startedAt ?? null };
  }

  async function list() {
    // Pushed-down SQL WHERE instead of a full-table scan, then batch-fetch
    // every member's subscriptions/payment-requests in two queries instead
    // of two sequential round trips PER MEMBER (was N+1: with ~200 members
    // that's 400+ sequential DB calls, the actual cause of this endpoint's
    // 200-270ms response time — not payload size).
    const allMembers = await users.filterByColumnAsync('userType', 'member');
    const memberIds = allMembers.map(u => u.id);
    const [allSubs, allPendingPays] = await Promise.all([
      subscriptions.filterByColumnInAsync('memberId', memberIds),
      paymentRequests.filterByColumnInAsync('memberId', memberIds),
    ]);

    const subsByMember = new Map();
    for (const s of allSubs) {
      if (!subsByMember.has(s.memberId)) subsByMember.set(s.memberId, []);
      subsByMember.get(s.memberId).push(s);
    }
    const pendingByMember = new Map();
    for (const p of allPendingPays) {
      if (p.status !== 'pending') continue;
      if (!pendingByMember.has(p.memberId)) pendingByMember.set(p.memberId, []);
      pendingByMember.get(p.memberId).push(p);
    }

    return allMembers.map(u => {
      const sub = (subsByMember.get(u.id) || []).sort((a, b) => +new Date(b.startedAt) - +new Date(a.startedAt))[0] || null;
      const memberSubs = subsByMember.get(u.id) || [];
      const pendingPays = (pendingByMember.get(u.id) || []).sort((a, b) => +new Date(b.requestedAt) - +new Date(a.requestedAt));
      const scheduled = memberSubs.filter(s => s.status === SCHEDULED).sort((a, b) => +new Date(a.startedAt) - +new Date(b.startedAt))[0] || null;
      return {
        id: u.id,
        email: u.email || null,
        phone: u.phone || null,
        displayName: u.displayName || null,
        photoUrl: u.photoUrl || null,
        accountStatus: u.accountStatus || 'active',
        memberProfile: u.memberProfile || null,
        createdAt: u.createdAt,
        subscription: slimSub(sub),
        pendingPayment: slimPendingPayment(pendingPays[0] || null),
        // What the Members table shows (additive; `subscription` and `pendingPayment` above keep their old meaning for older portal builds):
        // the plan the account runs on, a paid renewal that is waiting, and every open request labelled by what it buys.
        currentPlan: slimCurrentPlan(currentSubscription(memberSubs)),
        scheduledPlan: slimScheduledPlan(scheduled),
        openPayments: pendingPays.map(p => ({ ...slimPendingPayment(p), productType: productTypeOfPayment(p, memberSubs.find(s => s.id === p.subscriptionId) || null) })),
      };
    });
  }

  async function upsert({ body, actorId }) {
    if (!body.id && !body.email && !body.phone) return { error: 'email_or_phone_required', status: 400 };
    const id = body.id || `usr_${randomUUID().slice(0, 8)}`;
    const prior = await users.findByIdAsync(id);
    const email = normalizeEmail(body.email);
    if (email && !body.id) {
      const dup = await users.findAsync(
        u => sameEmail(u.email, email) && u.userType === 'member' && u.id !== id,
      );
      if (dup) return { error: 'email_already_used', status: 409, existingRole: dup.userType };
    }
    const priorProfile = prior?.memberProfile || {};
    // Same rule as POST /me/profile: strict YYYY-MM-DD, a real date, 1901-01-01 to today; '' clears it.
    const dob = parseDateOfBirthInput(body.memberProfile?.dateOfBirth);
    if (dob.error) return dob;
    const memberProfile = {
      fitnessGoal: body.memberProfile?.fitnessGoal ?? priorProfile.fitnessGoal ?? null,
      fitnessLevel: body.memberProfile?.fitnessLevel ?? priorProfile.fitnessLevel ?? null,
      heightCm: body.memberProfile?.heightCm ?? priorProfile.heightCm ?? null,
      weightKg: body.memberProfile?.weightKg ?? priorProfile.weightKg ?? null,
      dateOfBirth: dob.skip ? priorProfile.dateOfBirth ?? null : dob.value,
      gender: body.memberProfile?.gender ?? priorProfile.gender ?? null,
      preferredWorkoutTimes: Array.isArray(body.memberProfile?.preferredWorkoutTimes)
        ? body.memberProfile.preferredWorkoutTimes
        : (priorProfile.preferredWorkoutTimes || []),
      // Set by the member in the app; an admin edit must not wipe it.
      ...(priorProfile.trainingPreferences ? { trainingPreferences: priorProfile.trainingPreferences } : {})
    };
    const row = {
      id,
      userType: 'member',
      email: email ?? prior?.email ?? null,
      phone: body.phone ?? prior?.phone ?? null,
      displayName: body.displayName ?? prior?.displayName ?? null,
      photoUrl: body.photoUrl ?? prior?.photoUrl ?? null,
      accountStatus: body.accountStatus ?? prior?.accountStatus ?? 'active',
      memberProfile,
      createdAt: prior?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    await users.upsertAsync(u => u.id === id, row);
    await auditLog.insertAsync({
      id: randomUUID(), at: new Date().toISOString(),
      actor: actorId, action: prior ? 'member_updated' : 'member_created',
      target: id, before: userAuditSnapshot(prior), after: userAuditSnapshot(row)
    });
    const enrichedSub = await latestMemberSubscription(id);
    const enrichedPendingPays = await paymentRequests.filterAsync(p => p.memberId === id && p.status === 'pending' && isMemberPayment(p));
    return {
      created: !prior,
      member: {
        ...toSessionUser(row),
        subscription: enrichedSub,
        pendingPayment: enrichedPendingPays.sort((a, b) => +new Date(b.requestedAt) - +new Date(a.requestedAt))[0] || null
      },
    };
  }

  async function payments(memberId) {
    return (await paymentRequests.filterAsync(p => p.memberId === memberId && isMemberPayment(p)))
      .sort((a, b) => +new Date(b.requestedAt) - +new Date(a.requestedAt));
  }

  async function qr(memberId) {
    const member = await users.findAsync(u => u.id === memberId && u.userType === 'member');
    if (!member) return { error: 'member_not_found', status: 404 };
    const allSubs = await subscriptions.filterAsync(s => s.memberId === member.id && s.status === 'active');
    const active = allSubs.sort((a, b) => +new Date(b.startedAt) - +new Date(a.startedAt))[0];
    if (!active) return { error: 'active_subscription_required', status: 403 };
    return { qr: issueQr(member.id) };
  }

  async function memberCheckins({ memberId, from, to }) {
    const fromTs = from ? +new Date(from + 'T00:00:00Z') : 0;
    const toTs = to ? +new Date(to + 'T23:59:59Z') : Date.now();
    return (await checkins.filterAsync(c => c.memberId === memberId))
      .filter(c => { const ts = +new Date(c.timestamp); return ts >= fromTs && ts <= toTs; })
      .sort((a, b) => +new Date(b.timestamp) - +new Date(a.timestamp))
      .map(c => ({ ...publicCheckin(c), gym: gyms.find(g => g.id === c.gymId) || null }));
  }

  /**
   * The plans the member's latest suspension paused ({ planIds, queuedIds }), from its audit row; null when that row does not say
   * (a suspension made before plans were recorded, or an audit store that cannot be read back).
   */
  async function pausedBySuspension(memberId) {
    if (typeof auditLog?.filterByColumnAsync !== 'function') return null;
    const rows = (await auditLog.filterByColumnAsync('target', memberId)).filter(r => r.action === 'member_suspended');
    const last = rows.sort((a, b) => +new Date(b.at) - +new Date(a.at))[0];
    let after = last?.after;
    if (typeof after === 'string') { try { after = JSON.parse(after); } catch { after = null; } }
    if (!Array.isArray(after?.suspendedPlanIds)) return null;
    const strings = list => (Array.isArray(list) ? list.filter(id => typeof id === 'string') : []);
    // queuedIds: the ones that were paid renewals waiting to start; they go back to the queue, not to 'active'.
    return { planIds: strings(after.suspendedPlanIds), queuedIds: strings(after.suspendedQueuedPlanIds) };
  }

  /**
   * Reactivating after a suspension that recorded no plans: the member's newest suspended plan is given back,
   * as before, but only if it was paid for. A plan with payment requests and none approved was never
   * paid: it stays as it is (an older build marked such a plan 'suspended' and this would make it active).
   */
  async function legacyPlanToRestore(memberSubs) {
    const sub = [...memberSubs].sort((a, b) => +new Date(b.startedAt) - +new Date(a.startedAt))[0];
    if (!sub || sub.status !== 'suspended') return [];
    if (sub.paymentRef) return [sub.id];
    const requests = await paymentRequests.filterAsync(p => p.subscriptionId === sub.id);
    return !requests.length || requests.some(p => p.status === 'approved') ? [sub.id] : [];
  }

  async function setStatus({ memberId, status, actorId, reason: rawReason }) {
    if (!['active', 'suspended'].includes(status)) return { error: 'invalid_status', status: 400 };
    // Suspending needs a reason when ADMIN_REASONS_REQUIRED is on; activating never does.
    const checked = checkReason(rawReason, { required: status === 'suspended' });
    if (checked.error) return checked;
    const member = await users.findAsync(u => u.id === memberId && u.userType === 'member');
    if (!member) return { error: 'not_found', status: 404 };
    const beforeSub = await latestMemberSubscription(member.id);
    const before = { ...member, subscription: beforeSub };
    const memberSubs = await subscriptions.filterByColumnAsync('memberId', member.id);
    // Suspending pauses the plans that are running now and holds back a paid renewal that is waiting to
    // start (the job and the check-in would otherwise start it on its date, suspended account or not).
    // An unpaid, refused or ended plan is not touched, so it can never come back 'active' when the account
    // is reactivated. Reactivating restores exactly the plans the suspension paused: a running plan to
    // 'active', a held renewal to 'scheduled' (it then starts the usual way once its date has come).
    let planIds; // the plans this action writes
    let paused = null; // suspend: every plan this suspension holds paused (carried over when suspended twice)
    let queuedIds = []; // of those, the ones that were waiting renewals
    if (status === 'suspended') {
      const running = memberSubs.filter(s => s.status === 'active' && effectiveSubscriptionStatus(s) === 'active').map(s => s.id);
      const queued = memberSubs.filter(s => s.status === SCHEDULED).map(s => s.id);
      planIds = [...running, ...queued];
      const held = member.accountStatus === 'suspended' ? await pausedBySuspension(member.id) : null;
      queuedIds = [...new Set([...(held?.queuedIds || []), ...queued])];
      paused = [...new Set([...(held?.planIds || []), ...planIds])];
    } else {
      const held = await pausedBySuspension(member.id);
      queuedIds = held?.queuedIds || [];
      planIds = held
        ? memberSubs.filter(s => s.status === 'suspended' && held.planIds.includes(s.id)).map(s => s.id)
        : await legacyPlanToRestore(memberSubs);
    }
    const planStatus = id => (status === 'suspended' ? 'suspended' : queuedIds.includes(id) ? SCHEDULED : 'active');
    // One database transaction: the status change(s) and the audit row commit together or not at all.
    // `transaction` is always wired in production (bootstrap/services.mjs); specs with in-memory stores omit it.
    const write = async (trx) => {
      const t = (fn, fallback) => (trx ? fn(trx) : fallback());
      const updatedUser = await t(x => users.updateByIdTrxAsync(x, member.id, { accountStatus: status }),
        () => users.updateByIdAsync(member.id, { accountStatus: status }));
      const written = new Map();
      for (const id of planIds) {
        const patch = { status: planStatus(id) };
        written.set(id, await t(x => subscriptions.updateByIdTrxAsync(x, id, patch), () => subscriptions.updateByIdAsync(id, patch)));
      }
      // The response and the audit snapshot keep showing the member's newest plan, as before.
      const updatedSub = beforeSub ? (written.get(beforeSub.id) || beforeSub) : beforeSub;
      const result = { ...updatedUser, subscription: updatedSub };
      const row = {
        id: randomUUID(), at: new Date().toISOString(),
        actor: actorId, action: `member_${status}`,
        target: member.id, before: userAuditSnapshot(before),
        // Which plans were paused (suspend) or given back (activate): reactivation reads the former.
        after: { ...userAuditSnapshot(result), ...(status === 'suspended' ? { suspendedPlanIds: paused, suspendedQueuedPlanIds: queuedIds } : { restoredPlanIds: planIds }) },
        reason: checked.reason
      };
      await t(x => auditLog.insertTrxAsync(x, row), () => auditLog.insertAsync(row));
      return result;
    };
    const after = transaction ? await transaction(write) : await write(null);
    return { member: after };
  }

  return { latestMemberSubscription, list, upsert, payments, qr, memberCheckins, setStatus };
}
