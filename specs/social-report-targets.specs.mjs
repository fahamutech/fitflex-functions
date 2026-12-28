// Slice R8-A (UGC_REPORTS.md, flag UGC_REPORTS_EXTENDED): reviews and enquiry threads can be reported and
// moderated in the social report queue. Two halves:
//   1. the rules, on in-memory stores with the real review, shop and social services;
//   2. POST /social/reports and the admin routes mounted as bfast-function mounts them, against the CI database
//      (who is let in, the flag, the 404s, the new ProductReview columns, the stats recompute).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createSocialService, REPORTS_PAGE_MAX } from '../src/services/social-service.mjs';
import { createSocialReportTargets, EXTENDED_REPORT_TARGETS, EXTENDED_REPORTER_ROLES, ANY_ROLE_REPORT_TARGETS, MAX_OPEN_EXTENDED_REPORTS, REPORTED_TEXT_MAX, REPORTED_SUBJECT_MAX, extendedReportLimiter } from '../src/services/social-report-targets.mjs';
import { createGymReviewService } from '../src/services/gym-review-service.mjs';
import { createTrainerReviewService } from '../src/services/trainer-review-service.mjs';
import { createShopService } from '../src/services/shop-service.mjs';
import { createProductStatsRecomputeService } from '../src/services/product-stats-recompute-service.mjs';
import { ugcReportsExtendedOn } from '../src/shared/feature-flags.mjs';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { ensureInit } from '../functions/index.mjs';
import * as socialRoutes from '../functions/social.mjs';
import { adminModerateProductReview } from '../functions/shop.mjs';
import { productStatsRecomputeService } from '../src/bootstrap/services.mjs';
import { mountGuards, mountHttpRoutes } from 'bfast-function/src/controllers/index.mjs';

await ensureInit();

// ── 1. The rules (in memory) ─────────────────────────────────────────────────

function store(rows = []) {
  const clone = r => (r == null ? r : JSON.parse(JSON.stringify(r)));
  const patchRow = (r, patch) => Object.assign(r, clone(patch));
  return {
    rows,
    find: pred => clone(rows.find(pred)) ?? undefined,
    insert: row => { rows.push(clone(row)); return row; },
    async allAsync() { return rows.map(clone); },
    async filterAsync(pred) { return rows.filter(pred).map(clone); },
    async findAsync(pred) { return clone(rows.find(pred)) ?? null; },
    async filterByColumnAsync(col, v) { return rows.filter(r => r[col] === v).map(clone); },
    async findByIdAsync(id) { return clone(rows.find(x => x.id === id)) ?? null; },
    async insertAsync(row) { rows.push(clone(row)); return row; },
    async updateByIdAsync(id, patch) { const r = rows.find(x => x.id === id); return r ? clone(patchRow(r, patch)) : null; },
    async updateAsync(pred, patch) { const r = rows.find(pred); return r ? clone(patchRow(r, patch)) : null; },
    async persistUpdateByIdAsync(id, patch) { return this.updateByIdAsync(id, patch); },
    async removeByIdAsync(id) { const i = rows.findIndex(x => x.id === id); if (i >= 0) rows.splice(i, 1); },
  };
}

const NOW = new Date('2026-12-28T09:00:00.000Z');
const THREAD = [
  { id: 'tnm_1', from: 'member', text: 'Do you train mornings?', at: '2026-12-27T08:00:00.000Z' },
  { id: 'tnm_2', from: 'trainer', text: 'rude reply', at: '2026-12-27T09:00:00.000Z' },
];

function setup({ flag = true } = {}) {
  const u = (id, userType = 'member', extra = {}) => ({ id, userType, displayName: `${id[0].toUpperCase()}${id.slice(1)} Mushi`, accountStatus: 'active', corporateId: null, ...extra });
  const s = {
    flag,
    users: store([u('ana'), u('ben'), u('cy'), u('tina', 'trainer'), u('tom', 'trainer'), u('vera', 'vendor', { vendorProfile: { businessName: 'Vera Sports' } }), u('vic', 'vendor'), u('gus', 'gym_operator', { gymIds: ['gym_1'] }), u('staff_1', 'vendor_staff', { vendorId: 'vera' })]),
    gyms: store([{ id: 'gym_1', name: 'Iron Yard', rating: 3, reviewCount: 2, status: 'active' }]),
    trainers: store([{ id: 'trn_1', userId: 'tina', displayName: 'Coach Tina', rating: 3, reviewCount: 2, status: 'active' }, { id: 'trn_2', userId: 'tom', displayName: 'Coach Tom', status: 'active' }]),
    products: store([{ id: 'prd_1', vendorId: 'vera', name: 'Whey 1kg', rating: 3, reviewCount: 2 }]),
    gymReviews: store([
      { id: 'grev_1', gymId: 'gym_1', memberId: 'ana', rating: 1, text: 'insulting words', status: 'published', createdAt: NOW.toISOString() },
      { id: 'grev_2', gymId: 'gym_1', memberId: 'ben', rating: 5, text: 'great', status: 'published', createdAt: NOW.toISOString() },
      { id: 'grev_hidden', gymId: 'gym_1', memberId: 'cy', rating: 1, text: 'gone already', status: 'hidden', createdAt: NOW.toISOString() },
    ]),
    trainerReviews: store([
      { id: 'trev_1', trainerId: 'trn_1', memberId: 'ana', rating: 1, text: 'insulting words', status: 'published', createdAt: NOW.toISOString() },
      { id: 'trev_2', trainerId: 'trn_1', memberId: 'ben', rating: 5, text: 'great', status: 'published', createdAt: NOW.toISOString() },
    ]),
    // No status on these rows: reviews written before the column count as published.
    productReviews: store([
      { id: 'rev_1', buyerId: 'ana', orderId: 'ord_1', productId: 'prd_1', rating: 1, comment: 'insulting words', createdAt: NOW.toISOString() },
      { id: 'rev_2', buyerId: 'ben', orderId: 'ord_2', productId: 'prd_1', rating: 5, comment: 'great', createdAt: NOW.toISOString() },
    ]),
    trainerEngagements: store([{ id: 'tng_1', memberId: 'ana', trainerId: 'trn_1', type: 'enquiry', message: THREAD[0].text, messages: THREAD, status: 'replied', createdAt: THREAD[0].at, updatedAt: THREAD[1].at }]),
    marketplaceEnquiries: store([{ id: 'enq_1', buyerId: 'ana', vendorId: 'vera', productId: 'prd_1', subject: 'Delivery', status: 'open', messages: [{ senderId: 'ana', senderRole: 'customer', message: 'When does it ship?', at: THREAD[0].at }, { senderId: 'vera', senderRole: 'vendor', message: 'rude reply', at: THREAD[1].at }], createdAt: THREAD[0].at, updatedAt: THREAD[1].at }]),
    shopOrders: store(), marketplaceNotifications: store(),
    activities: store(), follows: store(), blocks: store(), profiles: store(), groups: store(), groupMembers: store(),
    kudos: store(), comments: store(), reports: store(), auditLog: store(),
  };
  s.gymReviewService = createGymReviewService({ gymReviews: s.gymReviews, gyms: s.gyms, checkins: store(), subscriptions: store(), users: s.users, auditLog: s.auditLog });
  s.trainerReviewService = createTrainerReviewService({ trainerReviews: s.trainerReviews, trainers: s.trainers, trainerBookings: store(), users: s.users, auditLog: s.auditLog });
  s.shop = createShopService({ products: s.products, shopOrders: s.shopOrders, users: s.users, auditLog: s.auditLog, marketplaceEnquiries: s.marketplaceEnquiries, marketplaceNotifications: s.marketplaceNotifications, productReviews: s.productReviews });
  s.targets = createSocialReportTargets({ ...s, shopService: s.shop, now: () => NOW });
  s.svc = createSocialService({ ...s, extendedTargets: s.targets, extendedReportsOn: () => s.flag, now: () => NOW });
  return s;
}

const TARGET_OF = { gym_review: 'grev_1', trainer_review: 'trev_1', product_review: 'rev_1', trainer_enquiry: 'tng_1', shop_enquiry: 'enq_1' };
// Ana wrote the three reviews and is the member / buyer of the two threads: Cy reports the reviews, Ana the threads.
const REPORTER_OF = targetType => (targetType.endsWith('_review') ? 'cy' : 'ana');

