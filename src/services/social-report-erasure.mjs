// Account deletion and the reports queue (UGC_REPORTS.md; security review of R8-A, item A7).
//
// A report's `reason` is the reporter's own words about someone else. Reports FILED BY the deleted account go with
// it (SocialReport.reporterId → User, ON DELETE CASCADE). This step deals with reports ABOUT the deleted account:
//
//   - the account itself was reported (targetType 'user');
//   - a review the person wrote was reported (the review row stays, without its words: detachReviews);
//   - a thread the person was a party to was reported. Their threads are deleted with the account, so these are the
//     thread reports whose thread no longer exists (apart from the e2e test-user cleanup in functions/auth.mjs,
//     nothing else deletes a thread); plus shop threads still held
//     under a deleted vendor's id;
//   - a review OF a deleted trainer was reported: those reviews are deleted with the trainer profile, so these are
//     the trainer-review reports whose review no longer exists. (A review its author deleted is caught as well: a
//     report on a review that is gone has nothing left to judge either.)
//
// What happens to them:
//   open       → the row is DELETED. There is no one left to moderate, and the words are about a person who asked to go.
//   resolved   → the row STAYS without its `reason`. Who decided what and when is the moderation record (the
//                social_report.* AuditLog rows point at it by id); only the free text goes.
//
// One of the account-erasure `steps` (src/bootstrap/services.mjs): it runs inside the deletion's transaction, after
// the User row is gone, and a failure rolls the whole deletion back.

/** @param {import('knex').Knex.Transaction} trx */
export async function forgetReportsAbout(trx, { userId }) {
  if (!userId) return { deleted: 0, cleared: 0 };
  const about = q => q.where(w => w
    .where({ targetType: 'user', targetId: userId })
    .orWhere(x => x.where({ targetType: 'gym_review' }).whereIn('targetId', trx('GymReview').where({ memberId: userId }).select('id')))
    .orWhere(x => x.where({ targetType: 'trainer_review' }).whereIn('targetId', trx('TrainerReview').where({ memberId: userId }).select('id')))
    .orWhere(x => x.where({ targetType: 'product_review' }).whereIn('targetId', trx('ProductReview').where({ buyerId: userId }).select('id')))
    .orWhere(x => x.where({ targetType: 'shop_enquiry' }).whereIn('targetId', trx('MarketplaceEnquiry').where({ vendorId: userId }).orWhere({ buyerId: userId }).select('id')))
    .orWhere(x => x.where({ targetType: 'trainer_enquiry' }).whereNotExists(trx('TrainerEngagement').whereRaw('"TrainerEngagement"."id" = "SocialReport"."targetId"').select(trx.raw('1'))))
    .orWhere(x => x.where({ targetType: 'shop_enquiry' }).whereNotExists(trx('MarketplaceEnquiry').whereRaw('"MarketplaceEnquiry"."id" = "SocialReport"."targetId"').select(trx.raw('1'))))
    .orWhere(x => x.where({ targetType: 'trainer_review' }).whereNotExists(trx('TrainerReview').whereRaw('"TrainerReview"."id" = "SocialReport"."targetId"').select(trx.raw('1')))));
  const deleted = await about(trx('SocialReport').where({ status: 'open' })).del();
  const cleared = await about(trx('SocialReport').whereNot({ status: 'open' }).whereNotNull('reason')).update({ reason: null });
  return { deleted, cleared };
}
