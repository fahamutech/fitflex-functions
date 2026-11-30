// Partner monetisation · P3: where commercial evaluation WATCHES, in shadow.
//
// One line per entry point. The backend serves the portal and the mobile app from the same routes, so a
// feature is watched once, whichever channel the partner uses. No existing route file is touched: the
// watchers are mounted beside the routes (functions/partner-shadow.mjs), run after the route has answered,
// and can never change a response.
//
//   feature   registry key (specs/partner-shadow.specs.mjs checks every key exists in the registry)
//   quantity  for a limit: how the partner's current number is counted (partner-shadow-service.mjs)
//   gymFrom   where the gym context is read for gym routes: a path parameter, the query, or the body
//
// Never watched for restriction: sign-in and account security, KYC and agreements, check-in and visit
// recording, statements and payouts, refunds, existing orders and bookings, exports of a partner's own
// data, account deletion, and the plan pages themselves. Those marked neverGated in the registry are
// listed here only to count use; their outcome is always `never_gated`.
export const SHADOW_MAP = Object.freeze([
  // ── Gyms ──────────────────────────────────────────────────────────────────
  { method: 'post', path: '/owner/gyms', feature: 'gym.locations', quantity: 'gym_locations' },
  { method: 'post', path: '/owner/staff', feature: 'gym.staff_seats', quantity: 'gym_staff', gymFrom: 'body.gymId' },
  { method: 'put', path: '/owner/gyms/:gymId', feature: 'gym.gallery_photos', quantity: 'gym_photos', gymFrom: 'params.gymId' },
  { method: 'post', path: '/owner/gyms/:gymId/pass-plans', feature: 'gym.custom_passes', gymFrom: 'params.gymId' },
  { method: 'post', path: '/owner/communications/campaigns/:id/schedule', feature: 'gym.message_campaigns', quantity: 'flow_month', also: ['gym.member_messaging'] },
  { method: 'post', path: '/owner/communications/campaigns/:id/send', feature: 'gym.message_campaigns', quantity: 'flow_month', also: ['gym.member_messaging'] },
  { method: 'get', path: '/owner/engagement', feature: 'gym.engagement_insights', gymFrom: 'query.gymId' },
  { method: 'get', path: '/operator/dashboard', feature: 'gym.attendance_reports', gymFrom: 'query.gymId' },
  { method: 'get', path: '/owner/members', feature: 'gym.member_management', gymFrom: 'query.gymId' },
  { method: 'post', path: '/operator/checkins', feature: 'gym.qr_checkin', gymFrom: 'body.gymId' },
  { method: 'get', path: '/owner/settlements', feature: 'gym.settlement_history' },
  // ── Trainers ──────────────────────────────────────────────────────────────
  { method: 'post', path: '/trainer/clients/:id/accept', feature: 'trainer.clients', quantity: 'trainer_clients' },
  { method: 'post', path: '/trainer/clients/:id/training-plans', feature: 'trainer.plan_builder' },
  { method: 'post', path: '/trainer/plans', feature: 'trainer.plan_templates' },
  { method: 'get', path: '/trainer/bookings', feature: 'trainer.session_bookings' },
  { method: 'get', path: '/trainer/schedule', feature: 'trainer.schedule' },
  { method: 'get', path: '/trainer/statements', feature: 'trainer.settlement_history' },
  // ── Vendors ───────────────────────────────────────────────────────────────
  { method: 'post', path: '/vendor/products', feature: 'vendor.products', quantity: 'vendor_products' },
  { method: 'post', path: '/vendor/staff', feature: 'vendor.staff_seats', quantity: 'vendor_staff' },
  { method: 'post', path: '/vendor/sales', feature: 'vendor.pos_sales' },
  { method: 'post', path: '/vendor/customers', feature: 'vendor.customers' },
  { method: 'post', path: '/vendor/purchases', feature: 'vendor.purchases' },
  { method: 'post', path: '/vendor/imports', feature: 'vendor.import' },
  { method: 'get', path: '/vendor/documents/:docType/:docId', feature: 'vendor.documents' },
  { method: 'post', path: '/vendor/flash-sales', feature: 'vendor.flash_sales' },
  { method: 'post', path: '/vendor/shop-banners', feature: 'vendor.banners' },
  { method: 'get', path: '/vendor/stock/low', feature: 'vendor.stock' },
  { method: 'get', path: '/vendor/orders', feature: 'vendor.orders' },
  { method: 'get', path: '/vendor/statements', feature: 'vendor.settlement_history' },
  ...['summary', 'sales', 'products', 'profit', 'customers', 'refunds'].map(section => ({ method: 'get', path: `/vendor/reports/${section}`, feature: 'vendor.reports' })),
]);

/** Every registry key the watchers use. */
export const SHADOW_FEATURE_KEYS = Object.freeze([...new Set(SHADOW_MAP.flatMap(e => [e.feature, ...(e.also || [])]))].sort());