test('the flag is off unless UGC_REPORTS_EXTENDED is set', () => {
  const before = process.env.UGC_REPORTS_EXTENDED;
  delete process.env.UGC_REPORTS_EXTENDED;
  assert.equal(ugcReportsExtendedOn(), false);
  process.env.UGC_REPORTS_EXTENDED = 'true';
  assert.equal(ugcReportsExtendedOn(), true);
  if (before === undefined) delete process.env.UGC_REPORTS_EXTENDED; else process.env.UGC_REPORTS_EXTENDED = before;
  assert.deepEqual(EXTENDED_REPORT_TARGETS, ['gym_review', 'trainer_review', 'product_review', 'trainer_enquiry', 'shop_enquiry']);
});

test('flag off: every new target type is an unknown type (400 invalid_report), nothing is written, the old types work as before', async () => {
  const s = setup({ flag: false });
  const unknown = await s.svc.report('ana', { targetType: 'nope', targetId: 'x' });
  assert.deepEqual(unknown, { error: 'invalid_report', status: 400 });
  for (const [targetType, targetId] of Object.entries(TARGET_OF)) {
    assert.deepEqual(await s.svc.report('ana', { targetType, targetId }), unknown, targetType);
  }
  assert.equal(s.reports.rows.length, 0);
  const old = await s.svc.report('ana', { targetType: 'user', targetId: 'ben', reason: 'spam' });
  assert.deepEqual(Object.keys(old), ['report']);
  assert.equal(old.report.status, 'open');
  // The old types never deduplicate (unchanged): a second report is a second row.
  await s.svc.report('ana', { targetType: 'user', targetId: 'ben' });
  assert.equal(s.reports.rows.length, 2);
});

test('flag on: each new type can be reported; the target must exist; a hidden review is not there', async () => {
  const s = setup();
  for (const [targetType, targetId] of Object.entries(TARGET_OF)) {
    const out = await s.svc.report(REPORTER_OF(targetType), { targetType, targetId, reason: 'abuse' });
    assert.equal(out.report?.status, 'open', `${targetType}: ${JSON.stringify(out)}`);
    assert.equal(out.existing, undefined);
    assert.deepEqual(await s.svc.report('ana', { targetType, targetId: 'missing_id' }), { error: 'not_found', status: 404 }, targetType);
  }
  assert.equal(s.reports.rows.length, 5);
  assert.deepEqual(s.reports.rows.map(r => r.targetType), Object.keys(TARGET_OF));
  assert.deepEqual(await s.svc.report('ana', { targetType: 'gym_review', targetId: 'grev_hidden' }), { error: 'not_found', status: 404 });
  assert.deepEqual(await s.svc.report('ana', { targetType: 'gym_review', targetId: '' }), { error: 'invalid_report', status: 400 });
  assert.deepEqual(await s.svc.report('ana', { targetType: 'gym_review' }), { error: 'invalid_report', status: 400 });
});

test('a review can be reported by anyone let in, not only its author or its subject', async () => {
  const s = setup();
  for (const who of ['ben', 'tina', 'vera', 'gus']) {
    for (const targetType of ['gym_review', 'trainer_review', 'product_review']) {
      assert.equal((await s.svc.report(who, { targetType, targetId: TARGET_OF[targetType] })).report?.status, 'open', `${who} ${targetType}`);
    }
  }
});

test('an enquiry thread: only its two parties; anyone else gets the same 404 as for a thread that does not exist', async () => {
  const s = setup();
  const missing = await s.svc.report('ben', { targetType: 'trainer_enquiry', targetId: 'tng_missing' });
  assert.deepEqual(missing, { error: 'not_found', status: 404 });

  // Trainer thread: the member and the trainer (by the profile's account), nobody else.
  assert.deepEqual(await s.svc.report('ben', { targetType: 'trainer_enquiry', targetId: 'tng_1' }), missing, 'another member');
  assert.deepEqual(await s.svc.report('tom', { targetType: 'trainer_enquiry', targetId: 'tng_1' }), missing, 'another trainer');
  assert.deepEqual(await s.svc.report('vera', { targetType: 'trainer_enquiry', targetId: 'tng_1' }, { vendorId: 'vera' }), missing, 'a vendor');
  assert.equal((await s.svc.report('ana', { targetType: 'trainer_enquiry', targetId: 'tng_1' })).report.status, 'open');
  assert.equal((await s.svc.report('tina', { targetType: 'trainer_enquiry', targetId: 'tng_1' })).report.status, 'open');

  // Shop thread: the buyer, and the vendor the caller acts for (the route works that out).
  assert.deepEqual(await s.svc.report('ben', { targetType: 'shop_enquiry', targetId: 'enq_1' }), missing, 'another buyer');
  assert.deepEqual(await s.svc.report('vic', { targetType: 'shop_enquiry', targetId: 'enq_1' }, { vendorId: 'vic' }), missing, 'another vendor');
  assert.deepEqual(await s.svc.report('vera', { targetType: 'shop_enquiry', targetId: 'enq_1' }), missing, 'the vendor id is never taken from the reporter id alone');
  assert.deepEqual(await s.svc.report('staff_1', { targetType: 'shop_enquiry', targetId: 'enq_1' }, { vendorId: null }), missing, 'staff without the customers permission');
  assert.equal((await s.svc.report('ana', { targetType: 'shop_enquiry', targetId: 'enq_1' })).report.status, 'open');
  assert.equal((await s.svc.report('vera', { targetType: 'shop_enquiry', targetId: 'enq_1' }, { vendorId: 'vera' })).report.status, 'open');
  assert.equal((await s.svc.report('staff_1', { targetType: 'shop_enquiry', targetId: 'enq_1' }, { vendorId: 'vera' })).report.status, 'open', 'staff acting for the vendor');
  assert.equal(s.reports.rows.length, 5);
});

test('a second report while the first is open returns the first; after it is resolved a new one is taken', async () => {
  const s = setup();
  const first = await s.svc.report('ben', { targetType: 'gym_review', targetId: 'grev_1', reason: 'abuse' });
  const again = await s.svc.report('ben', { targetType: 'gym_review', targetId: 'grev_1', reason: 'still abuse' });
  assert.deepEqual(again, { report: { id: first.report.id, status: 'open' }, existing: true });
  assert.equal(s.reports.rows.length, 1);
  // Another reporter, or another target, is its own report.
  assert.notEqual((await s.svc.report('cy', { targetType: 'gym_review', targetId: 'grev_1' })).report.id, first.report.id);
  assert.notEqual((await s.svc.report('cy', { targetType: 'gym_review', targetId: 'grev_2' })).report.id, first.report.id);
  assert.equal(s.reports.rows.length, 3);
  await s.svc.resolveReport('adm', first.report.id, { action: 'dismiss' });
  const later = await s.svc.report('ben', { targetType: 'gym_review', targetId: 'grev_1' });
  assert.equal(later.existing, undefined);
  assert.notEqual(later.report.id, first.report.id);
});

test('what a moderator sees: the review (text, rating, short author name, subject, status) or the thread (parties, messages)', async () => {
  const s = setup();
  for (const [targetType, targetId] of Object.entries(TARGET_OF)) await s.svc.report(REPORTER_OF(targetType), { targetType, targetId, reason: 'abuse' });
  const byType = Object.fromEntries((await s.svc.listReports()).reports.map(r => [r.targetType, r]));
  assert.equal(byType.gym_review.reporter, 'Cy Mushi');
  assert.deepEqual(byType.gym_review.target, { text: 'insulting words', rating: 1, author: 'Ana M.', subjectId: 'gym_1', subjectName: 'Iron Yard', status: 'published' });
  assert.deepEqual(byType.trainer_review.target, { text: 'insulting words', rating: 1, author: 'Ana M.', subjectId: 'trn_1', subjectName: 'Coach Tina', status: 'published' });
  assert.deepEqual(byType.product_review.target, { text: 'insulting words', rating: 1, author: 'Ana M.', subjectId: 'prd_1', subjectName: 'Whey 1kg', status: 'published' });
  assert.deepEqual(byType.trainer_enquiry.target, {
    status: 'replied',
    parties: [{ role: 'member', name: 'Ana M.' }, { role: 'trainer', name: 'Coach Tina' }],
    messages: [{ from: 'member', text: 'Do you train mornings?', at: THREAD[0].at }, { from: 'trainer', text: 'rude reply', at: THREAD[1].at }],
  });
  assert.deepEqual(byType.shop_enquiry.target, {
    status: 'open', subject: 'Delivery',
    parties: [{ role: 'customer', name: 'Ana M.' }, { role: 'vendor', name: 'Vera Sports' }],
    messages: [{ from: 'customer', text: 'When does it ship?', at: THREAD[0].at }, { from: 'vendor', text: 'rude reply', at: THREAD[1].at }],
  });
  // Nothing an admin does not need: no ids of the people, no contact details.
  assert.ok(!/"(memberId|buyerId|senderId|phone|email)"/.test(JSON.stringify(Object.values(byType).map(r => r.target))));

  // A long thread shows its last 50 messages; a target that is gone shows null. Still described with the flag off.
  s.trainerEngagements.rows[0].messages = Array.from({ length: 60 }, (_, i) => ({ id: `m${i}`, from: 'member', text: `m${i}`, at: THREAD[0].at }));
  s.productReviews.rows.splice(0, 1);
  s.flag = false;
  const off = Object.fromEntries((await s.svc.listReports()).reports.map(r => [r.targetType, r]));
  assert.equal(off.trainer_enquiry.target.messages.length, 50);
  assert.equal(off.trainer_enquiry.target.messages.at(-1).text, 'm59');
  assert.equal(off.product_review.target, null);
  assert.equal(off.gym_review.target.subjectName, 'Iron Yard');
});

