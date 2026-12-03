// Partner monetisation · P4b.1: the proposed add-on TEST catalogue (owner instruction 2 of 4, 2026-12-03).
//
// TEST CONFIGURATION ONLY. The prices are illustrative figures from the instruction. They are never seeded into a
// production database, this file is not a migration, and nothing here is a published commercial product.
// It is loaded only by scripts/partner-addons-test-catalogue.mjs (CI databases) and by the specs.
//
// Each of the 27 proposed products is reconciled against the feature registry:
//   class 'implemented'         the promised benefit exists and can be delivered            → published in the fixture
//   class 'implemented_switch'  it exists behind a release switch that is OFF in production → published; NOT deliverable (and
//                               so not purchasable) until the switch is on
//   class 'boundary_unclear'    it exists, but what the product promises is not one defined benefit → draft only
//   class 'partial'             something exists, but a purchase cannot deliver the promise  → draft only, cannot be published
//   class 'planned'             not built                                                    → draft only, cannot be published
// Product families are classifications an administrator can change; they are data here, not code.
export const TEST_FAMILIES = Object.freeze([
  { key: 'promote', name: 'FitFlex Promote', sortOrder: 1 }, { key: 'intelligence', name: 'FitFlex Intelligence', sortOrder: 2 },
  { key: 'teams', name: 'FitFlex Teams', sortOrder: 3 }, { key: 'engage', name: 'FitFlex Engage', sortOrder: 4 },
  { key: 'commerce', name: 'FitFlex Commerce', sortOrder: 5 }, { key: 'business_services', name: 'FitFlex Business Services', sortOrder: 6 },
]);

const monthly = (kind, grants, mergeMethod, extra = {}) => ({ kind, grants, mergeMethod, billingModel: 'recurring', billingPeriod: 'monthly', ...extra });
const feature = key => monthly('boolean_feature', { features: { [key]: true } }, 'grant');
const capacity = (key, amount, maxQuantity) => monthly('additive_capacity', { limits: { [key]: amount } }, 'add', { maxQuantity });
const sevenDays = key => ({ kind: 'time_limited', grants: { features: { [key]: true } }, mergeMethod: 'grant', billingModel: 'one_time', durationDays: 7 });
const pack = key => ({ kind: 'fixed_pack', grants: { limits: { [key]: 1 } }, mergeMethod: 'add', billingModel: 'one_time', durationDays: 30, maxQuantity: 10 });
const p = (key, name, partnerType, family, priceTzs, period, cls, version, note, rules = {}) => ({ key: `test.${key}`, name, partnerType, family, priceTzs, period, class: cls, version: { ...version, ...rules }, note });

