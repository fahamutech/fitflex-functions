// Sharing activities between members.
//
// Who can see an activity someone shares (and nobody else):
//   friends   — people they follow AND who follow them back (mutual)
//   followers — anyone who follows them (no follow-back needed)
//   public    — any member, when their profile is public
//   groups    — members of those groups who are members themselves
//   company   — colleagues at the same company (members, never HR)
// Sharing is on by default (owner decision 2026-10-19): a profile is public
// and new activities go to Public and every group the member is in when the
// activity is created — including a member who never opened the settings
// (no SocialProfile row yet). The member can switch any of it off, and that
// choice is kept. Activities already saved keep who they were shared with.
// Following is instant;
// a follow on its own shows only Followers and Public posts. A block hides
// both people from each other entirely. Owners of trainer, gym or company
// groups manage the group; they don't see anyone's activity through it.
//
// A poster sees how many people viewed a post and who gave kudos or
// commented (to follow them back); viewers stay anonymous. Only public
// profiles can be found by name by anyone, have a profile of public posts,
// and appear in Explore.
//
// Never shared: the route, calories, notes about health — a shared activity
// shows its type, date, duration, distance, pace, splits and climb.
import { createCompanyDirectory, companyKey } from './company-directory.mjs';
import { randomUUID } from 'node:crypto';
import { MAX_OPEN_EXTENDED_REPORTS } from './social-report-targets.mjs';
import { notificationText } from '../shared/notification-texts.mjs';

// `corporate` is a company from the Corporate module; `organization` is a B2B
// organisation that never was one. Their groups behave the same.
export const GROUP_OWNER_TYPES = ['member', 'trainer', 'gym', 'corporate', 'organization'];
const JOIN_POLICIES = ['open', 'approval'];
const MAX_GROUP_MEMBERS = 5000;
const MAX_COMMENT = 500;
const FEED_DAYS = 30;
const FEED_PAGE = 20;
const EXPLORE_DAYS = 14;
const REPORT_TARGETS = ['user', 'activity', 'comment', 'group'];
/** GET /admin/social/reports: rows a page (default and most). */
export const REPORTS_PAGE_MAX = 200;
const DAY_MS = 86_400_000;

const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const id = prefix => `${prefix}_${randomUUID().slice(0, 12)}`;
const code = () => randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase();

/**
 * Everyone's starting default for new activities: Public, plus every group
 * they're in at the time (`allGroups`, expanded when an activity is saved).
 */
export const DEFAULT_SHARE = Object.freeze({ friends: false, followers: false, public: true, groups: Object.freeze([]), company: false, allGroups: true });
const defaultShareCopy = () => ({ ...DEFAULT_SHARE, groups: [] });

/** What a viewer may see of someone else's activity. */
export function publicActivity(a) {
  return {
    id: a.id,
    userId: a.userId,
    type: a.type,
    startedAt: a.startedAt,
    durationMinutes: a.durationMinutes ?? null,
    activeMinutes: a.activeMinutes ?? null,
    distanceKm: a.distanceKm ?? null,
    steps: a.steps ?? null,
    movingSeconds: a.movingSeconds ?? null,
    elevationGainM: a.elevationGainM ?? null,
    splits: a.splits ?? [],
    // The name the member gave it (e.g. "Morning run").
    title: a.source === 'manual' || a.source === 'fitflex' ? a.notes ?? null : null,
  };
}