test('remove on a gym or trainer review hides it through the moderation path: the rating is worked out again', async () => {
  const s = setup();
  for (const [targetType, reviews, subjects, subjectId, auditAction] of [
    ['gym_review', s.gymReviews, s.gyms, 'gym_1', 'gym_review_hide'],
    ['trainer_review', s.trainerReviews, s.trainers, 'trn_1', 'trainer_review_hide'],
  ]) {
    const { report } = await s.svc.report('ben', { targetType, targetId: TARGET_OF[targetType] });
    assert.deepEqual(await s.svc.resolveReport('adm', report.id, { action: 'clear_username' }), { error: 'invalid_action', status: 400 });
    assert.deepEqual(await s.svc.resolveReport('adm', report.id, { action: 'remove' }), { resolved: true });
    const review = reviews.rows.find(r => r.id === TARGET_OF[targetType]);
    assert.equal(review.status, 'hidden');
    assert.equal(review.moderatedBy, 'adm');
    assert.ok(review.moderatedAt);
    const subject = subjects.rows.find(x => x.id === subjectId);
    assert.deepEqual([subject.rating, subject.reviewCount], [5, 1], `${targetType}: only the 5-star review is left`);
    assert.equal(s.reports.rows.find(r => r.id === report.id).status, 'actioned');
    assert.ok(s.auditLog.rows.some(a => a.action === auditAction && a.target === review.id));
    assert.ok(s.auditLog.rows.some(a => a.action === 'social_report.remove' && a.target === report.id));
    assert.deepEqual(await s.svc.resolveReport('adm', report.id, { action: 'remove' }), { error: 'not_found', status: 404 }, 'a resolved report is closed');
  }
  assert.deepEqual((await s.gymReviewService.listForGym('gym_1')).map(r => r.id), ['grev_2'], 'the hidden review left the public list');
});

test('dismiss leaves the target alone', async () => {
  const s = setup();
  const { report } = await s.svc.report('ben', { targetType: 'gym_review', targetId: 'grev_1' });
  assert.deepEqual(await s.svc.resolveReport('adm', report.id, { action: 'dismiss' }), { resolved: true });
  assert.equal(s.gymReviews.rows[0].status, 'published');
  assert.deepEqual([s.gyms.rows[0].rating, s.gyms.rows[0].reviewCount], [3, 2]);
  assert.equal(s.reports.rows[0].status, 'dismissed');
});

test('remove on a product review hides it: it leaves the product page, the store page and the rating', async () => {
  const s = setup();
  const page = async () => (await s.shop.getProduct('prd_1', { includeUnlisted: true })).reviews.map(r => r.id);
  assert.deepEqual(await page(), ['rev_1', 'rev_2']);
  const { report } = await s.svc.report('vera', { targetType: 'product_review', targetId: 'rev_1' });
  assert.deepEqual(await s.svc.resolveReport('adm', report.id, { action: 'remove' }), { resolved: true });
  const hidden = s.productReviews.rows.find(r => r.id === 'rev_1');
  assert.deepEqual([hidden.status, hidden.moderatedBy], ['hidden', 'adm']);
  assert.ok(hidden.moderatedAt);
  assert.deepEqual(await page(), ['rev_2']);
  assert.deepEqual(Object.keys((await s.shop.getProduct('prd_1', { includeUnlisted: true })).reviews[0]), ['id', 'productId', 'rating', 'comment', 'createdAt'], 'buyers never see moderation fields');
  const product = s.products.rows[0];
  assert.deepEqual([product.rating, product.reviewCount], [5, 1]);
  assert.ok(s.auditLog.rows.some(a => a.action === 'product_review_hide' && a.target === 'rev_1'));
  assert.deepEqual(await s.svc.report('ben', { targetType: 'product_review', targetId: 'rev_1' }), { error: 'not_found', status: 404 }, 'a hidden review cannot be reported again');

  // The last published review hidden: 0 / 0, as a product with no reviews. Restore brings both back.
  await s.shop.moderateProductReview({ reviewId: 'rev_2', action: 'hide', adminId: 'adm' });
  assert.deepEqual([product.rating, product.reviewCount], [0, 0]);
  assert.deepEqual(await page(), []);
  await s.shop.moderateProductReview({ reviewId: 'rev_1', action: 'restore', adminId: 'adm' });
  await s.shop.moderateProductReview({ reviewId: 'rev_2', action: 'restore', adminId: 'adm' });
  assert.deepEqual([product.rating, product.reviewCount], [3, 2]);
  assert.deepEqual(await s.shop.moderateProductReview({ reviewId: 'rev_x', action: 'hide' }), { error: 'review_not_found', status: 404 });
  assert.deepEqual(await s.shop.moderateProductReview({ reviewId: 'rev_1', action: 'flag' }), { error: 'invalid_action', status: 400 });
});

test('a new product review is averaged with the published ones only; the buyer of a hidden review cannot post it again', async () => {
  const s = setup();
  await s.shop.moderateProductReview({ reviewId: 'rev_1', action: 'hide', adminId: 'adm' });
  s.shopOrders.rows.push({ id: 'ord_3', buyerId: 'cy', status: 'delivered', items: [{ productId: 'prd_1', qty: 1 }] }, { id: 'ord_1', buyerId: 'ana', status: 'delivered', items: [{ productId: 'prd_1', qty: 1 }] });
  assert.equal((await s.shop.reviewProduct({ buyerId: 'cy', orderId: 'ord_3', productId: 'prd_1', rating: 4 })).status, 201);
  assert.deepEqual([s.products.rows[0].rating, s.products.rows[0].reviewCount], [4.5, 2], '5 and 4; the hidden 1 is out');
  assert.equal((await s.shop.reviewProduct({ buyerId: 'ana', orderId: 'ord_1', productId: 'prd_1', rating: 5 })).error, 'review_already_exists');
});

test('remove on an enquiry thread closes it with the state it already has; a target that is gone is still resolved', async () => {
  const s = setup();
  const t = (await s.svc.report('ana', { targetType: 'trainer_enquiry', targetId: 'tng_1' })).report;
  const e = (await s.svc.report('ana', { targetType: 'shop_enquiry', targetId: 'enq_1' })).report;
  const g = (await s.svc.report('ana', { targetType: 'gym_review', targetId: 'grev_2' })).report;
  assert.deepEqual(await s.svc.resolveReport('adm', t.id, { action: 'remove' }), { resolved: true });
  assert.deepEqual(await s.svc.resolveReport('adm', e.id, { action: 'remove' }), { resolved: true });
  assert.deepEqual([s.trainerEngagements.rows[0].status, s.trainerEngagements.rows[0].updatedAt], ['closed', NOW.toISOString()]);
  assert.deepEqual([s.marketplaceEnquiries.rows[0].status, s.marketplaceEnquiries.rows[0].updatedAt], ['resolved', NOW.toISOString()]);
  assert.equal(s.trainerEngagements.rows[0].messages.length, 2, 'the messages are kept');
  // The member deleted the review before the moderator got to it.
  s.gymReviews.rows.splice(s.gymReviews.rows.findIndex(r => r.id === 'grev_2'), 1);
  assert.deepEqual(await s.svc.resolveReport('adm', g.id, { action: 'remove' }), { resolved: true });
  assert.deepEqual(s.reports.rows.map(r => r.status), ['actioned', 'actioned', 'actioned']);
});

// ── Security review of R8-A (A1 – A10) ───────────────────────────────────────

