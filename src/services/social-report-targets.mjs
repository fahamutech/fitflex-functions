// Reports on reviews and enquiry threads (slice R8-A; UGC_REPORTS.md, flag UGC_REPORTS_EXTENDED).
//
// The social report queue (social-service report / listReports / resolveReport) asks this module three things
// about a target it does not own: may this person report it, what does a moderator need to see, and how is it
// taken down. Nothing here is reached while the flag is off, except `describe` and `remove` for a report that
// was filed while it was on.
import { shortName } from '../shared/public-name.mjs';
import { DELETED_PERSON_LABEL } from '../shared/deleted-person.mjs';
import { storeNameOf } from '../shared/vendor-name.mjs';
import { engagementThread } from './trainer-engagement-service.mjs';
import { createVendorLimiter } from '../shared/vendor-rate-limit.mjs';

export const EXTENDED_REPORT_TARGETS = ['gym_review', 'trainer_review', 'product_review', 'trainer_enquiry', 'shop_enquiry'];
/** Who may report the extended targets. The four original targets stay member-only. */
export const EXTENDED_REPORTER_ROLES = ['member', 'trainer', 'vendor', 'vendor_staff', 'gym_operator', 'gym_staff'];
/** A moderator sees the end of a long thread, not all of it. */
export const REPORTED_THREAD_MESSAGES = 50;

/** Reports on reviews and threads: 10 a minute per reporter (in memory per server, as the other limiters). */
export const EXTENDED_REPORTS_PER_MINUTE = 10;
export const extendedReportLimiter = createVendorLimiter({ perMinute: EXTENDED_REPORTS_PER_MINUTE });

const iso = v => (v == null ? null : new Date(v).toISOString());
const statusOf = row => row.status ?? 'published';

export function createSocialReportTargets({
  gymReviews, trainerReviews, productReviews, trainerEngagements, marketplaceEnquiries,
  gyms, trainers, products, users,
  gymReviewService, trainerReviewService, shopService,
  now = () => new Date(),
}) {
  const reviewStores = { gym_review: gymReviews, trainer_review: trainerReviews, product_review: productReviews };
  const authorName = async userId => {
    const u = userId ? await users.findByIdAsync(userId) : null;
    return u ? shortName(u.displayName) : DELETED_PERSON_LABEL;
  };

  /**
   * May `reporter` ({ userId, vendorId? }) report this target? False when it does not exist, is already hidden,
   * or (enquiries) the reporter is not one of the two parties. The caller answers 404 for every false, so a
   * thread's existence is never revealed to someone outside it.
   */
  async function canReport(reporter, targetType, targetId) {
    if (reviewStores[targetType]) {
      const review = await reviewStores[targetType].findByIdAsync(targetId);
      return !!review && statusOf(review) !== 'hidden';
    }
    if (targetType === 'trainer_enquiry') {
      const e = await trainerEngagements.findByIdAsync(targetId);
      if (!e) return false;
      if (e.memberId === reporter.userId) return true;
      const trainer = await trainers.findByIdAsync(e.trainerId);
      return !!trainer?.userId && trainer.userId === reporter.userId;
    }
    if (targetType === 'shop_enquiry') {
      const e = await marketplaceEnquiries.findByIdAsync(targetId);
      if (!e) return false;
      return e.buyerId === reporter.userId || (!!reporter.vendorId && e.vendorId === reporter.vendorId);
    }
    return false;
  }

  /** What a moderator needs to judge the report; null when the target is gone. */
  async function describe(targetType, targetId) {
    if (targetType === 'gym_review') {
      const r = await gymReviews.findByIdAsync(targetId);
      if (!r) return null;
      const gym = await gyms.findByIdAsync(r.gymId);
      return { text: r.text ?? null, rating: r.rating, author: await authorName(r.memberId), subjectId: r.gymId, subjectName: gym?.name ?? null, status: statusOf(r) };
    }
    if (targetType === 'trainer_review') {
      const r = await trainerReviews.findByIdAsync(targetId);
      if (!r) return null;
      const trainer = await trainers.findByIdAsync(r.trainerId);
      return { text: r.text ?? null, rating: r.rating, author: await authorName(r.memberId), subjectId: r.trainerId, subjectName: trainer?.displayName ?? null, status: statusOf(r) };
    }
    if (targetType === 'product_review') {
      const r = await productReviews.findByIdAsync(targetId);
      if (!r) return null;
      const product = await products.findByIdAsync(r.productId);
      return { text: r.comment ?? null, rating: r.rating, author: await authorName(r.buyerId), subjectId: r.productId, subjectName: product?.name ?? null, status: statusOf(r) };
    }
    if (targetType === 'trainer_enquiry') {
      const e = await trainerEngagements.findByIdAsync(targetId);
      if (!e) return null;
      const trainer = await trainers.findByIdAsync(e.trainerId);
      return {
        status: e.status,
        parties: [{ role: 'member', name: await authorName(e.memberId) }, { role: 'trainer', name: trainer?.displayName ?? null }],
        messages: engagementThread(e).slice(-REPORTED_THREAD_MESSAGES).map(m => ({ from: m.from, text: m.text, at: iso(m.at) })),
      };
    }
    if (targetType === 'shop_enquiry') {
      const e = await marketplaceEnquiries.findByIdAsync(targetId);
      if (!e) return null;
      const vendor = await users.findByIdAsync(e.vendorId);
      return {
        status: e.status,
        subject: e.subject ?? null,
        parties: [{ role: 'customer', name: await authorName(e.buyerId) }, { role: 'vendor', name: vendor ? storeNameOf(vendor) : null }],
        messages: (e.messages || []).slice(-REPORTED_THREAD_MESSAGES).map(m => ({ from: m.senderRole, text: m.message, at: iso(m.at) })),
      };
    }
    return null;
  }

  /**
   * Take the reported thing down. Reviews go through the same hide path as the review moderation screens, so the
   * rating is worked out again. A thread is closed with the state it already has (trainer: closed; shop: resolved).
   * A target that is already gone is nothing to remove. → {} | { error, status }
   */
  async function remove(targetType, targetId, adminId) {
    const gone = r => r?.error === 'review_not_found';
    if (targetType === 'gym_review') {
      const r = await gymReviewService.moderate({ reviewId: targetId, action: 'hide', adminId });
      return r.error && !gone(r) ? r : {};
    }
    if (targetType === 'trainer_review') {
      const r = await trainerReviewService.moderate({ reviewId: targetId, action: 'hide', adminId });
      return r.error && !gone(r) ? r : {};
    }
    if (targetType === 'product_review') {
      const r = await shopService.moderateProductReview({ reviewId: targetId, action: 'hide', adminId });
      return r.error && !gone(r) ? r : {};
    }
    const stamp = now().toISOString();
    if (targetType === 'trainer_enquiry') {
      if (await trainerEngagements.findByIdAsync(targetId)) await trainerEngagements.updateByIdAsync(targetId, { status: 'closed', updatedAt: stamp });
      return {};
    }
    if (targetType === 'shop_enquiry') {
      if (await marketplaceEnquiries.findByIdAsync(targetId)) await marketplaceEnquiries.updateByIdAsync(targetId, { status: 'resolved', updatedAt: stamp });
      return {};
    }
    return { error: 'invalid_action', status: 400 };
  }

  return { types: EXTENDED_REPORT_TARGETS, canReport, describe, remove };
}
