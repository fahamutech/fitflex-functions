// Sharing activities between members: mutual follows, groups, the company
// audience, kudos, comments, blocking and reports. Everything a member
// shares is checked by socialService.canView on every read.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { requireGymAccess, effectiveOperator } from '../src/auth/org-authz.mjs';
import { socialService as svc, corporateService, resolveRequestUser, trainers, b2bEngagementAccess, shopService } from '../src/bootstrap/services.mjs';
import { chain } from '../src/shared/route-guard.mjs';
import { ugcReportsExtendedOn } from '../src/shared/feature-flags.mjs';
import { EXTENDED_REPORT_TARGETS, EXTENDED_REPORTER_ROLES, ANY_ROLE_REPORT_TARGETS, extendedReportLimiter } from '../src/services/social-report-targets.mjs';
import { limitOrNull } from '../src/shared/vendor-rate-limit.mjs';

const created = new Date().toISOString();
const member = requireAuth('member');

function send(res, result, ok = 200) {
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.status(ok).json(result);
}
const route = (method, path, description, handler, guard = member, extra = {}) => ({
  created, method, path, description, onGuard: guard, ...extra,
  onRequest: async (req, res) => send(res, await handler(req), method === 'post' && extra.createdStatus ? 201 : 200),
});
const me = req => req.user.sub;

// ── Settings, people, follows, blocks ───────────────────────────────────
export const socialSettings = route('get', '/me/social/settings', 'Member: default audience for new activities, invite code, blocked people.', req => svc.settings(me(req)));
export const updateSocialSettings = route('put', '/me/social/settings', 'Member: public profile on/off (on by default), and the default audience (Public + all groups by default). { publicProfile?, defaultShare?: null | { v: 2, friends, followers, public, groups: [id], company, allGroups } } — allGroups: every group the member is in when each activity is saved; left out means false.', req => svc.updateSettings(me(req), req.body || {}));
export const myConnections = route('get', '/me/connections', 'Member: friends (mutual follows), people you follow, and people who follow you.', req => svc.connections(me(req)));
export const findPeople = route('get', '/social/people', 'Member: find people who share a group or company with you (?q=name), or anyone by invite code (?code=).', req => svc.findPeople(me(req), { q: req.query?.q, code: req.query?.code }));
export const followPerson = route('post', '/me/follows', 'Member: follow someone. { userId } — you see each other\'s shared activity once they follow back.', req => svc.follow(me(req), req.body?.userId));
export const unfollowPerson = route('delete', '/me/follows/:userId', 'Member: stop following someone.', req => svc.unfollow(me(req), req.params.userId));
export const removeMyFollower = route('delete', '/me/followers/:userId', 'Member: remove someone who follows you.', req => svc.removeFollower(me(req), req.params.userId));
export const blockPerson = route('post', '/me/blocks', 'Member: block someone (hides you from each other, ends follows). { userId }', req => svc.block(me(req), req.body?.userId));
export const unblockPerson = route('delete', '/me/blocks/:userId', 'Member: unblock someone.', req => svc.unblock(me(req), req.params.userId));