test('A1: a thread\'s messages and subject are shown only while the report is open; actioned or dismissed, the target is status and parties', async () => {
  const s = setup();
  const t = (await s.svc.report('ana', { targetType: 'trainer_enquiry', targetId: 'tng_1' })).report;
  const e = (await s.svc.report('ana', { targetType: 'shop_enquiry', targetId: 'enq_1' })).report;
  const g = (await s.svc.report('cy', { targetType: 'gym_review', targetId: 'grev_1' })).report;
  const open = (await s.svc.listReports()).reports;
  assert.equal(open.find(r => r.id === t.id).target.messages.length, 2);
  assert.equal(open.find(r => r.id === e.id).target.subject, 'Delivery');

  await s.svc.resolveReport('adm', t.id, { action: 'dismiss' });
  await s.svc.resolveReport('adm', e.id, { action: 'remove' });
  await s.svc.resolveReport('adm', g.id, { action: 'dismiss' });
  const dismissed = (await s.svc.listReports({ status: 'dismissed' })).reports;
  assert.deepEqual(dismissed.find(r => r.id === t.id).target, { status: 'replied', parties: [{ role: 'member', name: 'Ana M.' }, { role: 'trainer', name: 'Coach Tina' }] });
  const actioned = (await s.svc.listReports({ status: 'actioned' })).reports;
  assert.deepEqual(actioned.find(r => r.id === e.id).target, { status: 'resolved', parties: [{ role: 'customer', name: 'Ana M.' }, { role: 'vendor', name: 'Vera Sports' }] });
  // No status filter at all: the same rule row by row.
  for (const r of (await s.svc.listReports({ status: '' })).reports.filter(x => x.targetType.endsWith('_enquiry'))) {
    assert.ok(!('messages' in r.target) && !('subject' in r.target), r.targetType);
  }
  assert.ok(!JSON.stringify([dismissed, actioned]).includes('rude reply'));
  // A review is public content: its text stays on a resolved report.
  assert.equal(dismissed.find(r => r.id === g.id).target.text, 'insulting words');
  // A new report by a party opens the thread to moderators again.
  await s.svc.report('tina', { targetType: 'trainer_enquiry', targetId: 'tng_1' });
  assert.equal((await s.svc.listReports()).reports.find(r => r.targetId === 'tng_1').target.messages.length, 2);
});

test('A2: the queue cuts long texts and never passes on a subject that is not text', async () => {
  const s = setup();
  const long = 'x'.repeat(REPORTED_TEXT_MAX + 500);
  s.gymReviews.rows[0].text = long;
  s.productReviews.rows[0].comment = long;
  s.trainerEngagements.rows[0].messages = [{ id: 'm', from: 'member', text: long, at: THREAD[0].at }];
  s.marketplaceEnquiries.rows[0].messages = [{ senderId: 'ana', senderRole: 'customer', message: long, at: THREAD[0].at }];
  s.marketplaceEnquiries.rows[0].subject = { html: '<script>'.repeat(100) };
  assert.equal((await s.targets.describe('gym_review', 'grev_1')).text.length, REPORTED_TEXT_MAX);
  assert.equal((await s.targets.describe('product_review', 'rev_1')).text.length, REPORTED_TEXT_MAX);
  assert.equal((await s.targets.describe('trainer_enquiry', 'tng_1')).messages[0].text.length, REPORTED_TEXT_MAX);
  const shop = await s.targets.describe('shop_enquiry', 'enq_1');
  assert.equal(shop.messages[0].text.length, REPORTED_TEXT_MAX);
  assert.equal(typeof shop.subject, 'string');
  assert.ok(shop.subject.length <= REPORTED_SUBJECT_MAX);
  s.marketplaceEnquiries.rows[0].subject = 's'.repeat(REPORTED_SUBJECT_MAX + 50);
  assert.equal((await s.targets.describe('shop_enquiry', 'enq_1')).subject.length, REPORTED_SUBJECT_MAX);
  s.marketplaceEnquiries.rows[0].subject = null;
  s.marketplaceEnquiries.rows[0].messages = 'not a list';
  assert.deepEqual([(await s.targets.describe('shop_enquiry', 'enq_1')).subject, (await s.targets.describe('shop_enquiry', 'enq_1')).messages], [null, []]);
  s.gymReviews.rows[0].text = null;
  assert.equal((await s.targets.describe('gym_review', 'grev_1')).text, null);
});

test('A4: each report on a review or thread says who filed it and whether that is the reviewed business itself', async () => {
  const s = setup();
  const ctx = async (who, targetType, extra = {}) => {
    const { report } = await s.svc.report(who, { targetType, targetId: TARGET_OF[targetType] }, extra);
    const row = (await s.svc.listReports()).reports.find(r => r.id === report.id);
    return [row.reporterRole, row.reporterIsSubjectOwner, row.reporterParty];
  };
  assert.deepEqual(await ctx('gus', 'gym_review'), ['gym_operator', true, null], 'the gym\'s own operator');
  assert.deepEqual(await ctx('ben', 'gym_review'), ['member', false, null]);
  assert.deepEqual(await ctx('tina', 'trainer_review'), ['trainer', true, null], 'the trainer reviewed');
  assert.deepEqual(await ctx('tom', 'trainer_review'), ['trainer', false, null], 'another trainer');
  assert.deepEqual(await ctx('vera', 'product_review'), ['vendor', true, null], 'the product\'s vendor');
  assert.deepEqual(await ctx('staff_1', 'product_review'), ['vendor_staff', true, null], 'that vendor\'s staff');
  assert.deepEqual(await ctx('vic', 'product_review'), ['vendor', false, null], 'another vendor');
  assert.deepEqual(await ctx('ana', 'trainer_enquiry'), ['member', null, 'member']);
  assert.deepEqual(await ctx('tina', 'trainer_enquiry'), ['trainer', null, 'trainer']);
  assert.deepEqual(await ctx('ana', 'shop_enquiry'), ['member', null, 'customer']);
  assert.deepEqual(await ctx('staff_1', 'shop_enquiry', { vendorId: 'vera' }), ['vendor_staff', null, 'vendor']);
  // An operator of another gym is not this gym's owner; a target that is gone answers null.
  s.users.rows.find(x => x.id === 'gus').gymIds = ['gym_other'];
  s.productReviews.rows.splice(0, 1);
  const later = (await s.svc.listReports()).reports;
  assert.equal(later.find(r => r.reporterId === 'gus').reporterIsSubjectOwner, false);
  assert.equal(later.find(r => r.reporterId === 'vera').reporterIsSubjectOwner, null);
  // The four original types are listed as before, without the new fields.
  s.flag = false;
  await s.svc.report('ana', { targetType: 'user', targetId: 'ben' });
  const old = (await s.svc.listReports()).reports.find(r => r.targetType === 'user');
  assert.ok(!('reporterRole' in old) && !('reporterIsSubjectOwner' in old) && !('reporterParty' in old));
});

test('A5: open reports are listed oldest first and paged, so new ones cannot push an old one out; other statuses newest first', async () => {
  const s = setup();
  const at = i => new Date(NOW.getTime() + i * 1000).toISOString();
  for (let i = 0; i < 450; i += 1) s.reports.rows.push({ id: `rpt_${String(i).padStart(3, '0')}`, reporterId: 'ben', targetType: 'user', targetId: 'cy', reason: null, status: 'open', resolvedBy: null, resolvedAt: null, createdAt: at(i) });
  const first = await s.svc.listReports();
  assert.equal(first.reports.length, REPORTS_PAGE_MAX);
  assert.equal(first.reports[0].id, 'rpt_000', 'the oldest open report leads');
  assert.equal(first.reports.at(-1).id, 'rpt_199');
  const second = await s.svc.listReports({ cursor: first.nextCursor });
  assert.deepEqual([second.reports[0].id, second.reports.at(-1).id], ['rpt_200', 'rpt_399']);
  const third = await s.svc.listReports({ cursor: second.nextCursor });
  assert.deepEqual([third.reports.length, third.reports.at(-1).id, third.nextCursor], [50, 'rpt_449', null]);
  // limit: at most 200, default 200; nonsense is the default.
  assert.equal((await s.svc.listReports({ limit: '25' })).reports.length, 25);
  assert.equal((await s.svc.listReports({ limit: 5000 })).reports.length, REPORTS_PAGE_MAX);
  assert.equal((await s.svc.listReports({ limit: 'abc' })).reports.length, REPORTS_PAGE_MAX);
  assert.deepEqual(await s.svc.listReports({ cursor: 'not-a-cursor' }), { error: 'invalid_filter', field: 'cursor', status: 400 });
  // Two reports in the same millisecond are still told apart (id breaks the tie) across a page boundary.
  s.reports.rows[1].createdAt = s.reports.rows[0].createdAt;
  const one = await s.svc.listReports({ limit: 1 });
  assert.deepEqual([one.reports[0].id, (await s.svc.listReports({ limit: 1, cursor: one.nextCursor })).reports[0].id], ['rpt_000', 'rpt_001']);
  // Resolved: newest first.
  for (const r of s.reports.rows.slice(0, 3)) r.status = 'dismissed';
  s.reports.rows[2].createdAt = at(2);
  const done = await s.svc.listReports({ status: 'dismissed', limit: 2 });
  assert.deepEqual(done.reports.map(r => r.id), ['rpt_002', 'rpt_001']);
  assert.deepEqual((await s.svc.listReports({ status: 'dismissed', limit: 2, cursor: done.nextCursor })).reports.map(r => r.id), ['rpt_000']);
});

