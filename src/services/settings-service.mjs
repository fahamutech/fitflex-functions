// Platform settings service — subscription tiers, payout bands, trainer
// specialties. Seeds sane defaults on first read.
//
// Settings is the ONLY runtime source of FitFlex Pass tier prices and visit
// caps (owner decision 2026-10-19: no tier may be sold unless it is configured
// in Settings; fail closed). There is no fallback to built-in constants.
import { randomUUID } from 'node:crypto';
import { defaultSubscriptionTiers } from '../shared/default-subscription-tiers.mjs';
import { PASS_GYM_ACCESS } from '../shared/check-in-rules.mjs';
import { checkReason } from '../shared/admin-reason.mjs';
import { passAllGymsOn } from '../shared/feature-flags.mjs';
import { validateLipaNambaSettings } from '../shared/lipa-namba.mjs';
import { PASS_BUDGET_MAX, PASS_BUDGET_MIN, PASS_MAX_VISITS_LIMIT, passPlanOf, visitsByLevel } from '../shared/pass-visits.mjs';

const DEFAULT_SPECIALTIES = [
  'Yoga', 'Cardio', 'Aerobics', 'Weight Loss', 'Muscle Gain', 'Dance',
  'Physiotherapy', 'Women Only', 'Weight Training', 'Boxing', 'Pilates',
  'CrossFit', 'Swimming', 'Nutrition', 'HIIT', 'Stretching', 'Zumba',
  'Kickboxing', 'Calisthenics', 'Martial Arts',
];

