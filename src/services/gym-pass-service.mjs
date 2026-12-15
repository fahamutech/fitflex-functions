// Custom gym passes & flexible membership (GYM_CUSTOM_PASSES). Gym owners design passes (individual, couples, group;
// any duration; one price); a member buys one with ONE payment; when it is approved every covered person gets their
// own subscription (own QR eligibility, own check-ins) until the same end date.
//
// Decisions this file implements (owner, 2026-11-14):
//  - D3: people a pass covers do NOT approve it. They are attached directly and NOTIFIED (in-app + push, and
//    WhatsApp, falling back to SMS, to their number). Someone with no account is kept as pending_registration with
//    the contact the buyer typed and gets an invite link; they are attached when they sign up and VERIFY that very
//    contact. Only a verified contact ever links a person (verified-contacts.mjs); the link's token grants nothing.
//  - The buyer pays the full price once. Child subscriptions have no PaymentRequest, so revenue is counted once.
//  - Removing a person never refunds and never cancels the pass: it frees the slot. The owner may remove or replace
//    anyone; the buyer a limited number of times; a person may leave themself.
//
// Privacy: the buyer types contacts, never user ids, and the responses show only masked contacts and masked names.
// Nobody learns from this module whether a typed contact has an account: every person the buyer attached reads
// 'invited' until they have made a first visit on the pass, an owner's add answers masked data and 'invited' only,
// and any problem that depends on account resolution is the one generic error `invalid_beneficiaries`.
// Abuse limits (security review of PR #355): per-actor and per-target-contact caps, a cooldown after a person LEAVES
// (they are blocked from that buyer's passes), a cap on SMS/WhatsApp sends per purchase, a sanitised buyer name in
// every outgoing text, and a rule that the buyer may resume only what the buyer suspended.
import { GYM_PURPOSES, LEGACY_GYM_GATE, gymRefusal } from '../shared/gym-eligibility.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { newLinkToken, repairLinkToken } from '../shared/link-token.mjs';
import { friendInvitationLimits } from './friend-invitation-service.mjs';
import { gymPassMessage, gymPassNotice } from '../shared/gym-pass-texts.mjs';
import { eatParts } from '../shared/eat-time.mjs';
import { EXPIRING_SOON_DAYS } from '../shared/member-status.mjs';
import { normalizeEmail, normalizePhone } from '../shared/identifiers.mjs';
import {
  validatePlanInput, planSnapshot, checkoutHeadcount, purchaserRemovalCap, maskContact, effectivePurchaseStatus,
  PASS_CATEGORIES, PASS_LIMITS, CURRENCY,
} from '../shared/gym-pass-rules.mjs';
import { parseContact, maskName } from './friend-invitation-service.mjs';

const sha256 = (v) => createHash('sha256').update(String(v)).digest('hex');
const newToken = () => newLinkToken(); // letters and digits only: survives SMS (link-token.mjs)
const isTokenShape = (t) => typeof t === 'string' && /^[A-Za-z0-9_-]{20,128}$/.test(t);
const inviteExpiryDays = () => {
  const n = Number(process.env.GYM_PASS_INVITE_EXPIRY_DAYS);
  return Number.isFinite(n) && n > 0 ? n : 30;
};
const RESEND_WAIT_MS = 60 * 60 * 1000;
const HOUR_MS = 3_600_000;
const num = (name, fallback) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};
/** Abuse limits, read when used so a deploy can tune them without a code change. */
export const gymPassLimits = () => ({
  // Every add attempt by one actor (failed ones too: the failures are the oracle). Same default as the friend lookup.
  attemptsPerHour: num('GYM_PASS_ADD_ATTEMPTS_PER_HOUR', friendInvitationLimits().lookupPerHour),
  buyerAddsPerHour: num('GYM_PASS_BUYER_ADDS_PER_HOUR', 20),
  ownerAddsPerGymPerHour: num('GYM_PASS_OWNER_ADDS_PER_GYM_PER_HOUR', 30),
  // People ever attached for one contact, across all purchases and actors, in 24 hours.
  perTargetPerDay: num('GYM_PASS_TARGET_PER_DAY', 3),
  sendsPerPurchase: (limit) => num('GYM_PASS_SENDS_PER_PURCHASE', Math.max(8, Number(limit) * 4)),
});
const contactHash = (c) => sha256(`${c.type}:${c.value}`);
const rateLimited = (retryAfterSeconds = 3600) => ({ error: 'rate_limited', status: 429, retryAfterSeconds });

/**
 * The buyer's name as it appears in a text we send to a stranger: no links, no long digit runs (phone numbers,
 * payment codes), no control or markup characters, at most 30 characters. null when nothing usable is left.
 */