test('A5: at most 20 open reports on the new types per reporter (429 too_many_open_reports); the original types are not counted or capped', async () => {
  const s = setup();
  for (let i = 0; i < MAX_OPEN_EXTENDED_REPORTS + 5; i += 1) s.gymReviews.rows.push({ id: `grev_n${i}`, gymId: 'gym_1', memberId: 'ana', rating: 3, text: 't', status: 'published', createdAt: NOW.toISOString() });
  // Reports on people do not use up the allowance.
  for (let i = 0; i < 30; i += 1) await s.svc.report('ben', { targetType: 'user', targetId: 'cy' });
  for (let i = 0; i < MAX_OPEN_EXTENDED_REPORTS; i += 1) {
    assert.equal((await s.svc.report('ben', { targetType: 'gym_review', targetId: `grev_n${i}` })).report?.status, 'open', `report ${i + 1}`);
  }
  const over = await s.svc.report('ben', { targetType: 'gym_review', targetId: `grev_n${MAX_OPEN_EXTENDED_REPORTS}` });
  assert.deepEqual(over, { error: 'too_many_open_reports', status: 429, limit: 20 });
  assert.equal((await s.svc.report('ben', { targetType: 'trainer_review', targetId: 'trev_1' })).error, 'too_many_open_reports', 'the ceiling is across the new types');
  // A repeat of one already open still answers with it; other reporters and the old types go on.
  assert.equal((await s.svc.report('ben', { targetType: 'gym_review', targetId: 'grev_n0' })).existing, true);
  assert.equal((await s.svc.report('cy', { targetType: 'gym_review', targetId: 'grev_n0' })).report.status, 'open');
  assert.equal((await s.svc.report('ben', { targetType: 'user', targetId: 'cy' })).report.status, 'open');
  // Once a moderator has dealt with one, there is room for one more.
  const mine = s.reports.rows.find(r => r.reporterId === 'ben' && r.targetType === 'gym_review');
  await s.svc.resolveReport('adm', mine.id, { action: 'dismiss' });
  assert.equal((await s.svc.report('ben', { targetType: 'trainer_review', targetId: 'trev_1' })).report.status, 'open');
  assert.equal((await s.svc.report('ben', { targetType: 'product_review', targetId: 'rev_1' })).error, 'too_many_open_reports');
});

test('A6: a session with no account row cannot file a report on the new types (there is no row to file it under)', async () => {
  const s = setup();
  s.marketplaceEnquiries.rows.push({ id: 'enq_adm', buyerId: 'superadmin', vendorId: 'vera', status: 'open', messages: [], createdAt: THREAD[0].at, updatedAt: THREAD[0].at });
  assert.deepEqual(await s.svc.report('superadmin', { targetType: 'shop_enquiry', targetId: 'enq_adm' }), { error: 'reporter_account_required', status: 403 });
  assert.deepEqual(await s.svc.report('superadmin', { targetType: 'shop_enquiry', targetId: 'enq_1' }), { error: 'not_found', status: 404 }, 'someone else\'s thread is still just missing');
  assert.equal(s.reports.rows.length, 0);
  assert.deepEqual(ANY_ROLE_REPORT_TARGETS, ['shop_enquiry']);
});

test('A9: the audit row of a remove that closes a thread records the state the thread was in', async () => {
  const s = setup();
  const t = (await s.svc.report('ana', { targetType: 'trainer_enquiry', targetId: 'tng_1' })).report;
  const e = (await s.svc.report('ana', { targetType: 'shop_enquiry', targetId: 'enq_1' })).report;
  const d = (await s.svc.report('tina', { targetType: 'trainer_enquiry', targetId: 'tng_1' })).report;
  const g = (await s.svc.report('cy', { targetType: 'gym_review', targetId: 'grev_1' })).report;
  for (const r of [t, e, g]) await s.svc.resolveReport('adm', r.id, { action: 'remove' });
  await s.svc.resolveReport('adm', d.id, { action: 'dismiss' });
  const audit = reportId => s.auditLog.rows.find(a => a.target === reportId && a.action.startsWith('social_report.'));
  assert.deepEqual(audit(t.id).before, { status: 'open', threadStatus: 'replied' });
  assert.deepEqual(audit(t.id).after, { targetType: 'trainer_enquiry', targetId: 'tng_1', threadStatus: 'closed' });
  assert.deepEqual(audit(e.id).before, { status: 'open', threadStatus: 'open' });
  assert.deepEqual(audit(e.id).after, { targetType: 'shop_enquiry', targetId: 'enq_1', threadStatus: 'resolved' });
  // A review, a dismissal, and a thread that is already gone: the row is as it always was.
  assert.deepEqual(audit(g.id).before, { status: 'open' });
  assert.deepEqual(audit(d.id), { ...audit(d.id), before: { status: 'open' }, after: { targetType: 'trainer_enquiry', targetId: 'tng_1' } });
  const gone = (await s.svc.report('tina', { targetType: 'trainer_enquiry', targetId: 'tng_1' })).report;
  s.trainerEngagements.rows.splice(0, 1);
  await s.svc.resolveReport('adm', gone.id, { action: 'remove' });
  assert.deepEqual(audit(gone.id).before, { status: 'open' });
});

test('A10: nobody reports their own review (400 own_content); the flag still decides first', async () => {
  const s = setup();
  for (const targetType of ['gym_review', 'trainer_review', 'product_review']) {
    assert.deepEqual(await s.svc.report('ana', { targetType, targetId: TARGET_OF[targetType] }), { error: 'own_content', status: 400 }, targetType);
    assert.equal((await s.svc.report('ben', { targetType, targetId: TARGET_OF[targetType] })).report?.status, 'open', targetType);
  }
  // A missing or hidden review is 404 whoever asks, and a thread is never "own content": both parties may report it.
  s.gymReviews.rows.find(r => r.id === 'grev_hidden').memberId = 'ana';
  assert.equal((await s.svc.report('ana', { targetType: 'gym_review', targetId: 'grev_hidden' })).error, 'not_found');
  assert.equal((await s.svc.report('ana', { targetType: 'trainer_enquiry', targetId: 'tng_1' })).report.status, 'open');
  assert.equal(s.reports.rows.filter(r => r.reporterId === 'ana').length, 1);
  s.flag = false;
  assert.deepEqual(await s.svc.report('ana', { targetType: 'gym_review', targetId: 'grev_1' }), { error: 'invalid_report', status: 400 });
});

test('A10: a signed-in viewer sees `mine` on product reviews (product page and store page); the author is never named', async () => {
  const s = setup();
  const keys = ['id', 'productId', 'rating', 'comment', 'createdAt', 'mine'];
  const asAna = (await s.shop.getProduct('prd_1', { includeUnlisted: true, viewerId: 'ana' })).reviews;
  assert.deepEqual(asAna.map(r => [r.id, r.mine]), [['rev_1', true], ['rev_2', false]]);
  assert.deepEqual(Object.keys(asAna[0]), keys);
  assert.deepEqual((await s.shop.getProduct('prd_1', { includeUnlisted: true, viewerId: 'cy' })).reviews.map(r => r.mine), [false, false]);
  // No viewer (internal callers): the shape it always had.
  assert.deepEqual(Object.keys((await s.shop.getProduct('prd_1', { includeUnlisted: true })).reviews[0]), keys.slice(0, 5));
  assert.ok(!JSON.stringify(asAna).includes('buyerId') && !JSON.stringify(asAna).includes('"ana"'));
});