// ── Sharing, feed, kudos, comments, reports ─────────────────────────────
export const shareMyActivity = route('put', '/me/activities/:id/sharing', 'Member: who can see one of your activities. { shareWith: null | { followers, groups: [id], company } }', req => svc.setActivitySharing(me(req), req.params.id, req.body || {}));
export const myFeed = route('get', '/me/feed', 'Member: what friends, group-mates and colleagues shared, newest first (last 30 days). ?before=ISO for the next page.', req => svc.feed(me(req), { before: req.query?.before || null }));
export const sharedActivity = route('get', '/social/activities/:id', 'Member: one shared activity with kudos and comments (only if you can see it).', req => svc.activityDetail(me(req), req.params.id));
export const activityEngagement = route('get', '/social/activities/:id/engagement', 'Poster: views (count only), who gave kudos and who commented — to follow them back.', req => svc.engagement(me(req), req.params.id));
export const exploreFeed = route('get', '/social/explore', 'Member: recent public posts from public profiles (last 14 days). ?before=ISO for the next page.', req => svc.explore(me(req), { before: req.query?.before || null }));
export const personProfile = route('get', '/social/people/:id', 'Member: someone\'s profile — follower counts, how you\'re connected, and the posts you can see. Public profiles, or people you\'re connected to.', req => svc.profilePage(me(req), req.params.id, { before: req.query?.before || null }));
export const giveKudos = route('post', '/social/activities/:id/kudos', 'Member: give kudos.', req => svc.toggleKudos(me(req), req.params.id, true));
export const takeBackKudos = route('delete', '/social/activities/:id/kudos', 'Member: take kudos back.', req => svc.toggleKudos(me(req), req.params.id, false));
export const activityComments = route('get', '/social/activities/:id/comments', 'Member: comments on a shared activity.', req => svc.listComments(me(req), req.params.id));
export const addActivityComment = route('post', '/social/activities/:id/comments', 'Member: comment. { text }', req => svc.addComment(me(req), req.params.id, req.body || {}), member, { createdStatus: true });
export const deleteActivityComment = route('delete', '/social/comments/:id', 'Member: delete your comment, or one on your activity.', req => svc.deleteComment(me(req), req.params.id));
// Reports. A person, activity, comment or group: members only, as always. With UGC_REPORTS_EXTENDED on, a review or
// an enquiry thread (EXTENDED_REPORT_TARGETS) can also be reported by trainers, vendors and gym accounts; off, those
// types are unknown (400 invalid_report) and this guard is `member` for every request. UGC_REPORTS.md.
const isExtendedReport = req => ugcReportsExtendedOn() && EXTENDED_REPORT_TARGETS.includes(req.body?.targetType);
// Vendor staff act only while an active staff member of the vendor in their token (as on the vendor routes).
async function activeVendorStaff(req, res, next) {
  if (req.user?.userType !== 'vendor_staff') return next();
  try {
    if (await shopService.isActiveStaff(req.user)) return next();
  } catch (error) {
    console.error('[social] staff lookup failed', { staffId: req.user.sub, error: error.message });
    return res.status(503).json({ error: 'authorization_unavailable' });
  }
  return res.status(403).json({ error: 'vendor_staff_inactive' });
}
const extendedReporter = chain(requireAuth(...EXTENDED_REPORTER_ROLES), activeVendorStaff);
// A shop enquiry thread: any signed-in role can be its buyer (POST /me/marketplace-enquiries asks for a session, no
// role), so any signed-in role may report one. Being a party to the thread is checked in the service and is the gate.
const anyRoleReporter = chain(requireAuth(), activeVendorStaff);
const reportGuard = (req, res, next) => {
  if (!isExtendedReport(req)) return member(req, res, next);
  return (ANY_ROLE_REPORT_TARGETS.includes(req.body.targetType) ? anyRoleReporter : extendedReporter)(req, res, next);
};
// The vendor whose enquiry threads the caller is party to: the vendor account itself, or staff who hold `customers`
// (the permission the vendor enquiry routes ask for). Anyone else is party only to threads they started.
async function reporterOf(req) {
  if (!isExtendedReport(req)) return {};
  if (req.user.userType === 'vendor') return { vendorId: req.user.sub };
  if (req.user.userType === 'vendor_staff') return { vendorId: (await shopService.authorizeStaff(req.user, 'customers')) ? req.user.vendorId : null };
  return {};
}
export const reportSocial = {
  created, method: 'post', path: '/social/reports', onGuard: reportGuard,
  description: 'Member: report a person, activity, comment or group. { targetType: user|activity|comment|group, targetId, reason? } → 201 { report: { id, status } }. With UGC_REPORTS_EXTENDED on, also targetType gym_review | trainer_review | product_review | trainer_enquiry | shop_enquiry, from a member, trainer, vendor, vendor staff or gym account (shop_enquiry: any signed-in role, since any role can be the buyer): 404 not_found when the review does not exist (or is already hidden) or the thread is not the caller\'s own; 400 own_content when the review is the caller\'s own; a second report while the first is open → 200 with the first report; more than 10 a minute → 429 rate_limited { retryAfterSeconds }; 20 open reports on these types already → 429 too_many_open_reports { limit }; a session with no account row → 403 reporter_account_required. Flag off: those types → 400 invalid_report.',
  onRequest: async (req, res) => {
    // 10 a minute per reporter on the new types; the four original targets are not limited (unchanged).
    if (isExtendedReport(req) && limitOrNull(extendedReportLimiter, me(req), res)) return;
    const { existing, ...result } = await svc.report(me(req), req.body || {}, await reporterOf(req));
    if (result.error === 'too_many_open_reports') return res.status(result.status).json({ error: result.error, limit: result.limit });
    send(res, result, existing ? 200 : 201);
  },
};

