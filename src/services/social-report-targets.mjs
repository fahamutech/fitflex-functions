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
/**
 * Targets any signed-in role may report, because any signed-in role can be a party: POST /me/marketplace-enquiries
 * (functions/shop.mjs) lets every authenticated account write to a vendor as the buyer. Being let in decides nothing
 * here; `canReport` (the caller is the buyer, the vendor or that vendor's staff) is the gate.
 * A trainer enquiry is not listed: its member side is opened by `member` sessions only and its trainer side by
 * `trainer` sessions only (functions/trainer-engagements.mjs), both already in EXTENDED_REPORTER_ROLES.
 */
export const ANY_ROLE_REPORT_TARGETS = ['shop_enquiry'];
/** A moderator sees the end of a long thread, not all of it. */
export const REPORTED_THREAD_MESSAGES = 50;
/** What the queue shows of a reported text (a review, one message) and of a thread's subject: cut, never the whole of a huge one. */
export const REPORTED_TEXT_MAX = 1000;
export const REPORTED_SUBJECT_MAX = 200;
/** Open reports on the extended targets one reporter may have at a time; the next is 429 too_many_open_reports. */
export const MAX_OPEN_EXTENDED_REPORTS = 20;
export const THREAD_REPORT_TARGETS = ['trainer_enquiry', 'shop_enquiry'];

/** Reports on reviews and threads: 10 a minute per reporter (in memory per server, as the other limiters). */
export const EXTENDED_REPORTS_PER_MINUTE = 10;
export const extendedReportLimiter = createVendorLimiter({ perMinute: EXTENDED_REPORTS_PER_MINUTE });

