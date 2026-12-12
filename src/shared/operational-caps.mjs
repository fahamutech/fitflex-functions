// Partner monetisation · P4c slice 0 (backlog BL-36): the register of operational caps.
//
// An operational cap is a maximum the SYSTEM itself enforces, whatever a partner's plan or add-ons say. A plan, an
// add-on or a usage allowance may never promise more than the cap, and P4c never raises a cap to fit a sale: a cap
// changes only as its own product change, with its own testing and approval.
//
// Two kinds of entry:
//   capability   a limit in the feature registry (PartnerFeature). `cap` is mirrored in PartnerFeature.operationalCap
//                and checked by the add-on rules (addon_exceeds_operational_cap). `cap: null` means the code was
//                searched and enforces no system maximum: the limit is purely commercial.
//   operation    a maximum on an operation that a usage meter may count (messages, imports, plans). It bounds what a
//                meter can record and what an allowance or pack can usefully hold. It is not a registry entry.
//
// `source` names the constant or setting that enforces it, so specs/operational-caps.specs.mjs can check that the
// register and the code agree. Reviewed 2026-12-12 against release-candidate 60ec4e4.

export const CAPABILITY_CAPS = Object.freeze([
  { key: 'gym.gallery_photos', cap: 10, unit: 'photos', source: 'GYM_MAX_IMAGES (src/services/owner-gym-service.mjs)', note: 'Images and thumbnails a gym can hold; counted before anything is decoded' },
  { key: 'gym.locations', cap: null, unit: 'gyms', source: null, note: 'No system maximum: an owner may hold any number of approved gyms' },
  { key: 'gym.staff_seats', cap: null, unit: 'staff', source: null, note: 'No system maximum on staff per gym' },
  { key: 'gym.message_campaigns', cap: null, unit: 'campaigns a month', source: null, note: 'No maximum on campaigns; each MEMBER receives at most COMMS_MARKETING_WEEKLY_CAP marketing campaigns a week (operation cap below)' },
  { key: 'gym.promo_campaigns', cap: null, unit: 'campaigns a month', source: null, note: 'Capability planned; nothing to cap' },
  { key: 'trainer.clients', cap: null, unit: 'clients', source: null, note: 'No maximum on clients; a MEMBER may have at most 5 open trainer requests (member protection, not a trainer cap)' },
  { key: 'trainer.promo_campaigns', cap: null, unit: 'campaigns a month', source: null, note: 'Capability planned; nothing to cap' },
  { key: 'vendor.products', cap: null, unit: 'products', source: null, note: 'No maximum on products' },
  { key: 'vendor.staff_seats', cap: null, unit: 'staff', source: null, note: 'No maximum on vendor staff' },
  { key: 'vendor.promo_allowance', cap: null, unit: 'campaigns a month', source: null, note: 'Capability planned; nothing to cap' },
]);

export const OPERATION_CAPS = Object.freeze([
  { key: 'sms.message_length', cap: 306, unit: 'characters', source: 'SMS_MAX_LENGTH (src/services/sms-service.mjs)', note: 'Two SMS segments at most; a longer message is refused, never split further' },
  { key: 'sms.recipients_per_request', cap: 100, unit: 'recipients', source: 'BEEM_MAX_RECIPIENTS (src/integrations/sms/beem.mjs)', note: 'Provider batch size; larger sends are split into batches' },
  { key: 'sms.delivery_checks', cap: 12, unit: 'checks', source: 'DELIVERY_MAX_CHECKS (src/services/sms-service.mjs)', note: 'After this many delivery-report checks a message is left as "unknown"' },
  { key: 'communications.marketing_per_member_week', cap: 2, unit: 'campaigns a week', source: 'COMMS_MARKETING_WEEKLY_CAP (default 2, src/bootstrap/services.mjs)', note: 'Member protection: further marketing messages to that member are skipped, so they are never sent and never counted' },
  { key: 'trainer.training_plans', cap: 100, unit: 'plans', source: 'MAX_PLANS_PER_TRAINER (src/services/trainer-client-service.mjs)', note: 'Training plans one trainer can hold; not a registry capability' },
  { key: 'partner_media.hero_bytes', cap: 15 * 1024 * 1024, unit: 'bytes', source: 'PARTNER_MEDIA_LIMITS.hero.maxBytes (src/shared/partner-media-rules.mjs)', note: 'One partner photo upload' },
  { key: 'partner_media.hero_pixels', cap: 50_000_000, unit: 'pixels', source: 'PARTNER_MEDIA_LIMITS.hero.maxPixels', note: 'One partner photo upload' },
  { key: 'partner_media.logo_side', cap: 4000, unit: 'pixels', source: 'PARTNER_MEDIA_LIMITS.logo.maxSide', note: 'One partner logo upload' },
  { key: 'vendor_import.stock_per_row', cap: 1_000_000, unit: 'units', source: 'MAX_STOCK (src/shared/vendor-import-rules.mjs)', note: 'One imported row' },
]);

/** The cap of a registry capability: a number, null (searched: none) or undefined (not in the register). */
export const capabilityCap = key => CAPABILITY_CAPS.find(c => c.key === key)?.cap;