// ── Groups (members) ────────────────────────────────────────────────────
const asMember = req => ({ userId: me(req), ownerType: 'member' });
export const myGroups = route('get', '/me/groups', 'Member: groups you belong to or asked to join.', req => svc.myGroups(me(req)));
export const createMyGroup = route('post', '/me/groups', 'Member: create a group (you become its admin). { name, description?, joinPolicy: open|approval, discoverable? }', req => svc.createGroup({ ownerType: 'member', ownerId: me(req), createdBy: me(req) }, req.body || {}), member, { createdStatus: true });
export const discoverGroups = route('get', '/social/groups', 'Member: groups you can find and join (?q=). Company groups show only to that company\'s employees.', req => svc.discoverGroups(me(req), { q: req.query?.q }));
export const joinGroup = route('post', '/social/groups/join', 'Member: join by invite code, or a discoverable group by id. { inviteCode } | { groupId }', req => svc.joinGroup(me(req), req.body || {}));
export const groupDetail = route('get', '/social/groups/:id', 'Member: a group and (if you belong) its members.', req => svc.groupDetail(asMember(req), req.params.id));
export const updateGroup = route('patch', '/social/groups/:id', 'Group admin: edit a group.', req => svc.updateGroup(asMember(req), req.params.id, req.body || {}));
export const archiveGroup = route('post', '/social/groups/:id/archive', 'Group admin: close a group.', req => svc.archiveGroup(asMember(req), req.params.id));
export const leaveGroup = route('post', '/social/groups/:id/leave', 'Member: leave a group.', req => svc.leaveGroup(me(req), req.params.id));
export const manageGroupMember = route('post', '/social/groups/:id/members/:userId/:action', 'Group admin: approve | remove | make_admin | make_member.', req => svc.setMember(asMember(req), req.params.id, req.params.userId, req.params.action));

// ── Groups run by trainers, gyms and companies ──────────────────────────
async function trainerOwner(req) {
  const t = await trainers.findAsync(x => x.userId === req.user.sub);
  return t ? { ownerType: 'trainer', ownerId: t.id, createdBy: req.user.sub } : { error: 'trainer_profile_not_found', status: 404 };
}
async function gymOwner(req) {
  // Under V2_ORG_AUTHZ enforce, the gyms the persona's ACTIVE `members` memberships grant; off/shadow: the stored row.
  const owner = effectiveOperator(req, await resolveRequestUser(req));
  const mine = owner?.gymIds || (owner?.gymId ? [owner.gymId] : []);
  const gymId = req.query?.gymId || req.body?.gymId || (mine.length === 1 ? mine[0] : null);
  if (!gymId) return { error: 'gymId_required', status: 400 };
  if (!mine.includes(gymId)) return { error: 'not_your_gym', status: 403 };
  return { ownerType: 'gym', ownerId: gymId, createdBy: req.user.sub };
}
async function companyOwner(req) {
  const actor = await corporateService.resolveActorAccount({ userId: req.user.sub, userType: req.user.userType, corporateIdParam: req.query?.corporateId });
  return actor.error ? actor : { ownerType: 'corporate', ownerId: actor.corporateId, createdBy: req.user.sub };
}

