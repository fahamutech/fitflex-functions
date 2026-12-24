// Partner response contracts (P6.1 §4, finding O-5; P7.0 closure §5 allow-lists).
//
// Everything a gym owner, trainer, vendor or their staff reads goes through here before it leaves the server.
// Two layers:
//   1. Explicit projections for the partner shapes that carried internal data (add-on offers and held add-ons):
//      only the fields named here leave.
//   2. `partnerContract(body)`: a recursive guard applied by every partner route. It removes, at any depth, keys that
//      are never a partner's business: staff and approver identifiers, request and decision references, agreement and
//      arrangement identifiers, other account identifiers, finance notes, provider references and evidence.
//   3. P7.0 closure §5: an explicit ALLOW-LIST per partner endpoint family (`partner-response-allowlist.mjs`): a key
//      that is not named there for that family does not leave, so a field added to a service later is withheld until
//      someone reviews it and adds it. The deny-list above still applies first. Map keys that are data (dotted registry
//      keys such as `gym.photos` or a meter key, and `*`) are not field names and pass.
//      Under the test runner on the isolated CI database an unlisted key is an error (the CI contract check); in any
//      other process it is dropped and its NAME (never its value) is logged once.
// Admin routes never use this module: administrative auditability is unchanged.
import fs from 'node:fs';
import { PARTNER_ALLOWED_KEYS } from './partner-response-allowlist.mjs';

/** Keys a partner response never carries, at any depth. */
export const PARTNER_INTERNAL_KEYS = Object.freeze(new Set([
  // Who did it inside FitFlex (staff and approvers).
  'createdBy', 'approvedBy', 'requestedBy', 'decidedBy', 'reviewedBy', 'verifiedBy', 'fulfilledBy', 'issuedBy', 'voidedBy',
  'recordedBy', 'cancelledBy', 'closedBy', 'repliedBy', 'authorId', 'staffUserId', 'actor', 'actorId', 'approverId', 'makerId', 'checkerId',
  // Internal records behind a decision.
  'requestId', 'decisionRef', 'agreementRef', 'arrangementId', 'caseId', 'financeCaseId', 'chargeId', 'priceId', 'taxPolicyRef',
  'partnerReference', 'evidence', 'evidenceRef', 'supportingEvidence',
  // Finance and review notes written by FitFlex.
  'reviewNote', 'verificationNote', 'fulfilmentNote', 'internalNote', 'financeNote', 'decisionNote', 'renewalStopReason',
  // Accounts and subscriptions behind the scenes.
  'billingAccountId', 'alignedSubscriptionId', 'subjectId', 'overrideId', 'cohortId',
  // Provider internals.
  'providerTransactionId', 'providerReference', 'providerRef', 'externalId', 'rawPayload', 'payload', 'callback', 'signature',
  'msisdn', 'phone', 'phoneNumber', 'fingerprint',
  // P7.0 closure §5 allow-list review: a payment notice's submitter and a usage dispute's raiser are user ids (a staff
  // member's when FitFlex recorded it; the role says who); source-system keys of usage events are not the partner's.
  'submittedBy', 'raisedBy', 'correlationId', 'idempotencyKey', 'authorizationRef',
  // P7.0 final acceptance, independent re-review M-2: what a provider charged FitFlex (reveals the margin) and the
  // internal PaymentRequest behind a partner's payment notice.
  'providerCostTzs', 'paymentRequestId',
]));

/** The partner endpoint families with their own allow-list. */
export const PARTNER_RESPONSE_GROUPS = Object.freeze(Object.keys(PARTNER_ALLOWED_KEYS));
const ALLOWED = Object.fromEntries(Object.entries(PARTNER_ALLOWED_KEYS).map(([g, keys]) => [g, new Set(keys)]));
/**
 * Keys that are data, not field names: dotted lowercase registry keys (feature and limit keys such as `gym.photos`,
 * `clients.active`; meter keys such as `gym.checkins`) and the wildcard. Field names are camelCase and never dotted.
 */
export const PARTNER_DATA_KEY = /^(\*|[a-z0-9_]+(\.[a-z0-9_]+)+)$/;

/** strict (test runner on the isolated CI database, or PARTNER_CONTRACT_STRICT=1) | record (PARTNER_CONTRACT_RECORD=<file>) | drop */
export function partnerContractMode(env = process.env) {
  if (env.PARTNER_CONTRACT_RECORD) return 'record';
  if (env.PARTNER_CONTRACT_STRICT === '1') return 'strict';
  if (env.PARTNER_CONTRACT_STRICT !== '0' && env.FITFLEX_USE_CI_DB === '1' && env.NODE_TEST_CONTEXT) return 'strict';
  return 'drop';
}
const warned = new Set();
function unlisted(group, key) {
  const mode = partnerContractMode();
  if (mode === 'strict') {
    const err = new Error(`partner response contract: "${key}" is not on the ${group} allow-list`);
    err.code = 'partner_contract_unlisted_key';
    console.error(`[partner-contract] unlisted key ${group}:${key}`);
    throw err;
  }
  if (mode === 'record') { try { fs.appendFileSync(process.env.PARTNER_CONTRACT_RECORD, `${group}\t${key}\n`); } catch { /* recording is best effort */ } return; }
  if (!warned.has(`${group}:${key}`)) { warned.add(`${group}:${key}`); console.warn(`[partner-contract] withheld unlisted key ${group}:${key}`); }
}

/**
 * Removes every internal key at any depth and, with a `group`, every key that family's allow-list does not name.
 * Arrays and plain objects are copied; other values pass through.
 */