export function createSettingsService({ platformSettings, auditLog, tierHolders = async () => 0, transaction = null,
  // PASS_ALL_GYMS: passes with an `allGyms` setting open every gym level (shared/pass-visits.mjs).
  allGymsOn = passAllGymsOn }) {
  function ensureDefaultSettings() {
    const existing = platformSettings.find(s => s.id === 'platform');
    if (existing) return existing;
    const defaults = {
      id: 'platform',
      // Same tiers as the start-up seed (seed-db): one default list, so the
      // first writer never decides the prices. Only used when no row exists.
      subscriptionTiers: defaultSubscriptionTiers(),
      payoutBands: [
        { key: 'band1', label: 'Band 1', minVisits: 1,  maxVisits: 2,  payoutTiming: 'daily',     commissionPct: 15 },
        { key: 'band2', label: 'Band 2', minVisits: 3,  maxVisits: 7,  payoutTiming: 'weekly',    commissionPct: 10 },
        { key: 'band3', label: 'Band 3', minVisits: 8,  maxVisits: 14, payoutTiming: 'biweekly',  commissionPct: 10 },
        { key: 'band4', label: 'Band 4', minVisits: 15, maxVisits: -1, payoutTiming: 'monthly',   commissionPct: 8  },
      ],
      paymentPeriodDays: 14,
      payoutModel: 'commission',
      currency: 'TZS',
      updatedAt: new Date().toISOString(),
    };
    // First-boot seed only: the primed cache already holds the row, so sync
    // readers are unaffected if the background write lands a moment later.
    platformSettings.insert(defaults);
    return defaults;
  }

  /**
   * A tier's visit allowance from its settings row: -1 = unlimited, a whole
   * number above zero = that many visits a cycle. Anything else (missing,
   * zero, text, fractions) is not a usable setting and gives null.
   */
  function visitCapOf(row) {
    if (row?.visits === undefined || row?.visits === null || row?.visits === '') return null;
    const v = Number(row.visits);
    if (v === -1) return Infinity;
    return Number.isInteger(v) && v > 0 ? v : null;
  }

  /** Switched off in Settings (only when the row carries such a field). */
  const switchedOff = (row) => row?.active === false || row?.enabled === false;

  function tierRow(tierKey) {
    if (!tierKey) return null;
    const settings = ensureDefaultSettings();
    return (settings.subscriptionTiers || []).find(t => t?.key === tierKey) ?? null;
  }

  /** The tier's every-gym plan while PASS_ALL_GYMS is on: null = none, false = set but unusable. */
  const planOf = (row) => (allGymsOn() ? passPlanOf(row) : null);

  function normalise(row, tierKey, visitCap, plan) {
    const price = Number(row.monthlyPrice);
    return {
      key: tierKey,
      label: row.label ?? null,
      price: Number.isFinite(price) ? price : 0,
      visitCap,
      gymAccess: row.gymAccess,
      multiGymPerDay: tierKey !== 'basic',
      // Only a FitFlex Pass follows it; a gym's own plan carrying a tier label keeps visitCap and gymAccess.
      ...(plan ? { allGyms: plan } : {}),
    };
  }

  /**
   * The tier as configured in Settings, for using a pass already held
   * (check-in, visit counts): present, not switched off, with an explicit
   * visits value and a known gymAccess. Otherwise null — never a built-in
   * fallback.
   */
  function getTierConfig(tierKey) {
    const row = tierRow(tierKey);
    if (!row || switchedOff(row)) return null;
    // Gym access must be a known value: a missing or unknown one would
    // otherwise read as "every gym" (fail closed).
    if (!PASS_GYM_ACCESS.includes(row.gymAccess)) return null;
    const visitCap = visitCapOf(row);
    if (visitCap === null) return null;
    const plan = planOf(row);
    if (plan === false) return null;   // half a setting is not a pass (fail closed)
    return normalise(row, tierKey, visitCap, plan);
  }

  /**
   * The tier if it may be SOLD today: configured (see getTierConfig) and with
   * a positive whole price. Otherwise null.
   */
  function sellableTier(tierKey) {
    const cfg = getTierConfig(tierKey);
    if (!cfg) return null;
    return Number.isInteger(cfg.price) && cfg.price > 0 ? cfg : null;
  }

  const isTierSellable = (tierKey) => sellableTier(tierKey) !== null;

  /** The keys of every tier that may be sold today, in Settings order. */
  function sellableTierKeys() {
    const settings = ensureDefaultSettings();
    return (settings.subscriptionTiers || []).map(t => t?.key).filter(k => k && isTierSellable(k));
  }

  function visitCapForTier(tierKey) {
    const cap = getTierConfig(tierKey)?.visitCap;
    return Number.isFinite(cap) ? cap : null;
  }

  /** The tier's price in Settings; 0 when the tier is not configured (never a built-in price). */
  function priceForTier(tierKey) {
    return Number(getTierConfig(tierKey)?.price ?? 0);
  }

  /** The member-facing catalogue: only tiers that may be sold today. */
  function publicTiers() {
    const settings = ensureDefaultSettings();
    return (settings.subscriptionTiers || []).filter(t => t?.key && isTierSellable(t.key)).map(t => {
      const plan = planOf(t);
      const levels = plan ? visitsByLevel(plan) : null;
      return {
        key: t.key,
        label: t.label,
        monthlyPrice: t.monthlyPrice,
        // App builds from before PASS_ALL_GYMS read only these two: every gym, and the most visits the pass can give.
        visits: levels ? Math.max(...levels.map(l => l.visits)) : t.visits,
        gymAccess: levels ? 'luxury_executive' : t.gymAccess,
        ...(levels ? { visitsByLevel: levels } : {}),
      };
    });
  }

  function adminGet() {
    return ensureDefaultSettings();
  }

  /**
   * Every pass tier row an admin saves must be complete, so nothing is sold
   * or checked in on half a setting: a unique key, a positive whole price, a
   * visits value (-1 = unlimited or a whole number > 0) and a known gymAccess.
   * Returns the first problem as { error, status: 400, tier, field } or null.
   */
  function invalidTiers(rows) {
    const bad = (tier, field, extra = {}) => ({ error: 'invalid_subscription_tier', status: 400, tier, field, ...extra });
    if (!Array.isArray(rows)) return bad(null, 'subscriptionTiers');
    // Under the fail-closed rule an empty list would stop every sale and
    // every check-in on a held pass; it is never a valid save.
    if (rows.length === 0) return bad(null, 'subscriptionTiers', { reason: 'empty' });
    const seen = new Set();
    for (const [i, row] of rows.entries()) {
      const tier = typeof row?.key === 'string' && row.key.trim() ? row.key : null;
      if (!tier) return bad(`#${i + 1}`, 'key');
      if (seen.has(tier)) return bad(tier, 'key', { reason: 'duplicate' });
      seen.add(tier);
      const price = Number(row.monthlyPrice);
      if (row.monthlyPrice === null || row.monthlyPrice === '' || !Number.isInteger(price) || price <= 0) return bad(tier, 'monthlyPrice');
      if (visitCapOf(row) === null) return bad(tier, 'visits', { hint: '-1 for unlimited, or a whole number above 0' });
      if (!PASS_GYM_ACCESS.includes(row.gymAccess)) return bad(tier, 'gymAccess', { allowed: PASS_GYM_ACCESS });
      if (passPlanOf(row) === false) {
        return bad(tier, 'allGyms', { hint: `budget ${PASS_BUDGET_MIN} to ${PASS_BUDGET_MAX} and maxVisits 1 to ${PASS_MAX_VISITS_LIMIT}, whole numbers; maxLuxury 1 to ${PASS_MAX_VISITS_LIMIT} or absent` });
      }
    }
    // Same effect as an empty list: every row switched off (active/enabled false).
    if (rows.every(switchedOff)) return bad(null, 'subscriptionTiers', { reason: 'none_on_sale' });
    return null;
  }

  /**
   * Owner decision 2026-10-19: a tier that is on sale today and that members still hold
   * (tierHolders) may not be removed, renamed or switched off by a save. Changing its
   * price, visits or gym access to other valid values is fine (invalid values are
   * refused earlier). → { error: 'tier_in_use', status: 409, tier, holders } or null.
   */
  async function tierTakenAway(rows) {
    const sellableAfter = (key) => {
      const row = rows.find(r => r?.key === key);
      return !!row && !switchedOff(row) && PASS_GYM_ACCESS.includes(row.gymAccess)
        && visitCapOf(row) !== null && Number.isInteger(Number(row.monthlyPrice)) && Number(row.monthlyPrice) > 0;
    };
    for (const key of sellableTierKeys()) {
      if (sellableAfter(key)) continue;
      const holders = await tierHolders(key);
      if (holders > 0) return { error: 'tier_in_use', status: 409, tier: key, holders };
    }
    return null;
  }

  // Cosmetic settings (trainer specialties) need no reason; pricing, payout and payment settings do.
  const REASONED_KEYS = ['subscriptionTiers', 'payoutBands', 'paymentPeriodDays', 'payoutModel', 'currency', 'manualPayment'];

  async function adminUpdate({ body, actorId }) {
    const sensitive = REASONED_KEYS.some(k => body[k] !== undefined);
    const checked = checkReason(body.reason, { required: sensitive });
    if (checked.error) return checked;
    if (body.subscriptionTiers !== undefined) {
      const invalid = invalidTiers(body.subscriptionTiers);
      if (invalid) return invalid;
      const inUse = await tierTakenAway(body.subscriptionTiers);
      if (inUse) return inUse;
    }
    // The Lipa Namba members pay by hand (LIPA_NAMBA_PAYMENTS). Saved here whether or not the switch is on.
    const lipaNamba = body.manualPayment === undefined ? null : validateLipaNambaSettings(body.manualPayment);
    if (lipaNamba?.error) return { ...lipaNamba, status: 400 };
    // Members' money goes there: who changed it always says why, whatever ADMIN_REASONS_REQUIRED says.
    if (lipaNamba && !checked.reason) return { error: 'reason_required', status: 400 };
    const current = ensureDefaultSettings();
    const before = { ...current };
    const allowed = ['subscriptionTiers', 'payoutBands', 'paymentPeriodDays', 'payoutModel', 'currency', 'trainerSpecialties'];
    const updates = {};
    for (const k of allowed) {
      if (body[k] !== undefined) updates[k] = body[k];
    }
    if (lipaNamba) updates.manualPayment = lipaNamba.value;
    updates.updatedAt = new Date().toISOString();
    // One database transaction: the settings change and its audit row commit together or not at all
    // (the in-memory copy changes only after the commit). `transaction` is always wired in production.
    const auditRow = (after) => ({
      id: randomUUID(), at: updates.updatedAt,
      actor: actorId, action: 'settings_updated',
      target: 'platform', before, after,
      reason: checked.reason
    });
    let updated;
    if (transaction) {
      updated = await transaction(async (trx) => {
        const next = await platformSettings.updateTrxAsync(trx, s => s.id === 'platform', updates);
        await auditLog.insertTrxAsync(trx, auditRow(next));
        return next;
      });
    } else {
      updated = await platformSettings.updateAsync(s => s.id === 'platform', updates);
      await auditLog.insertAsync(auditRow(updated));
    }
    return updated;
  }

  function getSpecialtiesList() {
    const settings = ensureDefaultSettings();
    return settings.trainerSpecialties || DEFAULT_SPECIALTIES;
  }

  async function addSpecialty(name) {
    if (!name?.trim()) return { error: 'name_required', status: 400 };
    const list = getSpecialtiesList();
    const trimmed = name.trim();
    if (list.some(s => s.toLowerCase() === trimmed.toLowerCase())) return { error: 'specialty_exists', status: 409 };
    const updated = [...list, trimmed];
    await platformSettings.updateAsync(s => s.id === 'platform', { trainerSpecialties: updated, updatedAt: new Date().toISOString() });
    return { specialties: updated };
  }

  async function deleteSpecialty(name) {
    const list = getSpecialtiesList();
    const updated = list.filter(s => s.toLowerCase() !== String(name).toLowerCase());
    await platformSettings.updateAsync(s => s.id === 'platform', { trainerSpecialties: updated, updatedAt: new Date().toISOString() });
    return { specialties: updated };
  }

  return {
    ensureDefaultSettings, getTierConfig, sellableTier, isTierSellable, sellableTierKeys, visitCapForTier, priceForTier,
    publicTiers, adminGet, adminUpdate, getSpecialtiesList, addSpecialty, deleteSpecialty,
  };
}