// ── 2. The routes, mounted as bfast-function mounts them (CI database) ───────

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const express = createRequire(path.join(root, 'package.json'))('express');
const functions = Object.fromEntries(Object.entries(socialRoutes).filter(([, d]) => d && typeof d === 'object' && d.onRequest).map(([name, d]) => [`social.mjs:${name}`, d]));
functions['shop.mjs:adminModerateProductReview'] = adminModerateProductReview;
const app = express();
app.use(express.json());
mountGuards(Object.keys(functions).filter(k => functions[k].onGuard), functions, app);
mountHttpRoutes(Object.keys(functions), functions, app);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;

const uid = p => `${p}_${randomUUID().slice(0, 8)}`;
const made = { users: [], products: [], reviews: [], enquiries: [], reports: [] };
async function hit(method, url, claims, body) {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: { 'content-type': 'application/json', ...(claims ? { authorization: `Bearer ${sign(claims)}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const out = { status: res.status, body: await res.json().catch(() => null) };
  if (out.body?.report?.id) made.reports.push(out.body.report.id);
  return out;
}
async function user(userType, extra = {}) {
  const id = uid('usr');
  await db('User').insert({ id, userType, displayName: `Report ${userType}`, updatedAt: new Date(), ...extra });
  made.users.push(id);
  return id;
}
const as = (userType, sub, extra = {}) => ({ sub, userType, ...extra });
const post = (claims, body) => hit('POST', '/social/reports', claims, body);
async function productWithReviews(vendorId, ratings) {
  const productId = uid('prd');
  await db('Product').insert({ id: productId, vendorId, name: 'Reported whey', category: 'equipment', priceTzs: 15_000, stock: 7, status: 'active', approvalStatus: 'approved', rating: 0, reviewCount: 0, updatedAt: new Date() });
  made.products.push(productId);
  const ids = [];
  for (const rating of ratings) {
    const id = uid('rev');
    await db('ProductReview').insert({ id, buyerId: uid('buyer'), orderId: uid('ord'), productId, rating, comment: `stars ${rating}` });
    ids.push(id);
  }
  made.reviews.push(...ids);
  return { productId, ids };
}
async function withFlag(value, fn) {
  extendedReportLimiter.reset();
  const before = process.env.UGC_REPORTS_EXTENDED;
  if (value) process.env.UGC_REPORTS_EXTENDED = 'true'; else delete process.env.UGC_REPORTS_EXTENDED;
  try { return await fn(); } finally {
    if (before === undefined) delete process.env.UGC_REPORTS_EXTENDED; else process.env.UGC_REPORTS_EXTENDED = before;
  }
}

after(async () => {
  server.close();
  await db('AuditLog').whereIn('target', [...made.reports, ...made.reviews]).del();
  await db('SocialReport').whereIn('reporterId', made.users).del();
  await db('MarketplaceEnquiry').whereIn('id', made.enquiries).del();
  await db('ProductReview').whereIn('productId', made.products).del();
  await db('Product').whereIn('id', made.products).del();
  await db('User').whereIn('id', made.users).del();
  await db.destroy();
});

test('the tests write to the CI database only', async () => {
  assert.equal(process.env.FITFLEX_USE_CI_DB, '1');
  const { rows: [{ name }] } = await db.raw('select current_database() as name');
  assert.match(name, /ci|test/i, `refusing to trust database "${name}"`);
});

test('POST /social/reports is one guard function (BFast runtime) and the admin routes keep the social scope', () => {
  assert.equal(typeof socialRoutes.reportSocial.onGuard, 'function');
  assert.equal(socialRoutes.reportSocial.method, 'post');
  assert.equal(socialRoutes.reportSocial.path, '/social/reports');
  assert.deepEqual(EXTENDED_REPORTER_ROLES, ['member', 'trainer', 'vendor', 'vendor_staff', 'gym_operator', 'gym_staff']);
});

test('route, flag off: a new type is 400 invalid_report for a member and the route is member-only, as before', async () => {
  const vendorId = await user('vendor');
  const memberId = await user('member');
  const trainerId = await user('trainer');
  const { ids: [reviewId] } = await productWithReviews(vendorId, [1]);
  await withFlag(false, async () => {
    assert.deepEqual(await post(as('member', memberId), { targetType: 'product_review', targetId: reviewId }), { status: 400, body: { error: 'invalid_report' } });
    assert.deepEqual(await post(as('member', memberId), { targetType: 'nope', targetId: reviewId }), { status: 400, body: { error: 'invalid_report' } });
    for (const [userType, sub] of [['trainer', trainerId], ['vendor', vendorId]]) {
      assert.deepEqual(await post(as(userType, sub), { targetType: 'product_review', targetId: reviewId }), { status: 403, body: { error: 'forbidden', requiredRoles: ['member'] } }, userType);
    }
    assert.equal((await post(null, { targetType: 'product_review', targetId: reviewId })).status, 401);
    const old = await post(as('member', memberId), { targetType: 'user', targetId: trainerId, reason: 'spam' });
    assert.equal(old.status, 201);
    assert.deepEqual(Object.keys(old.body), ['report']);
    assert.deepEqual(Object.keys(old.body.report), ['id', 'status']);
  });
  assert.equal(await db('SocialReport').where({ targetId: reviewId }).first(), undefined, 'nothing was written for the new type');
});

test('route, flag on: trainers, vendors, vendor staff and gym accounts may report the new types; the four old types stay member-only', async () => {
  const vendorId = await user('vendor');
  const ids = {
    member: await user('member'), trainer: await user('trainer'), vendor: vendorId,
    vendor_staff: await user('vendor_staff', { vendorId, vendorPermissions: [], accountStatus: 'active', vendorRole: 'staff' }),
    gym_operator: await user('gym_operator'), gym_staff: await user('gym_staff'),
  };
  const suspendedStaff = await user('vendor_staff', { vendorId, vendorPermissions: [], accountStatus: 'active', vendorRole: 'staff' });
  const hrId = await user('corporate_hr');
  const { ids: [reviewId] } = await productWithReviews(vendorId, [1]);
  const claimsOf = userType => as(userType, ids[userType], userType === 'vendor_staff' ? { vendorId } : {});
  await withFlag(true, async () => {
    for (const userType of EXTENDED_REPORTER_ROLES) {
      const first = await post(claimsOf(userType), { targetType: 'product_review', targetId: reviewId, reason: 'abuse' });
      assert.equal(first.status, 201, `${userType}: ${JSON.stringify(first.body)}`);
      assert.deepEqual(Object.keys(first.body), ['report']);
      assert.equal(first.body.report.status, 'open');
      // Again while it is open: 200 and the same report, no second row.
      assert.deepEqual(await post(claimsOf(userType), { targetType: 'product_review', targetId: reviewId }), { status: 200, body: { report: { id: first.body.report.id, status: 'open' } } }, userType);
      assert.equal((await db('SocialReport').where({ reporterId: ids[userType], targetId: reviewId })).length, 1, userType);
      assert.deepEqual(await post(claimsOf(userType), { targetType: 'product_review', targetId: 'rev_missing' }), { status: 404, body: { error: 'not_found' } }, userType);
      if (userType !== 'member') {
        for (const targetType of ['user', 'activity', 'comment', 'group']) {
          assert.deepEqual(await post(claimsOf(userType), { targetType, targetId: ids.member }), { status: 403, body: { error: 'forbidden', requiredRoles: ['member'] } }, `${userType} ${targetType}`);
        }
        assert.equal((await post(claimsOf(userType), { targetType: 'nope', targetId: 'x' })).status, 403, `${userType}: an unknown type is still member-only`);
      }
    }
    assert.equal((await post(as('member', ids.member), { targetType: 'user', targetId: ids.trainer })).status, 201, 'members report people as before');
    assert.deepEqual(await post(as('member', ids.member), { targetType: 'nope', targetId: 'x' }), { status: 400, body: { error: 'invalid_report' } });
    // Everyone else stays out.
    assert.equal((await post(as('corporate_hr', hrId), { targetType: 'product_review', targetId: reviewId })).status, 403);
    assert.equal((await post(as('admin', 'adm_reports'), { targetType: 'product_review', targetId: reviewId })).status, 403);
    assert.equal((await post(null, { targetType: 'product_review', targetId: reviewId })).status, 401);
    // Staff the vendor disabled, or carrying another vendor's id in the token, are not let in.
    await db('User').where({ id: suspendedStaff }).update({ accountStatus: 'disabled' });
    assert.deepEqual(await post(as('vendor_staff', suspendedStaff, { vendorId }), { targetType: 'product_review', targetId: reviewId }), { status: 403, body: { error: 'vendor_staff_inactive' } });
    assert.deepEqual(await post(as('vendor_staff', ids.vendor_staff, { vendorId: 'usr_other_vendor' }), { targetType: 'product_review', targetId: reviewId }), { status: 403, body: { error: 'vendor_staff_inactive' } });
  });
});

test('route, flag on: a shop enquiry thread is reportable by its buyer, its vendor and that vendor\'s staff with `customers`; everyone else gets the 404 of a missing thread', async () => {
  const vendorId = await user('vendor');
  const otherVendor = await user('vendor');
  const buyer = await user('member');
  const stranger = await user('member');
  const staffWith = await user('vendor_staff', { vendorId, vendorPermissions: ['customers'], accountStatus: 'active', vendorRole: 'staff' });
  const staffWithout = await user('vendor_staff', { vendorId, vendorPermissions: ['orders'], accountStatus: 'active', vendorRole: 'staff' });
  const enquiryId = uid('enq');
  await db('MarketplaceEnquiry').insert({ id: enquiryId, buyerId: buyer, vendorId, subject: 'Delivery', status: 'open', messages: JSON.stringify([{ senderId: buyer, senderRole: 'customer', message: 'Where is it?', at: new Date().toISOString() }]) });
  made.enquiries.push(enquiryId);
  const body = { targetType: 'shop_enquiry', targetId: enquiryId, reason: 'abuse' };
  await withFlag(true, async () => {
    const missing = await post(as('member', stranger), { targetType: 'shop_enquiry', targetId: 'enq_missing' });
    assert.deepEqual(missing, { status: 404, body: { error: 'not_found' } });
    assert.deepEqual(await post(as('member', stranger), body), missing, 'another member');
    assert.deepEqual(await post(as('vendor', otherVendor), body), missing, 'another vendor');
    assert.deepEqual(await post(as('vendor_staff', staffWithout, { vendorId }), body), missing, 'staff without customers');
    // A member token that carries a vendorId claim is not the vendor.
    assert.deepEqual(await post(as('member', stranger, { vendorId }), body), missing, 'a forged vendorId on a member token');
    for (const claims of [as('member', buyer), as('vendor', vendorId), as('vendor_staff', staffWith, { vendorId })]) {
      assert.equal((await post(claims, body)).status, 201, claims.userType);
    }

    // The moderator's queue (scope `social`) shows the thread; remove closes it.
    const superAdmin = as('admin', 'adm_reports');
    const scoped = scopes => as('admin', 'adm_scoped', { portalUser: true, aclPermissions: scopes });
    assert.equal((await hit('GET', '/admin/social/reports', scoped(['shop']))).status, 403);
    assert.equal((await hit('GET', '/admin/social/reports', as('member', buyer))).status, 403);
    const list = await hit('GET', '/admin/social/reports', superAdmin);
    assert.equal(list.status, 200);
    const mine = list.body.reports.filter(r => r.targetId === enquiryId);
    assert.equal(mine.length, 3);
    assert.deepEqual(mine[0].target.parties, [{ role: 'customer', name: 'Report M.' }, { role: 'vendor', name: 'Report vendor' }]);
    assert.deepEqual(mine[0].target.messages.map(m => [m.from, m.text]), [['customer', 'Where is it?']]);
    assert.equal(mine[0].target.status, 'open');
    assert.equal((await hit('POST', `/admin/social/reports/${mine[0].id}/resolve`, scoped(['shop']), { action: 'remove' })).status, 403);
    assert.deepEqual(await hit('POST', `/admin/social/reports/${mine[0].id}/resolve`, superAdmin, { action: 'remove' }), { status: 200, body: { resolved: true } });
    assert.equal((await db('MarketplaceEnquiry').where({ id: enquiryId }).first()).status, 'resolved');
  });
});

test('route, flag on: 10 reports a minute per reporter on the new types; the old types and other reporters are not limited', async () => {
  const vendorId = await user('vendor');
  const memberId = await user('member');
  const otherMember = await user('member');
  const { ids: [reviewId] } = await productWithReviews(vendorId, [1]);
  await withFlag(true, async () => {
    for (let i = 0; i < 10; i += 1) {
      assert.equal((await post(as('member', memberId), { targetType: 'product_review', targetId: `rev_missing_${i}` })).status, 404, `attempt ${i + 1}`);
    }
    const limited = await post(as('member', memberId), { targetType: 'product_review', targetId: reviewId });
    assert.equal(limited.status, 429);
    assert.equal(limited.body.error, 'rate_limited');
    assert.ok(limited.body.retryAfterSeconds >= 1 && limited.body.retryAfterSeconds <= 60);
    assert.equal(await db('SocialReport').where({ reporterId: memberId }).first(), undefined);
    assert.equal((await post(as('member', memberId), { targetType: 'user', targetId: otherMember })).status, 201, 'an old type is not counted');
    assert.equal((await post(as('member', otherMember), { targetType: 'product_review', targetId: reviewId })).status, 201, 'another reporter has their own allowance');
  });
  // Flag off: the limiter is not reached; the type is simply unknown.
  await withFlag(false, async () => {
    for (let i = 0; i < 12; i += 1) assert.equal((await post(as('member', memberId), { targetType: 'product_review', targetId: reviewId })).status, 400);
  });
});

test('route, flag on (A6): any signed-in role that is the buyer of a shop thread may report it; other roles stay out of the other new types', async () => {
  const vendorId = await user('vendor');
  const hrBuyer = await user('corporate_hr');
  const organizerBuyer = await user('event_organizer');
  const otherHr = await user('corporate_hr');
  const { ids: [reviewId] } = await productWithReviews(vendorId, [1]);
  const thread = async (buyerId) => {
    const id = uid('enq');
    await db('MarketplaceEnquiry').insert({ id, buyerId, vendorId, subject: 'Order', status: 'open', messages: JSON.stringify([{ senderId: buyerId, senderRole: 'customer', message: 'Hello', at: new Date().toISOString() }]) });
    made.enquiries.push(id);
    return id;
  };
  const hrThread = await thread(hrBuyer);
  const organizerThread = await thread(organizerBuyer);
  const adminThread = await thread('adm_reports');
  await withFlag(true, async () => {
    assert.equal((await post(as('corporate_hr', hrBuyer), { targetType: 'shop_enquiry', targetId: hrThread })).status, 201);
    assert.equal((await post(as('event_organizer', organizerBuyer), { targetType: 'shop_enquiry', targetId: organizerThread })).status, 201);
    // Let in is not the same as party to it.
    assert.deepEqual(await post(as('corporate_hr', otherHr), { targetType: 'shop_enquiry', targetId: hrThread }), { status: 404, body: { error: 'not_found' } });
    // The built-in admin has no account row: its own thread cannot be filed under anything.
    assert.deepEqual(await post(as('admin', 'adm_reports'), { targetType: 'shop_enquiry', targetId: adminThread }), { status: 403, body: { error: 'reporter_account_required' } });
    // Reviews and trainer threads keep the six roles.
    for (const targetType of ['product_review', 'gym_review', 'trainer_review', 'trainer_enquiry']) {
      const out = await post(as('corporate_hr', hrBuyer), { targetType, targetId: reviewId });
      assert.deepEqual([out.status, out.body.error, out.body.requiredRoles], [403, 'forbidden', EXTENDED_REPORTER_ROLES], targetType);
    }
    const row = (await hit('GET', '/admin/social/reports?limit=200', as('admin', 'adm_reports'))).body.reports.find(r => r.targetId === hrThread);
    assert.deepEqual([row.reporterRole, row.reporterIsSubjectOwner, row.reporterParty], ['corporate_hr', null, 'customer']);
  });
  // Flag off: shop_enquiry is an unknown type on a member-only route again.
  await withFlag(false, async () => {
    assert.deepEqual(await post(as('corporate_hr', hrBuyer), { targetType: 'shop_enquiry', targetId: hrThread }), { status: 403, body: { error: 'forbidden', requiredRoles: ['member'] } });
  });
});

test('route (A3, A5, A10): the admin list pages with limit and cursor; a hidden product review is restored on POST /admin/product-reviews/:id/moderate; own review → 400', async () => {
  const vendorId = await user('vendor');
  const author = await user('member');
  const reporter = await user('member');
  const { productId, ids: [bad, good] } = await productWithReviews(vendorId, [1, 5]);
  await db('ProductReview').where({ id: bad }).update({ buyerId: author });
  await db('Product').where({ id: productId }).update({ rating: 3, reviewCount: 2 });
  const admin = as('admin', 'adm_reports');
  const scoped = scopes => as('admin', 'adm_scoped', { portalUser: true, aclPermissions: scopes });
  const stats = async () => { const p = await db('Product').where({ id: productId }).first(); return [Number(p.rating), p.reviewCount]; };
  const moderate = (claims, id, body) => hit('POST', `/admin/product-reviews/${id}/moderate`, claims, body);

  await withFlag(true, async () => {
    assert.deepEqual(await post(as('member', author), { targetType: 'product_review', targetId: bad }), { status: 400, body: { error: 'own_content' } });
    const filed = await post(as('member', reporter), { targetType: 'product_review', targetId: bad });
    assert.equal(filed.status, 201);
    await post(as('member', reporter), { targetType: 'product_review', targetId: good });

    const page = await hit('GET', '/admin/social/reports?limit=1', admin);
    assert.equal(page.status, 200);
    assert.equal(page.body.reports.length, 1);
    assert.equal(typeof page.body.nextCursor, 'string');
    const next = await hit('GET', `/admin/social/reports?limit=1&cursor=${page.body.nextCursor}`, admin);
    assert.equal(next.body.reports.length, 1);
    assert.notEqual(next.body.reports[0].id, page.body.reports[0].id);
    assert.ok(+new Date(next.body.reports[0].createdAt) >= +new Date(page.body.reports[0].createdAt), 'open reports: oldest first');
    assert.deepEqual(await hit('GET', '/admin/social/reports?cursor=nope', admin), { status: 400, body: { error: 'invalid_filter', field: 'cursor' } });
    const all = await hit('GET', '/admin/social/reports', admin);
    assert.ok('nextCursor' in all.body);
    assert.deepEqual(await hit('POST', `/admin/social/reports/${filed.body.report.id}/resolve`, admin, { action: 'remove' }), { status: 200, body: { resolved: true } });
  });
  assert.deepEqual(await stats(), [5, 1]);

  // Restore: scope `social`, flag on or off.
  assert.equal((await moderate(null, bad, { action: 'restore' })).status, 401);
  assert.equal((await moderate(as('vendor', vendorId), bad, { action: 'restore' })).status, 403);
  assert.equal((await moderate(scoped(['shop']), bad, { action: 'restore' })).status, 403);
  assert.deepEqual(await moderate(admin, bad, { action: 'flag' }), { status: 400, body: { error: 'invalid_action' } });
  assert.deepEqual(await moderate(admin, 'rev_missing', { action: 'restore' }), { status: 404, body: { error: 'review_not_found' } });
  assert.deepEqual(await moderate(scoped(['social']), bad, { action: 'restore' }), { status: 200, body: { ok: true, reviewId: bad, status: 'published' } });
  const restored = await db('ProductReview').where({ id: bad }).first();
  assert.deepEqual([restored.status, restored.moderatedBy], ['published', 'adm_scoped']);
  assert.deepEqual(await stats(), [3, 2], 'the rating counts it again');
  const audit = await db('AuditLog').where({ action: 'product_review_restore', target: bad }).first();
  assert.deepEqual([audit.actor, audit.before, audit.after], ['adm_scoped', { status: 'hidden' }, { status: 'published' }]);
  assert.deepEqual(await moderate(admin, bad, { action: 'hide' }), { status: 200, body: { ok: true, reviewId: bad, status: 'hidden' } });
  assert.deepEqual(await stats(), [5, 1]);
  await moderate(admin, bad, { action: 'restore' });

  // `mine`, through the production wiring.
  const { shopService } = await import('../src/bootstrap/services.mjs');
  const mine = (await shopService.getProduct(productId, { includeUnlisted: true, viewerId: author })).reviews;
  assert.deepEqual(mine.map(r => [r.id, r.mine]).sort(), [[bad, true], [good, false]].sort());
  assert.ok(!JSON.stringify(mine).includes(author));
});

test('CI database (A8): the stats recompute also runs on a ProductReview table that has no status column yet', async () => {
  const vendorId = await user('vendor');
  const { productId } = await productWithReviews(vendorId, [1, 5]);
  await db('Product').where({ id: productId }).update({ rating: 0, reviewCount: 0 });
  const ROLLBACK = new Error('rollback');
  let before;
  await assert.rejects(db.transaction(async (trx) => {
    // As the table was before migration 20270506090000; undone when this transaction rolls back.
    await trx.raw('ALTER TABLE "ProductReview" DROP CONSTRAINT IF EXISTS product_review_status_ck');
    await trx.raw('ALTER TABLE "ProductReview" DROP COLUMN "status"');
    before = await createProductStatsRecomputeService({ db: trx }).recompute({ productIds: [productId] });
    throw ROLLBACK;
  }), e => e === ROLLBACK);
  assert.deepEqual(before.changed.map(c => c.after), [{ rating: 3, reviewCount: 2, soldCount: 0 }], 'every review counts while there is no status');
  assert.ok(await db.schema.hasColumn('ProductReview', 'status'), 'the column is back');
  const service = createProductStatsRecomputeService({ db });
  await db('ProductReview').where({ productId }).where({ rating: 1 }).update({ status: 'hidden' });
  assert.deepEqual((await service.recompute({ productIds: [productId] })).changed.map(c => c.after), [{ rating: 5, reviewCount: 1, soldCount: 0 }]);
});

test('CI database: hiding a reported product review sets the new columns, and the listing, the rating and the stats recompute all leave it out', async () => {
  const vendorId = await user('vendor');
  const memberId = await user('member');
  const { productId, ids: [bad, good] } = await productWithReviews(vendorId, [1, 5]);
  const fresh = await db('ProductReview').where({ id: bad }).first();
  assert.deepEqual([fresh.status, fresh.moderatedBy, fresh.moderatedAt], ['published', null, null], 'the column defaults');
  await assert.rejects(db('ProductReview').where({ id: bad }).update({ status: 'nonsense' }), /product_review_status_ck/);
  const stats = async () => { const p = await db('Product').where({ id: productId }).first(); return [Number(p.rating), p.reviewCount]; };
  const expected = async () => (await productStatsRecomputeService.recompute({ productIds: [productId] })).changed.map(c => c.after)[0];

  await db('Product').where({ id: productId }).update({ rating: 3, reviewCount: 2 });
  assert.equal(await expected(), undefined, 'both reviews published: 3.00 / 2 is right');

  await withFlag(true, async () => {
    const filed = await post(as('member', memberId), { targetType: 'product_review', targetId: bad, reason: 'abuse' });
    assert.equal(filed.status, 201);
    const admin = as('admin', 'adm_reports');
    const listed = (await hit('GET', '/admin/social/reports', admin)).body.reports.find(r => r.id === filed.body.report.id);
    assert.deepEqual(listed.target, { text: 'stars 1', rating: 1, author: 'Deleted member / Mwanachama aliyefutwa', subjectId: productId, subjectName: 'Reported whey', status: 'published' });
    assert.deepEqual(await hit('POST', `/admin/social/reports/${filed.body.report.id}/resolve`, admin, { action: 'remove' }), { status: 200, body: { resolved: true } });
  });

  const hidden = await db('ProductReview').where({ id: bad }).first();
  assert.deepEqual([hidden.status, hidden.moderatedBy], ['hidden', 'adm_reports']);
  assert.ok(hidden.moderatedAt instanceof Date);
  assert.deepEqual(await stats(), [5, 1], 'the rating was worked out again from the published review');
  assert.ok(await db('AuditLog').where({ action: 'product_review_hide', target: bad }).first());

  // The stats repair agrees: with the hidden review left out nothing needs changing; a stale 3 / 2 is corrected to 5 / 1.
  assert.equal(await expected(), undefined);
  await db('Product').where({ id: productId }).update({ rating: 3, reviewCount: 2 });
  assert.deepEqual(await expected(), { rating: 5, reviewCount: 1, soldCount: 0 });
  await db('Product').where({ id: productId }).update({ rating: 5, reviewCount: 1 });

  // The product page, read through the production wiring.
  const { shopService } = await import('../src/bootstrap/services.mjs');
  const page = await shopService.getProduct(productId, { includeUnlisted: true });
  assert.deepEqual(page.reviews.map(r => r.id), [good]);
  assert.deepEqual(Object.keys(page.reviews[0]), ['id', 'productId', 'rating', 'comment', 'createdAt']);
});