function ownerRoutes(prefix, guards, resolve, label) {
  // One guard function (BFast runtime 2026-12-10 calls onGuard as a function; see src/shared/route-guard.mjs chain).
  const guard = chain(guards);
  const withOwner = fn => async req => { const o = await resolve(req); return o.error ? o : fn(o, req); };
  return {
    list: route('get', `${prefix}/groups`, `${label}: groups you run.`, withOwner(o => svc.ownedGroups(o)), guard),
    create: route('post', `${prefix}/groups`, `${label}: create a group members join with its invite code. { name, description?, joinPolicy, discoverable? }`, withOwner((o, req) => svc.createGroup(o, req.body || {})), guard, { createdStatus: true }),
    detail: route('get', `${prefix}/groups/:id`, `${label}: a group you run, with its members and requests.`, withOwner((o, req) => svc.groupDetail(o, req.params.id)), guard),
    update: route('patch', `${prefix}/groups/:id`, `${label}: edit a group.`, withOwner((o, req) => svc.updateGroup(o, req.params.id, req.body || {})), guard),
    archive: route('post', `${prefix}/groups/:id/archive`, `${label}: close a group.`, withOwner((o, req) => svc.archiveGroup(o, req.params.id)), guard),
    member: route('post', `${prefix}/groups/:id/members/:userId/:action`, `${label}: approve | remove | make_admin | make_member.`, withOwner((o, req) => svc.setMember(o, req.params.id, req.params.userId, req.params.action)), guard),
  };
}
const tr = ownerRoutes('/trainer', requireAuth('trainer'), trainerOwner, 'Trainer');
export const trainerGroups = tr.list; export const trainerCreateGroup = tr.create; export const trainerGroupDetail = tr.detail;
export const trainerUpdateGroup = tr.update; export const trainerArchiveGroup = tr.archive; export const trainerGroupMember = tr.member;
// One org-authz label for the six /owner/groups routes (they share this guard).
const gy = ownerRoutes('/owner', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('members', 'ANY /owner/groups*')], gymOwner, 'Gym');
export const ownerGroups = gy.list; export const ownerCreateGroup = gy.create; export const ownerGroupDetail = gy.detail;
export const ownerUpdateGroup = gy.update; export const ownerArchiveGroup = gy.archive; export const ownerGroupMember = gy.member;
const co = ownerRoutes('/corporate', [requireAuth('corporate_hr', 'admin'), requireAcl('corporate')], companyOwner, 'Company HR');
export const corporateGroups = co.list; export const corporateCreateGroup = co.create; export const corporateGroupDetail = co.detail;
export const corporateUpdateGroup = co.update; export const corporateArchiveGroup = co.archive; export const corporateGroupMember = co.member;

// A B2B organisation's own users run groups for its people, as a company's HR does.
async function organizationOwner(req) {
  const who = await b2bEngagementAccess.resolve(req);
  return who.error ? who : { ownerType: who.type, ownerId: who.id, createdBy: req.user.sub };
}
const og = ownerRoutes('/b2b/organizations/:organizationId', [requireAuth(), requireAcl('b2b')], organizationOwner, 'Organisation');
export const organizationGroups = og.list; export const organizationCreateGroup = og.create; export const organizationGroupDetail = og.detail;
export const organizationUpdateGroup = og.update; export const organizationArchiveGroup = og.archive; export const organizationGroupMember = og.member;

// ── Moderation (admin) ──────────────────────────────────────────────────
const adminGuard = chain(requireAuth('admin'), requireAcl('social'));
export const adminSocialReports = {
  created, method: 'get', path: '/admin/social/reports', onGuard: adminGuard,
  description: 'Admin: reports (?status=open|actioned|dismissed, default open). Open reports come OLDEST first, the other statuses newest first. ?limit (default and at most 200), ?cursor (the nextCursor of the page before) → { reports: [...], nextCursor } with nextCursor null on the last page; 400 invalid_filter { field: "cursor" }. Each report has `target`: what was reported (UGC_REPORTS.md for a review or an enquiry thread; a thread\'s messages and subject are included only while the report is open). A report on a review or thread also has reporterRole, reporterIsSubjectOwner (reviews: the reporter is the reviewed vendor, trainer or gym\'s own account; else null) and reporterParty (threads: member|trainer|customer|vendor; else null).',
  onRequest: async (req, res) => {
    const result = await svc.listReports({ status: req.query?.status ?? 'open', limit: req.query?.limit, cursor: req.query?.cursor });
    if (result.error) return res.status(result.status).json({ error: result.error, field: result.field });
    res.status(200).json(result);
  },
};
export const adminResolveSocialReport = route('post', '/admin/social/reports/:id/resolve', 'Admin: remove what was reported (hide comment, close group, make activity private; hide a reported review, close a reported enquiry thread) or dismiss. { action: remove|dismiss|clear_username } (clear_username: a reported user\'s username goes; needs MEMBER_USERNAMES)', req => svc.resolveReport(me(req), req.params.id, req.body || {}), adminGuard);