export const TEST_CATALOGUE = Object.freeze([
  // ── Gym owners ──
  p('gym.additional_staff', 'Additional staff (+1)', 'gym', 'teams', 5000, 'monthly', 'implemented', capacity('gym.staff_seats', 1, 20), 'Gives a seat. The staff member still needs their own role and permissions.'),
  p('gym.additional_location', 'Additional location (+1)', 'gym', 'teams', 15000, 'monthly', 'implemented', capacity('gym.locations', 1, 10), 'A new gym still goes through approval and verification.'),
  p('gym.advanced_analytics', 'Advanced analytics', 'gym', 'intelligence', 15000, 'monthly', 'planned', feature('gym.analytics_advanced'), 'Nothing beyond attendance and retention reports exists.'),
  p('gym.additional_photographs', 'Additional photographs (+5)', 'gym', 'promote', 5000, 'monthly', 'implemented', capacity('gym.gallery_photos', 5, 2), 'The system holds at most 10 photographs for a gym. Sold only while plan + add-ons stay within 10.'),
  p('gym.custom_passes', 'Custom gym passes', 'gym', 'commerce', 10000, 'monthly', 'implemented', feature('gym.custom_passes'), 'Release switch GYM_CUSTOM_PASSES is on in production.'),
  p('gym.featured_listing', 'Featured gym listing (7 days)', 'gym', 'promote', 15000, 'one_time', 'partial', sevenDays('gym.promotions'), 'Placements are run by FitFlex staff. A purchase places nothing by itself.'),
  p('gym.promo_campaign_pack', 'Promotional campaign pack', 'gym', 'promote', 10000, 'one_time', 'planned', pack('gym.promo_campaigns'), 'Not built. A consumable pack also waits for the consumption ledger (P4c).'),
  p('gym.multi_branch_reporting', 'Multi-branch reporting', 'gym', 'intelligence', 20000, 'monthly', 'planned', feature('gym.multi_branch_reporting'), 'Attendance reports already span an owner\'s gyms; no separate capability exists.'),
  p('gym.member_engagement_tools', 'Member engagement tools', 'gym', 'engage', 10000, 'monthly', 'boundary_unclear',
    monthly('boolean_feature', { features: { 'gym.member_messaging': true, 'gym.engagement_insights': true } }, 'grant'), 'Not one capability: messaging, campaigns a month and retention insights. Needs a decision (D-1) before it is published.'),
  // ── Trainers ──
  p('trainer.additional_clients', 'Additional active clients (+10)', 'trainer', 'teams', 5000, 'monthly', 'implemented', capacity('trainer.clients', 10, 20), ''),
  p('trainer.plan_builder', 'Training plan builder', 'trainer', 'engage', 8000, 'monthly', 'implemented', feature('trainer.plan_builder'), ''),
  p('trainer.plan_templates', 'Reusable training templates', 'trainer', 'engage', 5000, 'monthly', 'implemented', feature('trainer.plan_templates'), 'Useless without the plan builder: sold only to a partner who has it.',
    { eligibility: [{ kind: 'requires_feature', refId: 'trainer.plan_builder', effect: 'allow' }] }),
  p('trainer.client_insights', 'Advanced client insights', 'trainer', 'intelligence', 10000, 'monthly', 'planned', feature('trainer.client_insights'), 'Not built.'),
  p('trainer.featured_profile', 'Featured trainer profile (7 days)', 'trainer', 'promote', 10000, 'one_time', 'partial', sevenDays('trainer.promotions'), 'As the featured gym listing.'),
  p('trainer.group_training', 'Group training management', 'trainer', 'engage', 10000, 'monthly', 'planned', feature('trainer.group_training'), 'Not built.'),
  p('trainer.business_analytics', 'Business analytics', 'trainer', 'intelligence', 10000, 'monthly', 'planned', feature('trainer.business_analytics'), 'Not built.'),
  p('trainer.promo_campaign_pack', 'Promotional campaign pack', 'trainer', 'promote', 5000, 'one_time', 'planned', pack('trainer.promo_campaigns'), 'Not built; packs wait for P4c.'),
  // ── Vendors ──
  p('vendor.additional_products', 'Additional product listings (+25)', 'vendor', 'commerce', 5000, 'monthly', 'implemented', capacity('vendor.products', 25, 40), ''),
  p('vendor.additional_staff', 'Additional staff (+1)', 'vendor', 'teams', 5000, 'monthly', 'implemented', capacity('vendor.staff_seats', 1, 20), ''),
  p('vendor.sales_reports', 'Advanced sales reports', 'vendor', 'intelligence', 10000, 'monthly', 'implemented_switch', feature('vendor.reports'), 'There is one reports capability; "advanced" is not defined (D-3). Switch VENDOR_TOOLS.'),
  p('vendor.bulk_import', 'Bulk product import', 'vendor', 'commerce', 10000, 'monthly', 'implemented_switch', feature('vendor.import'), 'Switch VENDOR_TOOLS.'),
  p('vendor.point_of_sale', 'Point of sale', 'vendor', 'commerce', 15000, 'monthly', 'implemented_switch', feature('vendor.pos_sales'), 'Switch VENDOR_TOOLS.'),
  p('vendor.featured_storefront', 'Featured storefront (7 days)', 'vendor', 'promote', 15000, 'one_time', 'partial', sevenDays('vendor.promotions'), 'A vendor can propose a banner; staff decide the placement.'),
  p('vendor.featured_product', 'Featured product (7 days)', 'vendor', 'promote', 5000, 'one_time', 'partial', sevenDays('vendor.promotions'), 'Staff-run promotion slots.'),
  p('vendor.flash_sale_tools', 'Flash sale tools', 'vendor', 'promote', 10000, 'monthly', 'implemented_switch', feature('vendor.flash_sales'), 'Switch SHOP_FLASH_SALES.'),
  p('vendor.purchase_management', 'Purchase management', 'vendor', 'commerce', 15000, 'monthly', 'implemented_switch', feature('vendor.purchases'), 'Switch VENDOR_TOOLS. Depends on stock records.'),
  p('vendor.business_documents', 'Business documents', 'vendor', 'business_services', 10000, 'monthly', 'implemented_switch', feature('vendor.documents'), 'Switch VENDOR_TOOLS. Not a fiscal receipt.'),
]);
/** Classes whose version is sent for approval in the fixture. Everything else stays a draft that sells nothing. */
export const PUBLISHED_CLASSES = Object.freeze(['implemented', 'implemented_switch']);