export function createSocialService({
  usernames = null, users, activities, follows, blocks, profiles, groups, groupMembers, kudos, comments, reports, views = null,
  notify = async () => {}, auditLog = null, now = () => new Date(),
  // Trainer profiles, for the name a trainer is known by (optional).
  trainers = null,
  // Who belongs to a company or organisation (colleagues, company-only groups).
  directory = createCompanyDirectory({ users }),
  // Reviews and enquiry threads as report targets (social-report-targets.mjs), and the flag that opens them.
  extendedTargets = null, extendedReportsOn = () => false,
}) {
  // ── Relationships ──────────────────────────────────────────────────────

  async function isBlocked(a, b) {
    const mine = await blocks.filterByColumnAsync('blockerId', a);
    if (mine.some(x => x.blockedId === b)) return true;
    const theirs = await blocks.filterByColumnAsync('blockerId', b);
    return theirs.some(x => x.blockedId === a);
  }

  async function following(userId) {
    return new Set((await follows.filterByColumnAsync('followerId', userId)).map(f => f.followeeId));
  }

  async function followers(userId) {
    return new Set((await follows.filterByColumnAsync('followeeId', userId)).map(f => f.followerId));
  }

  async function friends(userId) {
    const [out, inc] = await Promise.all([following(userId), followers(userId)]);
    return new Set([...out].filter(x => inc.has(x)));
  }

  /** Groups the user is an active member of. */
  async function activeGroupIds(userId) {
    return new Set((await groupMembers.filterByColumnAsync('userId', userId))
      .filter(m => m.status === 'active').map(m => m.groupId));
  }

  /** The companies and organisations a member belongs to, as keys. Empty for anyone who isn't a member. */
  const companiesOf = userId => directory.keysOf(userId);
  const shareCompany = (a, b) => [...a].some(k => b.has(k));
  /** The company or organisation a group is only for, as a key; null for an open group. */
  const groupCompany = g => (g.corporateId ? companyKey('corporate', g.corporateId) : g.ownerType === 'organization' ? companyKey('organization', g.ownerId) : null);

  /** Can [viewerId] see [activity]? The one check every read goes through. */
  async function canView(viewerId, activity) {
    if (!activity) return false;
    if (activity.userId === viewerId) return true;
    const share = activity.shareWith;
    if (!share) return false;
    if (await isBlocked(viewerId, activity.userId)) return false;
    if (share.public && (await isPublic(activity.userId))) return true;
    if (share.followers && (await following(viewerId)).has(activity.userId)) return true;
    if (share.friends && (await friends(viewerId)).has(activity.userId)) return true;
    if (Array.isArray(share.groups) && share.groups.length) {
      const [mine, theirs] = await Promise.all([activeGroupIds(viewerId), activeGroupIds(activity.userId)]);
      if (share.groups.some(g => mine.has(g) && theirs.has(g))) return true;
    }
    if (share.company) {
      const [a, b] = await Promise.all([companiesOf(viewerId), companiesOf(activity.userId)]);
      if (shareCompany(a, b)) return true;
    }
    return false;
  }

  /** Public unless the member switched it off; no profile row yet counts as public. */
  async function isPublic(userId) {
    const p = await profiles.findByIdAsync(userId);
    return p ? p.publicProfile === true : true;
  }

  /**
   * Ids of public profiles: rows that say so, plus members who have no
   * profile row yet (public by default).
   */
  async function publicProfileIds() {
    const rows = await profiles.allAsync();
    const out = new Set(rows.filter(p => p.publicProfile === true).map(p => p.id));
    const known = new Set(rows.map(p => p.id));
    for (const u of await users.filterByColumnAsync('userType', 'member')) if (!known.has(u.id)) out.add(u.id);
    return out;
  }

  /** What other people see: the member's username when they have one, else their name. */
  async function nameOf(userId) {
    return (await usernames?.handleOf(userId)) ?? (await realNameOf(userId));
  }

  /** The person's own name (admin moderation views; never the username alone). */
  async function realNameOf(userId) {
    const u = await users.findByIdAsync(userId);
    // A trainer is known by the name on their trainer profile (their nickname
    // when they chose one), wherever they post, comment or join a group.
    if (u?.userType === 'trainer' && trainers) {
      const t = trainers.find(p => p.userId === userId);
      if (t?.displayName) return t.displayName;
    }
    return u?.displayName ?? null;
  }

  async function person(viewerId, userId, ctx = {}) {
    ctx.following ??= await following(viewerId);
    ctx.followers ??= await followers(viewerId);
    const f = ctx.following.has(userId), b = ctx.followers.has(userId);
    const handle = await usernames?.handleOf(userId);
    return {
      id: userId,
      displayName: handle ?? (await realNameOf(userId)),
      ...(handle ? { username: handle } : {}),
      relationship: f && b ? 'friends' : f ? 'following' : b ? 'follows_you' : 'none',
    };
  }

  // ── Profile & settings ────────────────────────────────────────────────

  async function profile(userId) {
    const existing = await profiles.findByIdAsync(userId);
    if (existing) return existing;
    const stamp = now().toISOString();
    const row = { id: userId, publicProfile: true, defaultShare: defaultShareCopy(), inviteCode: code(), createdAt: stamp, updatedAt: stamp };
    try {
      await profiles.insertAsync(row);
    } catch (err) {
      if (!/unique|duplicate/i.test(err.message ?? '')) throw err;
      return (await profiles.findByIdAsync(userId)) ?? row;
    }
    return row;
  }

  /**
   * Checks a share setting against what this member can actually use.
   * Returns null for private, or { friends, followers, public, groups, company }.
   * `allGroups` means every group the member is in: for a default
   * ([asDefault]) it is kept as is and expanded each time an activity is
   * saved; for one activity it is expanded now into the concrete groups.
   */
  async function normalizeShare(userId, raw, { asDefault = false } = {}) {
    if (raw == null || raw === false) return { share: null };
    if (typeof raw !== 'object') return { error: 'invalid_share', status: 400 };
    // Apps before followers/public (no `v: 2`) sent `followers` meaning
    // mutual friends; read it that way so nothing reaches more people than
    // its owner chose. Those apps never sent `allGroups`.
    const legacy = raw.v !== 2 && raw.friends === undefined && raw.allGroups === undefined;
    const friendsOn = legacy ? raw.followers === true : raw.friends === true;
    const followersOn = legacy ? false : raw.followers === true;
    const publicOn = legacy ? false : raw.public === true;
    if (publicOn && !(await isPublic(userId))) return { error: 'profile_not_public', status: 400 };
    let wanted = Array.isArray(raw.groups) ? [...new Set(raw.groups.filter(g => typeof g === 'string'))] : [];
    const mine = await activeGroupIds(userId);
    if (wanted.some(g => !mine.has(g))) return { error: 'not_in_group', status: 400 };
    // Saved without `allGroups`: the member chose specific groups (or none).
    const allGroups = raw.allGroups === true;
    if (allGroups && !asDefault) wanted = [...mine];
    const company = raw.company === true;
    if (company && !(await companiesOf(userId)).size) return { error: 'no_company', status: 400 };
    const keepAll = allGroups && asDefault;
    if (!friendsOn && !followersOn && !publicOn && !wanted.length && !company && !keepAll) return { share: null };
    const share = { friends: friendsOn, followers: followersOn, public: publicOn, groups: wanted, company };
    return { share: asDefault ? { ...share, allGroups } : share };
  }

  async function settings(userId) {
    const p = await profile(userId);
    return {
      defaultShare: p.defaultShare ?? null,
      publicProfile: p.publicProfile === true,
      inviteCode: p.inviteCode,
      hasCompany: (await companiesOf(userId)).size > 0,
      blocked: await Promise.all((await blocks.filterByColumnAsync('blockerId', userId))
        .map(async b => ({ id: b.blockedId, displayName: await nameOf(b.blockedId) }))),
    };
  }

  async function updateSettings(userId, body = {}) {
    const p = await profile(userId);
    const patch = { updatedAt: now().toISOString() };
    if (body.publicProfile !== undefined) {
      patch.publicProfile = body.publicProfile === true;
      await profiles.updateByIdAsync(p.id, patch);
      // Turning it off: public drops out of the default too.
      if (!patch.publicProfile && p.defaultShare?.public) {
        await profiles.updateByIdAsync(p.id, { defaultShare: { ...p.defaultShare, public: false } });
      }
    }
    if (body.defaultShare !== undefined) {
      const n = await normalizeShare(userId, body.defaultShare, { asDefault: true });
      if (n.error) return n;
      await profiles.updateByIdAsync(p.id, { defaultShare: n.share, updatedAt: now().toISOString() });
    }
    return { settings: await settings(userId) };
  }

  /**
   * The member's default for a new activity (used when one is created).
   * Always concrete: `allGroups` becomes the groups they're in right now,
   * so a group joined later gets what they log after joining.
   */
  async function defaultShareFor(userId) {
    const p = await profiles.findByIdAsync(userId);
    // No row yet: they never changed anything, so the starting default.
    const d = p ? p.defaultShare : defaultShareCopy();
    if (!d) return null;
    // Groups they've since left drop out; a company they've left does too.
    const mine = await activeGroupIds(userId);
    const n = await normalizeShare(userId, {
      v: 2,
      friends: d.friends === true,
      followers: d.followers === true,
      public: d.public === true && (await isPublic(userId)),
      groups: d.allGroups === true ? [...mine] : (d.groups ?? []).filter(g => mine.has(g)),
      company: d.company === true && (await companiesOf(userId)).size > 0,
    });
    return n.error ? null : n.share;
  }

  /**
   * Who a new activity is shared with: [raw] when the member chose while
   * saving, otherwise their default. Returns { share } or an error.
   */
  async function resolveShare(userId, raw) {
    if (raw === undefined) return { share: await defaultShareFor(userId) };
    return normalizeShare(userId, raw);
  }

  // ── Following & blocking ─────────────────────────────────────────────

  async function isMember(userId) {
    const u = await users.findByIdAsync(userId);
    return u?.userType === 'member' && u.accountStatus !== 'suspended' ? u : null;
  }

  async function follow(userId, targetId) {
    if (!targetId || targetId === userId) return { error: 'invalid_user', status: 400 };
    if (!(await isMember(targetId))) return { error: 'not_found', status: 404 };
    if (await isBlocked(userId, targetId)) return { error: 'not_found', status: 404 };
    const mine = await following(userId);
    if (!mine.has(targetId)) {
      try {
        await follows.insertAsync({ id: id('flw'), followerId: userId, followeeId: targetId, createdAt: now().toISOString() });
      } catch (err) {
        if (!/unique|duplicate/i.test(err.message ?? '')) throw err;
      }
      const back = (await following(targetId)).has(userId);
      const name = (await nameOf(userId)) ?? null;
      await notify(targetId, back
        ? { type: 'social_friends', ...notificationText('social_friends', { name }), data: { userId } }
        : { type: 'social_follow', ...notificationText('social_follow', { name }), data: { userId } });
    }
    return { person: await person(userId, targetId) };
  }

  async function unfollow(userId, targetId) {
    for (const f of await follows.filterByColumnAsync('followerId', userId)) {
      if (f.followeeId === targetId) await follows.removeByIdAsync(f.id);
    }
    return { person: await person(userId, targetId) };
  }

  /** Remove someone who follows you (they stop being a friend). */
  async function removeFollower(userId, followerId) {
    for (const f of await follows.filterByColumnAsync('followerId', followerId)) {
      if (f.followeeId === userId) await follows.removeByIdAsync(f.id);
    }
    return { person: await person(userId, followerId) };
  }

  async function block(userId, targetId) {
    if (!targetId || targetId === userId) return { error: 'invalid_user', status: 400 };
    const existing = (await blocks.filterByColumnAsync('blockerId', userId)).some(b => b.blockedId === targetId);
    if (!existing) await blocks.insertAsync({ id: id('blk'), blockerId: userId, blockedId: targetId, createdAt: now().toISOString() });
    await unfollow(userId, targetId);
    await removeFollower(userId, targetId);
    return { blocked: true };
  }

  async function unblock(userId, targetId) {
    for (const b of await blocks.filterByColumnAsync('blockerId', userId)) {
      if (b.blockedId === targetId) await blocks.removeByIdAsync(b.id);
    }
    return { blocked: false };
  }

  async function connections(userId) {
    const [out, inc] = await Promise.all([following(userId), followers(userId)]);
    const ctx = { following: out, followers: inc };
    const all = [...new Set([...out, ...inc])];
    const people = await Promise.all(all.map(u => person(userId, u, ctx)));
    const by = r => people.filter(p => p.relationship === r).sort((a, b) => (a.displayName ?? '').localeCompare(b.displayName ?? ''));
    return { friends: by('friends'), following: by('following'), followers: by('follows_you') };
  }

  /**
   * People the member can find: those sharing a group or company with them
   * (by name), or anyone by their invite code. No open search of everyone.
   */
  async function findPeople(userId, { q = '', code: invite = '' } = {}) {
    const out = new Map();
    const ctx = {};
    if (invite) {
      const p = (await profiles.allAsync()).find(x => x.inviteCode === String(invite).trim().toUpperCase());
      if (p && p.id !== userId && (await isMember(p.id)) && !(await isBlocked(userId, p.id))) {
        out.set(p.id, await person(userId, p.id, ctx));
      }
      return { people: [...out.values()] };
    }
    const query = String(q).trim().toLowerCase();
    if (query.length < 2) return { people: [] };
    const pool = new Set();
    // People you share a group or a company with: you already know them, so
    // their name matches even when they have a username.
    const contacts = new Set();
    for (const g of await activeGroupIds(userId)) {
      for (const m of await groupMembers.filterByColumnAsync('groupId', g)) if (m.status === 'active') contacts.add(m.userId);
    }
    for (const id of await directory.colleaguesOf(userId)) contacts.add(id);
    // Public profiles can be found by anyone.
    for (const pid of await publicProfileIds()) pool.add(pid);
    for (const id of contacts) pool.add(id);
    pool.delete(userId);
    for (const uid of pool) {
      if (out.size >= 30) break;
      const u = await users.findByIdAsync(uid);
      if (!u || u.userType !== 'member') continue;
      // Someone only reachable through a public profile who has a username is
      // found by that username, never by their real name: searching must not
      // be a way to link a real name to a handle.
      const handle = await usernames?.handleOf(uid);
      const byHandle = !!handle && handle.toLowerCase().includes(query.replace(/^@/, ''));
      const byName = (u.displayName ?? '').toLowerCase().includes(query);
      if (handle && !contacts.has(uid) ? !byHandle : !(byName || byHandle)) continue;
      if (await isBlocked(userId, uid)) continue;
      out.set(uid, await person(userId, uid, ctx));
    }
    return { people: [...out.values()] };
  }

  // ── Sharing an activity ──────────────────────────────────────────────

  async function setActivitySharing(userId, activityId, body = {}) {
    const a = await activities.findByIdAsync(activityId);
    if (!a || a.userId !== userId) return { error: 'not_found', status: 404 };
    const n = await normalizeShare(userId, body.shareWith ?? body);
    if (n.error) return n;
    await activities.updateByIdAsync(activityId, { shareWith: n.share });
    return { activityId, shareWith: n.share };
  }

  // ── Feed, kudos & comments ───────────────────────────────────────────

  async function socialCounts(viewerId, activityId, ownerId = null) {
    const k = await kudos.filterByColumnAsync('activityId', activityId);
    const c = (await comments.filterByColumnAsync('activityId', activityId)).filter(x => !x.deletedAt);
    const out = { kudos: k.length, youKudoed: k.some(x => x.userId === viewerId), comments: c.length };
    // Only the poster sees how many people viewed it.
    if (views && ownerId === viewerId) out.views = (await views.filterByColumnAsync('activityId', activityId)).length;
    return out;
  }

  async function feedItem(viewerId, a, ctx) {
    return {
      activity: publicActivity(a),
      owner: a.userId === viewerId ? { id: viewerId, displayName: await nameOf(viewerId), relationship: 'you' } : await person(viewerId, a.userId, ctx),
      sharedWith: a.userId === viewerId ? a.shareWith ?? null : undefined,
      ...(await socialCounts(viewerId, a.id, a.userId)),
    };
  }

  /**
   * What the member's friends, group-mates and colleagues shared (and the
   * member's own shared activities), newest first, the last 30 days.
   */
  async function feed(viewerId, { before = null } = {}) {
    // Everyone the viewer follows (their Followers / Public / Friends posts),
    // group-mates and colleagues; canView decides each post.
    const circle = new Set(await following(viewerId));
    for (const g of await activeGroupIds(viewerId)) {
      for (const m of await groupMembers.filterByColumnAsync('groupId', g)) if (m.status === 'active') circle.add(m.userId);
    }
    for (const id of await directory.colleaguesOf(viewerId)) circle.add(id);
    circle.add(viewerId);

    const since = +now() - FEED_DAYS * DAY_MS;
    const cutoff = before ? Date.parse(before) : Infinity;
    const candidates = [];
    for (const uid of circle) {
      for (const a of await activities.filterByColumnAsync('userId', uid)) {
        const t = +new Date(a.startedAt);
        if (!a.shareWith || t < since || !(t < cutoff)) continue;
        candidates.push(a);
      }
    }
    candidates.sort((x, y) => +new Date(y.startedAt) - +new Date(x.startedAt));
    const items = [];
    const ctx = {};
    for (const a of candidates) {
      if (items.length >= FEED_PAGE) break;
      if (await canView(viewerId, a)) items.push(await feedItem(viewerId, a, ctx));
    }
    const last = items[items.length - 1];
    return { items, next: items.length === FEED_PAGE ? new Date(last.activity.startedAt).toISOString() : null };
  }

  async function visible(viewerId, activityId) {
    const a = await activities.findByIdAsync(activityId);
    return (await canView(viewerId, a)) ? a : null;
  }

  async function activityDetail(viewerId, activityId) {
    const a = await visible(viewerId, activityId);
    if (!a) return { error: 'not_found', status: 404 };
    if (views && a.userId !== viewerId) {
      const seen = (await views.filterByColumnAsync('activityId', activityId)).some(v => v.userId === viewerId);
      if (!seen) {
        try {
          await views.insertAsync({ id: id('vw'), activityId, userId: viewerId, createdAt: now().toISOString() });
        } catch (err) {
          if (!/unique|duplicate/i.test(err.message ?? '')) throw err;
        }
      }
    }
    return { item: await feedItem(viewerId, a, {}), comments: (await listComments(viewerId, activityId)).comments };
  }

  /**
   * The poster's view of who engaged: everyone who gave kudos or commented
   * (with whether they follow each other, to follow back) and the number
   * of views. Viewers themselves stay anonymous.
   */
  async function engagement(userId, activityId) {
    const a = await activities.findByIdAsync(activityId);
    if (!a || a.userId !== userId) return { error: 'not_found', status: 404 };
    const ctx = {};
    const blockedIds = new Set([
      ...(await blocks.filterByColumnAsync('blockerId', userId)).map(b => b.blockedId),
    ]);
    const kudosFrom = [];
    for (const k of (await kudos.filterByColumnAsync('activityId', activityId)).sort((x, y) => +new Date(y.createdAt) - +new Date(x.createdAt))) {
      if (!blockedIds.has(k.userId)) kudosFrom.push(await person(userId, k.userId, ctx));
    }
    const seen = new Set();
    const commenters = [];
    for (const c of await comments.filterByColumnAsync('activityId', activityId)) {
      if (c.deletedAt || c.userId === userId || seen.has(c.userId) || blockedIds.has(c.userId)) continue;
      seen.add(c.userId);
      commenters.push(await person(userId, c.userId, ctx));
    }
    const viewCount = views ? (await views.filterByColumnAsync('activityId', activityId)).length : 0;
    return { views: viewCount, kudos: kudosFrom, commenters };
  }

  /** Recent public posts from public profiles the viewer doesn't follow yet (and their own feed stays separate). */
  async function explore(viewerId, { before = null } = {}) {
    const since = +now() - EXPLORE_DAYS * DAY_MS;
    const cutoff = before ? Date.parse(before) : Infinity;
    const mine = await following(viewerId);
    const publicIds = [...(await publicProfileIds())].filter(pid => pid !== viewerId);
    const candidates = [];
    for (const uid of publicIds) {
      if (await isBlocked(viewerId, uid)) continue;
      for (const a of await activities.filterByColumnAsync('userId', uid)) {
        const t = +new Date(a.startedAt);
        if (!a.shareWith?.public || t < since || !(t < cutoff)) continue;
        candidates.push(a);
      }
    }
    candidates.sort((x, y) => +new Date(y.startedAt) - +new Date(x.startedAt));
    const ctx = { following: mine };
    const items = [];
    for (const a of candidates.slice(0, FEED_PAGE)) items.push(await feedItem(viewerId, a, ctx));
    const last = items[items.length - 1];
    return { items, next: items.length === FEED_PAGE ? new Date(last.activity.startedAt).toISOString() : null };
  }

  /**
   * Someone's profile: name, follower counts, how you're connected, and the
   * posts you can see. Available for public profiles, and for people you're
   * connected to (follows either way, a shared group or company).
   */
  async function profilePage(viewerId, userId, { before = null } = {}) {
    if (!(await isMember(userId)) || (userId !== viewerId && (await isBlocked(viewerId, userId)))) return { error: 'not_found', status: 404 };
    const [pub, theirFollowers, theirFollowing] = await Promise.all([isPublic(userId), followers(userId), following(userId)]);
    let reachable = userId === viewerId || pub || theirFollowers.has(viewerId) || theirFollowing.has(viewerId);
    if (!reachable) {
      const [mine, theirs] = await Promise.all([activeGroupIds(viewerId), activeGroupIds(userId)]);
      reachable = [...mine].some(g => theirs.has(g));
    }
    if (!reachable) {
      const [a, b] = await Promise.all([companiesOf(viewerId), companiesOf(userId)]);
      reachable = shareCompany(a, b);
    }
    if (!reachable) return { error: 'not_found', status: 404 };
    const cutoff = before ? Date.parse(before) : Infinity;
    const posts = (await activities.filterByColumnAsync('userId', userId))
      .filter(a => (userId === viewerId ? !!a.shareWith : true) && +new Date(a.startedAt) < cutoff)
      .sort((x, y) => +new Date(y.startedAt) - +new Date(x.startedAt));
    const ctx = {};
    const items = [];
    for (const a of posts) {
      if (items.length >= FEED_PAGE) break;
      if (await canView(viewerId, a)) items.push(await feedItem(viewerId, a, ctx));
    }
    const p = userId === viewerId ? { id: userId, displayName: await nameOf(userId), relationship: 'you' } : await person(viewerId, userId, ctx);
    const last = items[items.length - 1];
    return {
      person: { ...p, publicProfile: pub, followers: theirFollowers.size, following: theirFollowing.size },
      items,
      next: items.length === FEED_PAGE ? new Date(last.activity.startedAt).toISOString() : null,
    };
  }

  async function toggleKudos(viewerId, activityId, on) {
    const a = await visible(viewerId, activityId);
    if (!a) return { error: 'not_found', status: 404 };
    const mine = (await kudos.filterByColumnAsync('activityId', activityId)).filter(k => k.userId === viewerId);
    if (on && !mine.length) {
      try {
        await kudos.insertAsync({ id: id('kud'), activityId, userId: viewerId, createdAt: now().toISOString() });
      } catch (err) {
        if (!/unique|duplicate/i.test(err.message ?? '')) throw err;
      }
      if (a.userId !== viewerId) {
        await notify(a.userId, { type: 'social_kudos', ...notificationText('social_kudos', { name: (await nameOf(viewerId)) ?? null }), data: { activityId } });
      }
    }
    if (!on) for (const k of mine) await kudos.removeByIdAsync(k.id);
    return socialCounts(viewerId, activityId);
  }

  async function listComments(viewerId, activityId) {
    const a = await visible(viewerId, activityId);
    if (!a) return { error: 'not_found', status: 404 };
    const rows = (await comments.filterByColumnAsync('activityId', activityId))
      .filter(c => !c.deletedAt)
      .sort((x, y) => +new Date(x.createdAt) - +new Date(y.createdAt));
    const out = [];
    for (const c of rows) {
      // Someone who blocked (or was blocked by) the viewer isn't shown.
      if (c.userId !== viewerId && (await isBlocked(viewerId, c.userId))) continue;
      out.push({
        id: c.id, text: c.text, createdAt: c.createdAt,
        author: { id: c.userId, displayName: await nameOf(c.userId) },
        canDelete: c.userId === viewerId || a.userId === viewerId,
      });
    }
    return { comments: out };
  }

  async function addComment(viewerId, activityId, body = {}) {
    const a = await visible(viewerId, activityId);
    if (!a) return { error: 'not_found', status: 404 };
    const t = text(body.text, MAX_COMMENT);
    if (!t) return { error: 'empty_comment', status: 400 };
    const row = { id: id('cmt'), activityId, userId: viewerId, text: t, createdAt: now().toISOString(), deletedAt: null };
    await comments.insertAsync(row);
    if (a.userId !== viewerId) {
      await notify(a.userId, { type: 'social_comment', ...notificationText('social_comment', { name: (await nameOf(viewerId)) ?? null, preview: t.slice(0, 80) }), data: { activityId } });
    }
    return { comment: { id: row.id, text: t, createdAt: row.createdAt, author: { id: viewerId, displayName: await nameOf(viewerId) }, canDelete: true } };
  }

  async function deleteComment(viewerId, commentId) {
    const c = await comments.findByIdAsync(commentId);
    if (!c || c.deletedAt) return { error: 'not_found', status: 404 };
    const a = await activities.findByIdAsync(c.activityId);
    if (c.userId !== viewerId && a?.userId !== viewerId) return { error: 'not_found', status: 404 };
    await comments.updateByIdAsync(commentId, { deletedAt: now().toISOString() });
    return { deleted: true };
  }

  // ── Groups ───────────────────────────────────────────────────────────

  function groupView(g, membership, count) {
    return {
      id: g.id, name: g.name, description: g.description ?? null,
      ownerType: g.ownerType, joinPolicy: g.joinPolicy, discoverable: g.discoverable === true,
      memberCount: count,
      you: membership ? { role: membership.role, status: membership.status } : null,
    };
  }

  async function memberCount(groupId) {
    return (await groupMembers.filterByColumnAsync('groupId', groupId)).filter(m => m.status === 'active').length;
  }

  function validateGroup(body, existing = null) {
    const name = text(body.name ?? existing?.name, 60);
    if (!name) return { error: 'invalid_name', status: 400 };
    const joinPolicy = body.joinPolicy ?? existing?.joinPolicy ?? 'approval';
    if (!JOIN_POLICIES.includes(joinPolicy)) return { error: 'invalid_join_policy', status: 400 };
    return {
      fields: {
        name,
        description: body.description !== undefined ? text(body.description, 300) : existing?.description ?? null,
        joinPolicy,
        discoverable: body.discoverable !== undefined ? body.discoverable === true : existing?.discoverable ?? false,
      },
    };
  }

  /**
   * Create a group. [owner] is { ownerType, ownerId, createdBy, corporateId? }
   * resolved by the route. A member who creates one is its first admin.
   */
  async function createGroup(owner, body = {}) {
    if (!GROUP_OWNER_TYPES.includes(owner.ownerType)) return { error: 'invalid_owner', status: 400 };
    const v = validateGroup(body);
    if (v.error) return v;
    const stamp = now().toISOString();
    const g = {
      id: id('grp'), ...v.fields,
      ownerType: owner.ownerType, ownerId: owner.ownerId,
      corporateId: owner.ownerType === 'corporate' ? owner.ownerId : null,
      inviteCode: code(), status: 'active', createdBy: owner.createdBy ?? null, createdAt: stamp, updatedAt: stamp,
    };
    await groups.insertAsync(g);
    if (owner.ownerType === 'member') {
      await groupMembers.insertAsync({ id: id('gmb'), groupId: g.id, userId: owner.ownerId, role: 'admin', status: 'active', createdAt: stamp, updatedAt: stamp });
    }
    return { group: { ...groupView(g, owner.ownerType === 'member' ? { role: 'admin', status: 'active' } : null, owner.ownerType === 'member' ? 1 : 0), inviteCode: g.inviteCode } };
  }

  /** Is [actor] allowed to manage [g]? Member admins, or the owning trainer/gym/company. */
  async function canManage(actor, g) {
    if (!g || g.status !== 'active') return false;
    if (actor.ownerType && actor.ownerType !== 'member') return g.ownerType === actor.ownerType && g.ownerId === actor.ownerId;
    const m = (await groupMembers.filterByColumnAsync('groupId', g.id)).find(x => x.userId === actor.userId);
    return m?.role === 'admin' && m.status === 'active';
  }

  async function updateGroup(actor, groupId, body = {}) {
    const g = await groups.findByIdAsync(groupId);
    if (!(await canManage(actor, g))) return { error: 'not_found', status: 404 };
    const v = validateGroup(body, g);
    if (v.error) return v;
    await groups.updateByIdAsync(groupId, { ...v.fields, updatedAt: now().toISOString() });
    return groupDetail(actor, groupId);
  }

  async function archiveGroup(actor, groupId) {
    const g = await groups.findByIdAsync(groupId);
    if (!(await canManage(actor, g))) return { error: 'not_found', status: 404 };
    await groups.updateByIdAsync(groupId, { status: 'archived', updatedAt: now().toISOString() });
    // Shares with the group simply stop matching (no active group).
    for (const m of await groupMembers.filterByColumnAsync('groupId', groupId)) await groupMembers.removeByIdAsync(m.id);
    return { archived: true };
  }

  /** Groups a member belongs to (or asked to join). */
  async function myGroups(userId) {
    const out = [];
    for (const m of await groupMembers.filterByColumnAsync('userId', userId)) {
      const g = await groups.findByIdAsync(m.groupId);
      if (!g || g.status !== 'active') continue;
      out.push({ ...groupView(g, m, await memberCount(g.id)), ...(m.role === 'admin' && { inviteCode: g.inviteCode }) });
    }
    return { groups: out.sort((a, b) => a.name.localeCompare(b.name)) };
  }

  /** Groups a trainer, gym or company owns. */
  async function ownedGroups(owner) {
    const out = [];
    for (const g of await groups.filterByColumnAsync('ownerId', owner.ownerId)) {
      if (g.ownerType !== owner.ownerType || g.status !== 'active') continue;
      const all = await groupMembers.filterByColumnAsync('groupId', g.id);
      out.push({ ...groupView(g, null, all.filter(m => m.status === 'active').length), inviteCode: g.inviteCode, pending: all.filter(m => m.status === 'pending').length });
    }
    return { groups: out.sort((a, b) => a.name.localeCompare(b.name)) };
  }

  /** Discoverable groups a member could join (company groups: their company only). */
  async function discoverGroups(userId, { q = '' } = {}) {
    const query = String(q).trim().toLowerCase();
    const companies = await companiesOf(userId);
    const mine = new Set((await groupMembers.filterByColumnAsync('userId', userId)).map(m => m.groupId));
    const out = [];
    for (const g of await groups.allAsync()) {
      if (g.status !== 'active' || !g.discoverable || mine.has(g.id)) continue;
      if (groupCompany(g) && !companies.has(groupCompany(g))) continue;
      if (query && !g.name.toLowerCase().includes(query)) continue;
      out.push(groupView(g, null, await memberCount(g.id)));
      if (out.length >= 30) break;
    }
    return { groups: out };
  }

  async function joinGroup(userId, { groupId = null, inviteCode = null } = {}) {
    if (!(await isMember(userId))) return { error: 'members_only', status: 403 };
    const all = await groups.allAsync();
    const g = inviteCode
      ? all.find(x => x.inviteCode === String(inviteCode).trim().toUpperCase())
      : all.find(x => x.id === groupId);
    if (!g || g.status !== 'active') return { error: 'not_found', status: 404 };
    // Without the code, only discoverable groups can be joined.
    if (!inviteCode && !g.discoverable) return { error: 'not_found', status: 404 };
    if (groupCompany(g) && !(await companiesOf(userId)).has(groupCompany(g))) return { error: 'company_only', status: 403 };
    const members = await groupMembers.filterByColumnAsync('groupId', g.id);
    const existing = members.find(m => m.userId === userId);
    if (existing) return { group: groupView(g, existing, members.filter(m => m.status === 'active').length) };
    if (members.length >= MAX_GROUP_MEMBERS) return { error: 'group_full', status: 409 };
    // An invite code lets you straight in; otherwise the group's policy decides.
    const status = inviteCode || g.joinPolicy === 'open' ? 'active' : 'pending';
    const stamp = now().toISOString();
    const row = { id: id('gmb'), groupId: g.id, userId, role: 'member', status, createdAt: stamp, updatedAt: stamp };
    await groupMembers.insertAsync(row);
    return { group: groupView(g, row, await memberCount(g.id)) };
  }

  async function leaveGroup(userId, groupId) {
    const members = await groupMembers.filterByColumnAsync('groupId', groupId);
    const m = members.find(x => x.userId === userId);
    if (!m) return { error: 'not_found', status: 404 };
    const g = await groups.findByIdAsync(groupId);
    // The last admin of a member-run group hands over first (or archives it).
    if (g?.ownerType === 'member' && m.role === 'admin' && !members.some(x => x.id !== m.id && x.role === 'admin' && x.status === 'active')) {
      if (members.some(x => x.id !== m.id && x.status === 'active')) return { error: 'last_admin', status: 409 };
      return archiveGroup({ userId }, groupId);
    }
    await groupMembers.removeByIdAsync(m.id);
    return { left: true };
  }

  async function groupDetail(actor, groupId) {
    const g = await groups.findByIdAsync(groupId);
    if (!g || g.status !== 'active') return { error: 'not_found', status: 404 };
    const members = await groupMembers.filterByColumnAsync('groupId', groupId);
    const mine = actor.userId ? members.find(m => m.userId === actor.userId) : null;
    const manager = await canManage(actor, g);
    // Members see the member list; managers also see who's waiting.
    if (!manager && mine?.status !== 'active') {
      return g.discoverable ? { group: groupView(g, mine, members.filter(m => m.status === 'active').length) } : { error: 'not_found', status: 404 };
    }
    const list = [];
    for (const m of members) {
      if (m.status !== 'active' && !manager) continue;
      const handle = await usernames?.handleOf(m.userId);
      list.push({ id: m.userId, displayName: await nameOf(m.userId), ...(handle ? { username: handle } : {}), role: m.role, status: m.status });
    }
    return {
      group: { ...groupView(g, mine, members.filter(m => m.status === 'active').length), ...(manager && { inviteCode: g.inviteCode }), canManage: manager },
      members: list.sort((a, b) => (a.status === b.status ? (a.displayName ?? '').localeCompare(b.displayName ?? '') : a.status === 'pending' ? -1 : 1)),
    };
  }

  async function setMember(actor, groupId, userId, action) {
    const g = await groups.findByIdAsync(groupId);
    if (!(await canManage(actor, g))) return { error: 'not_found', status: 404 };
    const m = (await groupMembers.filterByColumnAsync('groupId', groupId)).find(x => x.userId === userId);
    if (!m) return { error: 'not_found', status: 404 };
    const stamp = now().toISOString();
    if (action === 'approve') await groupMembers.updateByIdAsync(m.id, { status: 'active', updatedAt: stamp });
    else if (action === 'remove') {
      if (m.userId === actor.userId) return { error: 'use_leave', status: 400 };
      await groupMembers.removeByIdAsync(m.id);
    } else if (action === 'make_admin') await groupMembers.updateByIdAsync(m.id, { role: 'admin', status: 'active', updatedAt: stamp });
    else if (action === 'make_member') await groupMembers.updateByIdAsync(m.id, { role: 'member', updatedAt: stamp });
    else return { error: 'invalid_action', status: 400 };
    return groupDetail(actor, groupId);
  }

  // ── Reports ──────────────────────────────────────────────────────────

  /** The extended targets are report targets only while UGC_REPORTS_EXTENDED is on; off, they are unknown types. */
  const isExtendedTarget = targetType => !!extendedTargets && extendedTargets.types.includes(targetType);

  /**
   * `reporter` ({ vendorId? }) matters for the extended targets only: the vendor a vendor account or its staff acts for.
   * An extended target must exist and, for a thread, be the reporter's own (else 404 not_found, the same answer either
   * way); a second report while the first is still open answers with the first (`existing: true`, no new row).
   */
  async function report(reporterId, body = {}, reporter = {}) {
    const extended = isExtendedTarget(body.targetType) && extendedReportsOn();
    if ((!REPORT_TARGETS.includes(body.targetType) && !extended) || typeof body.targetId !== 'string' || !body.targetId) {
      return { error: 'invalid_report', status: 400 };
    }
    if (extended) {
      if (!(await extendedTargets.canReport({ userId: reporterId, vendorId: reporter.vendorId ?? null }, body.targetType, body.targetId))) {
        return { error: 'not_found', status: 404 };
      }
      if (await extendedTargets.isOwnReview(reporterId, body.targetType, body.targetId)) return { error: 'own_content', status: 400 };
      // A report belongs to an account row (SocialReport.reporterId). A session with none (the built-in super-admin)
      // can be the buyer of a shop thread, but has nothing to file a report under.
      if (!(await users.findByIdAsync(reporterId))) return { error: 'reporter_account_required', status: 403 };
      const mine = (await reports.filterByColumnAsync('reporterId', reporterId)).filter(r => r.status === 'open');
      const open = mine.find(r => r.targetType === body.targetType && r.targetId === body.targetId);
      if (open) return { report: { id: open.id, status: open.status }, existing: true };
      // One person cannot fill the moderators' queue: a ceiling on their open reports on the extended targets.
      if (mine.filter(r => isExtendedTarget(r.targetType)).length >= MAX_OPEN_EXTENDED_REPORTS) {
        return { error: 'too_many_open_reports', status: 429, limit: MAX_OPEN_EXTENDED_REPORTS };
      }
    }
    const row = { id: id('rpt'), reporterId, targetType: body.targetType, targetId: body.targetId, reason: text(body.reason, 500), status: 'open', resolvedBy: null, resolvedAt: null, createdAt: now().toISOString() };
    await reports.insertAsync(row);
    return { report: { id: row.id, status: row.status } };
  }

  const encodeReportCursor = r => Buffer.from(JSON.stringify([new Date(r.createdAt).toISOString(), r.id])).toString('base64url');
  function decodeReportCursor(raw) {
    try {
      const [at, rid] = JSON.parse(Buffer.from(String(raw), 'base64url').toString('utf8'));
      return typeof rid !== 'string' || Number.isNaN(Date.parse(at)) ? null : { at: Date.parse(at), id: rid };
    } catch { return null; }
  }

  /**
   * Admin: reports with what was reported. → { reports, nextCursor } | { error: 'invalid_filter', field: 'cursor', status: 400 }
   *
   * Order: OPEN reports oldest first, so a burst of new reports can never push an older one out of reach; the other
   * statuses newest first. A page is `limit` rows (default and most REPORTS_PAGE_MAX); `cursor` is the `nextCursor` of
   * the page before (null on the last page), as on GET /admin/audit-log.
   *
   * An enquiry thread is a private conversation. Its messages (and subject) are shown ONLY while the report is open:
   * once it is actioned or dismissed the target is the parties and the thread's status, nothing that was written.
   */
  async function listReports({ status = 'open', limit, cursor } = {}) {
    let after = null;
    if (cursor !== undefined && cursor !== null && cursor !== '') {
      after = decodeReportCursor(cursor);
      if (!after) return { error: 'invalid_filter', field: 'cursor', status: 400 };
    }
    const wanted = Math.floor(Number(limit));
    const pageSize = Number.isFinite(wanted) && wanted > 0 ? Math.min(wanted, REPORTS_PAGE_MAX) : REPORTS_PAGE_MAX;
    const dir = status === 'open' ? 1 : -1;
    const order = (a, b) => dir * ((+new Date(a.createdAt) - +new Date(b.createdAt)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const rows = (await reports.allAsync()).filter(r => !status || r.status === status).sort(order)
      .filter(r => !after || order({ createdAt: after.at, id: after.id }, r) < 0);
    const page = rows.slice(0, pageSize);
    const out = [];
    for (const r of page) {
      let target = null;
      let context = {};
      if (r.targetType === 'comment') {
        const c = await comments.findByIdAsync(r.targetId);
        target = c ? { text: c.text, author: await realNameOf(c.userId), authorUsername: (await usernames?.handleOf(c.userId)) ?? null, removed: !!c.deletedAt } : null;
      } else if (r.targetType === 'user') {
        target = { displayName: await realNameOf(r.targetId), username: (await usernames?.handleOf(r.targetId)) ?? null };
      } else if (r.targetType === 'group') {
        const g = await groups.findByIdAsync(r.targetId);
        target = g ? { name: g.name, archived: g.status !== 'active' } : null;
      } else if (r.targetType === 'activity') {
        const a = await activities.findByIdAsync(r.targetId);
        target = a ? { owner: await realNameOf(a.userId), type: a.type, title: a.notes ?? null } : null;
      } else if (isExtendedTarget(r.targetType)) {
        // Described whatever the flag says now: a report filed while it was on still has to be judged.
        target = await extendedTargets.describe(r.targetType, r.targetId, { withMessages: r.status === 'open' });
        context = await extendedTargets.reporterContext(r.reporterId, r.targetType, r.targetId);
      }
      out.push({ ...r, reporter: await realNameOf(r.reporterId), ...context, target });
    }
    return { reports: out, nextCursor: rows.length > pageSize ? encodeReportCursor(page[page.length - 1]) : null };
  }

  /** Admin: remove what was reported (hide the comment, archive the group, make the activity private) or dismiss. */
  async function resolveReport(adminId, reportId, { action } = {}) {
    const r = await reports.findByIdAsync(reportId);
    if (!r || r.status !== 'open') return { error: 'not_found', status: 404 };
    // clear_username: a reported member's username goes (they keep their name).
    if (action === 'clear_username' && r.targetType !== 'user') return { error: 'invalid_action', status: 400 };
    if (!['remove', 'dismiss', 'clear_username'].includes(action)) return { error: 'invalid_action', status: 400 };
    const stamp = now().toISOString();
    let threadStatus = null;   // a thread this closes: the state it was in, for the audit row
    if (action === 'clear_username') {
      if (!usernames) return { error: 'feature_disabled', status: 404 };
      await usernames.adminClear(adminId, r.targetId, r.reason ?? null);
    }
    if (action === 'remove') {
      if (r.targetType === 'comment') await comments.updateByIdAsync(r.targetId, { deletedAt: stamp });
      if (r.targetType === 'group') await groups.updateByIdAsync(r.targetId, { status: 'archived', updatedAt: stamp });
      if (r.targetType === 'activity') await activities.updateByIdAsync(r.targetId, { shareWith: null });
      // Reviews are hidden (and the rating worked out again); a thread is closed.
      if (isExtendedTarget(r.targetType)) {
        const removed = await extendedTargets.remove(r.targetType, r.targetId, adminId);
        if (removed.error) return removed;
        threadStatus = removed.threadStatus ?? null;
      }
    }
    await reports.updateByIdAsync(reportId, { status: action === 'dismiss' ? 'dismissed' : 'actioned', resolvedBy: adminId, resolvedAt: stamp });
    await auditLog?.insertAsync({ id: id('aud'), at: stamp, actor: adminId, action: `social_report.${action}`, target: reportId, before: { status: 'open', ...(threadStatus && { threadStatus: threadStatus.before }) }, after: { targetType: r.targetType, targetId: r.targetId, ...(threadStatus && { threadStatus: threadStatus.after }) } });
    return { resolved: true };
  }

  return {
    canView, defaultShareFor, resolveShare, settings, updateSettings, engagement, explore, profilePage,
    follow, unfollow, removeFollower, block, unblock, connections, findPeople,
    setActivitySharing, feed, activityDetail, toggleKudos, listComments, addComment, deleteComment,
    createGroup, updateGroup, archiveGroup, myGroups, ownedGroups, discoverGroups, joinGroup, leaveGroup,
    groupDetail, setMember,
    report, listReports, resolveReport,
    nameOf,
  };
}