const iso = v => (v == null ? null : new Date(v).toISOString());
/** Text for the queue: a string (whatever was stored), cut at `max`; null stays null. */
const cut = (v, max) => (v == null ? null : String(v).slice(0, max));
const gymIdsOf = user => user?.gymIds || (user?.gymId ? [user.gymId] : []);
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

  /** Did `userId` write this review? (Nobody reports their own review: they can edit or delete it.) */
  async function isOwnReview(userId, targetType, targetId) {
    if (!reviewStores[targetType] || !userId) return false;
    const review = await reviewStores[targetType].findByIdAsync(targetId);
    return !!review && (targetType === 'product_review' ? review.buyerId : review.memberId) === userId;
  }

  /**
   * What a moderator needs to judge the report; null when the target is gone.
   * `withMessages: false` (a thread whose report is no longer open): who the parties are and the thread's status only,
   * no `messages` and no `subject`. Texts are cut at REPORTED_TEXT_MAX, a subject at REPORTED_SUBJECT_MAX.
   */
  async function describe(targetType, targetId, { withMessages = true } = {}) {
    if (targetType === 'gym_review') {
      const r = await gymReviews.findByIdAsync(targetId);
      if (!r) return null;
      const gym = await gyms.findByIdAsync(r.gymId);
      return { text: cut(r.text, REPORTED_TEXT_MAX), rating: r.rating, author: await authorName(r.memberId), subjectId: r.gymId, subjectName: gym?.name ?? null, status: statusOf(r) };
    }
    if (targetType === 'trainer_review') {
      const r = await trainerReviews.findByIdAsync(targetId);
      if (!r) return null;
      const trainer = await trainers.findByIdAsync(r.trainerId);
      return { text: cut(r.text, REPORTED_TEXT_MAX), rating: r.rating, author: await authorName(r.memberId), subjectId: r.trainerId, subjectName: trainer?.displayName ?? null, status: statusOf(r) };
    }
    if (targetType === 'product_review') {
      const r = await productReviews.findByIdAsync(targetId);
      if (!r) return null;
      const product = await products.findByIdAsync(r.productId);
      return { text: cut(r.comment, REPORTED_TEXT_MAX), rating: r.rating, author: await authorName(r.buyerId), subjectId: r.productId, subjectName: product?.name ?? null, status: statusOf(r) };
    }
    if (targetType === 'trainer_enquiry') {
      const e = await trainerEngagements.findByIdAsync(targetId);
      if (!e) return null;
      const trainer = await trainers.findByIdAsync(e.trainerId);
      return {
        status: e.status,
        parties: [{ role: 'member', name: await authorName(e.memberId) }, { role: 'trainer', name: trainer?.displayName ?? null }],
        ...(withMessages && { messages: engagementThread(e).slice(-REPORTED_THREAD_MESSAGES).map(m => ({ from: m.from, text: cut(m.text, REPORTED_TEXT_MAX), at: iso(m.at) })) }),
      };
    }
    if (targetType === 'shop_enquiry') {
      const e = await marketplaceEnquiries.findByIdAsync(targetId);
      if (!e) return null;
      const vendor = await users.findByIdAsync(e.vendorId);
      return {
        status: e.status,
        // The subject is the buyer's own words (any JSON value: the enquiry route does not check it), so it goes with the messages.
        ...(withMessages && { subject: cut(e.subject, REPORTED_SUBJECT_MAX) }),
        parties: [{ role: 'customer', name: await authorName(e.buyerId) }, { role: 'vendor', name: vendor ? storeNameOf(vendor) : null }],
        ...(withMessages && { messages: (Array.isArray(e.messages) ? e.messages : []).slice(-REPORTED_THREAD_MESSAGES).map(m => ({ from: m.senderRole, text: cut(m.message, REPORTED_TEXT_MAX), at: iso(m.at) })) }),
      };
    }
    return null;
  }

  /**
   * Who filed it, for the moderator (a report by the reviewed business on its own review is worth a second look):
   *   reporterRole            the reporter's userType, null when the account is gone
   *   reporterIsSubjectOwner  reviews: true when the reporter is the reviewed subject's own account — the vendor of the
   *                           product (or that vendor's staff), the trainer reviewed, an operator or staff of the gym
   *                           (the gyms on their account row); null for a thread, and when the review is gone
   *   reporterParty           threads: which side of the conversation reported it (member | trainer | customer | vendor);
   *                           null for a review, and when the thread is gone
   */
  async function reporterContext(reporterId, targetType, targetId) {
    const reporter = reporterId ? await users.findByIdAsync(reporterId) : null;
    const out = { reporterRole: reporter?.userType ?? null, reporterIsSubjectOwner: null, reporterParty: null };
    const actsFor = vendorId => !!vendorId && (reporterId === vendorId || (reporter?.userType === 'vendor_staff' && reporter.vendorId === vendorId));
    if (targetType === 'gym_review') {
      const r = await gymReviews.findByIdAsync(targetId);
      if (r) out.reporterIsSubjectOwner = ['gym_operator', 'gym_staff'].includes(reporter?.userType) && gymIdsOf(reporter).includes(r.gymId);
    } else if (targetType === 'trainer_review') {
      const r = await trainerReviews.findByIdAsync(targetId);
      const trainer = r ? await trainers.findByIdAsync(r.trainerId) : null;
      if (r) out.reporterIsSubjectOwner = !!trainer?.userId && trainer.userId === reporterId;
    } else if (targetType === 'product_review') {
      const r = await productReviews.findByIdAsync(targetId);
      const product = r ? await products.findByIdAsync(r.productId) : null;
      if (r) out.reporterIsSubjectOwner = actsFor(product?.vendorId);
    } else if (targetType === 'trainer_enquiry') {
      const e = await trainerEngagements.findByIdAsync(targetId);
      if (e) out.reporterParty = e.memberId === reporterId ? 'member' : 'trainer';
    } else if (targetType === 'shop_enquiry') {
      const e = await marketplaceEnquiries.findByIdAsync(targetId);
      if (e) out.reporterParty = e.buyerId === reporterId ? 'customer' : 'vendor';
    }
    return out;
  }

  /**
   * Take the reported thing down. Reviews go through the same hide path as the review moderation screens, so the
   * rating is worked out again. A thread is closed with the state it already has (trainer: closed; shop: resolved).
   * A target that is already gone is nothing to remove. → {} | { threadStatus: { before, after } } | { error, status }
   * (`threadStatus` when a thread was closed: the state it was in goes into the report's audit row.)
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
    const close = async (threads, closed) => {
      const thread = await threads.findByIdAsync(targetId);
      if (!thread) return {};
      await threads.updateByIdAsync(targetId, { status: closed, updatedAt: stamp });
      return { threadStatus: { before: thread.status ?? null, after: closed } };
    };
    if (targetType === 'trainer_enquiry') return close(trainerEngagements, 'closed');
    if (targetType === 'shop_enquiry') return close(marketplaceEnquiries, 'resolved');
    return { error: 'invalid_action', status: 400 };
  }

  return { types: EXTENDED_REPORT_TARGETS, canReport, isOwnReview, describe, reporterContext, remove };
}
