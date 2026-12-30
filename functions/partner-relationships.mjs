// Partner relationships P1 — who FitFlex wants to work with, what was said, what comes next (docs/partner-relationships.md).
// Dormant: every route answers 404 feature_disabled until PARTNER_RELATIONSHIPS is on. FitFlex staff only.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { partnerRelationshipService as svc } from '../src/bootstrap/services.mjs';
import { partnerRelationshipsOn } from '../src/shared/feature-flags.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';

const created = new Date().toISOString();
const BASE = '/admin/partner-relationships';
const on = (_req, res, next) => (partnerRelationshipsOn() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const officer = [on, requireAuth('admin'), requireAcl('partner_relations', 'partner_relations_manage')];
const manager = [on, requireAuth('admin'), requireAcl('partner_relations_manage')];
const route = (method, path, description, run, guards = officer) => ({
  created, method, path: `${BASE}${path}`, description: `Admin (PARTNER_RELATIONSHIPS), ${guards === manager ? 'partner_relations_manage' : 'partner_relations or partner_relations_manage'}: ${description}`, onGuard: routeGuard(method, guards),
  onRequest: async (req, res) => {
    try {
      const { error, status, ...rest } = await run({ id: req.params?.id, childId: req.params?.childId, body: req.body || {}, query: req.query || {}, actor: req.user });
      return error ? res.status(status || 400).json({ error, ...rest }) : res.status(status || 200).json(rest);
    } catch (err) {
      // The code only: a database message can quote what was typed.
      console.error(`[partner-relationships] ${method} ${path} failed: ${err?.code ?? err?.name ?? 'error'}`);
      return res.status(500).json({ error: 'partner_relationships_failed' });
    }
  },
});
const ONE = '/records/:id';
const R = 'Answers { relationship } (docs/partner-relationships.md). 404 relationship_not_found: none, or a colleague’s.';

export const partnerRelationships = route('get', '/records', 'relationships you may see, most important first. ?q (business or gym name), partnerType, stage, disposition (open by default; all), priority, responseStatus, officer (me | none | id), region, district, page. { relationships [], total, page, limit }.', a => svc.list(a));
export const partnerRelationshipCreate = route('post', '/records', `add one. Body: requestId, partnerType, name (not needed with gymId), source, sourceRef, gymId, adminRegionId, adminDistrictId, areaText, knownBranches, priority, priorityReason, notDuplicate. 201, or 200 { repeated: true } for the same requestId. ${R} 409 possible_duplicate { matches } | gym_already_linked | gym_merged | gym_archived.`, a => svc.create(a));
export const partnerRelationshipBoard = route('get', '/board', 'the same filters, one column per stage. { columns [{ stage, total, relationships [] }], limit }.', a => svc.board(a));
export const partnerRelationship = route('get', ONE, `one relationship: its gyms with live milestones, accounts, contacts, history (?page), follow-ups. ${R}`, a => svc.get(a));
export const partnerRelationshipEdit = route('patch', ONE, `change name, area, knownBranches, priority. Body: version. The source and type cannot change. ${R} 409 version_conflict.`, a => svc.edit(a));
export const partnerRelationshipStage = route('post', `${ONE}/stage`, `move it. Body: version, stage, reason (when skipping or going back). ${R} 409 not_activated { conversion } | relationship_not_open | version_conflict.`, a => svc.setStage(a));
export const partnerRelationshipDisposition = route('post', `${ONE}/disposition`, `open | on_hold (reviewOn) | declined (closeReason) | disqualified (closeNote). Body: version. Reopening is a manager’s. ${R}`, a => svc.setDisposition(a));
export const partnerRelationshipAssign = route('post', `${ONE}/assign`, `an officer takes an unassigned one (no officerId); a manager gives it to anyone, or to nobody (officerId: null). Body: version. ${R}`, a => svc.assign(a));
export const partnerRelationshipActivity = route('post', `${ONE}/activities`, `record what happened; nothing is sent. Body: requestId, kind (call | visit | message | email | meeting | demo | note), at, channel, contactId, responseStatus, note, followUpId (finishes that task). ${R}`, a => svc.addActivity(a));
export const partnerRelationshipCorrect = route('post', `${ONE}/activities/:childId/correct`, `add a correction; the first entry stays. Body: requestId, note, at, channel, responseStatus, contactId. ${R} 409 already_corrected.`, a => svc.correctActivity(a));
export const partnerRelationshipEraseNote = route('post', `${ONE}/activities/:childId/erase-note`, `remove a note’s text for good (a personal data request). ${R}`, a => svc.eraseNote(a), manager);
export const partnerRelationshipContactAdd = route('post', `${ONE}/contacts`, `add a business contact. Body: requestId, role, name, phone, email, preferredLanguage, mayContact, mayContactBasis. ${R}`, a => svc.addContact(a));
export const partnerRelationshipContactEdit = route('patch', `${ONE}/contacts/:childId`, `change a contact. Body: version (the contact’s). ${R}`, a => svc.editContact(a));
export const partnerRelationshipContactErase = route('post', `${ONE}/contacts/:childId/erase`, `erase a contact’s details for good. ${R}`, a => svc.eraseContact(a), manager);
export const partnerRelationshipFollowUp = route('post', `${ONE}/follow-ups`, `plan the next step. Body: requestId, kind, dueOn (YYYY-MM-DD), note. ${R}`, a => svc.addFollowUp(a));
export const partnerRelationshipFollowUpClose = route('post', `${ONE}/follow-ups/:childId/close`, `done | cancelled. Body: status. ${R}`, a => svc.closeFollowUp(a));
export const partnerRelationshipLink = route('post', `${ONE}/links`, `link a gym, or (manager) an account or organisation. Body: exactly one of gymId, userId, organizationId. ${R} 409 gym_already_linked { relationshipId, officer } | gym_merged | gym_archived.`, a => svc.link(a));
export const partnerRelationshipUnlink = route('post', `${ONE}/links/:childId/end`, `end a link; it stays in the history. Body: reason. ${R}`, a => svc.unlink(a));
export const partnerRelationshipFollowUps = route('get', '/my-follow-ups', 'open follow-ups by date. ?when = overdue | today | upcoming, who = me | all (manager), page. { followUps [], counts, total, page, limit }.', a => svc.followUps(a));
export const partnerRelationshipInbox = route('get', '/inbox', 'gyms no relationship is linked to; reading changes nothing. ?kind = open_claim | owner_registration | published_listing | directory_draft | existing_partner, q, region, district, page. { gyms [], counts, total, page, limit }.', a => svc.inbox(a));
export const partnerRelationshipInboxGym = route('get', '/inbox/:id', 'one of them, with its milestones and the relationships it may belong to. { gym, matches [] }. 409 gym_already_linked.', a => svc.inboxGym(a));
export const partnerRelationshipOfficers = route('get', '/officers', 'who a relationship can be given to. { officers [{ id, name }] }.', a => svc.officers(a), manager);
export const partnerRelationshipAreas = route('get', '/areas', 'regions and districts. { areas [] }.', a => svc.areas(a));
