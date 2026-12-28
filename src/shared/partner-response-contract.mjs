// Partner response contracts (P6.1 §4, finding O-5).
//
// Everything a gym owner, trainer, vendor or their staff reads goes through here before it leaves the server.
// Two layers:
//   1. Explicit projections for the partner shapes that carried internal data (add-on offers and held add-ons):
//      only the fields named here leave.
//   2. `partnerContract(body)`: a recursive guard applied by every partner route. It removes, at any depth, keys that
//      are never a partner's business: staff and approver identifiers, request and decision references, agreement and
//      arrangement identifiers, other account identifiers, finance notes, provider references and evidence.
// Admin routes never use this module: administrative auditability is unchanged.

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
]));

/** Removes every internal key at any depth. Arrays and plain objects are copied; other values pass through. */
export function partnerContract(value) {
  if (Array.isArray(value)) return value.map(partnerContract);
  if (!value || typeof value !== 'object' || value instanceof Date || Buffer.isBuffer(value)) return value;
  // P7.0 §4: an entitlement source ("included by ...") names its kind, never the internal record behind it: an
  // arrangement, override or cohort id is FitFlex's commercial record, not the partner's.
  const internalSource = typeof value.source === 'string' && INTERNAL_SOURCES.has(value.source);
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (PARTNER_INTERNAL_KEYS.has(k) || (internalSource && k === 'id')) continue;
    out[k] = partnerContract(v);
  }
  return out;
}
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
  if (!body || body.error || !Array.isArray(body.addOns)) return partnerContract(body);
  return partnerContract({ ...body, addOns: body.addOns.map(o => ({ ...o, addOn: partnerAddOnView(o.addOn), version: partnerAddOnVersionView(o.version) })) });
}
/** GET /partner/addons/mine and single-instance answers (order, cancel, resume, renew). */
export function partnerAddOnHeld(body) {
  if (!body || body.error) return partnerContract(body);
  const out = { ...body };
  if (Array.isArray(out.addOns)) out.addOns = out.addOns.map(partnerAddOnInstanceView);
  if (out.instance) out.instance = partnerAddOnInstanceView(out.instance);
  if (out.addOn && ('billingAccountId' in out.addOn || 'status' in out.addOn)) out.addOn = partnerAddOnInstanceView(out.addOn);
  // An order answer: the internal charge record stays inside; the draft invoice is shown by its partner fields only.
  if ('charge' in out) delete out.charge;
  if (out.invoice) out.invoice = pick(out.invoice, PARTNER_ORDER_INVOICE_FIELDS);
  return partnerContract(out);
}
/** POST /partner/addons/preview: entitlement sources become their kind only (no arrangement or add-on record ids). */
export function partnerAddOnPreview(body) {
  if (!body || body.error) return partnerContract(body);
  const kindOf = s => (s && typeof s === 'object' ? (s.source ?? null) : s ?? null);
  return partnerContract({
    ...body,
    nextTier: undefined,
    entitlements: Array.isArray(body.entitlements) ? body.entitlements.map(({ steps, ...e }) => ({ ...e, sourceBefore: kindOf(e.sourceBefore), sourceAfter: kindOf(e.sourceAfter) })) : body.entitlements,
    protectedCommitments: Array.isArray(body.protectedCommitments) ? body.protectedCommitments.map(p => ({ kind: p.kind })) : body.protectedCommitments,
    commercialTerms: Array.isArray(body.commercialTerms) ? body.commercialTerms.map(t => ({ kind: t.kind, percent: t.percent ?? null, protected: t.protected === true })) : body.commercialTerms,
  });
}