export function partnerContract(value, group = null) {
  if (group != null && !ALLOWED[group]) throw new Error(`unknown partner response group: ${group}`);
  return project(value, group ? ALLOWED[group] : null, group);
}
function project(value, allowed, group) {
  if (Array.isArray(value)) return value.map(v => project(v, allowed, group));
  if (!value || typeof value !== 'object' || value instanceof Date || Buffer.isBuffer(value)) return value;
  // P7.0 §4: an entitlement source ("included by ...") names its kind, never the internal record behind it: an
  // arrangement, override or cohort id is FitFlex's commercial record, not the partner's.
  const internalSource = typeof value.source === 'string' && INTERNAL_SOURCES.has(value.source);
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (PARTNER_INTERNAL_KEYS.has(k) || (internalSource && k === 'id')) continue;
    if (allowed && !allowed.has(k) && !PARTNER_DATA_KEY.test(k)) { unlisted(group, k); continue; }
    out[k] = project(v, allowed, group);
  }
  return out;
}
/**
 * Independent re-review M-1: a refusal goes to the partner too. Its extra fields lose every internal key at any depth
 * (e.g. the arrangement id of a protected commitment). Error extras are refusal detail, not allow-listed data.
 */
export const partnerErrorBody = o => partnerContract(o, null);
/** Entitlement sources whose `id` is an internal commercial record (an add-on's id is the partner's own holding). */
export const INTERNAL_SOURCES = Object.freeze(new Set(['arrangement', 'override', 'cohort']));

const pick = (row, keys) => Object.fromEntries(keys.filter(k => row && k in row).map(k => [k, row[k]]));

/** One add-on product as a partner sees it. */
export const PARTNER_ADDON_FIELDS = Object.freeze(['id', 'key', 'name', 'nameSw', 'description', 'family', 'familyKey']);
/** One add-on version as a partner sees it: what it grants and how it is sold, never who approved it or why. */
export const PARTNER_ADDON_VERSION_FIELDS = Object.freeze(['id', 'version', 'kind', 'grants', 'billingModel', 'billingPeriod', 'billingAlignment',
  'expiryPolicy', 'durationDays', 'renewalPolicy', 'minQuantity', 'maxQuantity', 'effectiveFrom', 'effectiveTo']);
/** One held add-on: its state and dates, the invoice that pays it, and delivery state (not who delivered it). */
export const PARTNER_ADDON_INSTANCE_FIELDS = Object.freeze(['id', 'addOnId', 'addOnVersionId', 'status', 'source', 'quantity', 'pendingQuantity',
  'billingPeriod', 'aligned', 'startsAt', 'currentPeriodStart', 'currentPeriodEnd', 'graceEndsAt', 'cancelAtPeriodEnd', 'endReason',
  'invoiceId', 'createdAt', 'fulfilmentStatus', 'fulfilledAt', 'redundantSince', 'renewalStopped', 'isTest']);

/** The invoice an order raised, as the partner sees it. */
export const PARTNER_ORDER_INVOICE_FIELDS = Object.freeze(['id', 'number', 'status', 'currency', 'netTzs', 'taxTzs', 'totalTzs', 'balanceTzs', 'dueAt', 'issuedAt', 'isTest']);

export const partnerAddOnView = a => (a ? pick(a, PARTNER_ADDON_FIELDS) : a);
export const partnerAddOnVersionView = v => (v ? pick(v, PARTNER_ADDON_VERSION_FIELDS) : v);
export const partnerAddOnInstanceView = i => (i ? { ...pick(i, PARTNER_ADDON_INSTANCE_FIELDS), ...(i.addOn ? { addOn: partnerAddOnView(i.addOn) } : {}) } : i);

/** GET /partner/addons: the offers. */
export function partnerAddOnOffers(body) {
  if (!body || body.error || !Array.isArray(body.addOns)) return partnerContract(body, 'addons');
  return partnerContract({ ...body, addOns: body.addOns.map(o => ({ ...o, addOn: partnerAddOnView(o.addOn), version: partnerAddOnVersionView(o.version) })) }, 'addons');
}
/** GET /partner/addons/mine and single-instance answers (order, cancel, resume, renew). */
export function partnerAddOnHeld(body) {
  if (!body || body.error) return partnerContract(body, 'addons');
  const out = { ...body };
  if (Array.isArray(out.addOns)) out.addOns = out.addOns.map(partnerAddOnInstanceView);
  if (out.instance) out.instance = partnerAddOnInstanceView(out.instance);
  if (out.addOn && ('billingAccountId' in out.addOn || 'status' in out.addOn)) out.addOn = partnerAddOnInstanceView(out.addOn);
  // An order answer: the internal charge record stays inside; the draft invoice is shown by its partner fields only.
  if ('charge' in out) delete out.charge;
  if (out.invoice) out.invoice = pick(out.invoice, PARTNER_ORDER_INVOICE_FIELDS);
  return partnerContract(out, 'addons');
}
/** POST /partner/addons/preview: entitlement sources become their kind only (no arrangement or add-on record ids). */
export function partnerAddOnPreview(body) {
  if (!body || body.error) return partnerContract(body, 'addons');
  const kindOf = s => (s && typeof s === 'object' ? (s.source ?? null) : s ?? null);
  return partnerContract({
    ...body,
    nextTier: undefined,
    entitlements: Array.isArray(body.entitlements) ? body.entitlements.map(({ steps, ...e }) => ({ ...e, sourceBefore: kindOf(e.sourceBefore), sourceAfter: kindOf(e.sourceAfter) })) : body.entitlements,
    protectedCommitments: Array.isArray(body.protectedCommitments) ? body.protectedCommitments.map(p => ({ kind: p.kind })) : body.protectedCommitments,
    commercialTerms: Array.isArray(body.commercialTerms) ? body.commercialTerms.map(t => ({ kind: t.kind, percent: t.percent ?? null, protected: t.protected === true })) : body.commercialTerms,
  }, 'addons');
}
