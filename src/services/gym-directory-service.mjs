// Gym directory Phase 2 — the admin's tools for directory listings (GYM_DIRECTORY, permission `directory`).
// docs/gym-directory/20-phase-2-plan.md. Only the three public… reads at the end are for anyone else (Phase 3,
// GYM_DIRECTORY_PUBLIC, off by default); everything above them is for staff.
//
// These tools act on LISTINGS only (commercialStatus 'none'). A partner gym answers 409 not_a_directory_listing, so
// directory staff can never change, unpublish or merge away a partner.
//
// Who: `actor` is the signed-in admin's claims. The role is checked here as well as on the route (directory-access.mjs):
// a contributor edits drafts; publishing, merging and archiving need `directory_manage`, whichever route asks.
//
// Publishing needs the owner's recorded permission (GymPublicationPermission; the policy is directoryPublicationBases).
// An owner who declines or withdraws takes the listing down at once. None of it shows anything to the public.
//
// Every write locks the gym row, checks it again, saves and writes its AuditLog row in one transaction. A save also
// carries the version (updatedAt) the person started from: if someone saved first → 409 listing_changed, nothing is
// overwritten. History, photos and favourites follow the same rule.
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { COMMERCIAL, LISTING, OPERATING, OWNERSHIP, PUBLICATION_BASIS, DIRECTORY_DEFAULTS, invalidCombination, isDirectoryOnly } from '../shared/gym-state.mjs';
import {
  EDITABLE_FIELDS, PERMISSION_DECISIONS, PERMISSION_METHODS, PHOTO_LIMITS, PHOTO_MAX, PHOTO_PERMISSIONS, duplicateReason, effectiveConsent, hasPin, mapKind, publicationCheck, readListing, textKey, verification,
} from '../shared/gym-directory-rules.mjs';
import { DIRECTORY, DIRECTORY_MANAGE, mayContributeListings, mayManageListings, needsScope } from '../shared/directory-access.mjs';
import { cleanReason } from '../shared/admin-reason.mjs';
import { looksLikeSvg, prepareHeroUpload, sniffImageType } from '../infra/hero-image-file.mjs';
import { COMPLETENESS_CLASSES, COMPLETENESS_KEYS, completenessOf, readWeights } from '../shared/gym-directory-completeness.mjs';
import { eatDay, readRange, teamReport } from '../shared/gym-directory-team-report.mjs';
import { CSV_BOM, csvRow } from '../shared/csv-export.mjs';
import { publicListing } from '../shared/public-gym-directory.mjs';
import { OPEN_PUBLIC_GATE } from './moderation-gate.mjs';

const fail = (error, status, extra = {}) => ({ error, status, ...extra });
const iso = v => (v ? new Date(v).toISOString() : null);
const pick = (row, keys) => Object.fromEntries(keys.map(k => [k, row?.[k] ?? null]));
const pair = (a, b) => (a < b ? { firstId: a, secondId: b } : { firstId: b, secondId: a });
const LIGHT = ['id', 'name', 'location', 'neighbourhood', 'regionId', 'cityId', 'districtId', 'adminRegionId', 'adminDistrictId', 'adminWardId', 'coordinates', 'publicPhone', 'status', 'commercialStatus',
  'ownershipStatus', 'listingVisibility', 'operatingStatus', 'infoVerifiedAt', 'infoVerifiedBy', 'mergedIntoGymId', 'archivedAt', 'createdBy', 'createdAt', 'updatedAt',
  // For completeness (gym-directory-completeness.mjs).
  'publicEmail', 'publicWebsite', 'socialLinks', 'operatingHours', 'amenities', 'description'];
const DETAIL = [...EDITABLE_FIELDS, 'slug', 'publicationBasis', 'publicationBasisNote', 'publicationBasisRecordedAt', 'listingOrigin', 'archiveReason'];
const PHOTO_SIZES = { large: { edge: 1600, quality: 80 }, small: { edge: 480, quality: 72 } };
const PHOTO_TYPES = new Set(['jpeg', 'png', 'webp', 'heif']);

