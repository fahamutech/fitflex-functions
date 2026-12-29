// Gym directory Phase 4 · the rules of an owner claim, without a database (docs/gym-claims.md).
import { normalizeEmail, normalizePhone } from './identifiers.mjs';

export const CLAIM_ROLES = Object.freeze(['owner', 'authorised']);
export const CLAIM_STATUSES = Object.freeze(['submitted', 'info_requested', 'approved', 'rejected', 'withdrawn']);
export const OPEN_CLAIM = Object.freeze(['submitted', 'info_requested']);
export const EVIDENCE_KINDS = Object.freeze(['business_licence', 'tax_certificate', 'lease_or_bill', 'letter_of_authority', 'other']);
/** How FitFlex confirmed the claimant runs the gym. */
export const CLAIM_CHECKS = Object.freeze(['document', 'called_listed_phone', 'site_visit']);
export const REJECT_REASONS = Object.freeze(['not_the_owner', 'evidence_not_enough', 'wrong_gym', 'not_reachable', 'another_owner_approved', 'other']);
export const INFO_REASONS = Object.freeze(['document_missing', 'document_unreadable', 'document_does_not_match', 'contact_needed', 'other']);
export const MAX_EVIDENCE = 5;
export const MAX_OPEN_CLAIMS = 5;
export const COOL_OFF_DAYS = 7;
const TEXT_MAX = 500;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DAY_MS = 86_400_000;

const bad = (field, reason = 'invalid') => ({ error: 'invalid_field', status: 400, field, reason });

/** Free text, trimmed: { value } (null when blank) or an error. */
export function readText(raw, field) {
  if (raw === undefined || raw === null) return { value: null };
  if (typeof raw !== 'string') return bad(field);
  const value = raw.trim();
  return value.length > TEXT_MAX ? bad(field, 'too_long') : { value: value || null };
}

/** What a claimant sends: { row: { gymId, role, contactPhone, contactEmail, message } } or an error. */
export function readClaim(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('body');
  if (typeof body.gymId !== 'string' || !body.gymId.trim()) return bad('gymId', 'required');
  if (!CLAIM_ROLES.includes(body.role)) return bad('role');
  const contactPhone = normalizePhone(body.contactPhone);
  if (!contactPhone) return bad('contactPhone', body.contactPhone ? 'invalid' : 'required');
  const contactEmail = body.contactEmail ? normalizeEmail(body.contactEmail) : null;
  if (body.contactEmail && !(contactEmail && contactEmail.length <= 160 && EMAIL.test(contactEmail))) return bad('contactEmail');
  const message = readText(body.message, 'message');
  if (message.error) return message;
  return { row: { gymId: body.gymId.trim(), role: body.role, contactPhone, contactEmail, message: message.value } };
}

/**
 * Is the claimant confirmed well enough to approve? A visit to the gym is enough by itself. Otherwise two things are needed:
 * an accepted document, and a call to the phone number on the listing. → null, or why not.
 */
export function approvalProblem({ checks, acceptedDocuments, listedPhone }) {
  if (!Array.isArray(checks) || !checks.length || checks.some(c => !CLAIM_CHECKS.includes(c))) return 'checks_required';
  if (checks.includes('document') && !acceptedDocuments) return 'no_accepted_document';
  if (checks.includes('called_listed_phone') && !listedPhone) return 'listing_has_no_phone';
  if (checks.includes('site_visit')) return null;
  return checks.includes('document') && checks.includes('called_listed_phone') ? null : 'checks_not_enough';
}

/** When someone may claim the same gym again after a refusal, or null when they may now. */
export function coolOffUntil(rejectedAt, now) {
  if (!rejectedAt) return null;
  const until = new Date(new Date(rejectedAt).getTime() + COOL_OFF_DAYS * DAY_MS);
  return until > now ? until : null;
}