export function safeDisplayName(name) {
  const cleaned = String(name ?? '')
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f<>{}[\]\\|`"]/g, ' ')
    .replace(/\b(?:https?:\/\/|www\.)\S*/gi, ' ')
    .replace(/\S+\.(?:com|net|org|io|co|tz|me|ly|app|link|info|biz|xyz|top|site|online)\b\S*/gi, ' ')
    .replace(/\+?\d[\d\s().-]{2,}\d/g, (m) => (m.replace(/\D/g, '').length >= 4 ? ' ' : m))
    .replace(/\d{4,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 30)
    .trim();
  return cleaned.length >= 2 ? cleaned : null;
}
const untilOf = (v) => eatParts(v)?.date ?? '';

const ownedGymIds = (owner) => owner?.gymIds || (owner?.gymId ? [owner.gymId] : []);

export const GYM_PASS_LIST_MAX = 200;

export function createGymPassService({
  store, gyms, users, auditLog,
  // May the gym sell / fulfil a pass now? (gym directory Phase 1 commerce gate.) Default: its status is 'active'.
  gymGate = LEGACY_GYM_GATE,
  // { findMember({type,value}) → member|null, contactsFor(userId) → [{type,value}] }: VERIFIED contacts only.
  contacts,
  // Member blocks (the friends feature's `blocks` collection, rows { blockerId, blockedId }); optional.
  blocks = null,
  notify = async () => ({}),
  // { whatsapp({ phone, kind, params, locale, reference }) → { status }, sms({ phone, text, reference }) → { status } }.
  // WhatsApp may be dormant (status 'skipped:...'); SMS is then used. Either may be null.
  channels = null,
  localeOf = async () => null,
  // The /gym-pass page lives in the portal: GYM_PASS_INVITE_BASE_URL, else PORTAL_PUBLIC_URL. Neither set → '' → no link is built or sent.
  baseLink = () => String(process.env.GYM_PASS_INVITE_BASE_URL || process.env.PORTAL_PUBLIC_URL || '').trim(),
  now = () => new Date(),
}) {
  const iso = (d = now()) => new Date(d).toISOString();
  const gymOf = (id) => gyms.find(g => g.id === id) || null;
  const owns = (owner, gymId) => ownedGymIds(owner).includes(gymId);

  const audit = async (actor, action, target, before, after) => {
    try {
      await auditLog.insertAsync({ id: randomUUID(), at: iso(), actor: actor ?? null, action, target, before, after });
    } catch (err) {
      // Money / privacy actions: a missing audit row must be seen. Still non-fatal (the action already happened).
      console.error(`[gym-pass] AUDIT WRITE FAILED ${action} target=${target}: ${err?.message}`);
    }
  };

  // One member blocked the other (either way): the friends feature's rule, honoured here too.
  const blockedBetween = async (a, b) => {
    if (!blocks || !a || !b) return false;
    const mine = await blocks.filterByColumnAsync('blockerId', a);
    if (mine.some(x => x.blockedId === b)) return true;
    return (await blocks.filterByColumnAsync('blockerId', b)).some(x => x.blockedId === a);
  };

  // Per-instance attempt throttle (the friend lookup's pattern); the caps below are counted from the table.
  const attempts = new Map();
  function throttleAttempts(key) {
    const hour = Math.floor(+now() / HOUR_MS);
    const rec = attempts.get(key);
    const count = rec && rec.hour === hour ? rec.count + 1 : 1;
    attempts.set(key, { hour, count });
    if (attempts.size > 5000) for (const [k, v] of attempts) if (v.hour !== hour) attempts.delete(k);
    return count > gymPassLimits().attemptsPerHour;
  }
  const retryAfterHour = () => Math.max(1, Math.ceil((HOUR_MS - (+now() % HOUR_MS)) / 1000));

  // ── views ──────────────────────────────────────────────────────────────────

  const planView = (p) => ({
    id: p.id, gymId: p.gymId, name: p.name, description: p.description ?? null, category: p.category,
    durationValue: p.durationValue, durationUnit: p.durationUnit, beneficiaryLimit: p.beneficiaryLimit,
    priceTzs: p.priceTzs, currency: CURRENCY, startPolicy: p.startPolicy,
    terms: p.terms ?? null, termsVersion: p.termsVersion,
  });
  const ownerPlanView = (p) => ({ ...planView(p), status: p.status, createdBy: p.createdBy, createdAt: p.createdAt, updatedAt: p.updatedAt });

  const snapshotView = (s) => ({
    name: s.name, description: s.description ?? null, category: s.category, priceTzs: s.priceTzs, currency: s.currency ?? CURRENCY,
    durationValue: s.durationValue, durationUnit: s.durationUnit, beneficiaryLimit: s.beneficiaryLimit,
    terms: s.terms ?? null, termsVersion: s.termsVersion ?? 1,
  });

  /** Before payment nobody is "in" yet: every row reads awaiting_payment (never hints at who has an account). */
  const shownStatus = (b, purchase) => (purchase.status === 'pending_payment' ? 'awaiting_payment' : b.status);

  async function namesOf(ids) {
    const unique = [...new Set(ids.filter(Boolean))];
    const rows = unique.length ? await users.filterByColumnInAsync('id', unique) : [];
    return new Map(rows.map(u => [u.id, u.displayName || null]));
  }

  /** Masked contact: from the plain value while it is held, from the stored mask once it has been cleared. */
  const shownContact = (b) => (b.contactValue ? maskContact(b.contactType, b.contactValue) : (b.contactMask ?? null));

  /** One person as the owner sees them: the person's name (they hold a subscription at this gym), masked contact. */
  const ownerBeneficiary = (b, purchase, names, attendance) => ({
    id: b.id, slot: b.slot, isPurchaser: b.isPurchaser, status: shownStatus(b, purchase),
    userId: b.userId ?? null, displayName: b.userId ? (names.get(b.userId) ?? null) : null,
    contactType: b.contactType ?? null, contact: shownContact(b),
    subscriptionId: b.subscriptionId ?? null, notifiedAt: b.notifiedAt ?? null, notifiedVia: b.notifiedVia ? b.notifiedVia.split(',') : [],
    claimedAt: b.claimedAt ?? null, removedAt: b.removedAt ?? null, removedByRole: b.removedByRole ?? null,
    ...(attendance ? { attendance: attendance.get(b.id) ?? { visits: 0, lastVisitAt: null } } : {}),
  });

  /**
   * One person as the BUYER sees them: masked names and contacts, no user ids (the buyer's own row excepted).
   * Someone the buyer attached reads 'invited' (and carries no name) until they have made a first visit on the pass,
   * whether or not they already have an account: the status never says whether a typed contact is a member.
   */
  const buyerBeneficiary = (b, purchase, names, viewerId, attendance = new Map()) => {
    const you = b.userId === viewerId;
    const used = (attendance.get(b.id)?.visits ?? 0) > 0;
    let status = shownStatus(b, purchase);
    if (!you && !b.isPurchaser && ['active', 'pending_registration'].includes(status)) status = used ? 'active' : 'invited';
    return {
      id: b.id, slot: b.slot, isPurchaser: b.isPurchaser, status,
      you,
      displayName: you ? (names.get(b.userId) ?? null) : (b.isPurchaser || used ? maskName(names.get(b.userId)) : null),
      contactType: b.contactType ?? null, contact: shownContact(b),
    };
  };

  /** The owner's add answer: what the owner typed, masked, and 'invited'. Never an id, a name, or the account state. */
  const ownerAddView = (b) => ({
    id: b.id, slot: b.slot, isPurchaser: false, status: 'invited', contactType: b.contactType ?? null, contact: shownContact(b),
  });

  const slotsOf = (rows, purchase) => ({
    used: rows.filter(r => ['active', 'pending_registration', 'suspended'].includes(r.status)).length,
    limit: Number(purchase.snapshot.beneficiaryLimit),
  });

  const purchaseCore = (p, extra = {}) => ({
    id: p.id, status: effectivePurchaseStatus(p, now()), gymId: p.gymId, planId: p.planId ?? null,
    plan: snapshotView(p.snapshot), priceTzs: p.snapshot.priceTzs, currency: p.snapshot.currency ?? CURRENCY,
    paymentRequestId: p.paymentRequestId ?? null, startsAt: p.startsAt ?? null, expiresAt: p.expiresAt ?? null,
    createdAt: p.createdAt, ...extra,
  });

  // ── plans (gym owner) ──────────────────────────────────────────────────────

  async function ownGym(owner, gymId) {
    if (!owns(owner, gymId)) return { error: 'not_your_gym', status: 403 };
    const gym = gymOf(gymId);
    if (!gym) return { error: 'gym_not_found', status: 404 };
    return { gym };
  }

  async function listPlans({ owner, gymId }) {
    const g = await ownGym(owner, gymId);
    if (g.error) return g;
    return { plans: (await store.listPlans(gymId)).map(ownerPlanView) };
  }

  async function createPlan({ owner, gymId, body, actorId }) {
    const g = await ownGym(owner, gymId);
    if (g.error) return g;
    const checked = validatePlanInput(body);
    if (checked.error) return checked;
    const status = body?.status === 'inactive' ? 'inactive' : 'active';
    const row = {
      id: store.newId('gpp'), gymId, ...checked.value, status, startPolicy: 'immediate',
      termsVersion: 1, createdBy: actorId, createdAt: iso(), updatedAt: iso(),
    };
    const plan = await store.insertPlan(row);
    await audit(actorId, 'gym_pass_plan_created', plan.id, null, ownerPlanView(plan));
    return { status: 201, plan: ownerPlanView(plan) };
  }

  /** The plan, if it is this owner's gym's. Another gym's plan is "not found" (no probing by id). */
  async function ownPlan(owner, gymId, planId) {
    const g = await ownGym(owner, gymId);
    if (g.error) return g;
    const plan = await store.getPlan(String(planId));
    if (!plan || plan.gymId !== gymId) return { error: 'plan_not_found', status: 404 };
    return { plan };
  }

  async function updatePlan({ owner, gymId, planId, body, actorId }) {
    const p = await ownPlan(owner, gymId, planId);
    if (p.error) return p;
    const checked = validatePlanInput(body, p.plan);
    if (checked.error) return checked;
    // Existing purchases keep their snapshot; the terms version moves so a new buyer must accept the new text.
    const termsChanged = (checked.value.terms ?? null) !== (p.plan.terms ?? null);
    const updated = await store.updatePlan(p.plan.id, { ...checked.value, termsVersion: termsChanged ? p.plan.termsVersion + 1 : p.plan.termsVersion });
    await audit(actorId, 'gym_pass_plan_updated', updated.id, ownerPlanView(p.plan), ownerPlanView(updated));
    return { plan: ownerPlanView(updated) };
  }

  async function setPlanStatus({ owner, gymId, planId, status, actorId }) {
    const p = await ownPlan(owner, gymId, planId);
    if (p.error) return p;
    if (p.plan.status === status) return { plan: ownerPlanView(p.plan), unchanged: true };
    const updated = await store.updatePlan(p.plan.id, { status });
    await audit(actorId, status === 'active' ? 'gym_pass_plan_activated' : 'gym_pass_plan_deactivated', updated.id, { status: p.plan.status }, { status });
    return { plan: ownerPlanView(updated) };
  }

  /** Public: a live gym's active plans. */
  async function publicPlans(gymId) {
    const gym = gymOf(String(gymId));
    if (!gym || !(await gymGate.check(gym, GYM_PURPOSES.GYM_PASS)).allowed) return { error: 'gym_not_found', status: 404 };
    return { gymId: gym.id, plans: (await store.listPlans(gym.id, { status: 'active' })).map(planView) };
  }

  // ── buying ─────────────────────────────────────────────────────────────────

  /**
   * The people a buyer names, as verified contacts → { people: [{ contact, memberId|null }] } | { error }.
   * Contacts are resolved here only to refuse the buyer's own account or the same person twice, and EVERY refusal that
   * depends on that resolution (a phone and an email of one account, another contact of the buyer, a person who left
   * this buyer's passes) is the one generic `invalid_beneficiaries`: it must not tell the buyer that two contacts are
   * one account. Refusals that depend only on what was typed (invalid, the buyer's typed own contact, the same
   * contact twice) keep their codes. Per-contact caps are counted per CONTACT, never per account.
   */
  async function resolvePeople(buyerId, list) {
    if (!Array.isArray(list)) return { error: 'invalid_beneficiaries', status: 400 };
    if (list.length > PASS_LIMITS.groupMax - 1) return { error: 'beneficiary_limit_exceeded', status: 400, limit: PASS_LIMITS.groupMax };
    const mine = (await contacts.contactsFor(buyerId)).map(c => `${c.type}:${c.type === 'email' ? normalizeEmail(c.value) : normalizePhone(c.value)}`);
    const people = [];
    const seenContacts = new Set();
    const seenMembers = new Set();
    for (const [index, entry] of list.entries()) {
      const contact = parseContact({ email: entry?.email, phone: entry?.phone });
      if (!contact) return { error: 'invalid_contact', status: 400, index };
      const key = `${contact.type}:${contact.value}`;
      if (mine.includes(key)) return { error: 'cannot_add_yourself', status: 400, index };
      if (seenContacts.has(key)) return { error: 'duplicate_beneficiary', status: 400, index };
      seenContacts.add(key);
      const hash = contactHash(contact);
      if (await store.countByHashSince(hash, new Date(+now() - 24 * HOUR_MS)) >= gymPassLimits().perTargetPerDay) return rateLimited();
      const member = await contacts.findMember(contact);
      if (member?.id === buyerId) return { error: 'invalid_beneficiaries', status: 400 };
      if (member && seenMembers.has(member.id)) return { error: 'invalid_beneficiaries', status: 400 };
      if (await store.leftBlock({ buyerId, contactHash: hash, userId: member?.id ?? null })) return { error: 'invalid_beneficiaries', status: 400 };
      if (member) seenMembers.add(member.id);
      people.push({ contact, memberId: member?.id ?? null, hash });
    }
    return { people };
  }

  /**
   * A member buys a pass. The price is the plan's (never the client's). ONE PaymentRequest for the full price;
   * nothing is active until it is approved. Coverage by category: individual = the buyer; couples = the buyer and
   * exactly one other person; group = the buyer and 2 up to (limit - 1) others.
   */
  async function purchase({ memberId, planId, beneficiaries = [], termsVersion, expectedPriceTzs }) {
    const member = await users.findByIdAsync(memberId);
    if (!member || member.userType !== 'member' || member.accountStatus === 'suspended') return { error: 'not_allowed', status: 403 };
    const plan = planId ? await store.getPlan(String(planId)) : null;
    if (!plan) return { error: 'plan_not_found', status: 404 };
    if (plan.status !== 'active') return { error: 'plan_not_available', status: 409 };
    const gym = gymOf(plan.gymId);
    if (!gym) return { error: 'gym_not_found', status: 404 };
    const sale = await gymGate.check(gym, GYM_PURPOSES.GYM_PASS);
    if (!sale.allowed) return gymRefusal(sale);
    if (plan.terms) {
      if (termsVersion == null) return { error: 'terms_not_accepted', status: 400, termsVersion: plan.termsVersion };
      if (Number(termsVersion) !== plan.termsVersion) return { error: 'terms_changed', status: 409, termsVersion: plan.termsVersion };
    }
    // Optional price check: a client that showed a price may ask us to refuse if it has changed since. Absent = no check.
    if (expectedPriceTzs !== undefined && expectedPriceTzs !== null && Number(expectedPriceTzs) !== plan.priceTzs) {
      return { error: 'price_changed', status: 409, priceTzs: plan.priceTzs, currency: CURRENCY };
    }
    const snapshot = { ...planSnapshot(plan), ...(plan.terms ? { termsAcceptedVersion: plan.termsVersion } : {}) };

    const resolved = await resolvePeople(memberId, beneficiaries ?? []);
    if (resolved.error) return resolved;
    const headcount = checkoutHeadcount(snapshot, resolved.people.length);
    if (headcount.error) return { status: 400, ...headcount };

    if (await store.openPurchase(memberId, plan.id)) return { error: 'payment_already_pending', status: 409 };

    const at = iso();
    const purchaseId = store.newId('gpu');
    const payment = {
      id: `pay_${randomUUID().slice(0, 8)}`, memberId, subscriptionId: null, tier: null, plan: null, gymId: gym.id,
      amountTzs: snapshot.priceTzs, status: 'pending', provider: 'admin_approved', reference: null,
      requestedAt: at, decidedAt: null, decidedBy: null, note: 'gym_pass',
    };
    const rows = [{
      id: store.newId('gpb'), purchaseId, userId: memberId, isPurchaser: true, slot: 1, status: 'active', createdAt: at, updatedAt: at,
    }, ...resolved.people.map((p, i) => ({
      id: store.newId('gpb'), purchaseId, userId: null, contactType: p.contact.type, contactValue: p.contact.value,
      contactHash: p.hash, contactMask: maskContact(p.contact.type, p.contact.value), addedBy: memberId, addedByRole: 'checkout',
      isPurchaser: false, slot: i + 2, status: 'pending_registration', createdAt: at, updatedAt: at,
    }))];
    const created = await store.createPurchase({
      purchase: { id: purchaseId, planId: plan.id, gymId: gym.id, purchaserId: memberId, status: 'pending_payment', snapshot, createdAt: at, updatedAt: at },
      beneficiaries: rows, payment,
    });
    if (created.error) return created;
    await audit(memberId, 'gym_pass_purchase_created', purchaseId, null, { planId: plan.id, gymId: gym.id, amountTzs: snapshot.priceTzs, people: rows.length, paymentRequestId: payment.id });
    const names = await namesOf([memberId]);
    return {
      status: 202,
      purchase: purchaseCore(created.purchase, {
        beneficiaries: created.beneficiaries.map(b => buyerBeneficiary(b, created.purchase, names, memberId)),
        slots: slotsOf(created.beneficiaries, created.purchase),
      }),
      paymentRequest: created.payment,
    };
  }

  async function cancelPurchase({ memberId, purchaseId }) {
    const out = await store.cancelOpen({ purchaseId: String(purchaseId), purchaserId: memberId, at: iso() });
    if (out.error) return out;
    await audit(memberId, 'gym_pass_purchase_cancelled', out.purchase.id, { status: 'pending_payment' }, { status: 'cancelled' });
    return { status: 200, purchase: purchaseCore(out.purchase) };
  }

  // ── payment → activation ───────────────────────────────────────────────────

  /** Languages first: a known person's own choice; a stranger gets the buyer's, else English. */
  const localeFor = async (userId, fallbackUserId) => {
    try {
      return (await localeOf(userId ?? fallbackUserId)) === 'sw' ? 'sw' : 'en';
    } catch { return 'en'; }
  };

  /**
   * WhatsApp first, SMS when WhatsApp cannot be used (dormant, no approved template, opted out is final).
   * At most `sendsPerPurchase` attempts per purchase (the counter is on the person's row); past it nothing is sent.
   * The SMS log keeps the text WITHOUT the invite link (`logText`): the link is a bearer-style secret.
   */
  async function deliver({ phone, kind, params, locale, reference, purchase = null, beneficiaryId = null }) {
    const via = [];
    if (!channels || !phone) return via;
    if (purchase && await store.sendsOfPurchase(purchase.id) >= gymPassLimits().sendsPerPurchase(purchase.snapshot.beneficiaryLimit)) return via;
    if (beneficiaryId) await store.bumpSends(beneficiaryId);
    let wa = null;
    // The invite template carries the link as a parameter: with no link there is nothing to put in it, so SMS only.
    if (channels.whatsapp && !(kind === 'invite' && !params.link)) {
      try { wa = await channels.whatsapp({ phone, kind, params, locale, reference }); } catch { wa = { status: 'failed' }; }
      if (wa?.status === 'sent') via.push('whatsapp');
    }
    if (!via.length && channels.sms && wa?.status !== 'skipped:recipient_opted_out') {
      try {
        const r = await channels.sms({
          phone, text: gymPassMessage(kind, params, locale), reference,
          logText: gymPassMessage(kind, { ...params, link: params.link ? '[invite link removed]' : params.link }, locale),
        });
        if (r?.status === 'sent') via.push('sms');
      } catch { /* a failed text never fails the pass */ }
    }
    return via;
  }

  /** The in-app notice in the reader's language, with both languages kept in `data` (the no-show notice's convention). */
  async function noticeFor(kind, params, userId, purchase) {
    const locale = await localeFor(userId, purchase.purchaserId);
    const en = gymPassNotice(kind, params, 'en');
    const sw = gymPassNotice(kind, params, 'sw');
    const text = locale === 'sw' ? sw : en;
    return {
      title: text.title, body: text.body,
      data: { purchaseId: purchase.id, gymId: purchase.gymId, locale, titleEn: en.title, bodyEn: en.body, titleSw: sw.title, bodySw: sw.body },
    };
  }

  async function phoneOf(b) {
    if (b.contactValue && b.contactType === 'phone') return b.contactValue;
    if (!b.userId) return null;
    // The plain contact is cleared once a person is attached: prefer the very number that was typed (by hash).
    const phones = (await contacts.contactsFor(b.userId)).filter(c => c.type === 'phone');
    return (phones.find(c => contactHash({ type: 'phone', value: normalizePhone(c.value) }) === b.contactHash) ?? phones[0])?.value ?? null;
  }

  const linkFor = (token) => {
    const base = String(baseLink() ?? '').trim().replace(/\/+$/, '');
    return base ? `${base}/gym-pass/#${token}` : null;
  };

  async function issueInvite(b, purchase) {
    const token = newToken();
    const cap = +now() + inviteExpiryDays() * 86_400_000;
    const expiresAt = new Date(Math.min(cap, +new Date(purchase.expiresAt)));
    await store.setInvite(b.id, { tokenHash: sha256(token), expiresAt });
    return { token, link: linkFor(token) };
  }

  /**
   * Tell each person the pass covers, once (the first caller to claim a person's notice sends it; a retried approval
   * finds it taken). Buyer: in-app + push. A person with an account: in-app + push and WhatsApp/SMS to their number.
   * A person without: the invite link by WhatsApp/SMS to the number the buyer gave (an email-only contact gets the
   * invite when the buyer or owner asks for the link: there is no email channel for this).
   */
  async function announce(purchase, rows) {
    const gym = gymOf(purchase.gymId);
    const buyer = await users.findByIdAsync(purchase.purchaserId);
    const base = { planName: purchase.snapshot.name, gymName: gym?.name ?? '', until: untilOf(purchase.expiresAt), buyerName: safeDisplayName(buyer?.displayName) || null };
    const sent = [];
    for (const b of rows) {
      if (b.status === 'removed') continue;
      try {
        if (!(await store.claimNotice(b.id, now()))) continue;
        if (b.isPurchaser) {
          await notify(b.userId, {
            id: `ntf_gpa_${b.id}`, type: 'gym_pass_active', ...await noticeFor('active', base, b.userId, purchase),
          });
          await store.recordNotified(b.id, ['in_app']);
          sent.push({ beneficiaryId: b.id, kind: 'purchaser', via: ['in_app'] });
        } else if (b.userId) {
          const via = ['in_app'];
          await notify(b.userId, {
            id: `ntf_gpb_${b.id}`, type: 'gym_pass_added', ...await noticeFor('added', base, b.userId, purchase),
          });
          const locale = await localeFor(b.userId, purchase.purchaserId);
          via.push(...await deliver({ phone: await phoneOf(b), kind: 'added', params: base, locale, reference: b.id, purchase, beneficiaryId: b.id }));
          // Same pacing stamp as an invite: the buyer's "send again" must not tell an account from no account (too_soon).
          if (via.length > 1) await store.recordSent(b.id, via, now()); else await store.recordNotified(b.id, via);
          sent.push({ beneficiaryId: b.id, kind: 'added', via });
        } else {
          // Someone who blocked the buyer (or whom the buyer blocked) is told nothing and gets no link.
          const known = b.contactValue ? await contacts.findMember({ type: b.contactType, value: b.contactValue }) : null;
          if (known && await blockedBetween(purchase.purchaserId, known.id)) { sent.push({ beneficiaryId: b.id, kind: 'suppressed', via: [] }); continue; }
          const invite = await issueInvite(b, purchase);
          const locale = await localeFor(null, purchase.purchaserId);
          const via = b.contactType === 'phone' && b.contactValue
            ? await deliver({ phone: b.contactValue, kind: 'invite', params: { ...base, link: invite.link }, locale, reference: b.id, purchase, beneficiaryId: b.id }) : [];
          // The "last sent" stamp (which paces resends) is set only when something actually went out.
          if (via.length) await store.recordSent(b.id, via, now()); else await store.recordNotified(b.id, via);
          sent.push({ beneficiaryId: b.id, kind: 'invite', via });
        }
      } catch (err) {
        console.warn(`[gym-pass] notifying ${b.id} failed: ${err?.message}`);
      }
    }
    return sent;
  }

  /** Was this purchase's payment already held because its gym could not take it? (Read by target, never the whole log.) */
  const wasHeld = async purchaseId => ((await auditLog.filterByColumnAsync?.('target', purchaseId)) || [])
    .some(a => a.action === 'gym_pass_purchase_fulfilment_held');

  /**
   * The hook of the payment service: a pass purchase's payment was decided. Approved → activate (one transaction,
   * dated from now); rejected / cancelled / put back to pending → access stops. Safe to call again.
   * → null | { error, status } (a refusal makes the payment service put the decision back).
   */
  async function onPaymentStatus(request, status, { actorId = null } = {}) {
    if (!request?.passPurchaseId) return null;
    try {
      if (status !== 'approved') {
        const out = await store.reverse({ paymentRequestId: request.id, to: status, at: now() });
        if (out.outcome === 'reversed') await audit(actorId, 'gym_pass_purchase_reversed', out.purchase.id, null, { status: out.purchase.status, payment: status });
        return null;
      }
      const pending = await store.purchaseForPayment(request.id);
      if (!pending) return { error: 'gym_pass_purchase_missing', status: 409 };
      // Already held for its gym: a repeated or late decision never activates it and never records a second refund due.
      if (await wasHeld(pending.id)) return null;
      // The gym was suspended, closed or never commercial by the time the money arrived: the payment stands, nothing
      // is activated, and the purchase waits as pending for a refund (Phase 1, Q-11).
      const fulfil = await gymGate.check(pending.gymId, GYM_PURPOSES.PAYMENT_FULFILMENT);
      if (!fulfil.allowed && fulfil.code !== 'gym_not_found') {
        await audit(actorId, 'gym_pass_purchase_fulfilment_held', pending.id, null, { gymEligibility: fulfil.code, paymentRequestId: request.id, refundDue: true });
        return null;
      }
      const resolved = new Map();
      for (const b of await store.pendingContactsOf(pending.id)) {
        if (!b.contactValue) continue;
        const member = await contacts.findMember({ type: b.contactType, value: b.contactValue });
        // Only an active member account is attached: a suspended, deleted or non-member account stays pending.
        if (member && await memberOk(member.id) && !await blockedBetween(pending.purchaserId, member.id)) resolved.set(b.id, member.id);
      }
      const out = await store.activate({ paymentRequestId: request.id, resolved, at: now() });
      if (out.outcome === 'activated') {
        await audit(actorId, 'gym_pass_purchase_activated', out.purchase.id, null, {
          expiresAt: out.purchase.expiresAt, people: out.beneficiaries.filter(b => b.status !== 'removed').length,
        });
      }
      if (out.outcome === 'activated' || out.outcome === 'already_active') await announce(out.purchase, out.beneficiaries);
      if (out.outcome === 'unavailable') return { error: 'gym_pass_not_activatable', status: 409 };
      return null;
    } catch (err) {
      console.error(`[gym-pass] payment ${request.id} (${status}) could not be applied: ${err?.message}`);
      return { error: 'gym_pass_activation_failed', status: 500 };
    }
  }

  // ── claiming (a person signs up) ───────────────────────────────────────────

  async function verifiedContactsOf(userId) {
    const all = (await contacts.contactsFor(userId))
      .map(c => ({ type: c.type, value: c.type === 'email' ? normalizeEmail(c.value) : c.type === 'phone' ? normalizePhone(c.value) : null }))
      .filter(c => c.value);
    return all.filter((c, i) => all.findIndex(x => x.type === c.type && x.value === c.value) === i);
  }

  const memberOk = async (userId) => {
    const u = await users.findByIdAsync(userId);
    return u && u.userType === 'member' && !['suspended', 'deleted'].includes(u.accountStatus) ? u : null;
  };

  /**
   * What an invitation link is for, before anyone signs in. No contact detail.
   * Expiry, consistently with claimForUser: the LINK expires (status 'expired' here, 410 on a claim made with its token),
   * which stops the link being used. It does not stop the person: signing up and VERIFYING the invited contact still
   * attaches them (claim without a token, or GET /me/gym-passes) until the pass itself ends.
   */
  async function previewInvite(raw) {
    const token = repairLinkToken(raw);
    if (!isTokenShape(token)) return { error: 'invalid_invitation', status: 404 };
    const b = await store.findByToken(sha256(token));
    if (!b) return { error: 'invalid_invitation', status: 404 };
    const p = await store.getPurchase(b.purchaseId);
    const usable = b.status === 'pending_registration' && p && effectivePurchaseStatus(p, now()) === 'active' && +new Date(b.inviteExpiresAt) > +now();
    const buyer = usable ? await users.findByIdAsync(p.purchaserId) : null;
    return {
      invitation: {
        status: usable ? 'pending' : 'expired',
        contactType: b.contactType,
        ...(usable ? { gymName: gymOf(p.gymId)?.name ?? null, planName: p.snapshot.name, until: p.expiresAt, buyerName: safeDisplayName(buyer?.displayName) } : {}),
      },
    };
  }

  /**
   * Attach this signed-in member to every pass waiting on a contact they have VERIFIED. With a link token the call
   * is also an answer to "is this link for me": it must match one of their verified contacts, else 403
   * contact_mismatch; the token alone attaches nothing. Idempotent.
   */
  async function claimForUser(userId, { token: raw = null } = {}) {
    const token = repairLinkToken(raw);
    if (!(await memberOk(userId))) return { error: 'not_allowed', status: 403 };
    const mine = await verifiedContactsOf(userId);
    let wanted = null;
    if (token != null) {
      if (!isTokenShape(token)) return { error: 'invalid_invitation', status: 404 };
      wanted = await store.findByToken(sha256(token));
      if (!wanted) return { error: 'invalid_invitation', status: 404 };
      if (+new Date(wanted.inviteExpiresAt) <= +now()) return { error: 'invitation_expired', status: 410 };
      if (!mine.some(c => c.type === wanted.contactType && c.value === wanted.contactValue)) {
        return { error: 'contact_mismatch', status: 403, contactType: wanted.contactType };
      }
    }
    const claimed = [];
    for (const b of await store.pendingForContacts(mine, now(), { tokenHash: token != null ? sha256(token) : null })) {
      // A person who left this buyer's passes is not re-attached by a pending row; nor across a member block.
      if (await store.leftBlock({ buyerId: b.purchaserId, contactHash: b.contactHash ?? null, userId })) continue;
      if (await blockedBetween(b.purchaserId, userId)) continue;
      const out = await store.claim({ beneficiaryId: b.id, userId, at: now() });
      if (out.outcome === 'claimed') {
        claimed.push(out.beneficiary.id);
        await audit(userId, 'gym_pass_beneficiary_claimed', out.beneficiary.id, { status: 'pending_registration' }, { status: 'active', purchaseId: out.purchase.id });
      }
    }
    return { claimed };
  }

  // ── the member's own view ──────────────────────────────────────────────────

  async function myPasses(userId) {
    await store.expireDue({ purchaserId: userId, at: now() });
    // Passes waiting on this member's verified contacts become theirs the moment they look.
    try { await claimForUser(userId); } catch (err) { console.warn('[gym-pass] claim skipped:', err?.message); }
    const bought = await store.purchasesForPurchaser(userId);
    const people = await store.beneficiariesOfMany(bought.map(p => p.id));
    const names = await namesOf(people.map(b => b.userId));
    const visits = await store.attendanceCounts(bought.map(p => p.id));
    const mine = await store.membershipsOfUser(userId);
    return {
      purchased: bought.map(p => {
        const rows = people.filter(b => b.purchaseId === p.id);
        return purchaseCore(p, {
          gym: gymSummary(p.gymId),
          payment: { status: p.paymentStatus ?? null, amountTzs: p.paymentAmountTzs ?? null },
          beneficiaries: rows.map(b => buyerBeneficiary(b, p, names, userId, visits)),
          slots: slotsOf(rows, p),
        });
      }),
      memberships: mine.filter(m => !m.isPurchaser).map(m => ({
        purchaseId: m.purchaseId, beneficiaryId: m.id, status: m.status, gym: gymSummary(m.gymId), plan: snapshotView(m.snapshot),
        purchaseStatus: effectivePurchaseStatus({ status: m.purchaseStatus, expiresAt: m.expiresAt }, now()),
        startsAt: m.startsAt ?? null, expiresAt: m.expiresAt ?? null, subscriptionId: m.subscriptionId ?? null,
      })),
    };
  }
  const gymSummary = (id) => { const g = gymOf(id); return g ? { id: g.id, name: g.name } : null; };

  // ── people on a purchase (buyer or gym owner) ──────────────────────────────

  /** Who is asking: the buyer, or an owner of the gym the pass is for. */
  function roleOn(purchase, { userId = null, owner = null }) {
    if (owner && owns(owner, purchase.gymId)) return 'owner';
    if (userId && purchase.purchaserId === userId) return 'purchaser';
    return null;
  }
  async function purchaseFor(purchaseId, actor) {
    const purchase = purchaseId ? await store.getPurchase(String(purchaseId)) : null;
    // Not found and not yours look the same: ids cannot be probed.
    if (!purchase || !roleOn(purchase, actor)) return { error: 'not_found', status: 404 };
    return { purchase, role: roleOn(purchase, actor) };
  }
  async function personView(role, purchase, b, viewerId) {
    const names = await namesOf([b.userId]);
    if (role === 'owner') return ownerBeneficiary(b, purchase, names);
    return buyerBeneficiary(b, purchase, names, viewerId, await store.attendanceCounts([purchase.id]));
  }

  /**
   * Add one person (buyer or owner). The answer never says whether the contact is a member: the buyer gets the
   * normal buyer view ('invited'), the owner a masked view ('invited', no ids, no name).
   * Limits (429 rate_limited): every attempt per actor per hour (failures included), successful adds per buyer per
   * hour / per owner per gym per hour, and per contact per day across everyone. Refusals: a contact the OWNER removed
   * from this purchase cannot be re-added by the buyer (the owner may); a person who LEFT is blocked for everybody.
   */
  async function addBeneficiary({ purchaseId, actor, body }) {
    const p = await purchaseFor(purchaseId, actor);
    if (p.error) return p;
    const actorId = actor.userId ?? actor.owner?.id ?? null;
    const lim = gymPassLimits();
    if (throttleAttempts(`${p.role}:${actorId}:${p.role === 'owner' ? p.purchase.gymId : ''}`)) return rateLimited(retryAfterHour());
    const contact = parseContact({ email: body?.email, phone: body?.phone });
    if (!contact) return { error: 'invalid_contact', status: 400 };
    const hash = contactHash(contact);
    const since = new Date(+now() - HOUR_MS);
    // Caps first (they depend on the contact and the actor only, never on whether an account exists).
    if (await store.countByHashSince(hash, new Date(+now() - 24 * HOUR_MS)) >= lim.perTargetPerDay) return rateLimited();
    const cap = p.role === 'owner' ? lim.ownerAddsPerGymPerHour : lim.buyerAddsPerHour;
    if (await store.countAddedSince({ addedBy: actorId, gymId: p.role === 'owner' ? p.purchase.gymId : null, since }) >= cap) return rateLimited(retryAfterHour());
    const buyerContacts = (await contacts.contactsFor(p.purchase.purchaserId)).map(c => `${c.type}:${c.type === 'email' ? normalizeEmail(c.value) : normalizePhone(c.value)}`);
    if (buyerContacts.includes(`${contact.type}:${contact.value}`)) return { error: 'cannot_add_yourself', status: 400 };
    const found = await contacts.findMember(contact);
    if (found?.id === p.purchase.purchaserId) return { error: 'cannot_add_person', status: 409 };
    if (await store.leftBlock({ buyerId: p.purchase.purchaserId, contactHash: hash, userId: found?.id ?? null })) return { error: 'cannot_add_person', status: 409 };
    if (p.role === 'purchaser' && await store.ownerRemoved({ purchaseId: p.purchase.id, contactHash: hash, userId: found?.id ?? null })) {
      return { error: 'removed_by_owner', status: 403 };
    }
    // Attached at once only if it is an active member account and no block stands between it and the buyer.
    const member = found && await memberOk(found.id) && !await blockedBetween(p.purchase.purchaserId, found.id) ? found : null;
    const out = await store.addBeneficiary({
      purchaseId: p.purchase.id, userId: member?.id ?? null, contact, contactHash: hash, contactMask: maskContact(contact.type, contact.value),
      addedBy: actorId, addedByRole: p.role === 'owner' ? 'owner' : 'buyer', at: now(),
    });
    if (out.error) return out;
    await audit(actorId, 'gym_pass_beneficiary_added', out.beneficiary.id, null, { purchaseId: p.purchase.id, slot: out.beneficiary.slot, role: p.role });
    await announce(out.purchase, [out.beneficiary]);
    const fresh = await store.getBeneficiary(out.beneficiary.id);
    if (p.role === 'owner') return { status: 201, beneficiary: ownerAddView(fresh) };
    // The buyer's answer is 'invited' for everyone (a person with an account reads the same as one without).
    return { status: 201, beneficiary: { ...(await personView(p.role, out.purchase, fresh, actor.userId)), status: 'invited' } };
  }

  async function changePerson({ purchaseId, beneficiaryId, actor, to }) {
    const p = await purchaseFor(purchaseId, actor);
    if (p.error) return p;
    const b = await store.getBeneficiary(String(beneficiaryId));
    if (!b || b.purchaseId !== p.purchase.id) return { error: 'not_found', status: 404 };
    const actorId = actor.userId ?? actor.owner?.id ?? null;
    const out = await store.changeStatus({
      beneficiaryId: b.id, to, role: p.role, actorId, removalCap: purchaserRemovalCap(p.purchase.snapshot), at: now(),
    });
    if (out.error) {
      // The buyer is not told what state a person is really in (it would say whether they have an account).
      if (p.role === 'purchaser') delete out.from;
      return out;
    }
    const action = { suspended: 'gym_pass_beneficiary_suspended', active: 'gym_pass_beneficiary_resumed', removed: 'gym_pass_beneficiary_removed' }[to];
    await audit(actorId, action, b.id, { status: out.before.status }, { status: out.beneficiary.status, role: p.role, purchaseId: p.purchase.id });
    return { beneficiary: await personView(p.role, out.purchase, out.beneficiary, actor.userId) };
  }
  const suspendBeneficiary = (a) => changePerson({ ...a, to: 'suspended' });
  const resumeBeneficiary = (a) => changePerson({ ...a, to: 'active' });
  const removeBeneficiary = (a) => changePerson({ ...a, to: 'removed' });

  /** A person covered by a pass leaves it themself (never the buyer, who paid). */
  async function leave({ userId, purchaseId }) {
    const rows = await store.beneficiariesOf(String(purchaseId));
    const mine = rows.find(r => r.userId === userId && r.status !== 'removed');
    if (!mine) return { error: 'not_found', status: 404 };
    if (mine.isPurchaser) return { error: 'cannot_remove_purchaser', status: 409 };
    // Leaving blocks this person (by every verified contact and by account) from this buyer's passes, see the store.
    const blockHashes = (await verifiedContactsOf(userId)).map(contactHash);
    const out = await store.changeStatus({ beneficiaryId: mine.id, to: 'removed', role: 'self', actorId: userId, blockHashes, at: now() });
    if (out.error) return out;
    await audit(userId, 'gym_pass_beneficiary_left', mine.id, { status: mine.status }, { status: 'removed', purchaseId: String(purchaseId) });
    return { ok: true };
  }

  /**
   * A fresh invite link for a person still waiting (the plain token is never stored). Returns the link to share
   * (null when no portal host is configured: GYM_PASS_INVITE_BASE_URL / PORTAL_PUBLIC_URL).
   * The answer must not tell the buyer whether the person already has an account (buyer views read "invited" for both):
   * a person already attached gets the same checks, the same pacing, the same answer shape (a link that opens to
   * "invitation not valid") and is told through the normal "added" notice instead of an invite.
   */
  async function resendInvite({ purchaseId, beneficiaryId, actor }) {
    const p = await purchaseFor(purchaseId, actor);
    if (p.error) return p;
    const b = await store.getBeneficiary(String(beneficiaryId));
    if (!b || b.purchaseId !== p.purchase.id || b.isPurchaser || !['pending_registration', 'active'].includes(b.status)) return { error: 'not_found', status: 404 };
    if (effectivePurchaseStatus(p.purchase, now()) !== 'active') return { error: 'pass_not_active', status: 409 };
    if (throttleAttempts(`resend:${actor.userId ?? actor.owner?.id}`)) return rateLimited(retryAfterHour());
    if (b.inviteSentAt && +now() - +new Date(b.inviteSentAt) < RESEND_WAIT_MS) return { error: 'too_soon', status: 429 };
    const pending = b.status === 'pending_registration';
    // A real token for a person waiting; a well-formed token that matches nothing for one already attached.
    const invite = pending ? await issueInvite(b, p.purchase) : { token: null, link: linkFor(newToken()) };
    const gym = gymOf(p.purchase.gymId);
    const buyer = await users.findByIdAsync(p.purchase.purchaserId);
    const params = { buyerName: safeDisplayName(buyer?.displayName) || null, planName: p.purchase.snapshot.name, gymName: gym?.name ?? '', link: invite.link };
    const locale = await localeFor(null, p.purchase.purchaserId);
    let via = [];
    if (pending) {
      via = b.contactType === 'phone' && b.contactValue
        ? await deliver({ phone: b.contactValue, kind: 'invite', params, locale, reference: `${b.id}:r`, purchase: p.purchase, beneficiaryId: b.id }) : [];
    } else if (b.contactType === 'phone') {
      const own = await localeFor(b.userId, p.purchase.purchaserId);
      via = await deliver({
        phone: await phoneOf(b), kind: 'added', locale: own, reference: `${b.id}:r`, purchase: p.purchase, beneficiaryId: b.id,
        params: { buyerName: params.buyerName, planName: params.planName, gymName: params.gymName, until: untilOf(p.purchase.expiresAt) },
      });
    }
    if (via.length) await store.recordSent(b.id, via, now());
    return { share: { link: invite.link, text: gymPassMessage('invite', params, locale) }, delivery: via };
  }

  // ── owner reports ──────────────────────────────────────────────────────────

  const countsOf = (rows) => ({
    total: rows.filter(r => r.status !== 'removed').length,
    active: rows.filter(r => r.status === 'active').length,
    pending: rows.filter(r => r.status === 'pending_registration').length,
    suspended: rows.filter(r => r.status === 'suspended').length,
  });

  async function saleView(p, rows, names, attendance) {
    return purchaseCore(p, {
      purchaser: { id: p.purchaserId, displayName: names.get(p.purchaserId) ?? null },
      payment: { status: p.paymentStatus ?? null, amountTzs: p.paymentAmountTzs ?? null, reference: p.paymentReference ?? null },
      beneficiaryCounts: countsOf(rows),
      slots: slotsOf(rows, p),
      ...(attendance ? { beneficiaries: rows.map(b => ownerBeneficiary(b, p, names, attendance)) } : {}),
    });
  }

  const parseLimit = (v) => Math.min(Math.max(parseInt(v, 10) || 50, 1), GYM_PASS_LIST_MAX);
  const asDate = (v) => { const d = v ? new Date(v) : null; return d && !Number.isNaN(+d) ? d : null; };

  /** Sales: one row per purchase (a group purchase is ONE sale with its people). ?status ?planId ?from ?to ?before ?limit */
  async function sales({ owner, gymId, query = {} }) {
    const g = await ownGym(owner, gymId);
    if (g.error) return g;
    await store.expireDue({ gymId, at: now() });
    const status = ['pending_payment', 'active', 'expired', 'cancelled'].includes(query.status) ? query.status : null;
    const list = await store.purchasesForGym(gymId, {
      status, planId: query.planId || null, from: asDate(query.from), to: asDate(query.to), before: asDate(query.before), limit: parseLimit(query.limit),
    });
    const people = await store.beneficiariesOfMany(list.map(p => p.id));
    const names = await namesOf(list.map(p => p.purchaserId));
    return { sales: await Promise.all(list.map(p => saleView(p, people.filter(b => b.purchaseId === p.id), names))) };
  }

  /** Memberships: purchases that are running (state=active, default) or have ended (state=expired), with their people. */
  async function memberships({ owner, gymId, query = {} }) {
    const g = await ownGym(owner, gymId);
    if (g.error) return g;
    await store.expireDue({ gymId, at: now() });
    const state = query.state === 'expired' ? 'expired' : 'active';
    const list = await store.purchasesForGym(gymId, { status: state, planId: query.planId || null, limit: parseLimit(query.limit), before: asDate(query.before) });
    const people = await store.beneficiariesOfMany(list.map(p => p.id));
    const names = await namesOf([...list.map(p => p.purchaserId), ...people.map(b => b.userId)]);
    const attendance = await store.attendanceCounts(list.map(p => p.id));
    return { state, memberships: await Promise.all(list.map(p => saleView(p, people.filter(b => b.purchaseId === p.id), names, attendance))) };
  }

  async function ownerPurchase(owner, gymId, purchaseId) {
    const g = await ownGym(owner, gymId);
    if (g.error) return g;
    await store.expireDue({ gymId, at: now() });
    const row = purchaseId ? await store.purchaseWithPayment(String(purchaseId)) : null;
    if (!row || row.gymId !== gymId) return { error: 'not_found', status: 404 };
    return { purchase: row };
  }

  async function purchaseDetail({ owner, gymId, purchaseId }) {
    const o = await ownerPurchase(owner, gymId, purchaseId);
    if (o.error) return o;
    const rows = await store.beneficiariesOf(o.purchase.id);
    const names = await namesOf([o.purchase.purchaserId, ...rows.map(b => b.userId)]);
    const attendance = await store.attendanceCounts([o.purchase.id]);
    return { sale: await saleView(o.purchase, rows, names, attendance) };
  }

  async function attendance({ owner, gymId, purchaseId, beneficiaryId, query = {} }) {
    const o = await ownerPurchase(owner, gymId, purchaseId);
    if (o.error) return o;
    const b = await store.getBeneficiary(String(beneficiaryId));
    if (!b || b.purchaseId !== o.purchase.id) return { error: 'not_found', status: 404 };
    const visits = await store.attendanceOf({ beneficiaryId: b.id, limit: parseLimit(query.limit) });
    return { beneficiaryId: b.id, visits };
  }

  /** Counts by category and duration, revenue (approved payments, once per purchase), people, expired. */
  async function summary({ owner, gymId, query = {} }) {
    const g = await ownGym(owner, gymId);
    if (g.error) return g;
    const at = now();
    await store.expireDue({ gymId, at });
    const plans = await store.listPlans(gymId);
    // ?from (inclusive) / ?to (exclusive): sales whose payment was approved in the range (PaymentRequest.decidedAt).
    const { purchases, people } = await store.summaryRows(gymId, { from: asDate(query?.from), to: asDate(query?.to) });
    const byPlan = new Map();
    const counted = new Set();
    const groups = { slots: 0, filled: 0 };
    const expiring = { withinDays: EXPIRING_SOON_DAYS, purchases: 0, people: 0 };
    const soon = +at + EXPIRING_SOON_DAYS * 86_400_000;
    const peopleBy = new Map();
    for (const r of people) peopleBy.set(r.purchaseId, [...(peopleBy.get(r.purchaseId) ?? []), r]);
    const byCategory = Object.fromEntries(PASS_CATEGORIES.map(c => [c, { sales: 0, revenueTzs: 0, beneficiaries: 0 }]));
    const byDuration = new Map();
    const out = {
      gymId, currency: CURRENCY,
      plans: { total: plans.length, active: plans.filter(p => p.status === 'active').length },
      sales: { count: 0, revenueTzs: 0, pendingPayment: 0 },
      beneficiaries: { active: 0, pendingRegistration: 0, suspended: 0 },
      memberships: { active: 0, expired: 0 },
    };
    for (const p of purchases) {
      if (p.status === 'pending_payment') { out.sales.pendingPayment += 1; continue; }
      // A sale is a purchase whose payment is approved; a reversed one (payment rejected later) is not.
      if (p.paymentStatus !== 'approved' || !['active', 'expired'].includes(p.status)) continue;
      const s = p.snapshot;
      const rows = peopleBy.get(p.id) ?? [];
      const covered = rows.filter(r => r.status !== 'removed').reduce((n, r) => n + r.n, 0);
      out.sales.count += 1;
      out.sales.revenueTzs += p.amountTzs ?? 0;
      byCategory[s.category].sales += 1;
      byCategory[s.category].revenueTzs += p.amountTzs ?? 0;
      byCategory[s.category].beneficiaries += covered;
      counted.add(p.id);
      const bp = byPlan.get(p.planId) ?? { planId: p.planId, name: s.name ?? null, category: s.category, sales: 0, revenueTzs: 0, people: 0 };
      bp.sales += 1; bp.revenueTzs += p.amountTzs ?? 0; bp.people += covered;
      byPlan.set(p.planId, bp);
      if (s.category === 'group') { groups.slots += Number(s.beneficiaryLimit) || 0; groups.filled += covered; }
      if (p.status === 'active' && p.expiresAt && +new Date(p.expiresAt) > +at && +new Date(p.expiresAt) <= soon) { expiring.purchases += 1; expiring.people += covered; }
      const key = `${s.durationValue}:${s.durationUnit}`;
      const d = byDuration.get(key) ?? { durationValue: s.durationValue, durationUnit: s.durationUnit, sales: 0, revenueTzs: 0 };
      d.sales += 1; d.revenueTzs += p.amountTzs ?? 0;
      byDuration.set(key, d);
      if (p.status === 'active') {
        out.memberships.active += 1;
        for (const r of rows) {
          if (r.status === 'active') out.beneficiaries.active += r.n;
          if (r.status === 'pending_registration') out.beneficiaries.pendingRegistration += r.n;
          if (r.status === 'suspended') out.beneficiaries.suspended += r.n;
        }
      } else out.memberships.expired += 1;
    }
    // Utilisation: visits on the counted sales (valid, disputed or flagged; never voided) against the people whose account is attached.
    const util = await store.utilisationRows(gymId);
    const visitsBy = new Map();
    let visits = 0;
    for (const v of util.visits) {
      if (!counted.has(v.purchaseId)) continue;
      visits += v.visits;
      visitsBy.set(v.beneficiaryId, (visitsBy.get(v.beneficiaryId) ?? 0) + v.visits);
    }
    const activeRows = util.active.filter(r => counted.has(r.purchaseId));
    const activePeople = activeRows.length;
    const withVisit = activeRows.filter(r => visitsBy.has(r.id)).length;
    const utilisation = {
      visits, peopleWithVisit: withVisit, peopleNeverVisited: activePeople - withVisit, activePeople,
      visitsPerActivePerson: activePeople ? Math.round((visits / activePeople) * 100) / 100 : 0,
    };
    return {
      ...out, byCategory, byDuration: [...byDuration.values()].sort((a, b) => b.sales - a.sales),
      byPlan: [...byPlan.values()].sort((a, b) => b.sales - a.sales || b.revenueTzs - a.revenueTzs),
      expiring, utilisation,
      groups: { slots: groups.slots, filled: groups.filled, fillRate: groups.slots ? Math.round((groups.filled / groups.slots) * 10000) / 10000 : 0 },
    };
  }

  return {
    // owner: plans
    listPlans, createPlan, updatePlan, setPlanStatus,
    // public + member
    publicPlans, purchase, cancelPurchase, myPasses, previewInvite, claimForUser, leave,
    // buyer or owner
    addBeneficiary, suspendBeneficiary, resumeBeneficiary, removeBeneficiary, resendInvite,
    // owner: reads
    sales, memberships, purchaseDetail, attendance, summary,
    // payment hook
    onPaymentStatus,
  };
}