export function createGymDirectoryService({ db, gyms, gymService, enabled = () => false, publicEnabled = () => false, publicGate = OPEN_PUBLIC_GATE, now = () => new Date(), imageGate,
  bases = () => [PUBLICATION_BASIS.OWNER_CONSENT], months = () => 6 }) {
  const off = () => fail('feature_disabled', 404);
  /** The completeness weights: GYM_DIRECTORY_COMPLETENESS_WEIGHTS when valid, else the approved default (said once in the log). */
  let warnedWeights = null;
  function weights() {
    const { weights: w, problem } = readWeights();
    if (problem && warnedWeights !== problem) { warnedWeights = problem; console.warn(`[gym-directory] GYM_DIRECTORY_COMPLETENESS_WEIGHTS not used (${problem}); using the default weights.`); }
    return w;
  }
  /** How many photos each gym shows (withdrawn ones are not counted). */
  async function shownPhotoCounts(q, ids = null) {
    const rows = await q('GymListingPhoto').whereNull('withdrawnAt').modify(b => { if (ids) b.whereIn('gymId', ids); }).groupBy('gymId').select('gymId').count({ n: '*' });
    return new Map(rows.map(r => [r.gymId, Number(r.n)]));
  }
  const scoreOf = (g, photoCounts, w = weights()) => completenessOf(g, { photos: photoCounts.get(g.id) ?? 0, verification: checkOf(g).status }, w);
  const audit = (q, { actorId, action, target, before = null, after = null, reason = null }) => q('AuditLog').insert({
    id: randomUUID(), at: new Date(), actor: actorId ?? 'system', action, target, before: before && JSON.stringify(before), after: after && JSON.stringify(after), reason,
  });

  /** The directory's own areas ("AdminArea"): regions, districts and the wards or shehias of `wardsOf` (a district id or ids). */
  async function areaMap(q = db, { wardsOf = [], ids = [] } = {}) {
    const parents = [wardsOf].flat().filter(Boolean).map(String); const exact = [ids].flat().filter(Boolean).map(String);
    // Retired regions and districts are kept: gyms that have one still show it, and an edit never drops it. They cannot be
    // chosen again (readListing). Retired wards or shehias are left out.
    const rows = await q('AdminArea')
      .where(b => {
        b.whereIn('level', ['region', 'district']);
        if (parents.length || exact.length) b.orWhere(w => w.where({ active: true }).where(x => { if (parents.length) x.whereIn('parentId', parents); if (exact.length) x.orWhereIn('id', exact); }));
      })
      .select('id', 'level', 'name', 'nameSw', 'parentId', 'zone', 'active');
    return new Map(rows.map(a => [a.id, a]));
  }
  /** A gym recorded only with the older targeting areas ("GeoArea") is placed by the link between the two; nothing is saved. */
  async function placer(q = db) {
    const links = new Map((await q('AdminAreaGeoLink').select('*')).map(l => [l.geoAreaId, l]));
    return (g) => {
      if (g.adminRegionId) return g;
      const l = links.get(g.districtId) ?? links.get(g.cityId) ?? links.get(g.regionId);
      return l ? { ...g, adminRegionId: l.regionId, adminDistrictId: g.adminDistrictId ?? l.districtId } : g;
    };
  }
  const areaOf = (g, areas) => ({
    region: areas.get(g.adminRegionId)?.name ?? null, district: areas.get(g.adminDistrictId)?.name ?? null,
    ward: areas.get(g.adminWardId)?.name ?? null, wardLevel: areas.get(g.adminWardId)?.level ?? null, neighbourhood: g.neighbourhood ?? null,
  });
  const version = g => iso(g.updatedAt);
  const checkOf = g => verification(g.infoVerifiedAt, { months: months(), now: now() });
  const isDue = g => ['never', 'overdue'].includes(checkOf(g).status);
  async function namesOf(q, ids) {
    const list = [...new Set(ids.filter(Boolean))];
    return new Map(list.length ? (await q('User').whereIn('id', list).select('id', 'displayName')).map(u => [u.id, u.displayName]) : []);
  }
  /**
   * The owner's answer for each gym, taking in the records merged into it (effectiveConsent; the database applies the
   * same rule). Map gymId → { decision: granted | declined | withdrawn | conflict | null, row: the newest answer that
   * gives that decision (for the publication note), own: the gym's own newest answer, merged: [{ id, name, mergedAt }],
   * latest: Map gymId → newest answer, for the gym and its merged records }. `ids`: only these gyms (default: all).
   */
  async function consents(q, ids = null) {
    const kids = await q('Gym').whereNotNull('mergedIntoGymId').modify(b => { if (ids) b.whereIn('mergedIntoGymId', ids); }).select('id', 'name', 'mergedIntoGymId', 'mergedAt');
    const all = ids ? [...new Set([...ids, ...kids.map(k => k.id)])] : null;
    const rows = await q('GymPublicationPermission').modify(b => { if (all) b.whereIn('gymId', all); }).orderBy('seq', 'desc');
    const latest = new Map();
    for (const r of rows) if (!latest.has(r.gymId)) latest.set(r.gymId, r);
    const kidsOf = new Map();
    for (const k of kids) kidsOf.set(k.mergedIntoGymId, [...(kidsOf.get(k.mergedIntoGymId) ?? []), k]);
    const out = new Map();
    for (const id of ids ?? new Set([...latest.keys(), ...kidsOf.keys()])) {
      const merged = kidsOf.get(id) ?? [];
      const lastMergeAt = merged.reduce((m, k) => (k.mergedAt && (!m || +new Date(k.mergedAt) > +new Date(m)) ? k.mergedAt : m), null);
      const group = [latest.get(id), ...merged.map(k => latest.get(k.id))].filter(Boolean);
      const decision = effectiveConsent({ gymId: id, latest: group, lastMergeAt });
      const row = decision && decision !== 'conflict' ? group.filter(r => r.decision === decision).sort((a, b) => Number(b.seq) - Number(a.seq))[0] : null;
      out.set(id, { decision, row, own: latest.get(id) ?? null, merged, latest, lastMergeAt });
    }
    return out;
  }
  const consentOf = async (q, id) => (await consents(q, [id])).get(id);

  function summary(g, areas, extra = {}) {
    return {
      id: g.id, name: g.name, area: areaOf(g, areas), location: g.location || null, ownershipStatus: g.ownershipStatus, listingVisibility: g.listingVisibility,
      operatingStatus: g.operatingStatus, infoVerifiedAt: iso(g.infoVerifiedAt), verification: checkOf(g), hasPin: hasPin(g), archivedAt: iso(g.archivedAt),
      mergedIntoGymId: g.mergedIntoGymId ?? null, createdAt: iso(g.createdAt), version: version(g), ...extra,
    };
  }

  /** Why `g` may be another gym already held, leaving out merged records and pairs someone said are different. */
  async function duplicatesOf(q, g, { excluding = [] } = {}) {
    const place = await placer(q);
    const others = (await q('Gym').select(LIGHT).whereNull('mergedIntoGymId').whereNot('id', g.id ?? '')).map(place);
    g = place(g);
    const told = g.id ? await q('GymDirectoryDistinct').where({ firstId: g.id }).orWhere({ secondId: g.id }) : [];
    const different = new Set([...excluding, ...told.map(t => (t.firstId === g.id ? t.secondId : t.firstId))]);
    return others.map(o => ({ gym: o, why: different.has(o.id) ? null : duplicateReason(g, o) })).filter(m => m.why);
  }
  const matchView = ({ gym: g, why }, areas) => ({
    id: g.id, name: g.name, kind: isDirectoryOnly(g) ? 'listing' : 'partner', area: areaOf(g, areas), location: g.location || null,
    publicPhone: g.publicPhone ?? null, listingVisibility: g.listingVisibility, archived: Boolean(g.archivedAt), infoVerifiedAt: iso(g.infoVerifiedAt), createdAt: iso(g.createdAt), ...why,
  });

  /** Likely pairs with at least one listing. Gyms are grouped first, so a large directory is not compared all against all. */
  function likelyPairs(rows, distinct) {
    const told = new Set(distinct.map(d => `${d.firstId}|${d.secondId}`));
    const groups = new Map();
    const put = (key, g) => { if (!groups.has(key)) groups.set(key, []); groups.get(key).push(g); };
    for (const g of rows) {
      if (g.mergedIntoGymId || g.archivedAt) continue;
      if (textKey(g.name)) put(`n:${textKey(g.name)}`, g);
      if (g.publicPhone) put(`p:${g.publicPhone}`, g);
      if (g.adminDistrictId && textKey(g.location).length >= 8) put(`a:${g.adminDistrictId}:${textKey(g.location)}`, g);
    }
    const out = new Map();
    for (const list of groups.values()) {
      for (let i = 0; i < list.length; i += 1) {
        for (let j = i + 1; j < list.length; j += 1) {
          const p = pair(list[i].id, list[j].id); const key = `${p.firstId}|${p.secondId}`;
          if (out.has(key) || told.has(key) || (!isDirectoryOnly(list[i]) && !isDirectoryOnly(list[j]))) continue;
          const why = duplicateReason(list[i], list[j]);
          if (why) out.set(key, { gyms: [list[i], list[j]], why });
        }
      }
    }
    return [...out.values()];
  }

  // ── Reading ───────────────────────────────────────────────────────────────
  /** Everything the list, the overview and the map are counted from: one light read, no photos. */
  async function everything() {
    const [stored, place, distinct, said, photoCounts] = await Promise.all([db('Gym').select(LIGHT), placer(), db('GymDirectoryDistinct').select('*'), consents(db), shownPhotoCounts(db)]);
    const rows = stored.map(place);
    const areas = await areaMap(db, { wardsOf: rows.map(g => (g.adminWardId ? g.adminDistrictId : null)) });
    const live = rows.filter(g => !g.mergedIntoGymId && !g.archivedAt);
    const pairs = likelyPairs(rows, distinct);
    const w = weights(); const scores = new Map(rows.filter(isDirectoryOnly).map(g => [g.id, scoreOf(g, photoCounts, w)]));
    return { rows, live, areas, said, pairs, listings: live.filter(isDirectoryOnly), twins: new Set(pairs.flatMap(p => p.gyms.map(g => g.id))), scores, photoCounts };
  }
  /** Regions and districts only: a district's wards or shehias are fetched when it is chosen (areas()). */
  /** `retired`: no longer an official area. Named on the gyms that have it, never offered for a new choice. */
  const areaList = areas => [...areas.values()].filter(a => ['region', 'district'].includes(a.level))
    .map(({ id, level, name, nameSw, parentId, zone, active }) => ({ id, level, name, nameSw: nameSw ?? null, parentId, zone, ...(active === false ? { retired: true } : {}) }));
  const REVIEW = ['never', 'overdue', 'due_soon'];

  const pickScore = c => ({ score: c.score, class: c.class, missing: c.missing });
  /**
   * The list and export filters beyond the view: completeness (a class), missing (a completeness part), addedBy (a person's
   * id, or "me"), from / to (the Tanzania day a record was added, inclusive). → { test } | an error.
   */
  function narrow(query, scoreOfRow) {
    const tests = [];
    if (query.completeness) {
      if (!COMPLETENESS_CLASSES.includes(String(query.completeness))) return fail('invalid_filter', 400, { field: 'completeness', allowed: COMPLETENESS_CLASSES });
      tests.push(g => scoreOfRow(g).class === String(query.completeness));
    }
    if (query.missing) {
      if (!COMPLETENESS_KEYS.includes(String(query.missing))) return fail('invalid_filter', 400, { field: 'missing', allowed: COMPLETENESS_KEYS });
      tests.push(g => scoreOfRow(g).missing.includes(String(query.missing)));
    }
    if (query.addedBy) {
      const who = String(query.addedBy) === 'me' ? query.actorId : String(query.addedBy);
      tests.push(g => Boolean(who) && g.createdBy === who);
    }
    for (const k of ['from', 'to']) {
      if (!query[k]) continue;
      const day = readRange({ from: query[k], to: query[k] }, now());
      if (day.error) return fail('invalid_filter', 400, { field: k });
      tests.push(k === 'from' ? g => g.createdAt && new Date(g.createdAt) >= day.start : g => g.createdAt && new Date(g.createdAt) < day.end);
    }
    return { test: g => tests.every(t => t(g)) };
  }

  /**
   * The records a list query asks for, sorted (all pages): used by the list and by the CSV export, so both pick the same.
   * → { shown, tests, shelved, scoreOfRow } | an error.
   */
  function choose(query, data) {
    const { rows, areas, said, listings, twins, scores } = data;
    const answered = (g, d) => said.get(g.id)?.decision === d;
    const scoreOfRow = g => scores.get(g.id) ?? { score: 0, class: 'minimal', missing: [] };
    const asked = g => Boolean(said.get(g.id)?.decision);
    const tests = {
      all: () => true, unclaimed: g => g.ownershipStatus === OWNERSHIP.UNCLAIMED, claimed: g => g.ownershipStatus === OWNERSHIP.CLAIMED, draft: g => g.listingVisibility === LISTING.DRAFT, published: g => g.listingVisibility === LISTING.PUBLISHED,
      unpublished: g => g.listingVisibility === LISTING.UNLISTED, mine: g => Boolean(query.actorId) && g.createdBy === query.actorId && g.listingVisibility === LISTING.DRAFT,
      due: isDue, never: g => checkOf(g).status === 'never', overdue: g => checkOf(g).status === 'overdue', due_soon: g => checkOf(g).status === 'due_soon',
      no_pin: g => !hasPin(g), duplicate: g => twins.has(g.id),
      permission_missing: g => !asked(g), permission_granted: g => answered(g, 'granted'), permission_refused: g => answered(g, 'declined') || answered(g, 'withdrawn'), permission_conflict: g => answered(g, 'conflict'),
      incomplete: g => scoreOfRow(g).score < 100,
    };
    const shelved = { merged: rows.filter(g => isDirectoryOnly(g) && g.mergedIntoGymId), archived: rows.filter(g => isDirectoryOnly(g) && g.archivedAt) };
    const view = query.view ? String(query.view) : 'all';
    if (!shelved[view] && !tests[view]) return fail('invalid_filter', 400, { field: 'view', allowed: [...Object.keys(tests), ...Object.keys(shelved)] });
    if (query.operating && !Object.values(OPERATING).includes(query.operating)) return fail('invalid_filter', 400, { field: 'operating' });
    if (query.sort && !['name', 'due', 'completeness'].includes(query.sort)) return fail('invalid_filter', 400, { field: 'sort' });
    const narrowed = narrow(query, scoreOfRow);
    if (narrowed.error) return narrowed;
    let shown = (shelved[view] ?? listings.filter(tests[view])).filter(narrowed.test);
    if (query.area) shown = shown.filter(g => [g.adminRegionId, g.adminDistrictId, g.adminWardId].includes(String(query.area)));
    if (query.operating) shown = shown.filter(g => g.operatingStatus === query.operating);
    const words = textKey(query.q); const digits = String(query.q ?? '').replace(/\D/g, '').replace(/^0+/, ''); const asId = String(query.q ?? '').trim().toLowerCase();
    if (words) {
      shown = shown.filter((g) => {
        const a = areaOf(g, areas);
        return textKey([g.name, g.location, a.neighbourhood, a.ward, a.district, a.region].filter(Boolean).join(' ')).includes(words)
          || (digits.length >= 4 && (g.publicPhone ?? '').includes(digits)) || (asId.length >= 6 && g.id.toLowerCase().startsWith(asId.startsWith('gym_') ? asId : `gym_${asId}`));
      });
    }
    const byName = (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || (a.id < b.id ? -1 : 1);
    // The queue: never checked first, then the longest overdue.
    shown.sort(query.sort === 'due' ? (a, b) => (+new Date(a.infoVerifiedAt ?? 0)) - (+new Date(b.infoVerifiedAt ?? 0)) || byName(a, b)
      : query.sort === 'completeness' ? (a, b) => scoreOfRow(a).score - scoreOfRow(b).score || byName(a, b) : byName);
    return { shown, tests, shelved, scoreOfRow };
  }

  async function list({ query = {} } = {}) {
    if (!enabled()) return off();
    const data = await everything();
    const { areas, said, pairs, listings, twins } = data;
    const chosen = choose(query, data);
    if (chosen.error) return chosen;
    const { shown, tests, shelved, scoreOfRow } = chosen;
    const limit = Math.min(Math.max(Number.parseInt(query.limit, 10) || 25, 1), 100);
    const page = Math.max(Number.parseInt(query.page, 10) || 1, 1);
    const items = shown.slice((page - 1) * limit, page * limit);
    const names = await namesOf(db, items.map(g => g.infoVerifiedBy));
    return {
      items: items.map(g => summary(g, areas, { possibleDuplicate: twins.has(g.id), permission: said.get(g.id)?.decision ?? 'none', checkedBy: names.get(g.infoVerifiedBy) ?? null, completeness: pickScore(scoreOfRow(g)) })),
      total: shown.length, page, limit, reverifyMonths: months(),
      counts: { ...Object.fromEntries(Object.entries(tests).map(([k, t]) => [k, listings.filter(t).length])), merged: shelved.merged.length, archived: shelved.archived.length, duplicatePairs: pairs.length },
      areas: areaList(areas),
    };
  }

  /**
   * The dashboard. Listings and partner gyms are counted apart and never added together, except in `uniqueGyms`, which says
   * how many separate businesses FitFlex holds a record of (merged and archived records are not counted).
   */
  async function overview() {
    if (!enabled()) return off();
    const { rows, live, areas, said, pairs, listings, scores } = await everything();
    const of = (list, test) => list.filter(test).length;
    const avg = list => (list.length ? Math.round((list.reduce((n, g) => n + scores.get(g.id).score, 0) / list.length) * 10) / 10 : null);
    const checks = listings.map(g => checkOf(g).status);
    const cover = level => [...areas.values()].filter(a => a.level === level).map((a) => {
      const here = live.filter(g => g[level === 'region' ? 'adminRegionId' : 'adminDistrictId'] === a.id);
      const mine = here.filter(isDirectoryOnly);
      return { id: a.id, name: a.name, parentId: a.parentId, listings: mine.length, published: of(mine, g => g.listingVisibility === LISTING.PUBLISHED), activePartners: of(here, g => g.commercialStatus === COMMERCIAL.ACTIVE), averageCompleteness: avg(mine) };
    });
    return {
      uniqueGyms: live.length,
      partners: {
        active: of(live, g => g.commercialStatus === COMMERCIAL.ACTIVE), suspended: of(live, g => g.commercialStatus === COMMERCIAL.SUSPENDED),
        onboarding: of(live, g => g.commercialStatus === COMMERCIAL.ONBOARDING), missingPin: of(live, g => !isDirectoryOnly(g) && !hasPin(g)),
      },
      listings: {
        total: listings.length, unclaimed: of(listings, g => g.ownershipStatus === OWNERSHIP.UNCLAIMED), claimedInactive: of(listings, g => g.ownershipStatus === OWNERSHIP.CLAIMED),
        claimPending: of(listings, g => [OWNERSHIP.CLAIM_PENDING, OWNERSHIP.DISPUTED].includes(g.ownershipStatus)),
        draft: of(listings, g => g.listingVisibility === LISTING.DRAFT), published: of(listings, g => g.listingVisibility === LISTING.PUBLISHED), unpublished: of(listings, g => g.listingVisibility === LISTING.UNLISTED),
        missingPin: of(listings, g => !hasPin(g)), duplicatePairs: pairs.length, merged: of(rows, g => isDirectoryOnly(g) && g.mergedIntoGymId), archived: of(rows, g => isDirectoryOnly(g) && g.archivedAt),
        temporarilyClosed: of(listings, g => g.operatingStatus === OPERATING.TEMPORARILY_CLOSED), permanentlyClosed: of(listings, g => g.operatingStatus === OPERATING.PERMANENTLY_CLOSED),
      },
      verification: { months: months(), ...Object.fromEntries([...REVIEW, 'ok'].map(k => [k, checks.filter(c => c === k).length])) },
      permission: {
        none: of(listings, g => !said.get(g.id)?.decision), ...Object.fromEntries([...PERMISSION_DECISIONS, 'conflict'].map(d => [d, of(listings, g => said.get(g.id)?.decision === d)])),
      },
      completeness: { average: avg(listings), ...Object.fromEntries(COMPLETENESS_CLASSES.map(c => [c, of(listings, g => scores.get(g.id).class === c)])), weights: weights() },
      coverage: { regions: cover('region'), districts: cover('district'), listingsWithoutRegion: of(listings, g => !g.adminRegionId), listingsWithoutDistrict: of(listings, g => !g.adminDistrictId),
        activePartnersWithoutRegion: of(live, g => g.commercialStatus === COMMERCIAL.ACTIVE && !g.adminRegionId), activePartnersWithoutDistrict: of(live, g => g.commercialStatus === COMMERCIAL.ACTIVE && !g.adminDistrictId) },
    };
  }

  /** Every gym with a map pin, as light as it can be (no photos, contacts or notes), and the ones that have none. */
  async function map() {
    if (!enabled()) return off();
    const { live, areas } = await everything();
    const light = g => ({
      id: g.id, name: g.name, type: isDirectoryOnly(g) ? 'listing' : 'partner', kind: mapKind(g), commercialStatus: g.commercialStatus, operatingStatus: g.operatingStatus, listingVisibility: g.listingVisibility,
      adminRegionId: g.adminRegionId ?? null, adminDistrictId: g.adminDistrictId ?? null, neighbourhood: g.neighbourhood ?? null,
    });
    const byName = (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
    return { gyms: live.filter(hasPin).map(g => ({ ...light(g), lat: g.coordinates.lat, lng: g.coordinates.lng })).sort(byName), missing: live.filter(g => !hasPin(g)).map(light).sort(byName), areas: areaList(areas) };
  }

  const photoView = (p, names = new Map()) => ({
    id: p.id, position: p.position, description: p.description, permission: p.permission, permissionNote: p.permissionNote, width: p.width, height: p.height, createdAt: iso(p.createdAt),
    withdrawn: p.withdrawnAt ? { at: iso(p.withdrawnAt), by: names.get(p.withdrawnBy) ?? null, reason: p.withdrawalReason, saidBy: p.withdrawalSaidBy ?? null, method: p.withdrawalMethod ?? null } : null,
  });
  const shown = photos => photos.filter(p => !p.withdrawnAt);
  const photosOf = (q, gymId) => q('GymListingPhoto').where({ gymId }).orderBy('position').orderBy('createdAt');

  const permissionView = (r, names, from = null) => ({
    id: r.id, decision: r.decision, saidBy: r.saidBy, method: r.method, decidedOn: r.decidedOn, note: r.note ?? null, recordedBy: names.get(r.recordedBy) ?? null, recordedAt: iso(r.recordedAt),
    correctsId: r.correctsId ?? null, from, // from: the merged record it was given on, or null for the gym itself
  });
  /** What is still to fill in. Nothing here stops a draft from being kept. */
  const missingOf = (g, photos, said) => [
    ['district', !g.adminDistrictId], ['pin', !hasPin(g)], ['contact', !g.publicPhone && !g.publicEmail && !g.publicWebsite], ['hours', !g.operatingHours], ['description', !g.description], ['photos', !shown(photos).length],
    ['checked', !g.infoVerifiedAt], ['permission', !said],
  ].filter(([, m]) => m).map(([k]) => k);

  async function detail(q, stored, actor) {
    const g = (await placer(q))(stored);
    const areas = await areaMap(q, { wardsOf: g.adminDistrictId });
    const manage = mayManageListings(actor); const shelved = Boolean(g.mergedIntoGymId || g.archivedAt);
    const [photos, dups, into] = await Promise.all([
      photosOf(q, g.id), shelved ? [] : duplicatesOf(q, g), g.mergedIntoGymId ? q('Gym').where({ id: g.mergedIntoGymId }).first('id', 'name', 'commercialStatus') : null,
    ]);
    // The owner's answers on this gym and on every record merged into it, and those records' own checks.
    const consent = await consentOf(q, g.id);
    const mergedIds = consent.merged.map(k => k.id);
    const [said, mergedRows] = await Promise.all([
      q('GymPublicationPermission').whereIn('gymId', [g.id, ...mergedIds]).orderBy('seq', 'desc'),
      mergedIds.length ? q('Gym').whereIn('id', mergedIds).orderBy('mergedAt', 'desc').select('id', 'name', 'mergedAt', 'infoVerifiedAt', 'infoVerifiedBy') : [],
    ]);
    const names = await namesOf(q, [g.infoVerifiedBy, g.createdBy, ...said.map(r => r.recordedBy), ...mergedRows.map(m => m.infoVerifiedBy), ...photos.map(p => p.withdrawnBy)]);
    const fromOf = new Map(mergedRows.map(m => [m.id, { id: m.id, name: m.name }]));
    const allowed = bases();
    return {
      listing: {
        ...summary(g, areas), ...pick(g, DETAIL), publicationBasisRecordedAt: iso(g.publicationBasisRecordedAt), amenities: g.amenities ?? [],
        mergedInto: into ? { id: into.id, name: into.name, kind: into.commercialStatus === COMMERCIAL.NONE ? 'listing' : 'partner' } : null,
        photos: photos.map(p => photoView(p, names)), photoLimit: PHOTO_MAX, duplicates: dups.map(m => matchView(m, areas)),
        checkedBy: names.get(g.infoVerifiedBy) ?? null, addedBy: names.get(g.createdBy) ?? null, reverifyMonths: months(), missing: missingOf(g, photos, consent.decision),
        // A staff measure only: it never decides publication, and the owner's permission is not part of it.
        completeness: { ...pickScore(scoreOf(g, new Map([[g.id, photos.filter(p => !p.withdrawnAt).length]]))), weights: weights() },
        permission: {
          status: consent.decision ?? 'none', own: consent.own?.decision ?? 'none',
          // In a conflict: each record's newest answer, so a supervisor sees what has to be settled by a new answer here.
          conflict: consent.decision === 'conflict' ? [g.id, ...mergedIds].filter(id => consent.latest.get(id)).map(id => ({ gym: id === g.id ? { id: g.id, name: g.name } : fromOf.get(id), ...permissionView(consent.latest.get(id), names) })) : null,
          history: said.map(r => permissionView(r, names, r.gymId === g.id ? null : fromOf.get(r.gymId) ?? null)),
        },
        mergedRecords: mergedRows.map(m => ({
          id: m.id, name: m.name, mergedAt: iso(m.mergedAt), permission: consent.latest.get(m.id)?.decision ?? 'none',
          checkedAt: iso(m.infoVerifiedAt), checkedBy: names.get(m.infoVerifiedBy) ?? null,
        })),
        publication: { ...publicationCheck({ gym: g, permission: consent.decision ? { decision: consent.decision } : null, bases: allowed }), acceptedBases: allowed },
        can: { manage, edit: !shelved && (manage || g.listingVisibility === LISTING.DRAFT), check: !shelved },
      },
    };
  }
  async function get({ id, actor }) {
    if (!enabled()) return off();
    const g = await db('Gym').where({ id: String(id) }).first();
    if (!g) return fail('listing_not_found', 404);
    if (!isDirectoryOnly(g)) return fail('not_a_directory_listing', 409);
    return detail(db, g, actor);
  }

  async function duplicates() {
    if (!enabled()) return off();
    const [stored, place, areas, distinct] = await Promise.all([db('Gym').select(LIGHT), placer(), areaMap(), db('GymDirectoryDistinct').select('*')]);
    return { pairs: likelyPairs(stored.map(place), distinct).map(({ gyms: [a, b], why }) => ({ ...why, gyms: [a, b].map(g => { const { reasons: _r, metres: _m, ...v } = matchView({ gym: g, why }, areas); return v; }) })) };
  }

  // ── Writing ───────────────────────────────────────────────────────────────
  /**
   * Lock the listing, check it may be changed, run `fn(q, gym)` and answer with the saved listing.
   * `versioned`: the version the person started from is required and must still be the stored one.
   * `need`: 'manage' (a supervisor), 'edit' (a supervisor, or anyone in the directory while it is a draft) or 'check'.
   * `shelved`: also allowed on a merged or archived record.
   */
  async function change(id, { body = {}, versioned = false, shelved = false, need = 'manage', actor }, fn) {
    if (!enabled()) return off();
    if (!mayContributeListings(actor)) return needsScope(DIRECTORY);
    if (need === 'manage' && !mayManageListings(actor)) return needsScope(DIRECTORY_MANAGE);
    if (versioned && !body.version) return fail('version_required', 400);
    const result = await db.transaction(async (q) => {
      const g = await q('Gym').where({ id: String(id) }).forUpdate().first();
      if (!g) return fail('listing_not_found', 404);
      if (!isDirectoryOnly(g)) return fail('not_a_directory_listing', 409);
      if (g.mergedIntoGymId && !shelved) return fail('listing_merged', 409, { mergedIntoGymId: g.mergedIntoGymId });
      if (g.archivedAt && !shelved) return fail('listing_archived', 409);
      if (need === 'edit' && !mayManageListings(actor) && g.listingVisibility !== LISTING.DRAFT) return needsScope(DIRECTORY_MANAGE);
      if (body.version && body.version !== version(g)) return fail('listing_changed', 409, { version: version(g) });
      const out = await fn(q, g);
      if (out?.error) return out;
      return { ...await detail(q, await q('Gym').where({ id: g.id }).first(), actor), ...(out ?? {}) };
    }).catch((err) => {
      if (['P0001', '23514'].includes(err?.code)) return fail('gym_state_conflict', 409);
      throw err;
    });
    if (!result.error) await gyms.refreshByIdAsync?.(String(id));
    return result;
  }
  const save = (q, g, patch) => q('Gym').where({ id: g.id }).update({
    ...patch,
    ...('coordinates' in patch ? { coordinates: patch.coordinates && JSON.stringify(patch.coordinates) } : {}),
    ...('operatingHours' in patch ? { operatingHours: patch.operatingHours && JSON.stringify(patch.operatingHours) } : {}),
    ...('socialLinks' in patch ? { socialLinks: patch.socialLinks && JSON.stringify(patch.socialLinks) } : {}),
    // Always later than the version before it, so two saves in one millisecond still differ.
    updatedAt: new Date(Math.max(now().getTime(), +new Date(g.updatedAt) + 1)),
  });
  /**
   * The same check for many new records at once (bulk import): the gyms are read once, then looked up by name,
   * phone and address. Stricter in one way: the same name counts too when either gym has no region, since a file is not read line by line. */
  async function duplicateFinder({ excluding = [] } = {}) {
    const skip = new Set(excluding); const place = await placer(db); const index = new Map();
    const keys = g => [textKey(g.name) && `n:${textKey(g.name)}`, g.publicPhone && `p:${g.publicPhone}`, textKey(g.location).length >= 8 && `a:${textKey(g.location)}`].filter(Boolean);
    const nameAlone = (a, b) => (textKey(a.name) && textKey(a.name) === textKey(b.name) && !(a.adminRegionId && b.adminRegionId) && !(hasPin(a) && hasPin(b)) ? { reasons: ['same_name_place_unknown'], metres: null } : null);
    const add = (g) => { for (const k of keys(g)) index.set(k, [...(index.get(k) ?? []), g]); };
    for (const g of await db('Gym').select(LIGHT).whereNull('mergedIntoGymId')) if (!skip.has(g.id)) add(place(g));
    return { add, find: g => [...new Set(keys(g).flatMap(k => index.get(k) ?? []))].map(gym => ({ gym, why: duplicateReason(g, gym) ?? nameAlone(g, gym) })).filter(m => m.why) };
  }
  /** Likely duplicates the person has not yet answered "not a duplicate" to → 409; answered ones are recorded. */
  async function checkDuplicates(q, g, body, actorId, excluding = []) {
    const answered = Array.isArray(body.notDuplicateOf) ? body.notDuplicateOf.map(String).slice(0, 50) : [];
    const matches = await duplicatesOf(q, g, { excluding });
    const open = matches.filter(m => !answered.includes(m.gym.id));
    if (open.length) { const areas = await areaMap(q, { wardsOf: open.map(m => m.gym.adminDistrictId) }); return fail('possible_duplicate', 409, { matches: open.map(m => matchView(m, areas)) }); }
    return { record: async (id) => { for (const m of matches) await setDistinct(q, id, m.gym.id, actorId); } };
  }
  async function setDistinct(q, a, b, actorId) {
    const done = await q('GymDirectoryDistinct').insert({ ...pair(a, b), decidedBy: actorId ?? null }).onConflict(['firstId', 'secondId']).ignore().returning('firstId');
    if (done.length) await audit(q, { actorId, action: 'gym_directory_not_duplicate', target: a, after: { otherGymId: b } });
  }
  const split = ({ version: _v, notDuplicateOf: _n, checkedToday: _c, requestId: _r, quick: _q, permission: _p, ...fields }) => fields;

  /** What an owner said, cleaned: { decision, saidBy, method, decidedOn, note }. */
  function readPermission(p) {
    if (!p || typeof p !== 'object') return fail('invalid_field', 400, { field: 'permission', reason: 'required' });
    const bad = (field, reason = 'required') => fail('invalid_field', 400, { field, reason });
    if (!PERMISSION_DECISIONS.includes(p.decision)) return bad('decision');
    const saidBy = typeof p.saidBy === 'string' ? p.saidBy.trim() : ''; const note = cleanReason(p.note);
    if (!saidBy) return bad('saidBy');
    if (saidBy.length > 160) return bad('saidBy', 'too_long');
    if (!PERMISSION_METHODS.includes(p.method)) return bad('method');
    const today = new Date(now().getTime() + 3 * 3_600_000).toISOString().slice(0, 10); // Dar es Salaam
    const decidedOn = p.decidedOn ?? today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(decidedOn) || Number.isNaN(Date.parse(decidedOn)) || new Date(decidedOn).toISOString().slice(0, 10) !== decidedOn || decidedOn > today) return bad('decidedOn', 'invalid');
    // A correction is a new answer that names the one it corrects; the earlier one stays as it was.
    if (p.corrects !== undefined && p.corrects !== null && !/^gpp_[a-z0-9]{1,40}$/.test(String(p.corrects))) return bad('corrects', 'invalid');
    if (p.corrects && !note) return bad('note', 'required_for_correction');
    return { row: { decision: p.decision, saidBy, method: p.method, decidedOn, note, ...(p.corrects ? { correctsId: String(p.corrects) } : {}) } };
  }
  async function addPermission(q, gymId, row, actorId) {
    await q('GymPublicationPermission').insert({ id: `gpp_${randomUUID().replace(/-/g, '').slice(0, 20)}`, gymId, ...row, recordedBy: actorId ?? 'system' });
    await audit(q, { actorId, action: 'gym_directory_permission_recorded', target: gymId, after: row });
  }

  /**
   * Add a listing: always a draft, unclaimed and with nothing to sell. `quick` (Quick Add, on a phone) also insists on the
   * region and the area. `requestId` makes a repeated send harmless: the same person sending the same one again gets the
   * listing the first one made, so a double tap or a retry after a lost connection never adds two. `imported` is for the bulk
   * import service only, never from a request: { importId, ignoring: ids of drafts from an undone import, no longer counted
   * as duplicates }.
   */
  async function create({ body = {}, actor, imported = null }) {
    if (!enabled()) return off();
    if (!mayContributeListings(actor)) return needsScope(DIRECTORY);
    const actorId = actor?.sub;
    if (body.requestId !== undefined && !/^[A-Za-z0-9_-]{8,100}$/.test(String(body.requestId))) return fail('invalid_field', 400, { field: 'requestId' });
    const chosen = body.requestId ? `gym_${createHash('sha256').update(`${actorId}:${body.requestId}`).digest('hex').slice(0, 32)}` : null;
    const before = async () => ({ ...await get({ id: chosen, actor }), already: true });
    if (chosen && await db('Gym').where({ id: chosen }).first('id')) return before();
    const read = readListing(split(body), { areas: await areaMap(db, { ids: body.adminWardId }) });
    if (read.error) return read;
    if (body.quick === true) for (const k of ['adminRegionId', 'neighbourhood']) if (!read.fields[k]) return fail('invalid_field', 400, { field: k, reason: 'required' });
    const said = body.permission ? readPermission(body.permission) : null;
    if (said?.error) return said;
    const dup = await checkDuplicates(db, read.fields, body, actorId, imported?.ignoring);
    // The same request, sent twice at once: the other send may have saved its listing after the check above, and the
    // duplicate found is then that listing itself.
    if (dup.error) return chosen && await db('Gym').where({ id: chosen }).first('id') ? before() : dup;
    const at = now().toISOString();
    const saved = await gymService.insertNewGym({
      ...(chosen ? { id: chosen } : {}), ...read.fields, ...DIRECTORY_DEFAULTS, status: 'listed', location: read.fields.location ?? '',
      // No tier, prices, commission or payment details: nothing a pass tier or settlement could pick up by default.
      tier: null, commissionRate: null, perVisitRate: null, ratePerDay: null, ratePerWeek: null, ratePerMonth: null,
      venueType: 'physical', accessMode: 'paid_visit', homepageVisible: false, homepagePriority: 0, verified: false,
      images: [], thumbnails: [], amenities: read.fields.amenities ?? [], equipment: [], classes: [],
      infoVerifiedAt: body.checkedToday === true ? at : null, infoVerifiedBy: body.checkedToday === true ? actorId ?? null : null, createdBy: actorId ?? null, createdAt: at, updatedAt: at,
    }, { idChosen: Boolean(chosen) });
    if (saved.error === 'gym_id_taken' && chosen) return before(); // the same request, sent twice at once
    if (saved.error) return saved;
    const { id } = saved.gym;
    await db.transaction(async (q) => {
      await audit(q, { actorId, action: 'gym_directory_record_created', target: id, after: { ...read.fields, listingVisibility: LISTING.DRAFT, ...(body.quick === true ? { addedWith: 'quick_add' } : {}), ...(imported ? { addedWith: 'import', importId: imported.importId } : {}) } });
      if (body.checkedToday === true) await audit(q, { actorId, action: 'gym_directory_checked', target: id, after: { infoVerifiedAt: at } });
      await dup.record(id);
      if (said) await addPermission(q, id, said.row, actorId);
    });
    return get({ id, actor });
  }

  const edit = ({ id, body = {}, actor, actorId = actor?.sub }) => change(id, { body, versioned: true, need: 'edit', actor }, async (q, g) => {
    const read = readListing(split(body), { areas: await areaMap(q, { wardsOf: g.adminDistrictId, ids: body.adminWardId }), prior: g });
    if (read.error) return read;
    const changed = Object.keys(read.fields).filter(k => JSON.stringify(read.fields[k] ?? null) !== JSON.stringify(g[k] ?? null));
    if (!changed.length) return fail('nothing_to_change', 400);
    const patch = pick(read.fields, changed);
    if (changed.some(k => ['name', 'location', 'adminRegionId', 'adminDistrictId', 'publicPhone', 'coordinates'].includes(k))) {
      const dup = await checkDuplicates(q, { ...g, ...patch }, body, actorId);
      if (dup.error) return dup;
      await dup.record(g.id);
    }
    await save(q, g, patch);
    await audit(q, { actorId, action: 'gym_directory_record_updated', target: g.id, before: pick(g, changed), after: patch });
  });

  const permissionNote = p => `${p.saidBy}, ${p.method}, ${p.decidedOn}`;
  const setVisibility = ({ id, body = {}, actor, actorId = actor?.sub }) => change(id, { body, actor }, async (q, g) => {
    const reason = cleanReason(body.reason);
    if (!reason) return fail('reason_required', 400);
    const to = body.listingVisibility;
    if (![LISTING.PUBLISHED, LISTING.UNLISTED].includes(to)) return fail('invalid_field', 400, { field: 'listingVisibility' });
    if (to === g.listingVisibility) return fail('nothing_to_change', 400);
    const patch = { listingVisibility: to };
    if (to === LISTING.PUBLISHED) {
      const c = await consentOf(q, g.id);
      const permission = c.decision ? { ...(c.row ?? {}), decision: c.decision } : null;
      const check = publicationCheck({ gym: g, permission, bases: bases(), basis: body.publicationBasis ?? null });
      if (!check.eligible) return fail('not_eligible_to_publish', 409, { problems: check.problems });
      // With the owner's permission the record itself is the basis. Any other basis the policy accepts needs its own words.
      const note = check.basis === PUBLICATION_BASIS.OWNER_CONSENT ? permissionNote(permission) : cleanReason(body.publicationBasisNote);
      if (!note) return fail('publication_basis_note_required', 400);
      Object.assign(patch, { publicationBasis: check.basis, publicationBasisNote: note, publicationBasisRecordedAt: now(), publicationBasisRecordedBy: actorId ?? null });
    }
    const invalid = invalidCombination({ ...g, ...patch });
    if (invalid) return fail('gym_state_invalid', 409, { reason: invalid });
    await save(q, g, patch);
    const keys = ['listingVisibility', 'publicationBasis', 'publicationBasisNote'];
    await audit(q, { actorId, action: to === LISTING.PUBLISHED ? 'gym_directory_published' : 'gym_directory_unpublished', target: g.id, before: pick(g, keys), after: pick({ ...g, ...patch }, keys), reason });
  });

  /**
   * Record what the owner said. It publishes nothing. 'declined' or 'withdrawn' takes a published listing down in the same
   * transaction; it is accepted on any record and from anyone in the directory, so a refusal never waits for a supervisor.
   */
  const recordPermission = ({ id, body = {}, actor, actorId = actor?.sub }) => change(id, { shelved: true, need: 'check', actor }, async (q, g) => {
    const read = readPermission(body);
    if (read.error) return read;
    const mine = await consentOf(q, g.id);
    if (read.row.correctsId && !mine.latest.size) return fail('invalid_field', 400, { field: 'corrects', reason: 'not_found' });
    if (read.row.correctsId && !await q('GymPublicationPermission').where({ id: read.row.correctsId }).whereIn('gymId', [g.id, ...mine.merged.map(k => k.id)]).first('id')) {
      return fail('invalid_field', 400, { field: 'corrects', reason: 'not_found' });
    }
    // Something to withdraw: a yes on this gym or on a record merged into it.
    if (read.row.decision === 'withdrawn' && ![...mine.latest.values()].some(r => r.decision === 'granted')) return fail('nothing_to_withdraw', 409);
    if (read.row.decision === 'granted' && (g.mergedIntoGymId || g.archivedAt)) return fail(g.archivedAt ? 'listing_archived' : 'listing_merged', 409);
    // The gym this record was merged into: a no given here counts there too (the database takes it down; this records why).
    const into = g.mergedIntoGymId ? await q('Gym').where({ id: g.mergedIntoGymId }).forUpdate().first() : null;
    const keys = ['listingVisibility', 'publicationBasis', 'publicationBasisNote'];
    if (read.row.decision !== 'granted') {
      const patch = { publicationBasis: PUBLICATION_BASIS.NONE, publicationBasisNote: null, ...(g.listingVisibility === LISTING.PUBLISHED ? { listingVisibility: LISTING.UNLISTED } : {}) };
      await save(q, g, patch);
      if (patch.listingVisibility) await audit(q, { actorId, action: 'gym_directory_unpublished', target: g.id, before: pick(g, keys), after: pick({ ...g, ...patch }, keys), reason: read.row.decision === 'declined' ? 'owner_declined' : 'owner_withdrew' });
    } else await save(q, g, {});
    await addPermission(q, g.id, read.row, actorId);
    if (into) await auditTakenDown(q, into, actorId);
    return undefined;
  });
  /** If `before` (a gym read earlier in this transaction) was published and no longer is, record why. */
  async function auditTakenDown(q, before, actorId) {
    if (before.listingVisibility !== LISTING.PUBLISHED) return;
    const now_ = await q('Gym').where({ id: before.id }).first('listingVisibility', 'publicationBasis', 'publicationBasisNote');
    if (now_.listingVisibility === LISTING.PUBLISHED) return;
    const said = (await consentOf(q, before.id)).decision;
    const keys = ['listingVisibility', 'publicationBasis', 'publicationBasisNote'];
    const reason = { conflict: 'consent_conflict', declined: 'owner_declined', withdrawn: 'owner_withdrew' }[said] ?? 'owner_permission_missing';
    await audit(q, { actorId, action: 'gym_directory_unpublished', target: before.id, before: pick(before, keys), after: pick(now_, keys), reason });
  }

  /** For the older admin state route: may a gym that is not trading be published now? → { eligible, basis, note, problems[] } */
  async function publicationCheckOf(gym, basis = null) {
    const c = await consentOf(db, gym.id);
    const permission = c.decision ? { ...(c.row ?? {}), decision: c.decision } : null;
    const check = publicationCheck({ gym, permission, bases: bases(), basis });
    return { ...check, note: check.basis === PUBLICATION_BASIS.OWNER_CONSENT ? permissionNote(permission) : null };
  }

  /** Put a listing away: out of every count, list and map, and unpublished. Nothing is deleted. */
  const archive = ({ id, body = {}, actor, actorId = actor?.sub }) => change(id, { body, actor }, async (q, g) => {
    const reason = cleanReason(body.reason);
    if (!reason) return fail('reason_required', 400);
    const patch = { archivedAt: now(), archivedBy: actorId ?? null, archiveReason: reason, ...(g.listingVisibility === LISTING.PUBLISHED ? { listingVisibility: LISTING.UNLISTED } : {}) };
    await save(q, g, patch);
    await audit(q, { actorId, action: 'gym_directory_archived', target: g.id, before: pick(g, ['listingVisibility']), after: { listingVisibility: patch.listingVisibility ?? g.listingVisibility }, reason });
  });
  /** Bring it back as it was, never published. */
  const restore = ({ id, body = {}, actor, actorId = actor?.sub }) => change(id, { body, shelved: true, actor }, async (q, g) => {
    const reason = cleanReason(body.reason);
    if (!reason) return fail('reason_required', 400);
    if (!g.archivedAt) return fail('listing_not_archived', 409);
    await save(q, g, { archivedAt: null, archivedBy: null, archiveReason: null });
    await audit(q, { actorId, action: 'gym_directory_restored', target: g.id, before: { archived: true }, after: { archived: false }, reason });
  });

  const setOperating = ({ id, body = {}, actor, actorId = actor?.sub }) => change(id, { body, need: 'edit', actor }, async (q, g) => {
    const reason = cleanReason(body.reason);
    if (!reason) return fail('reason_required', 400);
    const to = body.operatingStatus;
    if (!Object.values(OPERATING).includes(to)) return fail('invalid_field', 400, { field: 'operatingStatus' });
    if (to === g.operatingStatus) return fail('nothing_to_change', 400);
    const patch = { operatingStatus: to };
    // A gym that has closed for good is not a place to go: it is unpublished too.
    if (to === OPERATING.PERMANENTLY_CLOSED && g.listingVisibility === LISTING.PUBLISHED) patch.listingVisibility = LISTING.UNLISTED;
    await save(q, g, patch);
    const keys = ['operatingStatus', 'listingVisibility'];
    await audit(q, { actorId, action: 'gym_directory_operating_changed', target: g.id, before: pick(g, keys), after: pick({ ...g, ...patch }, keys), reason });
  });

  const markChecked = ({ id, body = {}, actor, actorId = actor?.sub }) => change(id, { body, need: 'check', actor }, async (q, g) => {
    const at = now();
    await save(q, g, { infoVerifiedAt: at, infoVerifiedBy: actorId ?? null });
    await audit(q, { actorId, action: 'gym_directory_checked', target: g.id, before: { infoVerifiedAt: iso(g.infoVerifiedAt) }, after: { infoVerifiedAt: iso(at) }, reason: cleanReason(body.note) });
  });

  const notDuplicate = ({ id, body = {}, actor, actorId = actor?.sub }) => change(id, { need: 'check', actor }, async (q, g) => {
    const other = body.gymId && body.gymId !== g.id ? await q('Gym').where({ id: String(body.gymId) }).first('id') : null;
    if (!other) return fail('gym_not_found', 404);
    await setDistinct(q, g.id, other.id, actorId);
  });

  /**
   * Merge this listing into another gym (a listing or a partner). The kept gym's details do not change. This record is
   * unpublished and points to it; saved favourites move across. Only a listing nobody has claimed can be merged away.
   */
  async function merge({ id, body = {}, actor }) {
    if (!enabled()) return off();
    if (!mayManageListings(actor)) return needsScope(DIRECTORY_MANAGE);
    const actorId = actor?.sub;
    const reason = cleanReason(body.reason);
    if (!reason) return fail('reason_required', 400);
    const intoId = String(body.intoGymId ?? '');
    if (!intoId || intoId === String(id)) return fail('invalid_field', 400, { field: 'intoGymId' });
    // Both rows are locked in one fixed order, so two merges crossing each other cannot wait for ever.
    const result = await db.transaction(async (q) => {
      const rows = await q('Gym').whereIn('id', [String(id), intoId]).orderBy('id').forUpdate();
      const g = rows.find(r => r.id === String(id)); const into = rows.find(r => r.id === intoId);
      if (!g) return fail('listing_not_found', 404);
      if (!into) return fail('gym_not_found', 404);
      if (!isDirectoryOnly(g)) return fail('not_a_directory_listing', 409);
      if (g.mergedIntoGymId) return fail('listing_merged', 409, { mergedIntoGymId: g.mergedIntoGymId });
      if (into.mergedIntoGymId) return fail('target_merged', 409, { mergedIntoGymId: into.mergedIntoGymId });
      if (g.archivedAt || into.archivedAt) return fail('listing_archived', 409);
      if (g.ownershipStatus !== OWNERSHIP.UNCLAIMED) return fail('listing_has_owner', 409);
      if (body.version && body.version !== version(g)) return fail('listing_changed', 409, { version: version(g) });
      const patch = { mergedIntoGymId: into.id, mergedAt: now(), listingVisibility: LISTING.UNLISTED };
      await save(q, g, patch);
      // Records merged into this one earlier follow it, so a pointer always leads to a live gym. Their answers now count
      // for the kept gym as well, from now.
      await q('Gym').where({ mergedIntoGymId: g.id }).update({ mergedIntoGymId: into.id, mergedAt: now() });
      // A no on the merged record (or a mix of answers) takes the kept listing down: the database does it, this says why.
      await auditTakenDown(q, into, actorId);
      const fans = await q('User').whereRaw(`"memberProfile"->'favoriteGymIds' @> ?::jsonb`, [JSON.stringify([g.id])]).forUpdate().select('id', 'memberProfile');
      for (const u of fans) {
        const favoriteGymIds = [...new Set(u.memberProfile.favoriteGymIds.map(x => (x === g.id ? into.id : x)))];
        await q('User').where({ id: u.id }).update({ memberProfile: JSON.stringify({ ...u.memberProfile, favoriteGymIds }) });
      }
      const keys = ['mergedIntoGymId', 'listingVisibility'];
      await audit(q, { actorId, action: 'gym_directory_merged', target: g.id, before: pick(g, keys), after: { ...patch, favouritesMoved: fans.length }, reason });
      await audit(q, { actorId, action: 'gym_directory_merge_received', target: into.id, after: { mergedGymId: g.id }, reason });
      return detail(q, await q('Gym').where({ id: g.id }).first(), actor);
    });
    if (!result.error) await gyms.refreshByIdAsync?.(String(id));
    return result;
  }

  /** Undo a mistaken merge: the record comes back unpublished, and the two are remembered as different gyms. */
  const separate = ({ id, body = {}, actor, actorId = actor?.sub }) => change(id, { body, shelved: true, actor }, async (q, g) => {
    const reason = cleanReason(body.reason);
    if (!reason) return fail('reason_required', 400);
    if (!g.mergedIntoGymId) return fail('listing_not_merged', 409);
    // The kept gym may have been published on this record's yes: without it, it comes down (the database does it).
    const kept = await q('Gym').where({ id: g.mergedIntoGymId }).forUpdate().first();
    await save(q, g, { mergedIntoGymId: null, mergedAt: null });
    if (kept) await auditTakenDown(q, kept, actorId);
    await setDistinct(q, g.id, g.mergedIntoGymId, actorId);
    await audit(q, { actorId, action: 'gym_directory_separated', target: g.id, before: { mergedIntoGymId: g.mergedIntoGymId }, after: { mergedIntoGymId: null }, reason });
  });

  async function history({ id, query = {} }) {
    if (!enabled()) return off();
    const g = await db('Gym').where({ id: String(id) }).first('id', 'commercialStatus');
    if (!g) return fail('listing_not_found', 404);
    if (!isDirectoryOnly(g)) return fail('not_a_directory_listing', 409);
    const limit = Math.min(Math.max(Number.parseInt(query.limit, 10) || 50, 1), 100);
    const page = Math.max(Number.parseInt(query.page, 10) || 1, 1);
    const rows = await db('AuditLog as a').leftJoin('User as u', 'u.id', 'a.actor').where({ 'a.target': g.id }).whereRaw(`a.action LIKE 'gym\\_%'`)
      .modify(b => { if (query.only === 'checked') b.where('a.action', 'gym_directory_checked'); })
      .orderBy([{ column: 'a.at', order: 'desc' }, { column: 'a.id', order: 'desc' }]).offset((page - 1) * limit).limit(limit + 1)
      .select('a.id', 'a.at', 'a.action', 'a.before', 'a.after', 'a.reason', 'u.displayName as by');
    return {
      items: rows.slice(0, limit).map(r => ({
        id: r.id, at: iso(r.at), action: r.action, by: r.by ?? null, reason: r.reason ?? r.after?.reason ?? null,
        changes: [...new Set([...Object.keys(r.before ?? {}), ...Object.keys(r.after ?? {})])].filter(k => k !== 'reason' && JSON.stringify(r.before?.[k] ?? null) !== JSON.stringify(r.after?.[k] ?? null))
          .map(field => ({ field, from: r.before?.[field] ?? null, to: r.after?.[field] ?? null })),
      })),
      page, more: rows.length > limit,
    };
  }

  // ── Photos ────────────────────────────────────────────────────────────────
  // Kept in GymListingPhotoFile, readable only through the directory permission, and deleted when removed.
  function photoWords(body, prior = null) {
    const out = {};
    for (const [k, max] of [['description', 200], ['permissionNote', 500]]) {
      if (body[k] === undefined && prior) continue;
      const v = typeof body[k] === 'string' ? body[k].trim() : '';
      if (!v) return fail('invalid_field', 400, { field: k, reason: 'required' });
      if (v.length > max) return fail('invalid_field', 400, { field: k, reason: 'too_long', max });
      out[k] = v;
    }
    if (body.permission !== undefined || !prior) {
      if (!PHOTO_PERMISSIONS.includes(body.permission)) return fail('invalid_field', 400, { field: 'permission', reason: 'required', allowed: PHOTO_PERMISSIONS });
      out.permission = body.permission;
      // Who allowed it has changed, so the note about who said yes must be said again.
      if (prior && out.permission !== prior.permission && out.permissionNote === undefined) return fail('invalid_field', 400, { field: 'permissionNote', reason: 'required' });
    }
    return { fields: out };
  }
  async function cleanPhoto(file) {
    if (!file?.buffer?.length) return fail('no_file_provided', 400);
    if (file.truncated || file.buffer.length > PHOTO_LIMITS.maxBytes) return fail('file_too_large', 413, { maxBytes: PHOTO_LIMITS.maxBytes });
    if (looksLikeSvg(file.buffer) || !PHOTO_TYPES.has(sniffImageType(file.buffer))) return fail('unsupported_file_type', 400);
    const heif = sniffImageType(file.buffer) === 'heif';
    const job = await imageGate.run(async () => {
      // Turned upright, EXIF and GPS removed, sRGB: the checks partner photos use.
      const master = await prepareHeroUpload(file.buffer, { ...PHOTO_LIMITS, formats: [...PHOTO_TYPES] });
      if (master.error) return master;
      const sizes = {};
      for (const [size, { edge, quality }] of Object.entries(PHOTO_SIZES)) {
        const { data, info } = await sharp(master.buffer).resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true }).webp({ quality }).toBuffer({ resolveWithObject: true });
        sizes[size] = { data, width: info.width, height: info.height };
      }
      return { sizes };
    });
    if (job.busy) return fail('image_service_busy', 503, { retryAfterSeconds: 5 });
    // An iPhone's own format (HEIC). The server's image library reads AVIF in the same container, but not HEIC: say so plainly.
    return heif && job.value.error === 'unsupported_file_type' ? fail('heic_not_supported', 400) : job.value;
  }

  async function addPhoto({ id, file, body = {}, actor }) {
    if (!enabled()) return off();
    if (!mayContributeListings(actor)) return needsScope(DIRECTORY);
    const actorId = actor?.sub;
    const words = photoWords(body);
    if (words.error) return words;
    if (body.peopleConfirmed !== true && body.peopleConfirmed !== 'true') return fail('people_confirmation_required', 400);
    const cleaned = await cleanPhoto(file);
    if (cleaned.error) return cleaned;
    return change(id, { need: 'edit', actor }, async (q, g) => {
      // The gym row is locked, so two uploads at once cannot both take the last place.
      const held = await photosOf(q, g.id);
      if (shown(held).length >= PHOTO_MAX) return fail('too_many_photos', 409, { max: PHOTO_MAX });
      const photoId = `glp_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
      const { large } = cleaned.sizes;
      await q('GymListingPhoto').insert({ id: photoId, gymId: g.id, position: held.length ? held[held.length - 1].position + 1 : 0, ...words.fields, peopleConfirmed: true, width: large.width, height: large.height, addedBy: actorId ?? 'system' });
      await q('GymListingPhotoFile').insert(Object.entries(cleaned.sizes).map(([size, f]) => ({ photoId, size, contentType: 'image/webp', width: f.width, height: f.height, data: f.data })));
      await audit(q, { actorId, action: 'gym_directory_photo_added', target: g.id, after: { photoId, ...words.fields } });
      return { photoId };
    });
  }
  const editPhoto = ({ id, photoId, body = {}, actor, actorId = actor?.sub }) => change(id, { need: 'edit', actor }, async (q, g) => {
    const held = await photosOf(q, g.id);
    const photo = held.find(p => p.id === photoId);
    if (!photo) return fail('photo_not_found', 404);
    if (photo.withdrawnAt) return fail('photo_withdrawn', 409);
    const words = photoWords(body, photo);
    if (words.error) return words;
    const patch = Object.fromEntries(Object.entries(words.fields).filter(([k, v]) => v !== photo[k]));
    const from = held.indexOf(photo);
    const to = body.position === undefined ? from : body.position;
    if (!Number.isInteger(to) || to < 0 || to >= held.length) return fail('invalid_field', 400, { field: 'position' });
    if (!Object.keys(patch).length && to === from) return fail('nothing_to_change', 400);
    const order = held.filter(p => p !== photo); order.splice(to, 0, photo);
    for (const [i, p] of order.entries()) if (p.position !== i) await q('GymListingPhoto').where({ id: p.id }).update({ position: i });
    if (Object.keys(patch).length) await q('GymListingPhoto').where({ id: photo.id }).update({ ...patch, updatedAt: now() });
    await audit(q, { actorId, action: 'gym_directory_photo_changed', target: g.id, before: { photoId, place: from + 1, ...pick(photo, Object.keys(patch)) }, after: { photoId, place: to + 1, ...patch } });
  });
  // Anyone in the directory may take a photo down, from any record: a gym that objects is never told to wait.
  const removePhoto = ({ id, photoId, body = {}, actor, actorId = actor?.sub }) => change(id, { shelved: true, need: 'check', actor }, async (q, g) => {
    const reason = cleanReason(body.reason);
    if (!reason) return fail('reason_required', 400);
    const held = await photosOf(q, g.id);
    const photo = held.find(p => p.id === photoId);
    if (!photo) return fail('photo_not_found', 404);
    await q('GymListingPhoto').where({ id: photo.id }).del(); // its files go with it
    for (const [i, p] of held.filter(x => x !== photo).entries()) if (p.position !== i) await q('GymListingPhoto').where({ id: p.id }).update({ position: i });
    await audit(q, { actorId, action: 'gym_directory_photo_removed', target: g.id, before: { photoId, description: photo.description, permission: photo.permission }, reason });
  });
  /**
   * The gym (or whoever allowed it) no longer allows this photo. Anyone in the directory may record it, on any record. The
   * photo and its history are kept, but it is never shown or served again unless a supervisor reinstates it.
   */
  const withdrawPhoto = ({ id, photoId, body = {}, actor, actorId = actor?.sub }) => change(id, { shelved: true, need: 'check', actor }, async (q, g) => {
    const reason = cleanReason(body.reason);
    if (!reason) return fail('reason_required', 400);
    const saidBy = typeof body.saidBy === 'string' ? body.saidBy.trim().slice(0, 160) : '';
    if (!saidBy) return fail('invalid_field', 400, { field: 'saidBy', reason: 'required' });
    if (!PERMISSION_METHODS.includes(body.method)) return fail('invalid_field', 400, { field: 'method', allowed: PERMISSION_METHODS });
    const photo = await q('GymListingPhoto').where({ id: String(photoId), gymId: g.id }).forUpdate().first();
    if (!photo) return fail('photo_not_found', 404);
    if (photo.withdrawnAt) return fail('photo_withdrawn', 409);
    const patch = { withdrawnAt: now(), withdrawnBy: actorId ?? 'system', withdrawalReason: reason, withdrawalSaidBy: saidBy, withdrawalMethod: body.method, updatedAt: now() };
    await q('GymListingPhoto').where({ id: photo.id }).update(patch);
    await audit(q, { actorId, action: 'gym_directory_photo_withdrawn', target: g.id, before: { photoId, permission: photo.permission, permissionNote: photo.permissionNote }, after: { photoId, saidBy, method: body.method }, reason });
  });
  /** A supervisor puts a withdrawn photo back, on a new permission that is said again. The withdrawal stays in the history. */
  const reinstatePhoto = ({ id, photoId, body = {}, actor, actorId = actor?.sub }) => change(id, { actor }, async (q, g) => {
    const reason = cleanReason(body.reason);
    if (!reason) return fail('reason_required', 400);
    const photo = await q('GymListingPhoto').where({ id: String(photoId), gymId: g.id }).forUpdate().first();
    if (!photo) return fail('photo_not_found', 404);
    if (!photo.withdrawnAt) return fail('photo_not_withdrawn', 409);
    if (body.permissionNote === undefined) return fail('invalid_field', 400, { field: 'permissionNote', reason: 'required' });
    const words = photoWords({ permission: body.permission, permissionNote: body.permissionNote }, photo);
    if (words.error) return words;
    if (shown(await photosOf(q, g.id)).length >= PHOTO_MAX) return fail('too_many_photos', 409, { max: PHOTO_MAX });
    const was = pick(photo, ['withdrawnAt', 'withdrawalReason', 'withdrawalSaidBy', 'withdrawalMethod', 'permission', 'permissionNote']);
    await q('GymListingPhoto').where({ id: photo.id }).update({ ...words.fields, withdrawnAt: null, withdrawnBy: null, withdrawalReason: null, withdrawalSaidBy: null, withdrawalMethod: null, updatedAt: now() });
    await audit(q, { actorId, action: 'gym_directory_photo_reinstated', target: g.id, before: { photoId, ...was, withdrawnAt: iso(was.withdrawnAt) }, after: { photoId, ...words.fields }, reason });
  });
  async function photoFile({ id, photoId, size }) {
    if (!enabled()) return off();
    const s = size == null || size === '' ? 'large' : String(size);
    if (!PHOTO_SIZES[s]) return fail('invalid_field', 400, { field: 'size', allowed: Object.keys(PHOTO_SIZES) });
    const f = await db('GymListingPhotoFile as f').join('GymListingPhoto as p', 'p.id', 'f.photoId').where({ 'p.id': String(photoId), 'p.gymId': String(id), 'f.size': s }).first('f.data', 'f.contentType', 'p.withdrawnAt');
    if (f?.withdrawnAt) return fail('photo_withdrawn', 410); // never served, to anyone, once permission is withdrawn
    return f ? { file: { buffer: f.data, mimeType: f.contentType } } : fail('photo_not_found', 404);
  }

  /** The wards or shehias of one district, for the area picker. */
  async function areas({ parent }) {
    if (!enabled()) return off();
    const d = await db('AdminArea').where({ id: String(parent ?? ''), level: 'district', active: true }).first('id');
    if (!d) return fail('invalid_filter', 400, { field: 'parent' });
    const rows = await db('AdminArea').where({ parentId: d.id, active: true }).orderBy('name').select('id', 'level', 'name', 'nameSw', 'parentId', 'zone');
    return { areas: rows.map(a => ({ ...a, nameSw: a.nameSw ?? null })) };
  }

  // ---- Reports and exports (Scope A; docs/gym-directory/30-reporting-and-completeness.md). Supervisors only (the routes). ----

  /** The team report for a date range: per person and in all (teamReport has the definitions). */
  async function team({ query = {} } = {}) {
    if (!enabled()) return off();
    const range = readRange(query, now());
    if (range.error) return fail('invalid_filter', 400, { field: range.field, ...(range.reason ? { reason: range.reason } : {}), ...(range.maxDays ? { maxDays: range.maxDays } : {}) });
    const { rows, said, scores } = await everything();
    const listings = rows.filter(isDirectoryOnly); const ids = listings.map(g => g.id);
    const [events, answers] = await Promise.all([
      db('AuditLog').where('action', 'like', 'gym\\_directory\\_%').select('actor', 'action', 'target', 'at'),
      ids.length ? db('GymPublicationPermission').whereIn('gymId', ids).select('gymId', 'decision', 'recordedBy', 'recordedAt') : [],
    ]);
    const report = teamReport({
      range, events, answers,
      gyms: listings.map(g => ({ id: g.id, createdBy: g.createdBy, createdAt: g.createdAt, listingVisibility: g.listingVisibility, mergedIntoGymId: g.mergedIntoGymId, archivedAt: g.archivedAt,
        hasPin: hasPin(g), verification: checkOf(g).status, consent: said.get(g.id)?.decision ?? null, completeness: scores.get(g.id).score })),
    });
    const names = await namesOf(db, report.people.map(r => r.personId));
    const people = report.people.map(r => ({ ...r, name: r.personId ? names.get(r.personId) ?? null : null }))
      .sort((a, b) => (b.added - a.added) || (b.checks - a.checks) || String(a.name ?? '').localeCompare(String(b.name ?? '')));
    return { from: range.from, to: range.to, days: range.days, timezone: 'Africa/Dar_es_Salaam', people, totals: report.totals };
  }

  /** Duplicates that have been settled, newest first: merges, undone merges and "not the same gym" answers. */
  async function resolvedDuplicates({ query = {} } = {}) {
    if (!enabled()) return off();
    const limit = Math.min(Math.max(Number.parseInt(query.limit, 10) || 25, 1), 100);
    const page = Math.max(Number.parseInt(query.page, 10) || 1, 1);
    const rows = await db('AuditLog').whereIn('action', ['gym_directory_merged', 'gym_directory_separated', 'gym_directory_not_duplicate'])
      .orderBy('at', 'desc').orderBy('id', 'desc').offset((page - 1) * limit).limit(limit + 1).select('id', 'at', 'actor', 'action', 'target', 'before', 'after', 'reason');
    const more = rows.length > limit; const items = rows.slice(0, limit);
    const other = r => (r.action === 'gym_directory_merged' ? r.after?.mergedIntoGymId : r.action === 'gym_directory_separated' ? r.before?.mergedIntoGymId : r.after?.otherGymId) ?? null;
    const gymIds = [...new Set(items.flatMap(r => [r.target, other(r)]).filter(Boolean))];
    const gymNames = new Map(gymIds.length ? (await db('Gym').whereIn('id', gymIds).select('id', 'name')).map(g => [g.id, g.name]) : []);
    const names = await namesOf(db, items.map(r => r.actor));
    const kind = { gym_directory_merged: 'merged', gym_directory_separated: 'separated', gym_directory_not_duplicate: 'not_duplicate' };
    return {
      items: items.map(r => ({ id: r.id, at: iso(r.at), kind: kind[r.action], by: names.get(r.actor) ?? null, reason: r.reason ?? null,
        gym: { id: r.target, name: gymNames.get(r.target) ?? null }, other: other(r) ? { id: other(r), name: gymNames.get(other(r)) ?? null } : null })),
      page, more,
    };
  }

  const KINDS = ['directory', 'incomplete', 'team'];
  const day = v => (v ? eatDay(v) : '');
  /**
   * A CSV of every matching record (all pages), for supervisors. Never holds internal notes, who said what for the owner
   * (consent evidence), photo notes or anyone's private contact: only a gym's public business contact. Recorded in the
   * audit log (gym_directory_exported: kind, filters, count). → { file: { buffer, mimeType, filename }, count }.
   */
  async function exportCsv({ kind, query = {}, actor }) {
    if (!enabled()) return off();
    if (!KINDS.includes(kind)) return fail('invalid_filter', 400, { field: 'kind', allowed: KINDS });
    const filters = Object.fromEntries(Object.entries(query).filter(([k, v]) => !['actorId', 'page', 'limit'].includes(k) && v !== undefined && v !== ''));
    let header; let rows;
    if (kind === 'team') {
      const r = await team({ query });
      if (r.error) return r;
      filters.from = r.from; filters.to = r.to;
      header = ['person', 'person_id', 'added', 'duplicates_created', 'archived_of_added', 'added_with_gps', 'checks', 'gyms_checked', 'published', 'publish_events', 'of_theirs_published',
        'owner_agreed_recorded', 'owner_declined_recorded', 'owner_withdrew_recorded', 'drafts_open_now', 'owner_answer_pending_now', 'checks_overdue_now', 'avg_days_to_publish', 'avg_completeness', 'last_activity_eat'];
      const line = (name, id, t) => [name, id, t.added, t.duplicatesCreated, t.archivedOfAdded, t.addedWithGps, t.checks, t.gymsChecked, t.published, t.publishEvents, t.ofTheirsPublished,
        t.consentGranted, t.consentDeclined, t.consentWithdrawn, t.draftsOpen, t.consentPending, t.overdue, t.avgDaysToPublish, t.avgCompleteness, t.lastActivityAt ? `${eatDay(t.lastActivityAt)} ${new Date(new Date(t.lastActivityAt).getTime() + 3 * 3600e3).toISOString().slice(11, 16)}` : ''];
      rows = [...r.people.map(p => line(p.name ?? '(unknown)', p.personId ?? '', p)), line('All staff (unique records)', '', r.totals)];
    } else {
      const data = await everything();
      const { areas, said, photoCounts } = data;
      // The same choice as the list, every page. "incomplete" is the Incomplete view with the same filters.
      if (kind === 'incomplete') filters.view = 'incomplete';
      const chosen = choose({ ...query, ...(kind === 'incomplete' ? { view: 'incomplete' } : {}), actorId: actor?.sub }, data);
      if (chosen.error) return chosen;
      const { shown: picked, scoreOfRow } = chosen;
      const names = await namesOf(db, picked.map(g => g.createdBy));
      header = ['gym_id', 'name', 'region', 'district', 'ward_or_shehia', 'local_area', 'address', 'latitude', 'longitude', 'public_phone', 'public_email', 'public_website',
        'listing_status', 'operating_status', 'ownership', 'owner_answer', 'last_checked_eat', 'check_status', 'next_check_due_eat', 'completeness_percent', 'completeness_class',
        'missing_for_completeness', 'photos_shown', 'added_by', 'added_on_eat'];
      rows = picked.map((g) => {
        const a = areaOf(g, areas); const c = scoreOfRow(g); const v = checkOf(g);
        return [g.id, g.name, a.region, a.district, a.ward, a.neighbourhood, g.location || '', g.coordinates?.lat ?? '', g.coordinates?.lng ?? '', g.publicPhone ?? '', g.publicEmail ?? '', g.publicWebsite ?? '',
          g.listingVisibility, g.operatingStatus, g.ownershipStatus, said.get(g.id)?.decision ?? 'none', day(g.infoVerifiedAt), v.status, day(v.nextDueAt), c.score, c.class,
          c.missing.join(' '), photoCounts.get(g.id) ?? 0, names.get(g.createdBy) ?? '', day(g.createdAt)];
      });
    }
    const at = now(); const who = (await namesOf(db, [actor?.sub])).get(actor?.sub) ?? actor?.sub ?? '';
    const about = [['FitFlex gym directory export', kind], ['Exported at (Tanzania time)', `${eatDay(at)} ${new Date(at.getTime() + 3 * 3600e3).toISOString().slice(11, 16)}`],
      ['Exported by', who], ['Filters', Object.entries(filters).map(([k, v]) => `${k}=${v}`).join('; ') || 'none'], ['Records', rows.length], []];
    const text = `${CSV_BOM}${[...about, header, ...rows].map(csvRow).join('\r\n')}\r\n`;
    await audit(db, { actorId: actor?.sub, action: 'gym_directory_exported', target: `export:${kind}`, after: { kind, filters, count: rows.length } });
    return { file: { buffer: Buffer.from(text, 'utf8'), mimeType: 'text/csv; charset=utf-8', filename: `fitflex-gym-directory-${kind}-${eatDay(at)}.csv` }, count: rows.length };
  }

  // ---- The public read (Phase 3; docs/public-gym-directory.md). Published listings only, never a partner gym. ----
  const PUBLIC_ROW = ['id', 'name', 'description', 'location', 'neighbourhood', 'coordinates', 'regionId', 'cityId', 'districtId', 'adminRegionId', 'adminDistrictId', 'adminWardId',
    'publicPhone', 'publicEmail', 'publicWebsite', 'socialLinks', 'operatingHours', 'amenities', 'operatingStatus'];
  /**
   * The listings anyone may see now. The database already takes a listing down when its owner says no; the owner's answer
   * is read again here all the same, so a listing is never sent out on its published mark alone.
   */
  async function publicRows(id = null) {
    const rows = await db('Gym').where({ commercialStatus: COMMERCIAL.NONE, listingVisibility: LISTING.PUBLISHED }).whereNull('mergedIntoGymId').whereNull('archivedAt')
      .whereNot('operatingStatus', OPERATING.PERMANENTLY_CLOSED).modify(b => { if (id != null) b.where({ id: String(id) }); }).select(PUBLIC_ROW);
    if (!rows.length) return [];
    const [said, hidden] = await Promise.all([consents(db, rows.map(g => g.id)), publicGate.blocked('gym')]);
    return rows.filter(g => said.get(g.id)?.decision === 'granted' && !hidden.has(g.id));
  }
  async function publicViews(rows) {
    if (!rows.length) return [];
    const place = await placer(); const placed = rows.map(place);
    const [areas, photos] = await Promise.all([
      areaMap(db, { ids: placed.map(g => g.adminWardId) }),
      db('GymListingPhoto').whereIn('gymId', rows.map(g => g.id)).whereNull('withdrawnAt').orderBy('position').orderBy('createdAt').select('id', 'gymId', 'description', 'width', 'height'),
    ]);
    const photosFor = new Map();
    for (const p of photos) photosFor.set(p.gymId, [...(photosFor.get(p.gymId) ?? []), p]);
    return placed.map(g => publicListing(g, { area: areaOf(g, areas), photos: photosFor.get(g.id) ?? [] }))
      .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
  }
  async function publicList() {
    if (!publicEnabled()) return off();
    return { gyms: await publicViews(await publicRows()) };
  }
  /** An address someone saved before two records were merged leads to the gym that was kept. */
  async function publicGet({ id }) {
    if (!publicEnabled()) return off();
    const [gym] = await publicViews(await publicRows(id ?? ''));
    if (gym) return { gym };
    const was = await db('Gym').where({ id: String(id ?? '') }).first('mergedIntoGymId');
    if (was?.mergedIntoGymId) {
      if ((await publicRows(was.mergedIntoGymId)).length) return { movedTo: { id: was.mergedIntoGymId, kind: 'listing' } };
      const kept = await gymService.loadById(was.mergedIntoGymId);
      if (kept && !isDirectoryOnly(kept) && gymService.isPubliclyListed(kept) && !await publicGate.isBlocked('gym', kept.id)) return { movedTo: { id: kept.id, kind: 'partner' } };
    }
    return fail('not_found', 404);
  }
  async function publicPhotoFile({ id, photoId, size }) {
    if (!publicEnabled()) return off();
    if (!(await publicRows(id ?? '')).length) return fail('not_found', 404);
    const result = await photoFile({ id, photoId, size });
    return result.error === 'photo_not_found' ? fail('not_found', 404) : result;
  }

  return { publicList, publicGet, publicPhotoFile, team, resolvedDuplicates, exportCsv, list, overview, map, areas, get, duplicates, recordPermission, archive, restore, publicationCheckOf, create, edit, setVisibility, setOperating, markChecked, notDuplicate, merge, separate, history, addPhoto, editPhoto, removePhoto, withdrawPhoto, reinstatePhoto, photoFile, duplicateFinder };
}
