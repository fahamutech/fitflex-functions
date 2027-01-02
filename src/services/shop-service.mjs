// FitFlex Marketplace domain service. All persistence is dependency-injected.
import { formatTsh } from '../shared/money-display.mjs';
import { PRODUCT_CATEGORY_KEYS, PRODUCT_CATEGORIES } from '../shared/product-categories.mjs';
import { parseProductTargets, withoutTargets, targetsOf, TARGET_FIELDS, TARGET_AGE_BANDS } from '../shared/product-targets.mjs';
import { randomUUID, createHash } from 'node:crypto';
import { storeNameOf } from '../shared/vendor-name.mjs';
import { createMemoryShopOrderStore } from './shop-order-store-memory.mjs';
import { updateIf } from '../shared/conditional-update.mjs';
import { decideTransition, combinedStatus, fulfilmentsOf, anyAtLeast, canonicalStatus, nextStatuses, STATUSES, LEGACY_INPUTS, GYM_ONLY_STATUSES } from '../shared/order-lifecycle.mjs';
import { VENDOR_COMMISSION_PCT, vendorCommissionPct, priceOrderLine, vendorShareOfOrder } from '../shared/marketplace-pricing.mjs';
import { csvDocument } from '../shared/csv-export.mjs';
import { hashPassword } from '../auth/password-credentials.mjs';
import { OPEN_GATE } from './partner-gate.mjs';
import { GYM_PURPOSES, gymRefusal } from '../shared/gym-eligibility.mjs';
import { OPEN_PUBLIC_GATE } from './moderation-gate.mjs';
import { vendorStockLedgerOn, vendorBuyerContactOn, vendorToolsOptions, vendorCustomersOn, shopFlashSalesOn, vendorBarcodesOn } from '../shared/feature-flags.mjs';
import { parseBarcodeFields, parseLookupCode, barcodeError } from '../shared/vendor-barcode.mjs';
import { standingPrice, priceBreakdown, withPrice } from '../shared/shop-pricing.mjs';
import { vendorOrderView, ownLines, eatDate, eatDayBounds, ORDERS_PAGE_DEFAULT, ORDERS_PAGE_MAX, encodeOrderCursor, decodeOrderCursor } from '../shared/vendor-order-view.mjs';
import { createMemoryVendorBuyerRefStore } from '../infra/vendor-buyer-ref-store-pg.mjs';
import { indexAreas, validateVendorAreas, touchesAreas } from '../shared/shop-areas.mjs';
import { planStock, reviewChanged, stripPrivate, invalidPrivateField, parseAdjustment, variantsOf, isTracked, eatDayStart } from '../shared/vendor-stock.mjs';
import { checkMediaFields, storedMedia, mediaSrcMaxBytes } from '../shared/media-src.mjs';

const PRODUCT_STATUSES = new Set(['active', 'paused', 'archived']);
const ORDER_STATUSES = new Set([...STATUSES, ...LEGACY_INPUTS]);
const PAYMENT_METHODS = new Set(['mpesa', 'airtel_money', 'mixx', 'card', 'bank']);
// Email and delivery regions are not mandatory (11 Oct 2026); they are still stored and shown when given.
const PROFILE_REQUIRED = ['businessName', 'logo', 'banner', 'description', 'businessCategory', 'contactNumber', 'address', 'businessHours', 'settlementAccount'];
// Optional profile fields. Partner KYC reads productCategories and returnsPolicy
// for the vendor's marketplace requirements. Anything else in the body is ignored.
const PROFILE_OPTIONAL = ['productCategories', 'returnsPolicy', 'email', 'deliveryRegions'];
const PROFILE_FIELDS = new Set([...PROFILE_REQUIRED, ...PROFILE_OPTIONAL]);
export const STAFF_ROLES = new Set(['admin', 'inventory_manager', 'orders_manager', 'sales', 'customer_care']);
// `sales` (vendor tools · S3): walk-in sales — record, history, void. Backfilled onto existing staff
// with vendorRole admin or sales by migration 20261230120000-vendor-walkin-sales.
// `import` (vendor smart import V1): upload / map / apply CSV imports. Backfilled onto vendorRole admin staff by
// migration 20270203090000-vendor-import; other staff get it only when an admin grants it.
// `purchases` (vendor tools · S9): suppliers, receiving stock, payables. Backfilled onto existing staff with
// vendorRole admin only (design Q-2) by migration 20270203090100-vendor-purchases. RULE 6 (auth-adjacent).
export const STAFF_PERMISSIONS = new Set(['products', 'orders', 'sales', 'customers', 'reports', 'payments', 'staff', 'import', 'purchases']);
// Smart import (INTERNAL create options, never read from a request body): the only product ids and statuses an import may preset.
const IMPORT_PRESET_ID = /^prd_imp_[A-Za-z0-9_-]{1,60}$/;
// Price and discount price are not reviewed (owner decision 2026-10-29): changing them never sends an approved
// product back to pending or hides it. They stay guarded by validation, the flash-sale price lock, the
// ProductPriceChange history (trigger) and a `product_price_changed` audit row. Moderation can still hide a product.
const PRODUCT_REVIEW_FIELDS = new Set(['name', 'description', 'category', 'brand', 'images', 'variants']);
const PUBLIC_PROFILE_FIELDS = ['vendorId', 'businessName', 'logo', 'banner', 'description', 'businessCategory', 'contactNumber', 'email', 'address', 'deliveryRegions', 'businessHours', 'status'];
const publicProfile = profile => profile?.status === 'published'
  ? Object.fromEntries(PUBLIC_PROFILE_FIELDS.filter(key => profile[key] !== undefined).map(key => [key, profile[key]]))
  : null;

const makeId = prefix => `${prefix}_${randomUUID().slice(0, 8)}`;
const nowIso = () => new Date().toISOString();
const MAX_TEXT = { deliveryAddress: 300, note: 500, paymentReference: 100, pickupGymId: 100 };
const MAX_QTY_PER_LINE = 1000;
const MAX_ORDER_TOTAL_TZS = 100_000_000; // far above any real basket, far below the integer column's limit
const MAX_UNPAID_ORDERS = Number(process.env.SHOP_MAX_UNPAID_ORDERS) > 0 ? Number(process.env.SHOP_MAX_UNPAID_ORDERS) : 5;
const isMoneyInt = (v, { allowZero = false } = {}) => Number.isInteger(Number(v)) && (allowZero ? Number(v) >= 0 : Number(v) > 0) && Number(v) <= MAX_ORDER_TOTAL_TZS;

/** What the buyer, the public or a vendor may see of a stored order: not the commission, payouts or internals. */
const INTERNAL_ORDER_FIELDS = ['idempotencyKey', 'idempotencyFingerprint', 'stockState', 'reservationCycle', 'reservationExpiresAt', 'fulfilments', 'settlementStatus'];
const INTERNAL_ITEM_FIELDS = ['commissionPct', 'commissionTzs', 'vendorPayoutTzs', 'variantStockReserved'];
export function buyerOrderView(order) {
  if (!order) return order;
  const view = { ...order, items: (order.items || []).map((item) => {
    const copy = { ...item };
    for (const f of INTERNAL_ITEM_FIELDS) delete copy[f];
    return copy;
  }) };
  for (const f of INTERNAL_ORDER_FIELDS) delete view[f];
  return view;
}
/** A review as the public sees it: no buyer or order identifiers. */
/** Only published reviews are shown or counted; a moderator can hide one (ProductReview.status). Rows from before the column count as published. */
export const isPublishedReview = review => (review?.status ?? 'published') === 'published';
export const publicReview = ({ id, productId, rating, comment, createdAt }) => ({ id, productId, rating, comment, createdAt });
/**
 * The same review for a signed-in viewer: `mine` says whether the viewer wrote it (so the app offers "Report" on other
 * people's reviews only). The author's id is never part of the answer. Without a viewer there is no `mine`.
 */
export const reviewFor = viewerId => review => (viewerId ? { ...publicReview(review), mine: review.buyerId === viewerId } : publicReview(review));
const bool = value => value === true || value === 'true' || value === '1' ? true : value === false || value === 'false' || value === '0' ? false : undefined;
// The seller's own price (discount price when below the price). Same rule as before flash sales; with
// SHOP_FLASH_SALES on, buyer rows carry effectivePriceTzs (shop-pricing.mjs) and that is used instead.
const priceOf = standingPrice;
const priceNow = product => (product.effectivePriceTzs != null ? Number(product.effectivePriceTzs) : standingPrice(product));

export function createShopService({ products, shopOrders, users, auditLog, marketplaceEnquiries, marketplaceNotifications, productReviews, paymentRequests = null, partnerGate = OPEN_GATE, partnerKycCases = null,
  // Moderation: pending, rejected, suspended and hidden products and vendors are not shown to buyers.
  publicGate = OPEN_PUBLIC_GATE,
  // Gym directory Phase 1: may a new order be collected at this gym? null = not wired (in-memory specs): not checked.
  gymGate = null,
  // Shop orders collected at a gym (GYM_PARCELS, docs/gym-parcels.md): { enabled(), choice(gymId) → 'yes'|'ask'|'no',
  // orderPaid(order), heldFor(vendorId, orderIds) → Map orderId → 'held'|'waiting', onTheWay({ orderId, vendorId }) }. null, or off: sellers mark pickup orders themselves.
  parcels = null,
  // A paid order was cancelled and the money is owed back: ({ order, amountTzs, reasonCode, actorId, role }) → refund.
  // Returns the refund; throws if it could not be raised (the failure is recorded). null = nothing configured.
  onRefundDue = async () => null,
  // A paid order, for promotion analytics: (order) → void. Never allowed to fail the order.
  onOrderPaid = async () => null,
  // A cancelled order, for promotion analytics: (order) → void; takes back what the paid order was credited for.
  onOrderCancelled = async () => null,
  // Vendor tools · S4 (Q-6): a paid order makes or refreshes the buyer as an app customer of each of its
  // vendors (bookkeeping, not flagged: buyerUserId + name only). Never allowed to fail the order.
  onVendorCustomerOrder = async () => null,
  // Vendor tools · S5 (Q-15): a paid order numbers each vendor's invoice (INV-, with the VAT snapshot when
  // VENDOR_VAT applies). A side table only; the order, its prices, commission and payout are untouched.
  // Never allowed to fail the order.
  onVendorOrderInvoices = async () => null,
  // Payout display (security review #275 M1): (vendorId) → Set of order ids whose share for THIS vendor sits on a
  // paid vendor statement. ShopOrder.settlementStatus is order-wide (set when any vendor's statement for the
  // order is paid), so on a multi-vendor order it cannot say whether this vendor was paid. null = not wired
  // (in-memory specs): the order-wide status is used as before.
  vendorPaidOrderIds = null,
  // Vendor tools · S5: the product's VAT code (ProductPrivate.vatCode; private, never on /shop/*, never
  // re-queues approval). { on(), allowedCodes(), set({ vendorId, productId, vatCode, actorId }), codesOf(vendorId, ids), codesById(ids) }.
  productVat = null,
  // Something the vendor should hear about now, not only find in their list: (vendorUserId, event, data) → void.
  onVendorEvent = async () => null,
  // The order store: reserves stock and writes orders atomically. Production passes the Postgres
  // store; without one the service uses the collections directly (unit specs).
  orderStore = null,
  // How long an unpaid order holds its stock. Orders carry their own expiry from the moment they are placed.
  reservationTtlMinutes = 48 * 60,
  // Off while the app does not yet let a buyer pick a variant: an order that names none reserves
  // product stock only. Switch on (SHOP_REQUIRE_VARIANT=on) once the app sends `variant`.
  requireVariantChoice = false,
  // Vendor tools · S1: the stock ledger store (src/infra/vendor-stock-store-pg.mjs). Without one (unit specs)
  // there is no ledger: products save as before. Its bookkeeping (cost snapshots) runs whenever it is given;
  // what vendors see of it runs only while `stockLedgerOn()` (VENDOR_TOOLS + VENDOR_STOCK_LEDGER).
  stockLedger = null,
  stockLedgerOn = vendorStockLedgerOn,
  // Vendor tools · S8: product barcodes (src/infra/product-code-store-pg.mjs; design docs/design/vendor-barcodes-s8.md).
  // Used only while `barcodesOn()` (VENDOR_TOOLS + VENDOR_STOCK_LEDGER + VENDOR_BARCODES) and the ledger store is wired:
  // codes are written inside the ledger's product-form transaction. Off (or not wired): nothing reads ProductCode.
  productCodes = null,
  barcodesOn = vendorBarcodesOn,
  // Vendor tools · S2: pickup gym names on vendor orders (gyms collection), the vendor-scoped buyer
  // pseudonyms (src/infra/vendor-buyer-ref-store-pg.mjs; in memory when not given) and whether vendors
  // see the buyer's phone (VENDOR_TOOLS + VENDOR_ORDER_BUYER_CONTACT).
  gyms = null,
  buyerRefs = null,
  buyerContactOn = vendorBuyerContactOn,
  // S4: buyer.customerLinked on vendor orders only while VENDOR_TOOLS + VENDOR_CUSTOMERS are on.
  customersOn = vendorCustomersOn,
  // Shop home slice 3: GeoArea rows ({ allAsync }) for the vendor area fields. null → area fields are refused.
  geoAreas = null,
  // Shop Phase 2 · slice 4 (SHOP_FLASH_SALES; PRICING PATH): flash-sale-service `pricing` —
  // { liveByProduct(ids|null, at) → Map, lockOf(productId, at), locksOf(ids, at) → Map, wasSalePrice(productId, price, at),
  //   withProductLock(productId, fn), effectiveStatus(sale) }. null, or the flag off: prices exactly as before.
  flashSales = null,
  flashSalesOn = shopFlashSalesOn,
  // Security review L2: an admin suspended a vendor → (vendorId, actorId) → end its scheduled and live flash sales.
  onVendorSuspended = async () => null,
  now = () => new Date() }) {
  orderStore ||= createMemoryShopOrderStore({ products, shopOrders, paymentRequests, now,
    // The lock re-check of a flash sale's window (memory store; the Postgres store reads FlashSale itself).
    liveSaleOf: async (productId, at) => (flashSales ? (await flashSales.liveByProduct([productId], at)).get(productId) || null : null) });
  /** Flash sales apply now (flag on and wired). Off: every price path is exactly as before. */
  const salesActive = () => Boolean(flashSales) && flashSalesOn();
  /** Buyer rows + effectivePriceTzs (+ sale while live), read now by the server clock. Nothing cached. */
  async function priced(rows, at = now()) {
    if (!salesActive() || !rows.length) return rows;
    const live = await flashSales.liveByProduct(rows.map(r => r.id), at);
    return rows.map(r => withPrice(r, id => live.get(id), at));
  }
  buyerRefs ||= createMemoryVendorBuyerRefStore();
  marketplaceEnquiries ||= { filterAsync: async () => [], findByIdAsync: async () => null };
  marketplaceNotifications ||= { insertAsync: async row => row, filterAsync: async () => [] };
  productReviews ||= { insertAsync: async row => row, filterAsync: async () => [], findAsync: async () => null, findByIdAsync: async () => null };

  async function notify(userId, type, data = {}) {
    return marketplaceNotifications.insertAsync({ id: makeId('ntf'), userId, type, data, read: false, createdAt: nowIso() });
  }

  /** For the vendor: in their shop list as before, and pushed to their phone. A failed push never fails the sale. */
  async function notifyVendor(vendorId, type, data = {}) {
    const row = await notify(vendorId, type, data);
    try { await onVendorEvent(vendorId, type, data); } catch { /* best effort */ }
    return row;
  }

  async function getVendorProfile(vendorId) {
    return (await users.findByIdAsync(vendorId))?.vendorProfile || null;
  }
  /**
   * GET /vendor/profile for the caller. The vendor and admins get the whole profile; vendor_staff get it
   * without the money fields (settlementAccount, commissionPct) unless they hold `payments` or are a
   * vendor admin (vendorRole 'admin'). Staff rights are read from the staff record, not the token.
   */
  async function vendorProfileFor(claims) {
    const profile = await getVendorProfile(claims.vendorId || claims.sub);
    if (!profile || claims.userType !== 'vendor_staff') return profile;
    if (staffSeesMoney(await activeStaffOf(claims))) return profile;
    const { settlementAccount, commissionPct, ...rest } = profile;
    return rest;
  }

  /**
   * Shop home slice 3: "Based in" (cityId: a city or district; regionId: a region) and "Delivers to"
   * (deliveryAreaIds: any usable areas; the country = nationwide). Validated against usable GeoAreas;
   * fields left out keep their stored value. Not flagged (stored either way, like product targets).
   * → { patch } (empty when the body has no area field) | { error: 'invalid_area', status, field, ids, reason }
   */
  async function vendorAreaPatch(body, prior, source) {
    if (!touchesAreas(body)) return { patch: {} };
    if (!geoAreas) return { error: 'invalid_area', status: 400, field: 'cityId', ids: [], reason: 'unknown' };
    const out = validateVendorAreas(body, prior, indexAreas(await geoAreas.allAsync()));
    if (out.error) return out;
    return { patch: { ...out.patch, areasSource: source } };
  }
  const AREA_KEYS = ['cityId', 'regionId', 'deliveryAreaIds', 'areasSource'];
  const areasOf = profile => Object.fromEntries(AREA_KEYS.map(k => [k, profile?.[k] ?? null]));

  async function saveVendorProfile({ vendorId, body }) {
    const current = await users.findByIdAsync(vendorId);
    const prior = current?.vendorProfile || {};
    const publish = body?.publish === true;
    const areas = await vendorAreaPatch(body, prior, 'vendor');
    if (areas.error) return areas;
    if (body?.productCategories !== undefined) {
      const picked = Array.isArray(body.productCategories) ? body.productCategories : [];
      const unknown = picked.filter(key => !PRODUCT_CATEGORY_KEYS.has(key));
      if (unknown.length || !Array.isArray(body.productCategories)) {
        return { error: 'invalid_product_category', status: 400, allowed: PRODUCT_CATEGORIES.map(c => c.key) };
      }
    }
    // Logo and banner: an image the app shows to every buyer, so only a data URI or our own storage path (media-src.mjs).
    const badMedia = await checkMediaFields({ logo: body?.logo, banner: body?.banner }, {
      kept: { logo: storedMedia(prior.logo), banner: storedMedia(prior.banner) }, actor: current?.personId || vendorId,
    });
    if (badMedia) return badMedia;
    const profile = { ...prior, ...Object.fromEntries(Object.entries(body || {}).filter(([key]) => PROFILE_FIELDS.has(key))), ...areas.patch, vendorId, status: publish ? 'published' : prior.status || 'draft', updatedAt: nowIso() };
    const missing = PROFILE_REQUIRED.filter(key => {
      const value = profile[key];
      if (Array.isArray(value)) return !value.length;
      if (value && typeof value === 'object') return !Object.keys(value).length;
      return value == null || String(value).trim() === '';
    });
    if (publish && missing.length) return { error: 'mandatory_profile_fields_missing', status: 400, missing };
    await users.upsertAsync(row => row.id === vendorId, {
      ...(current || { id: vendorId, userType: 'vendor', accountStatus: 'active', approvalStatus: 'approved', createdAt: nowIso() }),
      vendorProfile: profile, onboardingCompleted: publish || current?.onboardingCompleted || false, updatedAt: nowIso(),
    });
    return { profile };
  }

  /**
   * Of these vendor ids, those an admin has suspended on their account (User.accountStatus).
   * Separate from moderation suspension (publicGate): either one takes a vendor off sale.
   */
  async function vendorAccounts(vendorIds) {
    const ids = [...new Set((vendorIds || []).filter(Boolean))];
    if (!ids.length) return [];
    return users.filterByColumnInAsync ? users.filterByColumnInAsync('id', ids) : users.filterAsync(user => ids.includes(user.id));
  }
  async function accountSuspendedVendorIds(vendorIds) {
    return new Set((await vendorAccounts(vendorIds)).filter(user => user.accountStatus === 'suspended').map(user => user.id));
  }

  async function getVendorStore(vendorId, { viewerId = null } = {}) {
    if (!(await partnerGate.isOperational(vendorId))) return null;
    if ((await accountSuspendedVendorIds([vendorId])).has(vendorId)) return null;
    if (await publicGate.isBlocked('vendor', vendorId)) return null;
    const profile = publicProfile(await getVendorProfile(vendorId));
    if (!profile) return null;
    const storeProducts = await listProducts({ vendorId });
    const reviews = (await productReviews.filterAsync(review => isPublishedReview(review) && storeProducts.some(product => product.id === review.productId))).map(reviewFor(viewerId));
    const rating = reviews.length ? reviews.reduce((sum, review) => sum + Number(review.rating || 0), 0) / reviews.length : 0;
    return { ...profile, rating, reviewCount: reviews.length, products: storeProducts, reviews };
  }

  // includeTargets: internal (the shop home's personalisation); buyer rows never carry targetGender / targetAgeBands.
  // applySales (flag on): buyer rows get effectivePriceTzs / sale. The shop home passes false: it caches the
  // catalogue and prices each answer itself. flashSale=true (flag on): only products in a live sale.
  async function listProducts({ category, search, vendorId, includeArchived = false, includeTargets = false, brand, minPrice, maxPrice, minRating, maxDistanceKm, delivery, promotions, sort, flashSale, applySales = true } = {}) {
    let rows = await products.filterAsync(product => {
      if (product.deletedAt) return false;
      if (includeArchived) return true;
      return product.status === 'active' && !['pending', 'rejected'].includes(product.approvalStatus) && product.visibility !== 'hidden' && product.homepageVisible !== false;
    });
    if (vendorId) rows = rows.filter(product => product.vendorId === vendorId);
    // Buyers only see products from vendors who may sell (new vendors: once verified), and never
    // from a vendor suspended in moderation or on their account.
    if (!includeArchived) {
      const vendorIds = rows.map(product => product.vendorId);
      const [ok, blockedProducts, blockedVendors, accounts] = await Promise.all([
        partnerGate.operationalUserIds(vendorIds), publicGate.blocked('product'), publicGate.blocked('vendor'), vendorAccounts(vendorIds),
      ]);
      const suspendedVendors = new Set(accounts.filter(user => user.accountStatus === 'suspended').map(user => user.id));
      const names = new Map(accounts.map(user => [user.id, storeNameOf(user)]));
      rows = rows.filter(product => ok.has(product.vendorId) && !blockedProducts.has(product.id) && !blockedVendors.has(product.vendorId) && !suspendedVendors.has(product.vendorId))
        // Buyer-facing rows carry the seller's store name (QA round 2: the Visit-store heading survives a reload).
        .map(product => ({ ...(includeTargets === true ? product : withoutTargets(product)), vendorName: names.get(product.vendorId) ?? null }));
      // Flash sales (flag on): priced only after every listing, KYC, moderation and suspension gate above.
      if (applySales) rows = await priced(rows);
    }
    const sales = !includeArchived && applySales && salesActive();
    if (sales && bool(flashSale) === true) rows = rows.filter(product => product.sale);
    if (category) rows = rows.filter(product => String(product.category || '').toLowerCase() === String(category).toLowerCase());
    if (brand) rows = rows.filter(product => String(product.brand || '').toLowerCase() === String(brand).toLowerCase());
    const deliveryFlag = bool(delivery);
    if (deliveryFlag !== undefined) rows = rows.filter(product => Boolean(product.deliveryAvailable) === deliveryFlag);
    if (minRating !== undefined) rows = rows.filter(product => Number(product.rating || 0) >= Number(minRating));
    if (maxDistanceKm !== undefined) rows = rows.filter(product => Number(product.distanceKm ?? Number.POSITIVE_INFINITY) <= Number(maxDistanceKm));
    if (minPrice !== undefined) rows = rows.filter(product => priceNow(product) >= Number(minPrice));
    if (maxPrice !== undefined) rows = rows.filter(product => priceNow(product) <= Number(maxPrice));
    if (bool(promotions) === true) rows = rows.filter(product => (Number(product.discountPriceTzs || 0) > 0 && Number(product.discountPriceTzs) < Number(product.priceTzs || 0)) || (sales && Boolean(product.sale)));
    const query = String(search || '').trim().toLowerCase();
    if (query) rows = rows.filter(product => [product.name, product.description, product.category, product.brand, product.sku].some(value => String(value || '').toLowerCase().includes(query)));
    if (sort === 'popularity') return rows.sort((a, b) => Number(b.soldCount || 0) - Number(a.soldCount || 0));
    if (sort === 'price_asc') return rows.sort((a, b) => priceNow(a) - priceNow(b));
    if (sort === 'price_desc') return rows.sort((a, b) => priceNow(b) - priceNow(a));
    if (sort === 'rating') return rows.sort((a, b) => Number(b.rating || 0) - Number(a.rating || 0));
    return rows.sort((a, b) => Number(b.homepagePriority || 0) - Number(a.homepagePriority || 0) || +new Date(b.createdAt || 0) - +new Date(a.createdAt || 0));
  }

  async function getProduct(productId, { includeUnlisted = false, viewerId = null } = {}) {
    const product = await products.findByIdAsync(productId);
    if (!product || product.deletedAt) return null;
    if (!includeUnlisted && !(await listProducts({})).some(row => row.id === productId)) return null;
    const reviews = (await productReviews.filterAsync(review => review.productId === productId && isPublishedReview(review))).map(reviewFor(viewerId));
    const vendorUser = await users.findByIdAsync(product.vendorId);
    // Flash sales (flag on): the listed product is priced now; an unlisted one never gets a sale price.
    const base = includeUnlisted ? withoutTargets(product) : (await priced([withoutTargets(product)]))[0];
    return { ...base, vendorName: storeNameOf(vendorUser), vendor: publicProfile(vendorUser?.vendorProfile || null), reviews, similarProducts: (await listProducts({ category: product.category })).filter(row => row.id !== productId).slice(0, 6) };
  }

  /** Shape and size limits on what a vendor may store; null when fine. */
  function validateProductInput(input) {
    const text = (field, max) => (input[field] != null && (typeof input[field] !== 'string' || input[field].length > max) ? { error: 'invalid_field', status: 400, field } : null);
    for (const [field, max] of [['name', 200], ['description', 5000], ['brand', 100], ['sku', 100], ['category', 100]]) {
      const problem = text(field, max);
      if (problem) return problem;
    }
    for (const field of ['priceTzs', 'discountPriceTzs']) {
      if (input[field] != null && !isMoneyInt(input[field], { allowZero: field === 'discountPriceTzs' })) return { error: field === 'priceTzs' ? 'priceTzs_required' : 'invalid_field', status: 400, field };
    }
    if (input.stock != null && (!Number.isInteger(Number(input.stock)) || Number(input.stock) < 0 || Number(input.stock) > 1_000_000)) return { error: 'invalid_stock', status: 400 };
    // The app sends each photo inline as a data URI, far over 500 characters: those are capped at the
    // media-src size (checkMediaFields then decodes them); any other string (a /storage path) stays ≤ 500.
    const dataUriMax = 64 + 4 * Math.ceil(mediaSrcMaxBytes() / 3);
    if (input.images != null && (!Array.isArray(input.images) || input.images.length > 10 || input.images.some(i => typeof i !== 'string' || i.length > (i.startsWith('data:') ? dataUriMax : 500)))) return { error: 'invalid_field', status: 400, field: 'images' };
    if (input.variants != null) {
      const v = input.variants;
      const ok = Array.isArray(v) && v.length <= 30 && v.every(x => x && typeof x === 'object' && typeof x.name === 'string' && x.name.trim() && x.name.length <= 60
        && (x.stock == null || (Number.isInteger(x.stock) && x.stock >= 0 && x.stock <= 1_000_000)) && !invalidPrivateField(x)
        // S8 (B-8): codes are top-level body fields only. Inside a variant they would be stored on the public row
        // and re-queue review, so they are refused whatever the flags.
        && x.barcodes === undefined && x.addBarcodes === undefined);
      if (!ok) return { error: 'invalid_field', status: 400, field: 'variants' };
    }
    const privateField = invalidPrivateField(input);
    if (privateField) return { error: 'invalid_field', status: 400, field: privateField };
    return null;
  }

  const ledgerOn = () => Boolean(stockLedger) && stockLedgerOn();
  /** S8: barcodes apply now (flags on, both stores wired). */
  const codesActive = () => Boolean(productCodes) && ledgerOn() && barcodesOn();
  /**
   * S8: the barcode step of a ledger save, run inside its transaction after the product row is written. Always
   * (flag on) drops the codes of variants the product no longer has (B-6); with codes in the body (`parsed`), applies them.
   */
  const codesStep = ({ vendorId, productId = null, actorId, parsed }) => (codesActive()
    ? (trx, { current, saved }) => productCodes.applyInSave(trx, { vendorId, productId: productId || saved.id, actorId, saved, current, parsed })
    : null);
  /**
   * Security review #334 L-1: codes are locked in codeKey order, so two saves should only queue, never deadlock. If
   * Postgres still picks this save as a deadlock victim (40P01) or refuses it for serialization (40001), the whole
   * save was rolled back: it is retried once, and a second failure answers 409 (never a 500): barcode_in_use (holder
   * unknown: productId / name null, message "try again") when the save sent at least one code, else save_conflict.
   * Only while barcodes apply (the only path that adds locks to a product save).
   */
  const RETRYABLE = new Set(['40P01', '40001']);
  async function withCodeRetry(parsed, run) {
    if (!codesActive()) return run();
    try {
      return await run();
    } catch (err) {
      if (!RETRYABLE.has(err?.code)) throw err;
    }
    try {
      return await run();
    } catch (err) {
      if (!RETRYABLE.has(err?.code)) throw err;
      if (parsed?.items?.length) return barcodeError('barcode_in_use', 409, { code: parsed.items[0].code, productId: null, name: null, variant: null });
      return barcodeError('save_conflict', 409);
    }
  }
  /** Cost price and reorder level in the body: [{ variant, costTzs?, reorderLevel? }] ('' = the product). */
  function privatesFrom(input) {
    const out = [];
    if (input.costTzs !== undefined || input.reorderLevel !== undefined) out.push({ variant: '', costTzs: input.costTzs, reorderLevel: input.reorderLevel });
    for (const v of Array.isArray(input.variants) ? input.variants : []) {
      if (v.costTzs !== undefined || v.reorderLevel !== undefined) out.push({ variant: String(v.name).trim(), costTzs: v.costTzs, reorderLevel: v.reorderLevel });
    }
    return out;
  }

  /**
   * Cost price is the vendor's own business (owner decision 2026-10-19): the vendor account itself and
   * vendor_staff whose vendorRole is 'admin' see and set it; other staff, even with `products`, do not.
   * Read from the stored account, not the token.
   * FitFlex admins see everything (owner decision 2026-10-19): an admin with the `shop` scope that the
   * admin product pages use (a super-admin, i.e. not a portal user, has every scope — as requireAcl).
   */
  async function canSeeCost(claims) {
    if (claims?.userType === 'vendor') return true;
    if (claims?.userType === 'admin') return !claims.portalUser || (Array.isArray(claims.aclPermissions) && claims.aclPermissions.includes('shop'));
    if (claims?.userType !== 'vendor_staff') return false;
    const staff = await users.findByIdAsync(claims.sub);
    return staff?.userType === 'vendor_staff' && staff.vendorId === claims.vendorId && staff.accountStatus === 'active' && staff.vendorRole === 'admin';
  }
  const sendsCost = input => input.costTzs !== undefined || (Array.isArray(input.variants) && input.variants.some(v => v && v.costTzs !== undefined));

  const vatOn = () => Boolean(productVat) && productVat.on();
  /** S5: the VAT code of each product row (stored, else the default A) — VENDOR_VAT on only; vendor and admin views. */
  async function withVatCodes(vendorId, rows) {
    if (!vatOn() || !rows.length) return rows;
    const ids = rows.map(p => p.id);
    const codes = vendorId ? await productVat.codesOf(vendorId, ids) : await productVat.codesById(ids);
    return rows.map(p => ({ ...p, vatCode: codes.get(p.id) || 'A' }));
  }

  /**
   * Save a product. S5: with VENDOR_VAT on, `vatCode` (A | C | E — the codes in use; null = back to the
   * default A) is stored in ProductPrivate. It is not a field FitFlex reviews, so it never re-queues approval
   * (F1) and is never on the public row. Unknown code → 400 invalid_vat_code { allowed }.
   */
  async function upsertProduct(args) {
    const input = args.body || {};
    const sendsVat = vatOn() && input.vatCode !== undefined;
    if (sendsVat) {
      const allowed = await productVat.allowedCodes();
      if (input.vatCode !== null && !allowed.includes(input.vatCode)) return { error: 'invalid_vat_code', status: 400, allowed };
    }
    const out = await upsertProductCore(args);
    if (out.error || !out.product) return out;
    if (sendsVat) await productVat.set({ vendorId: args.vendorId, productId: out.product.id, vatCode: input.vatCode, actorId: args.actorId ?? args.vendorId });
    return { ...out, product: (await withVatCodes(args.vendorId, [out.product]))[0] };
  }

  /** Which price fields this body would change on `prior` (a missing discount counts as 0). */
  const priceFieldsChanged = (prior, input) => [
    input.priceTzs !== undefined && Number(input.priceTzs) !== Number(prior.priceTzs || 0) ? 'priceTzs' : null,
    input.discountPriceTzs !== undefined && Number(input.discountPriceTzs || 0) !== Number(prior.discountPriceTzs || 0) ? 'discountPriceTzs' : null,
  ].filter(Boolean);

  /**
   * Flash sales (flag on; spec DD-P2-4): while an approved sale of the product has not ended (scheduled
   * or live), its price and discount price are locked → 409 sale_conflict. The check and the save run
   * under the product's flash-sale lock, the one approvals take, so neither can slip in between the
   * other's check and write. Sending the same values (old app builds send the whole form) is fine.
   */
  async function upsertProductCore(args) {
    const input = args.body || {};
    if (!args.productId || !salesActive() || (input.priceTzs === undefined && input.discountPriceTzs === undefined)) return upsertProductFields(args);
    // Run against the Product row as locked by the save's own transaction (review L4: one connection).
    const priceGuard = async (current, q) => {
      if (current.vendorId !== args.vendorId) return null; // the save refuses it itself
      const fields = priceFieldsChanged(current, input);
      if (!fields.length) return null;
      const lock = await flashSales.lockOf(args.productId, now(), q);
      return lock ? {
        error: 'sale_conflict', status: 409, reason: 'price_locked_by_flash_sale', fields,
        saleId: lock.id, startsAt: lock.startsAt, endsAt: lock.endsAt, effectiveStatus: flashSales.effectiveStatus(lock),
      } : null;
    };
    return upsertProductFields({ ...args, priceGuard });
  }

  const pricesOf = row => ({ priceTzs: Number(row?.priceTzs || 0), discountPriceTzs: row?.discountPriceTzs == null ? null : Number(row.discountPriceTzs) });
  /**
   * Who changed a product's price (owner decision 2026-10-29: price edits are not reviewed, so admins see them here).
   * One `product_price_changed` audit row when the saved price or discount price differs from the one before the
   * save; the ProductPriceChange rows (trigger) stay the price history the 14-day rule reads.
   */
  async function auditPriceEdit(productId, actorId, before, saved) {
    if (!before || !saved) return;
    const after = pricesOf(saved);
    if (after.priceTzs === before.priceTzs && Number(after.discountPriceTzs || 0) === Number(before.discountPriceTzs || 0)) return;
    await auditLog.insertAsync({
      id: randomUUID(), at: nowIso(), actor: actorId, action: 'product_price_changed', target: productId,
      before, after: { ...after, vendorId: saved.vendorId, approvalStatus: saved.approvalStatus || null },
    });
  }

  // keptImages: images a copy may carry over unchanged (duplicateProduct: the source product's own).
  // priceGuard(current, store) → null | { error }: the flash-sale price lock, checked inside the save's transaction.
  // initialStatus / presetId / stockNote: INTERNAL options of vendor smart import (callers in code only, never the request
  // body): a new product may start 'paused', with a deterministic id (so a retried import finds it), and its opening
  // stock rows carry a note. Create path only; ignored when updating. Anything else is ignored.
  // barcodesAllowed (S8): the caller is the vendor account or vendor staff (the /vendor/products routes). Anyone else
  // (FitFlex admins, duplicate, import) has `barcodes` / `addBarcodes` ignored. Ignored too while the flag is off.
  async function upsertProductFields({ vendorId, body, productId, keepCategory = false, actorId = vendorId, costAllowed = true, keptImages = [], priceGuard = null, initialStatus = null, presetId = null, stockNote = null, barcodesAllowed = false }) {
    const input = body || {};
    const bad = validateProductInput(input);
    if (bad) return bad;
    // S8 §2.3 step 1: every code checked (B-1, B-3) and duplicates in the body (B-4) before anything is written.
    const codes = codesActive() && barcodesAllowed ? parseBarcodeFields(input) : null;
    if (codes?.error) return codes;
    // Who it's for (optional vendor tags): not reviewed, so changing them never re-queues approval.
    const targets = parseProductTargets(input);
    if (targets.error) return targets;
    if (ledgerOn() && !costAllowed && sendsCost(input)) return { error: 'cost_forbidden', status: 403 };
    if (productId) {
      const prior = await products.findByIdAsync(productId);
      if (!prior || prior.deletedAt) return { error: 'product_not_found', status: 404 };
      if (prior.vendorId !== vendorId) return { error: 'not_your_product', status: 403 };
      const badMedia = await checkMediaFields({ images: input.images }, { kept: { images: storedMedia(prior.images) }, actor: actorId });
      if (badMedia) return badMedia;
      if (input.name !== undefined && !String(input.name).trim()) return { error: 'name_required', status: 400 };
      if (input.priceTzs !== undefined && Number(input.priceTzs) <= 0) return { error: 'priceTzs_required', status: 400 };
      if (input.stock !== undefined && Number(input.stock) < 0) return { error: 'invalid_stock', status: 400 };
      // A category must come from the list when it is changed; an existing free-text one is left alone.
      if (input.category && input.category !== prior.category && !PRODUCT_CATEGORY_KEYS.has(input.category)) {
        return { error: 'invalid_category', status: 400, allowed: PRODUCT_CATEGORIES.map(c => c.key) };
      }
      const patch = { updatedAt: nowIso(), ...targets.patch };
      if (input.name !== undefined) patch.name = String(input.name).trim();
      for (const field of ['description', 'category', 'brand', 'sku', 'visibility', 'deliveryAvailable']) if (input[field] !== undefined) patch[field] = input[field];
      for (const field of ['priceTzs', 'discountPriceTzs', 'weightKg', 'distanceKm']) if (input[field] !== undefined) patch[field] = input[field] === null ? null : Number(input[field]);
      if (Array.isArray(input.images)) patch.images = input.images;
      if (input.status && PRODUCT_STATUSES.has(input.status)) patch.status = input.status;
      let pricesBefore = pricesOf(prior); // replaced by the locked row's prices where the save takes a lock
      const needsReview = (current, variants) => current.approvalStatus === 'approved'
        && Object.keys(input).some(field => PRODUCT_REVIEW_FIELDS.has(field)) && reviewChanged(current, input, variants);
      if (ledgerOn()) {
        // Stock moves only with a ledger row: a changed count from the form (old app builds send `stock`
        // on every save) is recorded as a `count`, decided under the product's row lock.
        // Fields, approval status, stock and ledger rows are written together, in one transaction.
        const saved = await withCodeRetry(codes, () => stockLedger.applyProductForm({
          productId, vendorId, actorId,
          decide: async (current, trx) => {
            if (priceGuard) {
              const refused = await priceGuard(current, flashSales.using(trx));
              if (refused) return refused;
            }
            const plan = planStock(current, input, { ledger: true });
            if (plan.error) return plan;
            const fields = needsReview(current, plan.variants || null) ? { ...patch, approvalStatus: 'pending' } : patch;
            pricesBefore = pricesOf(current);
            return { ...plan, fields, privates: privatesFrom(input) };
          },
          // S8: codes in the same transaction; a refused code (409 barcode_in_use …) rolls the whole save back.
          inTransaction: codesStep({ vendorId, productId, actorId, parsed: codes }),
        }));
        if (saved.error) return saved;
        await auditPriceEdit(productId, actorId, pricesBefore, saved.product);
        await afterStockMoved([productId]);
        return { product: (await vendorProductsView(vendorId, [saved.product], { costAllowed }))[0] };
      }
      // Variants are merged by name and keep their stored stock when the body leaves it out (F3).
      const plan = planStock(prior, input, { ledger: false });
      if (plan.error) return plan; // stockSeen: the count moved since the form opened
      if (plan.variants) patch.variants = plan.variants;
      if (plan.stock !== undefined) patch.stock = plan.stock;
      // Back to review only when something FitFlex reviews actually changed (F1).
      if (needsReview(prior, plan.variants || null)) patch.approvalStatus = 'pending';
      if (priceGuard) {
        // Flash sales on and a price in the body: check and save in one transaction under the row lock.
        const saved = await flashSales.updateProductLocked(productId, async (current, q) => {
          pricesBefore = pricesOf(current);
          return (await priceGuard(current, q)) || { patch };
        });
        if (saved.error) return saved;
        await auditPriceEdit(productId, actorId, pricesBefore, saved.product);
        return { product: saved.product };
      }
      const updated = await products.updateByIdAsync(productId, patch);
      await auditPriceEdit(productId, actorId, pricesBefore, updated);
      return { product: updated };
    }
    if (!input.name?.trim()) return { error: 'name_required', status: 400 };
    if (input.category && !keepCategory && !PRODUCT_CATEGORY_KEYS.has(input.category)) {
      return { error: 'invalid_category', status: 400, allowed: PRODUCT_CATEGORIES.map(c => c.key) };
    }
    if (input.priceTzs == null || Number(input.priceTzs) <= 0) return { error: 'priceTzs_required', status: 400 };
    if (Number(input.stock ?? 0) < 0) return { error: 'invalid_stock', status: 400 };
    const badMedia = await checkMediaFields({ images: input.images }, { kept: { images: storedMedia(keptImages) }, actor: actorId });
    if (badMedia) return badMedia;
    const ledger = ledgerOn();
    const plan = ledger ? planStock(null, input, { ledger: true }) : null;
    if (plan?.error) return plan;
    if (plan && typeof stockNote === 'string' && stockNote) plan.movements = plan.movements.map(m => ({ ...m, note: stockNote }));
    if (presetId != null && !IMPORT_PRESET_ID.test(presetId)) return { error: 'invalid_preset_id', status: 400 };
    const at = nowIso();
    const row = {
      id: presetId || makeId('prd'), vendorId, name: input.name.trim(), description: input.description || null, category: input.category || null,
      brand: input.brand || null, priceTzs: Number(input.priceTzs), discountPriceTzs: input.discountPriceTzs == null ? null : Number(input.discountPriceTzs),
      stock: plan ? plan.stock : Number(input.stock ?? 0), sku: input.sku || null, weightKg: input.weightKg == null ? null : Number(input.weightKg), distanceKm: input.distanceKm == null ? null : Number(input.distanceKm),
      // Cost price and reorder level never go on the public row.
      variants: plan?.variants ?? (Array.isArray(input.variants) ? input.variants.map(stripPrivate) : []), images: Array.isArray(input.images) ? input.images : [], visibility: input.visibility || 'visible',
      // Rating, review count and sold count are the server's: reviewProduct recomputes the first two from real
      // reviews and the order store keeps soldCount. Whatever a vendor (or admin) sends for them is ignored.
      deliveryAvailable: input.deliveryAvailable !== false, status: initialStatus === 'paused' ? 'paused' : 'active', approvalStatus: 'pending', rating: 0, reviewCount: 0, soldCount: 0,
      homepageVisible: true, homepagePriority: 0, createdAt: at, updatedAt: at,
      targetGender: targets.patch.targetGender ?? null, targetAgeBands: targets.patch.targetAgeBands ?? [],
    };
    if (ledger) {
      // The product and the first rows of its stock history are written together, in one transaction.
      const product = await withCodeRetry(codes, () => stockLedger.createProduct({
        product: row, actorId, movements: plan.movements, privates: privatesFrom(input),
        inTransaction: codesStep({ vendorId, actorId, parsed: codes }),
      }));
      if (product.error) return product;
      await afterStockMoved([product.id]);
      return { product: (await vendorProductsView(vendorId, [product], { costAllowed }))[0], created: true };
    }
    const product = await products.insertAsync(row);
    return { product, created: true };
  }

  /**
   * What the vendor sees of their own products: with the ledger on, the private fields too —
   * costTzs / reorderLevel (the product's own, '' row), and per variant its own costTzs / reorderLevel
   * plus the effective ones (own, else the product's: Q-1). Never used for public views.
   * vendorId null = FitFlex admin views across vendors (the rows' own ids scope the read).
   */
  async function vendorProductsView(vendorId, rows, opts = {}) {
    return withBarcodes(vendorId, await withVatCodes(vendorId, await vendorProductsViewCore(vendorId, rows, opts)));
  }
  /**
   * S8 §2.2: each of the vendor's own products gains barcodes [{ code, variant|null }] (whole product first) — flag on
   * only, one query for the list. Never on admin views (vendorId null) and never on /shop/*.
   */
  async function withBarcodes(vendorId, rows) {
    if (!codesActive() || !vendorId || !rows.length) return rows;
    const codes = await productCodes.codesOf(vendorId, rows);
    return rows.map(p => ({ ...p, barcodes: codes.get(p.id) || [] }));
  }

  /**
   * GET /vendor/products/lookup?code= (S8 §2.4). The caller checks the flag, the guards and the rate limits.
   * → { code, codeKey, matches } (matches [] when nothing matches) | { error, status, ... }.
   */
  async function lookupProductCode({ vendorId, code }) {
    const parsed = parseLookupCode(code);
    if (parsed.error) return parsed;
    return { code: parsed.code, codeKey: parsed.codeKey, matches: await productCodes.lookup(vendorId, parsed) };
  }
  async function vendorProductsViewCore(vendorId, rows, { costAllowed = true } = {}) {
    if (!ledgerOn() || !rows.length) return rows;
    const privates = await stockLedger.privatesOf(vendorId, rows.map(p => p.id));
    // Without cost rights the cost fields are left out entirely (not null), so nothing hints at them.
    const cost = value => (costAllowed ? value : undefined);
    const drop = obj => Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined));
    return rows.map((p) => {
      const own = privates.get(p.id);
      const base = own?.get('') || null;
      return drop({
        ...p,
        costTzs: cost(base?.costTzs ?? null),
        reorderLevel: base?.reorderLevel ?? null,
        variants: variantsOf(p).map((v) => {
          const mine = own?.get(v.name) || null;
          return drop({
            ...v, stock: isTracked(v) ? v.stock : null,
            costTzs: cost(mine?.costTzs ?? null), reorderLevel: mine?.reorderLevel ?? null,
            effectiveCostTzs: cost(mine?.costTzs ?? base?.costTzs ?? null),
            effectiveReorderLevel: mine?.reorderLevel ?? base?.reorderLevel ?? null,
          });
        }),
      });
    });
  }

  /** GET /vendor/products: own products, including archived (private fields with the ledger on; cost only with cost rights). */
  async function vendorListProducts(vendorId, { costAllowed = true } = {}) {
    const rows = await vendorProductsView(vendorId, await listProducts({ vendorId, includeArchived: true }), { costAllowed });
    if (!salesActive() || !rows.length) return rows;
    // Flash sales (flag on): which products have their prices locked by a scheduled or live sale.
    const locks = await flashSales.locksOf(rows.map(r => r.id), now());
    return rows.map((r) => {
      const lock = locks.get(r.id);
      return lock ? { ...r, priceLock: { saleId: lock.id, startsAt: lock.startsAt, endsAt: lock.endsAt, effectiveStatus: flashSales.effectiveStatus(lock) } } : r;
    });
  }

  /**
   * Stock moved for these products: tell the vendor about each unit that has just gone to or below its
   * reorder level — once per crossing. Ledger on only (Q-3). Never fails the change that moved the stock.
   */
  async function afterStockMoved(productIds) {
    if (!ledgerOn()) return;
    for (const productId of new Set(productIds.filter(Boolean))) {
      try {
        for (const unit of await stockLedger.checkLow(productId)) {
          await notifyVendor(unit.vendorId, 'vendor_low_stock', {
            productId: unit.productId, productName: unit.name, variant: unit.variant, stock: unit.stock, reorderLevel: unit.reorderLevel,
          });
        }
      } catch (err) {
        console.warn('[shop] low-stock check failed:', productId, err?.message);
      }
    }
  }
  const productIdsOf = order => (order?.items || []).map(item => item.productId);

  /** POST /vendor/products/:id/stock-adjustments. */
  async function adjustStock({ vendorId, actorId, productId, body }) {
    const adj = parseAdjustment(body || {});
    if (adj.error) return adj;
    const out = await stockLedger.adjust({ vendorId, actorId, productId, adj });
    if (out.error) return out;
    if (!out.replayed) await afterStockMoved([productId]);
    return { movement: out.movement, product: out.product, status: out.replayed ? 200 : 201 };
  }

  /** GET /vendor/products/:id/stock-movements?from&to&variant&limit&cursor (from/to: EAT days, inclusive). */
  async function stockMovements({ vendorId, productId, query = {} }) {
    const from = query.from ? eatDayStart(query.from) : null;
    if (query.from && !from) return { error: 'invalid_date', status: 400, field: 'from' };
    const toDay = query.to ? eatDayStart(query.to) : null;
    if (query.to && !toDay) return { error: 'invalid_date', status: 400, field: 'to' };
    const to = toDay ? new Date(+toDay + 86_400_000) : null;
    if (from && to && from >= to) return { error: 'invalid_date', status: 400, field: 'to' };
    const limit = query.limit == null || query.limit === '' ? 50 : Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) return { error: 'invalid_limit', status: 400, max: 200 };
    const variant = typeof query.variant === 'string' && query.variant.trim() ? query.variant.trim() : null;
    return stockLedger.movements({ vendorId, productId, variant, from, to, limit, cursor: query.cursor || null });
  }

  /** GET /vendor/stock/low. */
  async function lowStock(vendorId) {
    return stockLedger.lowStock(vendorId);
  }

  async function duplicateProduct({ vendorId, productId }) {
    const prior = await products.findByIdAsync(productId);
    if (!prior) return { error: 'product_not_found', status: 404 };
    if (prior.vendorId !== vendorId) return { error: 'not_your_product', status: 403 };
    return upsertProduct({ vendorId, body: { ...prior, name: `${prior.name} Copy`, sku: null }, keepCategory: true, keptImages: prior.images || [] });
  }
  async function deleteProduct({ vendorId, productId, actorId = vendorId }) {
    const prior = await products.findByIdAsync(productId);
    if (!prior) return { error: 'product_not_found', status: 404 };
    if (prior.vendorId !== vendorId) return { error: 'not_your_product', status: 403 };
    await products.updateByIdAsync(productId, { deletedAt: nowIso(), status: 'archived', updatedAt: nowIso() });
    // S8 (B-7): the product's codes go with it, best effort; a code a deleted product still holds counts as free anyway.
    if (codesActive()) {
      try { await productCodes.deleteForProduct({ vendorId, productId, actorId }); } catch (err) { console.warn('[shop] barcode cleanup after delete failed:', productId, err?.message); }
    }
    return { deleted: true };
  }
  /** GET /admin/products. With the ledger on, admins see the private fields too (cost included). */
  /**
   * GET /admin/products. Optional filters on the vendor's tags (read-only for admins):
   * targetGender = women | men | everyone (no tag); targetAgeBand = a band | all (no bands).
   */
  async function adminListProducts({ targetGender, targetAgeBand } = {}) {
    const GENDERS = ['women', 'men', 'everyone'];
    const BANDS = [...TARGET_AGE_BANDS, 'all'];
    if (targetGender !== undefined && !GENDERS.includes(targetGender)) return { error: 'invalid_filter', status: 400, field: 'targetGender', allowed: GENDERS };
    if (targetAgeBand !== undefined && !BANDS.includes(targetAgeBand)) return { error: 'invalid_filter', status: 400, field: 'targetAgeBand', allowed: BANDS };
    const genderOk = p => targetGender === undefined || (targetGender === 'everyone' ? !p.targetGender : p.targetGender === targetGender);
    const bandsOf = p => targetsOf(p).targetAgeBands; // every band counts as all ages
    const bandOk = p => targetAgeBand === undefined || (targetAgeBand === 'all' ? bandsOf(p).length === 0 : bandsOf(p).includes(targetAgeBand));
    const rows = (await products.filterAsync(product => !product.deletedAt && genderOk(product) && bandOk(product))).sort((a, b) => Number(b.homepagePriority || 0) - Number(a.homepagePriority || 0) || String(a.name || '').localeCompare(String(b.name || '')));
    return vendorProductsView(null, rows, { costAllowed: true });
  }

  /**
   * Cost / reorder level an admin sends on PUT /admin/products/:id/listing: { costTzs?, reorderLevel?,
   * variants?: [{ name, costTzs?, reorderLevel? }] } (null clears; other variant keys are ignored here).
   * → { privates } or { error }.
   */
  function adminPrivatesFrom(body, product) {
    const input = { costTzs: body?.costTzs, reorderLevel: body?.reorderLevel };
    const bad = invalidPrivateField(input);
    if (bad) return { error: 'invalid_field', status: 400, field: bad };
    if (body?.variants !== undefined) {
      const v = body.variants;
      const ok = Array.isArray(v) && v.length <= 30 && v.every(x => x && typeof x === 'object' && typeof x.name === 'string' && x.name.trim() && !invalidPrivateField(x));
      if (!ok) return { error: 'invalid_field', status: 400, field: 'variants' };
      // Same rule as the vendor form: one entry per variant name (case and spaces ignored).
      const seen = new Set();
      for (const x of v) {
        const key = x.name.trim().toLowerCase();
        if (seen.has(key)) return { error: 'duplicate_variant', status: 400, variant: x.name.trim() };
        seen.add(key);
      }
      const names = variantsOf(product).map(x => x.name);
      const unknown = v.find(x => !names.includes(String(x.name).trim()));
      if (unknown) return { error: 'variant_not_found', status: 404, variant: unknown.name, variants: names };
      input.variants = v.map(x => ({ name: x.name, costTzs: x.costTzs, reorderLevel: x.reorderLevel }));
    }
    return { privates: privatesFrom(input) };
  }
  async function adminCreateProduct({ body, actorId }) {
    const vendorId = String(body?.vendorId || '').trim();
    if (!vendorId) return { error: 'vendor_required', status: 400 };
    const vendor = await users.findByIdAsync(vendorId);
    if (!vendor || vendor.userType !== 'vendor') return { error: 'vendor_not_found', status: 404 };
    if (vendor.accountStatus === 'suspended') return { error: 'vendor_suspended', status: 409 };
    // The admin is the actor of the opening stock rows; cost and reorder level are stored as the vendor's would be.
    // Who-it's-for tags are the vendor's to set in the app (spec Q-7): an admin-created product starts without them.
    const vendorBody = Object.fromEntries(Object.entries(body || {}).filter(([key]) => !TARGET_FIELDS.includes(key)));
    const created = await upsertProduct({ vendorId, body: vendorBody, actorId, costAllowed: true });
    if (created.error) return created;
    const requestedApproval = ['pending', 'approved', 'rejected'].includes(body?.approvalStatus)
      ? body.approvalStatus
      : 'pending';
    const product = await products.updateByIdAsync(created.product.id, {
      approvalStatus: requestedApproval,
      homepageVisible: body?.homepageVisible === true,
      homepagePriority: Number(body?.homepagePriority || 0),
      updatedAt: nowIso(),
    });
    const privates = ledgerOn() ? privatesFrom(body || {}) : [];
    await auditLog.insertAsync({
      id: randomUUID(), at: nowIso(), actor: actorId, action: 'admin_product_created',
      target: product.id, before: null, after: { vendorId, approvalStatus: requestedApproval, ...(privates.length ? { privates } : {}) },
    });
    if (requestedApproval !== 'pending') await notifyVendor(vendorId, `product_${requestedApproval}`, { productId: product.id });
    return { product: (await vendorProductsView(null, [product], { costAllowed: true }))[0], status: 201 };
  }
  async function adminUpdateProductListing({ productId, body, actorId }) {
    const patch = { ...(typeof body?.homepageVisible === 'boolean' ? { homepageVisible: body.homepageVisible } : {}), ...(body?.homepagePriority !== undefined ? { homepagePriority: Number(body.homepagePriority) || 0 } : {}), ...(['approved', 'pending', 'rejected'].includes(body?.approvalStatus) ? { approvalStatus: body.approvalStatus } : {}), updatedAt: nowIso() };
    if (ledgerOn()) {
      // With the ledger on an admin may also set cost price / reorder level. Listing fields, private fields
      // and both audit rows are one transaction under the product's row lock (variant names checked there too).
      let privates = [];
      const saved = await stockLedger.adminUpdateListing({
        productId, actorId,
        decide: (current) => {
          const parsed = adminPrivatesFrom(body, current);
          if (parsed.error) return parsed;
          privates = parsed.privates;
          return { patch, privates };
        },
      });
      if (saved.error) return saved;
      if (patch.approvalStatus) await notifyVendor(saved.prior.vendorId, `product_${patch.approvalStatus}`, { productId });
      // A reorder level raised to or above the stock alerts the vendor once, as from the vendor's own form.
      if (privates.length) await afterStockMoved([productId]);
      return { product: (await vendorProductsView(null, [saved.product], { costAllowed: true }))[0] };
    }
    const prior = await products.findByIdAsync(productId);
    if (!prior) return { error: 'product_not_found', status: 404 };
    const product = await products.updateByIdAsync(productId, patch);
    await auditLog.insertAsync({ id: randomUUID(), at: nowIso(), actor: actorId, action: 'product_listing_updated', target: productId, before: { homepageVisible: prior.homepageVisible ?? true, homepagePriority: Number(prior.homepagePriority || 0), approvalStatus: prior.approvalStatus || 'pending' }, after: patch });
    if (patch.approvalStatus) await notifyVendor(prior.vendorId, `product_${patch.approvalStatus}`, { productId });
    return { product };
  }


  async function adminListVendors() {
    const vendors = await users.filterAsync(user => user.userType === 'vendor');
    const allProducts = await products.filterAsync(product => !product.deletedAt);
    // "Verified" for a vendor is their KYC outcome, not a manual flag.
    const cases = partnerKycCases && vendors.length
      ? await partnerKycCases.filterByColumnInAsync('userId', vendors.map(v => v.id))
      : [];
    const kycStatus = new Map(cases.filter(c => c.partnerType === 'vendor').map(c => [c.userId, c.status]));
    return vendors
      .map(({ passwordHash, firebaseUid, ...vendor }) => ({
        ...vendor,
        vendorProfile: vendor.vendorProfile || null,
        kycStatus: kycStatus.get(vendor.id) || null,
        commissionPct: vendorCommissionPct(vendor),
        kycExempt: partnerGate.exempt(vendor),
        productCount: allProducts.filter(product => product.vendorId === vendor.id).length,
        pendingProductCount: allProducts.filter(product => product.vendorId === vendor.id && (product.approvalStatus || 'pending') === 'pending').length,
      }))
      .sort((a, b) => +new Date(b.createdAt || 0) - +new Date(a.createdAt || 0));
  }

  async function adminUpdateVendor({ vendorId, body, actorId }) {
    const vendor = await users.findByIdAsync(vendorId);
    if (!vendor || vendor.userType !== 'vendor') return { error: 'vendor_not_found', status: 404 };
    const patch = { updatedAt: nowIso() };
    if (['pending_approval', 'approved', 'rejected'].includes(body?.approvalStatus)) {
      // New vendors are approved through their KYC case.
      if (!partnerGate.exempt(vendor)) return { error: 'use_kyc_review', status: 409 };
      patch.approvalStatus = body.approvalStatus;
      patch.approvalNote = body.approvalNote == null ? vendor.approvalNote || null : String(body.approvalNote).trim() || null;
    }
    if (['active', 'suspended'].includes(body?.accountStatus)) patch.accountStatus = body.accountStatus;
    // The marketplace commission FitFlex takes on this vendor's sales, from their next order on.
    if (body?.commissionPct != null) {
      const pct = Number(body.commissionPct);
      if (!Number.isFinite(pct) || pct < VENDOR_COMMISSION_PCT.min || pct > VENDOR_COMMISSION_PCT.max) {
        return { error: 'invalid_commission', status: 400, min: VENDOR_COMMISSION_PCT.min, max: VENDOR_COMMISSION_PCT.max };
      }
      patch.vendorProfile = { ...(vendor.vendorProfile || {}), vendorId, commissionPct: pct };
    }
    // Shop home slice 3: staff map a vendor's areas (same rules as the vendor's own profile form).
    const areas = await vendorAreaPatch(body, vendor.vendorProfile || {}, 'admin');
    if (areas.error) return areas;
    if (Object.keys(areas.patch).length) patch.vendorProfile = { ...(patch.vendorProfile || vendor.vendorProfile || {}), vendorId, ...areas.patch };
    const updated = await users.updateByIdAsync(vendorId, patch);
    await auditLog.insertAsync({
      id: randomUUID(), at: nowIso(), actor: actorId, action: 'vendor_management_updated',
      target: vendorId,
      before: { approvalStatus: vendor.approvalStatus, accountStatus: vendor.accountStatus, commissionPct: vendorCommissionPct(vendor), ...(Object.keys(areas.patch).length ? { areas: areasOf(vendor.vendorProfile) } : {}) },
      after: { ...patch, ...(patch.vendorProfile ? { vendorProfile: undefined } : {}), ...(body?.commissionPct != null ? { commissionPct: patch.vendorProfile.commissionPct } : {}), ...(Object.keys(areas.patch).length ? { areas: areasOf(patch.vendorProfile) } : {}) },
    });
    if (patch.approvalStatus) await notifyVendor(vendorId, `vendor_${patch.approvalStatus}`, { approvalNote: patch.approvalNote });
    // Flash sales (flag on; review L2): a newly suspended vendor's scheduled and live sales end now.
    // The lifecycle job sweeps again (moderation suspensions too), so a failure here is only logged.
    if (patch.accountStatus === 'suspended' && vendor.accountStatus !== 'suspended' && salesActive()) {
      try { await onVendorSuspended(vendorId, actorId); } catch (err) { console.error('[shop] ending flash sales of suspended vendor failed:', err?.message); }
    }
    return { vendor: updated };
  }

  const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{8,100}$/;
  const MAX_ORDER_LINES = 50;
  const fingerprintOf = (lines, body, deliveryMethod, paymentMethod) => createHash('sha256').update(JSON.stringify({
    lines: lines.map(({ productId, variant, qty }) => [productId, variant || null, qty]), deliveryMethod, paymentMethod,
    pickupGymId: deliveryMethod === 'gym_pickup' ? body.pickupGymId : null,
    deliveryAddress: deliveryMethod === 'home_delivery' ? body.deliveryAddress : null,
  })).digest('hex');

  /**
   * One line of a 409 price_changed: { productId, variant, expectedPriceTzs, currentPriceTzs, reason }.
   * reason: sale_started (a sale is live now) · sale_ended (the price the app had was one of this
   * product's flash-sale prices and none is live now) · price_changed (anything else).
   */
  async function changedLine(product, variant, expectedTzs, current, at = now()) {
    let reason = 'price_changed';
    if (current.sale) reason = 'sale_started';
    else if (expectedTzs != null && await flashSales.wasSalePrice(product.id, expectedTzs, at)) reason = 'sale_ended';
    return { productId: product.id, variant: variant || null, expectedPriceTzs: expectedTzs, currentPriceTzs: current.priceTzs, reason };
  }
  /** 409 price_changed (flag on): the first changed line on top (older clients), every changed line, both totals. */
  function priceChangedError(changed, resolved, pricedLines, expected, fresh = null, liveNow = null, at = null) {
    const unitNow = i => (pricedLines ? pricedLines[i].priceTzs : priceBreakdown(fresh[i], liveNow.get(fresh[i].id), at).priceTzs);
    let totalTzs = 0;
    let expectedTotalTzs = 0;
    for (const [i, r] of resolved.entries()) {
      const current = unitNow(i);
      const e = expected.get(`${r.product.id}\u0000${r.variant || ''}`);
      totalTzs += current * r.qty;
      expectedTotalTzs += (e === undefined || e === -1 ? current : e) * r.qty;
    }
    return {
      error: 'price_changed', status: 409, productId: changed[0].productId, currentPriceTzs: changed[0].currentPriceTzs,
      lines: changed, expectedTotalTzs, totalTzs,
    };
  }

  /**
   * Place an order. Prices come from the product rows, never from the request.
   * Stock is reserved, the order written and its payment request created in one
   * atomic step; a retry with the same idempotencyKey returns the original order.
   */
  async function createOrder({ buyerId, buyerRole = 'member', body, idempotencyKey = null }) {
    const items = Array.isArray(body?.items) ? body.items : [];
    if (!items.length) return { error: 'items_required', status: 400 };
    if (items.length > MAX_ORDER_LINES) return { error: 'too_many_items', status: 400 };
    const key = idempotencyKey ?? body?.idempotencyKey ?? null;
    if (key != null && !IDEMPOTENCY_KEY.test(String(key))) return { error: 'invalid_idempotency_key', status: 400 };
    const deliveryMethod = body?.deliveryMethod || 'home_delivery';
    if (!['home_delivery', 'gym_pickup'].includes(deliveryMethod)) return { error: 'invalid_delivery_method', status: 400 };
    if (deliveryMethod === 'gym_pickup' && !body?.pickupGymId) return { error: 'pickup_gym_required', status: 400 };
    if (deliveryMethod === 'home_delivery' && !body?.deliveryAddress) return { error: 'delivery_address_required', status: 400 };
    const paymentMethod = body?.paymentMethod || 'mpesa';
    if (!PAYMENT_METHODS.has(paymentMethod)) return { error: 'invalid_payment_method', status: 400 };
    for (const [field, max] of Object.entries(MAX_TEXT)) {
      const value = body?.[field];
      if (value != null && (typeof value !== 'string' || value.length > max)) return { error: 'invalid_field', status: 400, field };
    }
    if (body?.note != null && typeof body.note !== 'string') return { error: 'invalid_field', status: 400, field: 'note' };
    // The app's own payment result is never trusted: an order is paid only
    // once FitFlex confirms the payment (admin approval of its payment request).
    if (body?.paymentOutcome === 'failed') return { error: 'payment_failed', status: 402 };
    // The same product (and variant) on two lines is one line: stock is checked and reserved for the total.
    const wanted = new Map();
    // Flash sales (flag on): the unit price the app showed, per line (optional; old clients send none).
    const sales = salesActive();
    const expected = new Map();
    for (const item of items) {
      const qty = Number(item?.qty || 0);
      if (!Number.isSafeInteger(qty) || qty <= 0 || qty > MAX_QTY_PER_LINE) return { error: 'invalid_quantity', status: 400 };
      if (typeof item.productId !== 'string' || !item.productId) return { error: 'product_not_found', status: 404, productId: item?.productId };
      const variant = item.variant == null || item.variant === '' ? null : String(item.variant).trim();
      if (item.variant != null && typeof item.variant !== 'string') return { error: 'invalid_variant', status: 400, productId: item.productId };
      const lineKey = `${item.productId}\u0000${variant || ''}`;
      if (sales && item.expectedPriceTzs != null) {
        const e = Number(item.expectedPriceTzs);
        if (!Number.isSafeInteger(e) || e < 0 || e > MAX_ORDER_TOTAL_TZS) return { error: 'invalid_expected_price', status: 400, productId: item.productId };
        // Two lines of the same product and variant saying different prices: neither can be right.
        expected.set(lineKey, expected.has(lineKey) && expected.get(lineKey) !== e ? -1 : e);
      }
      const line = wanted.get(lineKey) || { productId: item.productId, variant, qty: 0 };
      line.qty += qty;
      wanted.set(lineKey, line);
    }
    const lines = [...wanted.values()].sort((a, b) => (a.productId + (a.variant || '') < b.productId + (b.variant || '') ? -1 : 1));
    const fingerprint = fingerprintOf(lines, body, deliveryMethod, paymentMethod);
    // A retry gets the order it already made, even if stock or the listing has changed since.
    if (key) {
      const earlier = await orderStore.findReplay({ buyerId, key: String(key), fingerprint });
      if (earlier?.error) return { error: earlier.error, status: earlier.status };
      if (earlier) return earlier.order.paymentStatus === 'paid' ? { order: earlier.order, status: 201, replayed: true } : { order: earlier.order, paymentRequest: earlier.paymentRequest, status: 202, replayed: true };
    }
    // A directory listing, or a partner that is not trading, takes no new parcels (an id we do not know passes, as before).
    if (gymGate && deliveryMethod === 'gym_pickup') {
      const pickup = await gymGate.check(body.pickupGymId, GYM_PURPOSES.SHOP_PICKUP);
      if (!pickup.allowed && pickup.code !== 'gym_not_found') return gymRefusal(pickup);
    }
    // GYM_PARCELS: a gym that holds parcels, or whose owner can be asked to once this is paid.
    if (parcels?.enabled() && deliveryMethod === 'gym_pickup' && (await parcels.choice(body.pickupGymId)) === 'no') return { error: 'gym_no_parcels', status: 409 };
    // Reserving stock costs other customers: an unpaid order holds it until paid or expired, so one
    // buyer may not hold an unbounded number of them.
    if (paymentRequests) {
      const open = await shopOrders.filterAsync(o => o.buyerId === buyerId && o.status === 'pending' && o.paymentStatus === 'pending');
      if (open.length >= MAX_UNPAID_ORDERS) return { error: 'too_many_unpaid_orders', status: 429, limit: MAX_UNPAID_ORDERS };
    }
    const resolved = [];
    // Product stock is always the limit; a variant that keeps its own stock is a second limit on its units.
    const productStock = new Map();
    for (const { productId, variant, qty } of lines) {
      const product = await products.findByIdAsync(productId);
      if (!product || product.deletedAt || product.status !== 'active' || ['pending', 'rejected'].includes(product.approvalStatus)) return { error: 'product_not_found', status: 404, productId };
      // The vendor has hidden it: it is not sold, even by id.
      if ((product.visibility || 'visible') === 'hidden') return { error: 'product_not_found', status: 404, productId };
      if (!(await partnerGate.isOperational(product.vendorId))) return { error: 'product_not_found', status: 404, productId };
      // Hidden or suspended in moderation: it is not sold, even to someone with an old link.
      if (await publicGate.isBlocked('product', product.id) || await publicGate.isBlocked('vendor', product.vendorId)) return { error: 'product_not_found', status: 404, productId };
      // The vendor's account is suspended by an admin: refused with its own code so the app can say why.
      // Orders placed before the suspension are left as they are (see updateOrderStatus).
      if ((await accountSuspendedVendorIds([product.vendorId])).has(product.vendorId)) return { error: 'vendor_unavailable', status: 409, productId };
      const variants = Array.isArray(product.variants) ? product.variants.filter(v => v && typeof v === 'object') : [];
      const chosen = variant ? variants.find(v => v.name === variant) : null;
      if (variant && !chosen) return { error: 'variant_not_found', status: 404, productId };
      // Variants that keep their own stock must be chosen once the app can choose; plain labels (no stock) are optional.
      // With the stock ledger on, a product whose variants keep stock is always sold by variant: units taken
      // from the product alone would leave its count and its variants' counts apart (security review H1).
      if ((requireVariantChoice || ledgerOn()) && !variant && variants.some(v => typeof v.stock === 'number')) return { error: 'variant_required', status: 400, productId, variants: variants.map(v => v.name) };
      const variantTracked = Boolean(chosen && typeof chosen.stock === 'number');
      if (variantTracked && chosen.stock < qty) return { error: 'insufficient_stock', status: 409, productId };
      productStock.set(productId, (productStock.get(productId) || 0) + qty);
      if (Number(product.stock) < productStock.get(productId)) return { error: 'insufficient_stock', status: 409, productId: product.id };
      resolved.push({ product, qty, variant, variantTracked });
    }
    // Each line carries the commission at its vendor's rate today, so a later rate change never alters this order.
    const rates = new Map();
    for (const vendorId of new Set(resolved.map(({ product }) => product.vendorId).filter(Boolean))) {
      rates.set(vendorId, vendorCommissionPct(await users.findByIdAsync(vendorId)));
    }
    // PRICING PATH. Flag off: the seller's own price, exactly as before. Flag on: the effective price now
    // (shop-pricing.mjs: the lowest of price, discount price and a live approved flash sale, by this
    // server's clock). Either way the commission is worked out on the price charged (the vendor bears
    // any discount) and the line keeps that price for good: paying later, revival, refunds and
    // settlement all read the line, never the product.
    const pricedAt = now();
    const live = sales ? await flashSales.liveByProduct(resolved.map(r => r.product.id), pricedAt) : null;
    const pricedLines = resolved.map(r => (live ? priceBreakdown(r.product, live.get(r.product.id), pricedAt) : { priceTzs: priceOf(r.product), sale: null }));
    if (sales && expected.size) {
      const changed = [];
      for (const [i, { product, variant }] of resolved.entries()) {
        const e = expected.get(`${product.id}\u0000${variant || ''}`);
        if (e === undefined || e === pricedLines[i].priceTzs) continue;
        changed.push(await changedLine(product, variant, e === -1 ? null : e, pricedLines[i]));
      }
      if (changed.length) return priceChangedError(changed, resolved, pricedLines, expected);
    }
    const orderItems = resolved.map(({ product, qty, variant, variantTracked }, i) => {
      const priceTzs = pricedLines[i].priceTzs;
      const { commissionPct, commissionTzs, vendorPayoutTzs } = priceOrderLine({ priceTzs, qty, commissionPct: rates.get(product.vendorId) ?? VENDOR_COMMISSION_PCT.default });
      return {
        productId: product.id, vendorId: product.vendorId, name: product.name, qty, priceTzs, image: product.images?.[0] || null, commissionPct, commissionTzs, vendorPayoutTzs,
        ...(variant ? { variant, ...(variantTracked ? { variantStockReserved: true } : {}) } : {}),
        // Which flash sale set this line's price (flag on, sale live when priced).
        ...(pricedLines[i].sale ? { flashSaleId: pricedLines[i].sale.id } : {}),
      };
    });
    const totalTzs = orderItems.reduce((sum, item) => sum + item.priceTzs * item.qty, 0);
    if (totalTzs > MAX_ORDER_TOTAL_TZS) return { error: 'order_too_large', status: 400, maxTzs: MAX_ORDER_TOTAL_TZS };
    const placedAt = now();
    const at = placedAt.toISOString();
    const free = totalTzs === 0 || !paymentRequests;
    const orderId = makeId('ord');
    const order = {
      id: orderId, buyerId, buyerRole, items: orderItems, totalTzs, status: 'pending', deliveryMethod,
      pickupGymId: deliveryMethod === 'gym_pickup' ? body.pickupGymId : null,
      deliveryAddress: deliveryMethod === 'home_delivery' ? body.deliveryAddress : null,
      paymentMethod, paymentStatus: free ? 'paid' : 'pending', paymentReference: body.paymentReference || null,
      timeline: [{ status: 'pending', at }], note: body?.note || null, settlementStatus: 'pending',
      // One fulfilment per vendor: each vendor moves only their own.
      fulfilments: [...new Set(orderItems.map(item => item.vendorId).filter(Boolean))].map(vendorId => ({ vendorId, status: 'pending', timeline: [{ status: 'pending', at }], updatedAt: at })),
      reservationExpiresAt: free ? null : new Date(+placedAt + reservationTtlMinutes * 60_000).toISOString(),
      // S6: an order with nothing to pay is paid when it is placed (vendor reports date app sales by paidAt).
      ...(free ? { paidAt: at } : {}),
      createdAt: at, updatedAt: at,
    };
    // Stock stays reserved while the payment is confirmed.
    const paymentRequest = free ? null : {
      id: makeId('pay'), memberId: buyerId, orderId, amountTzs: totalTzs, currency: 'TZS',
      status: 'pending', provider: 'admin_approved', reference: body.paymentReference || null,
      requestedAt: at, decidedAt: null, decidedBy: null, note: null,
    };
    const placed = await orderStore.placeOrder({
      order,
      lines: resolved.map(({ product, qty, variant, variantTracked }, i) => ({
        productId: product.id, variant, variantTracked, qty, priceTzs: Number(product.priceTzs || 0), discountPriceTzs: Number(product.discountPriceTzs || 0),
        // Flag on: under the stock lock the store re-reads the live sale; a different one (window closed,
        // a sale started or was ended) → price_changed and nothing is reserved.
        ...(sales ? { checkSale: true, flashSaleId: pricedLines[i].sale?.id ?? null } : {}),
      })),
      paymentRequest,
      idempotency: key ? { key: String(key), fingerprint } : null,
    });
    if (placed.error === 'price_changed' && sales) {
      // The price moved between pricing and the stock lock: say which lines and what they cost now.
      const at = now();
      const fresh = await Promise.all(resolved.map(async r => (await products.findByIdAsync(r.product.id)) || r.product));
      const liveNow = await flashSales.liveByProduct(fresh.map(p => p.id), at);
      const changed = [];
      for (const [i, product] of fresh.entries()) {
        const current = priceBreakdown(product, liveNow.get(product.id), at);
        if (current.priceTzs === pricedLines[i].priceTzs && product.id !== placed.productId) continue;
        const e = expected.get(`${product.id}\u0000${resolved[i].variant || ''}`);
        changed.push(await changedLine(product, resolved[i].variant, e === undefined || e === -1 ? null : e, current, at));
      }
      return priceChangedError(changed, resolved, null, expected, fresh, liveNow, at);
    }
    if (placed.error) return { error: placed.error, status: placed.status, productId: placed.productId };
    if (placed.replayed) return placed.order.paymentStatus === 'paid' ? { order: placed.order, status: 201, replayed: true } : { order: placed.order, paymentRequest: placed.paymentRequest, status: 202, replayed: true };
    await afterStockMoved(lines.map(l => l.productId));
    if (free) {
      await orderPaid(placed.order);
      return { order: placed.order, status: 201 };
    }
    return { order: placed.order, paymentRequest: placed.paymentRequest, status: 202 };
  }

  async function orderPaid(order) {
    // Bookkeeping for vendor profit reports: each line's cost as it is now. A side table only;
    // the order, its prices, commission and settlement are untouched. Never fails the payment.
    if (stockLedger) {
      try { await stockLedger.snapshotOrderCosts(order); } catch (err) { console.warn('[shop] order line costs not recorded:', order?.id, err?.message); }
    }
    try { await onOrderPaid(order); } catch (err) { console.warn('[shop] order not credited to a promotion:', err?.message); }
    try { await onVendorCustomerOrder(order); } catch (err) { console.warn('[shop] app customer not recorded:', order?.id, err?.message); }
    try { await onVendorOrderInvoices(order); } catch (err) { console.warn('[shop] vendor invoices not numbered:', order?.id, err?.message); }
    // Without its parcels the order still goes the old way: the seller marks it ready and delivered.
    try { await parcels?.orderPaid(order); } catch (err) { console.warn('[shop] pickup parcels not made:', order?.id, err?.message); }
    for (const vendorId of new Set((order.items || []).map(item => item.vendorId))) await notifyVendor(vendorId, 'new_order', { orderId: order.id });
    await notify(order.buyerId, 'payment_received', { orderId: order.id, totalTzs: order.totalTzs });
  }

  /**
   * Raise the refund for money held for an order. It is never more than was confirmed. A failure is
   * recorded (audit `shop_refund_not_raised`), never only logged: the order stays `refund_pending`,
   * which the reconciliation report lists and `raiseMissingRefund` retries.
   */
  async function raiseRefund(order, { reasonCode, actorId, role }) {
    const fail = async (error) => {
      console.error('[shop] refund not raised:', order.id, error);
      try {
        await auditLog.insertAsync({ id: randomUUID(), at: nowIso(), actor: actorId || 'system', action: 'shop_refund_not_raised', target: order.id, before: null, after: { reasonCode, error: String(error).slice(0, 300) } });
      } catch (auditErr) { console.error('[shop] refund failure not recorded:', auditErr?.message); }
      return null;
    };
    try {
      let amountTzs = Number(order.totalTzs);
      if (paymentRequests) {
        const confirmed = (await paymentRequests.filterAsync(p => p.orderId === order.id && p.status === 'approved')).reduce((sum, p) => sum + Number(p.amountTzs || 0), 0);
        if (confirmed > 0 && confirmed < amountTzs) {
          await auditLog.insertAsync({ id: randomUUID(), at: nowIso(), actor: 'system', action: 'shop_refund_amount_capped', target: order.id, before: { totalTzs: amountTzs }, after: { confirmedTzs: confirmed } });
          amountTzs = confirmed;
        }
      }
      return await onRefundDue({ order, amountTzs, reasonCode, actorId, role });
    } catch (err) {
      return fail(err?.message || err);
    }
  }

  /** Staff: retry the refund of an order that is owed money and has none raised. Safe to repeat. */
  async function raiseMissingRefund({ orderId, actorId }) {
    const order = await shopOrders.findByIdAsync(orderId);
    if (!order) return { error: 'order_not_found', status: 404 };
    if (order.paymentStatus !== 'refund_pending') return { error: 'no_refund_owed', status: 409, paymentStatus: order.paymentStatus };
    const refund = await raiseRefund(order, { reasonCode: 'payment_error', actorId, role: 'admin' });
    if (!refund) return { error: 'refund_not_raised', status: 502 };
    await auditLog.insertAsync({ id: randomUUID(), at: nowIso(), actor: actorId, action: 'shop_refund_retried', target: orderId, before: null, after: { refundId: refund.id } });
    return { refund };
  }

  /**
   * Staff: an order whose payment was confirmed but which was never marked paid (the confirmation
   * was recorded and the system stopped before the order was updated). Re-applies it; safe to repeat.
   */
  async function repairOrderPayment({ orderId, actorId }) {
    const order = await shopOrders.findByIdAsync(orderId);
    if (!order) return { error: 'order_not_found', status: 404 };
    if (order.paymentStatus === 'paid') return { order, unchanged: true };
    const approved = paymentRequests ? await paymentRequests.filterAsync(p => p.orderId === orderId && p.status === 'approved') : [];
    if (!approved.length) return { error: 'no_confirmed_payment', status: 409 };
    await applyPaymentToOrder(orderId, 'approved');
    await auditLog.insertAsync({ id: randomUUID(), at: nowIso(), actor: actorId, action: 'shop_order_payment_repaired', target: orderId, before: { paymentStatus: order.paymentStatus, status: order.status }, after: null });
    return { order: await shopOrders.findByIdAsync(orderId) };
  }

  /** Before a shop order's payment is confirmed: is this payment for this order, in this amount? */
  async function checkOrderPayment(request, { amountTzs = null } = {}) {
    const order = await shopOrders.findByIdAsync(request.orderId);
    if (!order) return { error: 'order_not_found', status: 409 };
    if (order.buyerId !== request.memberId) return { error: 'order_buyer_mismatch', status: 409 };
    if ((request.currency || 'TZS') !== 'TZS') return { error: 'currency_mismatch', status: 409 };
    if (Number(request.amountTzs) !== Number(order.totalTzs)) return { error: 'order_amount_mismatch', status: 409, expectedTzs: Number(order.totalTzs) };
    if (amountTzs != null && Number(amountTzs) !== Number(request.amountTzs)) return { error: 'amount_mismatch', status: 409, expectedTzs: Number(request.amountTzs) };
    return null;
  }

  /** Before a mobile-money prompt goes out for a shop order: the same checks, and the order must still be waiting for this payment. */
  async function checkOrderPrompt(request) {
    const problem = await checkOrderPayment(request);
    if (problem) return problem;
    const order = await shopOrders.findByIdAsync(request.orderId);
    const lapsed = order.reservationExpiresAt && +new Date(order.reservationExpiresAt) <= +now();
    if (order.status !== 'pending' || order.paymentStatus !== 'pending' || lapsed) return { error: 'order_not_payable', status: 409, orderStatus: order.status };
    return null;
  }

  /**
   * The patch that cancels an order as it stands (locked): its own timeline entry, every vendor's part
   * cancelled with the same entry. `extra` carries the payment status the cancellation leaves behind.
   */
  const cancellationPatch = (entry, at, extra = {}, actorId = null) => (current) => {
    const own = fulfilmentsOf(current);
    return {
      ...extra,
      timeline: [...(Array.isArray(current.timeline) ? current.timeline : []), entry],
      ...(own.length ? { fulfilments: own.map(f => ({ ...f, status: 'cancelled', timeline: [...(f.timeline || []), { ...entry, ...(actorId ? { actorId } : {}) }], updatedAt: at })) } : {}),
      updatedAt: at,
    };
  };

  /**
   * An order's payment was decided (admin approval of its payment request).
   * Approved: the order is paid and the vendors hear about it. Rejected or
   * cancelled: the order is cancelled and its stock released.
   */
  async function applyPaymentToOrder(orderId, status) {
    const order = await shopOrders.findByIdAsync(orderId);
    if (!order || order.paymentStatus === 'paid') return;
    const at = nowIso();
    if (status === 'approved') {
      const paid = await orderStore.markPaid(orderId);
      if (paid.outcome === 'paid') { await orderPaid(paid.order); return; }
      if (paid.outcome !== 'cancelled') return;
      // The money arrived after the order was cancelled or its reservation lapsed. If it lapsed on its
      // own (expiry or an unconfirmed payment) the order is revived when its stock can be taken again;
      // if a person cancelled it, or the stock has gone, the payment is owed back, once.
      const entries = Array.isArray(paid.order.timeline) ? paid.order.timeline : [];
      const cancelledBy = [...entries].reverse().find(e => e.status === 'cancelled')?.by;
      const byPerson = ['buyer', 'vendor', 'admin'].includes(cancelledBy);
      let revivedReason = byPerson ? 'cancelled_by_person' : null;
      if (!byPerson) {
        const entry = { status: 'pending', at, by: 'system', reason: 'revived_after_late_payment' };
        const revived = await orderStore.reviveOrder(orderId, {
          // Every vendor's part starts again from the beginning.
          patch: (current) => ({
            timeline: [...(Array.isArray(current.timeline) ? current.timeline : []), entry],
            ...(fulfilmentsOf(current).length ? { fulfilments: fulfilmentsOf(current).map(f => ({ ...f, status: 'pending', timeline: [...(f.timeline || []), entry], updatedAt: at })) } : {}),
          }),
        });
        if (revived.revived) {
          await auditLog.insertAsync({ id: randomUUID(), at, actor: 'system', action: 'shop_order_revived_after_late_payment', target: orderId, before: { status: 'cancelled', paymentStatus: paid.order.paymentStatus }, after: { status: 'pending', paymentStatus: 'paid' } });
          await afterStockMoved(productIdsOf(revived.order));
          await orderPaid(revived.order);
          return;
        }
        revivedReason = revived.reason;
        if (revived.reason === 'not_revivable' && revived.order?.status !== 'cancelled') return; // someone else handled it
      }
      const late = await orderStore.markLatePayment(orderId);
      if (!late.marked) return;
      await auditLog.insertAsync({ id: randomUUID(), at, actor: 'system', action: 'shop_order_payment_after_cancellation', target: orderId, before: { status: 'cancelled', paymentStatus: paid.order.paymentStatus }, after: { paymentStatus: 'refund_pending', amountTzs: order.totalTzs, reason: revivedReason } });
      await raiseRefund(late.order, { reasonCode: 'payment_error', actorId: 'system', role: 'system' });
      await notify(order.buyerId, 'order_payment_refund_due', { orderId, totalTzs: order.totalTzs });
      return;
    }
    if (!['rejected', 'cancelled'].includes(status)) return;
    const out = await orderStore.cancelAndRelease(orderId, {
      patch: cancellationPatch({ status: 'cancelled', at, by: 'system', reason: 'payment_not_confirmed' }, at, { paymentStatus: 'failed' }),
      paymentStatuses: ['pending', 'failed', 'cancelled', null],
    });
    if (!out.changed) return;
    if (out.released) await afterStockMoved(productIdsOf(order));
    await notify(order.buyerId, 'order_cancelled', { orderId, reason: 'payment_not_confirmed' });
  }

  /**
   * Cancel unpaid orders whose reservation has lapsed and give their stock back.
   * Safe to run repeatedly and from several servers: each order is cancelled once.
   * A payment that arrives later is handled as a late payment (refund owed).
   */
  async function expireStaleReservations({ limit = 100 } = {}) {
    const due = await orderStore.findExpired({ before: now(), limit });
    let expired = 0;
    for (const order of due) {
      const at = nowIso();
      const out = await orderStore.cancelAndRelease(order.id, {
        patch: cancellationPatch({ status: 'cancelled', at, by: 'system', reason: 'reservation_expired' }, at, { paymentStatus: 'failed' }),
        fromStatuses: ['pending'], paymentStatuses: ['pending'],
      });
      if (!out.changed) continue;
      expired += 1;
      if (out.released) await afterStockMoved(productIdsOf(order));
      if (paymentRequests) {
        for (const r of await paymentRequests.filterAsync(p => p.orderId === order.id && p.status === 'pending')) {
          await paymentRequests.updateByIdAsync(r.id, { status: 'cancelled', decidedAt: at, decidedBy: 'system' });
        }
      }
      await auditLog.insertAsync({ id: randomUUID(), at, actor: 'system', action: 'shop_order_reservation_expired', target: order.id, before: { status: 'pending', paymentStatus: 'pending' }, after: { status: 'cancelled', paymentStatus: 'failed' } });
      await notify(order.buyerId, 'order_cancelled', { orderId: order.id, reason: 'reservation_expired' });
    }
    return { due: due.length, expired };
  }
  async function myOrders(buyerId) {
    // The pending payment request of each order (one read for the buyer), so the app can pay without scanning /me/payments.
    const open = new Map();
    if (paymentRequests) {
      const own = typeof paymentRequests.filterByColumnAsync === 'function'
        ? await paymentRequests.filterByColumnAsync('memberId', buyerId)
        : await paymentRequests.filterAsync(p => p.memberId === buyerId);
      for (const p of own) if (p.orderId && p.status === 'pending' && !open.has(p.orderId)) open.set(p.orderId, p.id);
    }
    return (await shopOrders.filterAsync(order => order.buyerId === buyerId))
      .sort((a, b) => +new Date(b.createdAt || 0) - +new Date(a.createdAt || 0))
      // Whether the buyer can still cancel it themselves (before it is on its way).
      .map(order => ({ ...buyerOrderView(order), canCancel: CANCELLABLE.has(order.status), paymentRequestId: open.get(order.id) ?? null }));
  }
  /**
   * Every order with a line naming this vendor, newest first (one indexed query in Postgres).
   * Lines without a vendorId (older rows) are not this vendor's to see (plan §3), so they are not
   * looked up through product ownership any more.
   */
  async function ordersOfVendor(vendorId) {
    return orderStore.ordersForVendor(vendorId);
  }

  /** The vendors an order has lines from; lines without a vendor are resolved through their product. */
  async function vendorsOfOrder(order) {
    const ids = new Set();
    for (const item of order.items || []) {
      if (item.vendorId) { ids.add(item.vendorId); continue; }
      const product = item.productId ? await products.findByIdAsync(item.productId) : null;
      if (product?.vendorId) ids.add(product.vendorId);
    }
    return [...ids];
  }

  /** Rows by id: one IN query when the collection has it, else one lookup per id (memory collections). */
  async function rowsById(collection, ids) {
    const wanted = [...new Set(ids.filter(Boolean).map(String))];
    if (!collection || !wanted.length) return new Map();
    const rows = typeof collection.filterByColumnInAsync === 'function'
      ? await collection.filterByColumnInAsync('id', wanted)
      : await Promise.all(wanted.map(id => collection.findByIdAsync(id)));
    return new Map(rows.filter(Boolean).map(row => [row.id, row]));
  }

  /**
   * What a vendor may see of orders (plan §3, allowlist in src/shared/vendor-order-view.mjs): their
   * own lines and subtotal, their own fulfilment's status and timeline, the buyer as a vendor-scoped
   * customerId + display name, the pickup gym's name; the delivery address while their part is open
   * and paid and 7 days after delivery; the buyer's phone too with VENDOR_ORDER_BUYER_CONTACT.
   * Commission and payout per line only when `seesMoney` (Q-5).
   */
  async function vendorViews(orders, vendorId, { seesMoney = false } = {}) {
    if (!orders.length) return [];
    const [buyers, pickupGyms, refs] = await Promise.all([
      rowsById(users, orders.map(o => o.buyerId)),
      rowsById(gyms, orders.map(o => o.pickupGymId)),
      buyerRefs.refsFor(vendorId, orders.map(o => o.buyerId)),
    ]);
    const contactOn = buyerContactOn(), at = now();
    // S4 (contract check #224): true only when a customer record exists, so the client's link opens.
    const linked = customersOn() && typeof buyerRefs.linkedCustomerIds === 'function'
      ? await buyerRefs.linkedCustomerIds(vendorId, [...refs.values()]) : new Set();
    const held = parcels ? await parcels.heldFor(vendorId, orders.filter(o => o.deliveryMethod === 'gym_pickup').map(o => o.id)) : new Map();
    return orders.map(order => vendorOrderView(order, vendorId, {
      gymConfirms: held.has(order.id), gymWaiting: held.get(order.id) === 'waiting',
      customerId: refs.get(String(order.buyerId)) ?? null, buyer: buyers.get(order.buyerId) || null,
      customerLinked: linked.has(refs.get(String(order.buyerId))),
      // No account row any more = the buyer deleted their account (account deletion removes the User row).
      buyerForgotten: !!order.buyerId && !buyers.has(order.buyerId),
      gym: pickupGyms.get(order.pickupGymId) || null, seesMoney, contactOn, now: at,
    }));
  }
  async function vendorOrders(vendorId, { seesMoney = false } = {}) {
    return vendorViews(await ordersOfVendor(vendorId), vendorId, { seesMoney });
  }
  /**
   * One page of a vendor's orders, newest first (createdAt desc, id desc). `limit` 1–200 (default 50;
   * larger is capped at 200), `cursor` = the nextCursor of the previous page.
   * `counts` (UAT D2): tab counts over ALL of the vendor's orders, not this page (rules: orderTab).
   * → { orders, nextCursor|null, counts } | { error: invalid_limit | invalid_cursor, status: 400 }
   */
  async function vendorOrdersPage(vendorId, { limit, cursor, seesMoney = false, buyerId = null } = {}) {
    let size = ORDERS_PAGE_DEFAULT;
    if (limit !== undefined && limit !== null && limit !== '') {
      const n = Number(limit);
      if (!Number.isInteger(n) || n < 1) return { error: 'invalid_limit', status: 400 };
      size = Math.min(n, ORDERS_PAGE_MAX);
    }
    let after = null;
    if (cursor !== undefined && cursor !== null && cursor !== '') {
      after = decodeOrderCursor(cursor);
      if (!after) return { error: 'invalid_cursor', status: 400 };
    }
    const [rows, counts] = await Promise.all([
      orderStore.ordersForVendor(vendorId, { limit: size + 1, after, buyerId }),
      orderStore.countsForVendor(vendorId, { buyerId }),
    ]);
    const page = rows.slice(0, size);
    return {
      orders: await vendorViews(page, vendorId, { seesMoney }),
      nextCursor: rows.length > size ? encodeOrderCursor(page[page.length - 1]) : null,
      counts,
    };
  }
  /** One order as its vendor sees it; 404 when it has no line of theirs (another vendor's order looks absent). */
  async function vendorOrder(vendorId, orderId, { seesMoney = false } = {}) {
    const order = orderId ? await shopOrders.findByIdAsync(String(orderId)) : null;
    if (!order || !ownLines(order, vendorId).length) return { error: 'order_not_found', status: 404 };
    return { order: (await vendorViews([order], vendorId, { seesMoney }))[0] };
  }

  /**
   * Move one vendor's fulfilment of an order to `status`.
   * - A vendor (or their staff) moves only their own fulfilment, and never while suspended.
   *   Suspending a vendor's account does not cancel their open orders: an unpaid one keeps its
   *   reservation until it is paid or expires, a paid one waits; an admin may move or cancel either
   *   (cancelling a paid one raises the refund as usual).
   * - An admin (FitFlex) names the vendor when the order has several; every move follows the same matrix.
   * - The move is decided under the order's row lock, so two requests cannot both win.
   * - GYM_PARCELS: for a parcel a gym holds, `ready_for_pickup` and `delivered` are the gym's to say (actorRole 'gym',
   *   passed only by gym-parcel-service, never from a request). FitFlex may still do either.
   */
  async function updateOrderStatus({ orderId, status, actorId, actorRole = 'vendor', vendorId = null, reason = null, seesMoney = false }) {
    if (!ORDER_STATUSES.has(status)) return { error: 'invalid_status', status: 400 };
    const order = await shopOrders.findByIdAsync(orderId);
    if (!order) return { error: 'order_not_found', status: 404 };
    const isGym = actorRole === 'gym';
    if (isGym && !GYM_ONLY_STATUSES.has(status)) return { error: 'invalid_status', status: 400 };
    const isAdmin = actorRole === 'admin' || isGym; // names the seller, and is not the seller
    const role = isGym ? 'gym' : isAdmin ? 'admin' : 'vendor';
    const vendors = await vendorsOfOrder(order);
    let target;
    if (!isAdmin) {
      // A vendor (or their staff) acts only on orders they can see: a line that names them (S2). Lines
      // without a vendorId are resolved through product ownership for FitFlex admins only. An order with
      // no line of theirs looks absent, as on GET /vendor/orders/:id.
      if (!ownLines(order, actorId).length) return { error: 'order_not_found', status: 404 };
      const vendor = await users.findByIdAsync(actorId);
      if (vendor?.accountStatus === 'suspended') return { error: 'vendor_suspended', status: 403 };
      target = actorId;
      if (parcels && order.deliveryMethod === 'gym_pickup' && (GYM_ONLY_STATUSES.has(canonicalStatus(status)) || status === 'dispatched')) {
        const held = (await parcels.heldFor(target, [orderId])).get(orderId);
        if (held === 'waiting') return { error: 'gym_not_accepted', status: 409 };
        if (held && status !== 'dispatched') return { error: 'gym_confirms_pickup', status: 409 };
      }
    } else if (vendorId) {
      if (!vendors.includes(vendorId)) return { error: 'vendor_not_in_order', status: 404 };
      target = vendorId;
    } else if (vendors.length === 1) {
      target = vendors[0];
    } else if (status !== 'cancelled') {
      return { error: 'vendor_required', status: 400, vendors };
    }
    // An order cancelled meanwhile (whole order, this vendor's part, or its money owed back / refunded) is
    // answered as cancelled before the payment check, so the vendor is not told to wait for a payment.
    // Cancelling again stays a no-op (handled by cancelOrder).
    if (status !== 'cancelled' && cancelledFor(order, target, vendors)) return { error: 'order_cancelled', status: 409 };
    // Vendors fulfil paid orders only; an unpaid order can only be cancelled.
    if (order.paymentStatus && order.paymentStatus !== 'paid' && status !== 'cancelled') return { error: 'order_not_paid', status: 409 };
    if (status === 'cancelled') {
      // Several vendors: cancelling one vendor's part would need a partial refund, which is a financial
      // decision of its own. A vendor cannot do it alone; FitFlex cancels the whole order.
      if (!isAdmin && vendors.length > 1) return { error: 'multi_vendor_cancel_requires_admin', status: 409 };
      const cancelled = await cancelOrder(order, { actorId, role: isAdmin ? 'admin' : 'vendor', reasonCode: isAdmin ? 'cancelled_by_fitflex' : 'vendor_cancelled', note: reason });
      // A vendor gets the order as they see it, not the buyer's details (the route sends only `order`;
      // `refund` stays for the server's own callers).
      if (isAdmin || cancelled.error) return cancelled;
      return { ...cancelled, order: (await vendorViews([cancelled.order], target, { seesMoney }))[0] };
    }
    if (order.status === 'cancelled') return { error: 'order_cancelled', status: 409 };
    const at = nowIso();
    const result = await orderStore.updateWithLock(orderId, (current) => {
      if (cancelledFor(current, target, vendors)) return { error: 'order_cancelled', status: 409 };
      if (current.paymentStatus && current.paymentStatus !== 'paid') return { error: 'order_not_paid', status: 409 };
      const all = fulfilmentsOf(current, vendors);
      const mine = all.find(f => f.vendorId === target);
      if (!mine) return isAdmin ? { error: 'order_not_owned_by_vendor', status: 403 } : { error: 'order_not_found', status: 404 };
      const decision = decideTransition({ from: mine.status, to: status, deliveryMethod: current.deliveryMethod });
      if (!decision.ok) {
        return { error: decision.error === 'status_is_final' ? 'order_status_final' : 'invalid_transition', status: 409, from: canonicalStatus(mine.status), to: status, allowed: decision.allowed };
      }
      if (decision.noop) return { value: { noop: true, from: mine.status, to: mine.status } };
      const entry = { status: decision.store, at, by: role, actorId, ...(reason ? { reason: String(reason).slice(0, 300) } : {}) };
      const nextAll = all.map(f => (f.vendorId === target ? { ...f, status: decision.store, timeline: [...(f.timeline || []), entry], updatedAt: at } : f));
      return {
        patch: {
          fulfilments: nextAll,
          status: combinedStatus(nextAll),
          // The order's own timeline keeps one entry per move, with the vendor it concerns.
          timeline: [...(Array.isArray(current.timeline) ? current.timeline : []), { status: decision.store, at, vendorId: target }],
          updatedAt: at,
        },
        value: { from: mine.status, to: decision.store },
      };
    });
    if (result.error) return result;
    if (result.value?.noop) return { order: isAdmin ? result.order : (await vendorViews([result.order], target, { seesMoney }))[0], unchanged: true };
    const { from, to } = result.value;
    await auditLog.insertAsync({
      id: randomUUID(), at, actor: actorId, action: `shop_order_${to}`, target: orderId,
      before: { status: from, vendorId: target }, after: { status: to, vendorId: target, actorRole: role, ...(reason ? { reason: String(reason).slice(0, 300) } : {}) },
    });
    await notify(order.buyerId, `order_${to}`, { orderId, vendorId: target });
    if (to === 'dispatched' && order.deliveryMethod === 'gym_pickup') {
      try { await parcels?.onTheWay({ orderId, vendorId: target }); } catch (err) { console.warn('[shop] gym not told of a parcel:', orderId, err?.message); }
    }
    return { order: isAdmin ? result.order : (await vendorViews([result.order], target, { seesMoney }))[0] };
  }

  /** The order, or `vendorId`'s part of it, is cancelled, or its money is owed back or was refunded. */
  function cancelledFor(order, vendorId, vendors = []) {
    if (order.status === 'cancelled' || ['refund_pending', 'refunded'].includes(order.paymentStatus)) return true;
    const own = vendorId ? fulfilmentsOf(order, vendors).find(f => f.vendorId === vendorId) : null;
    return own?.status === 'cancelled';
  }

  // An order can be cancelled until it is on its way: once dispatched, ready
  // for pickup or delivered it is a return, handled under the vendor's policy.
  const CANCELLABLE = new Set(['pending', 'confirmed', 'accepted', 'processing', 'packed']);

  /**
   * Cancel an order: release its stock, withdraw a payment still waiting, and
   * raise a refund when it was already paid.
   */
  async function cancelOrder(order, { actorId, role, reasonCode, note = null }) {
    if (order.status === 'cancelled') return { order };
    if (['delivered', 'fulfilled'].includes(order.status)) return { error: 'order_already_delivered', status: 409 };
    if (role === 'buyer' && !CANCELLABLE.has(order.status)) return { error: 'order_already_dispatched', status: 409 };
    const at = nowIso();
    const reason = note ? String(note).slice(0, 300) : null;
    // The state change and the stock release are one atomic step; only the request that wins it carries on.
    const wasPaid = order.paymentStatus === 'paid' && Number(order.totalTzs) > 0;
    const result = await orderStore.cancelAndRelease(order.id, {
      patch: cancellationPatch(
        { status: 'cancelled', at, by: role, ...(reason ? { reason } : {}) }, at,
        { paymentStatus: wasPaid ? 'refund_pending' : order.paymentStatus === 'pending' ? 'cancelled' : order.paymentStatus }, actorId,
      ),
      // Judged on the order as it is when locked, not as it was read: a vendor may have dispatched meanwhile.
      refuseIf: (current) => {
        if (['delivered', 'fulfilled'].includes(current.status)) return { error: 'order_already_delivered', status: 409 };
        const own = fulfilmentsOf(current);
        // One vendor's part is already with the customer: a whole-order cancel and refund would be wrong.
        if (anyAtLeast(own, 'delivered')) return { error: 'order_partly_delivered', status: 409 };
        if (role === 'buyer' && (!CANCELLABLE.has(current.status) || anyAtLeast(own, 'dispatched'))) return { error: 'order_already_dispatched', status: 409 };
        return null;
      },
      paymentStatuses: [order.paymentStatus ?? null],
    });
    if (result.error) return result;
    if (!result.changed) {
      if (result.reason === 'already_cancelled') return { order: result.order };
      return { error: 'order_changed', status: 409 };
    }
    const updated = result.order;
    if (result.released) await afterStockMoved(productIdsOf(order));
    if (order.paymentStatus === 'pending' && paymentRequests) {
      for (const r of await paymentRequests.filterAsync(p => p.orderId === order.id && p.status === 'pending')) {
        await paymentRequests.updateByIdAsync(r.id, { status: 'cancelled', decidedAt: at, decidedBy: actorId });
      }
    }
    const paymentStatus = updated.paymentStatus;
    try { await onOrderCancelled(order); } catch (err) { console.warn('[shop] cancelled order not taken back from a promotion:', err?.message); }
    await auditLog.insertAsync({ id: randomUUID(), at, actor: actorId, action: `shop_order_cancelled_by_${role}`, target: order.id, before: { status: order.status, paymentStatus: order.paymentStatus }, after: { status: 'cancelled', paymentStatus } });
    let refund = null;
    if (wasPaid) refund = await raiseRefund(updated, { reasonCode, actorId, role });
    if (role === 'buyer') {
      for (const vendorId of new Set((order.items || []).map(item => item.vendorId).filter(Boolean))) await notifyVendor(vendorId, 'order_cancelled', { orderId: order.id, by: 'buyer' });
    } else {
      await notify(order.buyerId, 'order_cancelled', { orderId: order.id, by: role });
    }
    return { order: updated, refund };
  }

  /** Buyer: cancel my order before it is dispatched or ready for pickup. A paid one is refunded in full. */
  async function buyerCancelOrder({ buyerId, orderId }) {
    const order = await shopOrders.findByIdAsync(orderId);
    if (!order || order.buyerId !== buyerId) return { error: 'order_not_found', status: 404 };
    if (order.status === 'cancelled') return { error: 'order_cancelled', status: 409 };
    const result = await cancelOrder(order, { actorId: buyerId, role: 'buyer', reasonCode: 'member_cancelled' });
    return result.order ? { ...result, order: buyerOrderView(result.order) } : result;
  }

  /** The refund for a cancelled order was sent. Only an order that was owed it becomes refunded. */
  async function markOrderRefunded(orderId) {
    const order = await shopOrders.findByIdAsync(orderId);
    if (!order) return null;
    if (order.paymentStatus === 'refunded') return order;
    const done = await updateIf(shopOrders, orderId, { paymentStatus: 'refund_pending' }, { paymentStatus: 'refunded', updatedAt: nowIso() });
    if (done) return done;
    // A refund was paid for an order that was not waiting for one: keep the books as they are and say so.
    await auditLog.insertAsync({ id: randomUUID(), at: nowIso(), actor: 'system', action: 'shop_refund_paid_unexpected_state', target: orderId, before: { paymentStatus: order.paymentStatus, status: order.status }, after: null });
    return order;
  }

  /**
   * Sales dashboard. todaySalesTzs (Q-3, S2): this vendor's own lines of the orders placed today (EAT
   * calendar day) that are paid — not cancelled, refunded or still unpaid — whatever their delivery
   * status. The other figures still count delivered, paid orders.
   * S6 (additive): each figure also comes as …NetTzs = what the vendor receives after FitFlex's
   * commission on the same orders (vendorShareOfOrder, read only: the order lines' commission and payout
   * as fixed when the order was placed; the payout engine is not involved), and each settlements[] row
   * carries netTzs.
   * Settled / pending (security review #275 M1, payout display): settled = this vendor's own share of the order is
   * on a paid statement (vendorPaidOrderIds), never the order-wide settlementStatus.
   */
  async function vendorPayments(vendorId) {
    const orders = await ordersOfVendor(vendorId);
    const delivered = orders.filter(order => order.paymentStatus === 'paid' && ['delivered', 'fulfilled'].includes(order.status));
    const value = order => ownLines(order, vendorId).reduce((sum, item) => sum + Number(item.priceTzs || 0) * Number(item.qty || 0), 0);
    const net = order => (ownLines(order, vendorId).length ? vendorShareOfOrder(order, vendorId).payoutTzs : 0);
    const current = now(), week = +current - 7 * 86400000, month = +current - 30 * 86400000;
    const today = eatDayBounds(eatDate(current));
    const placedToday = order => { const t = +new Date(order.createdAt); return t >= today.start && t < today.end; };
    const total = (rows, of = value) => rows.reduce((sum, order) => sum + of(order), 0);
    const paidToday = orders.filter(order => order.paymentStatus === 'paid' && order.status !== 'cancelled' && placedToday(order));
    const weekly = delivered.filter(order => +new Date(order.updatedAt || order.createdAt) >= week);
    const monthly = delivered.filter(order => +new Date(order.updatedAt || order.createdAt) >= month);
    const paidIds = vendorPaidOrderIds ? await vendorPaidOrderIds(vendorId) : null;
    const isSettled = order => (paidIds ? paidIds.has(order.id) : order.settlementStatus === 'settled');
    const pending = delivered.filter(order => !isSettled(order));
    const settled = delivered.filter(isSettled);
    return {
      todaySalesTzs: total(paidToday), weeklySalesTzs: total(weekly), monthlySalesTzs: total(monthly), pendingSettlementTzs: total(pending), settledPaymentsTzs: total(settled),
      todayNetTzs: total(paidToday, net), weeklyNetTzs: total(weekly, net), monthlyNetTzs: total(monthly, net), pendingSettlementNetTzs: total(pending, net), settledNetTzs: total(settled, net),
      settlements: delivered.map(order => ({ orderId: order.id, amountTzs: value(order), netTzs: net(order), status: paidIds ? (isSettled(order) ? 'settled' : 'pending') : order.settlementStatus || 'pending', at: order.updatedAt || order.createdAt })),
    };
  }
  /**
   * GET /vendor/payments/statement. S6: written with the shared CSV helper — UTF-8 with a BOM, CRLF,
   * formula-injection safe. Same header and columns as before.
   */
  async function vendorStatement(vendorId) {
    const rows = [];
    // As on the dashboard: settled means this vendor's share sits on a paid statement. The
    // order-wide settlementStatus turns 'settled' as soon as any vendor on the order is paid.
    const paidIds = vendorPaidOrderIds ? await vendorPaidOrderIds(vendorId) : null;
    for (const order of await ordersOfVendor(vendorId)) {
      const amount = ownLines(order, vendorId).reduce((sum, item) => sum + Number(item.priceTzs || 0) * Number(item.qty || 0), 0);
      const at = order.updatedAt || order.createdAt;
      const settlement = paidIds ? (paidIds.has(order.id) ? 'settled' : 'pending') : order.settlementStatus || 'pending';
      rows.push([order.id, amount, order.status, order.paymentStatus || 'unknown', settlement, at instanceof Date ? at.toISOString() : at]);
    }
    return csvDocument(['order_id', 'amount_tzs', 'order_status', 'payment_status', 'settlement_status', 'date'], rows);
  }

  async function sendEnquiry({ buyerId, body }) {
    const product = body?.productId ? await products.findByIdAsync(body.productId) : null;
    const vendorId = body?.vendorId || product?.vendorId;
    if (!vendorId) return { error: 'vendor_required', status: 400 };
    if (!String(body?.message || '').trim()) return { error: 'message_required', status: 400 };
    const at = nowIso();
    const enquiry = await marketplaceEnquiries.insertAsync({ id: makeId('enq'), buyerId, vendorId, productId: body.productId || null, subject: body.subject || null, status: 'open', messages: [{ senderId: buyerId, senderRole: 'customer', message: body.message.trim(), at }], createdAt: at, updatedAt: at });
    await notifyVendor(vendorId, 'new_customer_enquiry', { enquiryId: enquiry.id });
    return { enquiry, status: 201 };
  }
  async function vendorEnquiries({ vendorId, search }) {
    let rows = await marketplaceEnquiries.filterAsync(enquiry => enquiry.vendorId === vendorId);
    const query = String(search || '').trim().toLowerCase();
    if (query) rows = rows.filter(enquiry => [enquiry.subject, ...(enquiry.messages || []).map(item => item.message)].some(value => String(value || '').toLowerCase().includes(query)));
    return rows.sort((a, b) => +new Date(b.updatedAt || 0) - +new Date(a.updatedAt || 0));
  }
  async function replyEnquiry({ vendorId, enquiryId, message }) {
    const enquiry = await marketplaceEnquiries.findByIdAsync(enquiryId);
    if (!enquiry) return { error: 'enquiry_not_found', status: 404 };
    if (enquiry.vendorId !== vendorId) return { error: 'not_your_enquiry', status: 403 };
    if (!String(message || '').trim()) return { error: 'message_required', status: 400 };
    const messages = [...(enquiry.messages || []), { senderId: vendorId, senderRole: 'vendor', message: message.trim(), at: nowIso() }];
    const updated = await marketplaceEnquiries.updateByIdAsync(enquiryId, { messages, status: 'open', updatedAt: nowIso() });
    await notify(enquiry.buyerId, 'vendor_enquiry_reply', { enquiryId });
    return { enquiry: updated };
  }
  async function resolveEnquiry({ vendorId, enquiryId }) {
    const enquiry = await marketplaceEnquiries.findByIdAsync(enquiryId);
    if (!enquiry) return { error: 'enquiry_not_found', status: 404 };
    if (enquiry.vendorId !== vendorId) return { error: 'not_your_enquiry', status: 403 };
    return { enquiry: await marketplaceEnquiries.updateByIdAsync(enquiryId, { status: 'resolved', updatedAt: nowIso() }) };
  }

  async function createVendorStaff({ vendorId, body }) {
    const missing = ['name', 'email', 'phone', 'password', 'role'].filter(field => !String(body?.[field] || '').trim());
    if (missing.length) return { error: 'staff_fields_missing', status: 400, missing };
    if (!STAFF_ROLES.has(body.role)) return { error: 'invalid_staff_role', status: 400 };
    if (await users.findAsync(user => user.userType === 'vendor_staff' && user.email === body.email && user.vendorId === vendorId)) return { error: 'duplicate_staff_email', status: 409 };
    const permissions = body.role === 'admin' ? [...STAFF_PERMISSIONS] : [...new Set((Array.isArray(body.permissions) ? body.permissions : []).filter(value => STAFF_PERMISSIONS.has(value)))];
    // Vendor tools · S3: a `sales` role always carries the `sales` permission (as admin carries all).
    if (body.role === 'sales' && !permissions.includes('sales')) permissions.push('sales');
    const at = nowIso();
    const staff = await users.insertAsync({ id: makeId('usr'), userType: 'vendor_staff', vendorId, displayName: body.name.trim(), email: body.email.trim().toLowerCase(), phone: body.phone.trim(), passwordHash: await hashPassword(body.password), vendorRole: body.role, vendorPermissions: permissions, accountStatus: 'active', approvalStatus: 'approved', onboardingCompleted: true, createdAt: at, updatedAt: at });
    return { staff: staffView(staff), status: 201 };
  }
  const canStaff = (staff, permission) => staff?.userType === 'vendor' || staff?.userType === 'vendor_staff' && staff.accountStatus !== 'suspended' && Array.isArray(staff.vendorPermissions) && staff.vendorPermissions.includes(permission);
  /** The caller's own staff record when it is an active vendor_staff of the vendor in its token, else null. */
  async function activeStaffOf(claims) {
    const staff = claims?.sub ? await users.findByIdAsync(claims.sub) : null;
    return staff?.userType === 'vendor_staff' && claims.vendorId && staff.vendorId === claims.vendorId &&
      staff.accountStatus === 'active' ? staff : null;
  }
  async function authorizeStaff(claims, permission) {
    const staff = await activeStaffOf(claims);
    return !!staff && canStaff(staff, permission);
  }
  /** Any active staff member of the vendor (no particular permission): read-only vendor context. */
  const isActiveStaff = async claims => !!(await activeStaffOf(claims));
  /** Staff who see the vendor's money (payout account, commission, payout per order): vendor admins and `payments`. */
  const staffSeesMoney = staff => !!staff && (staff.vendorRole === 'admin' || (Array.isArray(staff.vendorPermissions) && staff.vendorPermissions.includes('payments')));
  /**
   * Q-5: per-order commission and "you receive" go to the vendor account, vendor admins, staff with
   * `payments` and FitFlex admins; other staff get order lines without them. Read from the stored staff record.
   */
  async function canSeeOrderMoney(claims) {
    if (claims?.userType === 'vendor' || claims?.userType === 'admin') return true;
    if (claims?.userType !== 'vendor_staff') return false;
    return staffSeesMoney(await activeStaffOf(claims));
  }

  /**
   * GET /vendor/me (S2): who the caller is in their business, for the web portal. Rights are read from
   * the stored accounts, not from the token. null = staff no longer active (the route answers 403).
   */
  async function vendorMe(claims) {
    const isStaff = claims?.userType === 'vendor_staff';
    const staff = isStaff ? await activeStaffOf(claims) : null;
    if (isStaff && !staff) return null;
    const vendorId = isStaff ? staff.vendorId : claims.sub;
    const vendor = await users.findByIdAsync(vendorId);
    const permissions = [...STAFF_PERMISSIONS].filter(permission => !isStaff || canStaff(staff, permission));
    return {
      vendorId,
      businessName: vendor?.vendorProfile?.businessName || null,
      userType: claims.userType,
      vendorRole: isStaff ? staff.vendorRole || null : null,
      permissions,
      approvalStatus: vendor?.approvalStatus ?? null,
      accountStatus: vendor?.accountStatus ?? null,
      tools: { ...vendorToolsOptions(), canSeeCost: await canSeeCost(claims), canSeeOrderMoney: await canSeeOrderMoney(claims) },
    };
  }
  const staffView = ({ passwordHash, ...staff }) => staff;
  // GET /vendor/staff returns only these fields per staff member (vendor and staff callers alike).
  const STAFF_LIST_FIELDS = ['id', 'displayName', 'email', 'phone', 'vendorRole', 'vendorPermissions', 'accountStatus', 'createdAt'];
  const staffListView = staff => Object.fromEntries(STAFF_LIST_FIELDS.map(key => [key, staff[key] ?? null]));
  const listVendorStaff = async vendorId => (await users.filterAsync(user => user.userType === 'vendor_staff' && user.vendorId === vendorId)).map(staffListView);
  async function disableVendorStaff({ vendorId, staffId }) {
    const staff = await users.findByIdAsync(staffId);
    if (!staff) return { error: 'staff_not_found', status: 404 };
    if (staff.vendorId !== vendorId) return { error: 'not_your_staff', status: 403 };
    return { staff: staffView(await users.updateByIdAsync(staffId, { accountStatus: 'suspended', updatedAt: nowIso() })) };
  }

  async function reviewProduct({ buyerId, orderId, productId, rating, comment }) {
    const score = Number(rating);
    if (!Number.isInteger(score) || score < 1 || score > 5) return { error: 'invalid_rating', status: 400 };
    const order = await shopOrders.findByIdAsync(orderId);
    if (!order || order.buyerId !== buyerId || !['delivered', 'fulfilled'].includes(order.status) || !(order.items || []).some(item => item.productId === productId)) return { error: 'review_not_allowed', status: 403 };
    if (await productReviews.findAsync(review => review.buyerId === buyerId && review.orderId === orderId && review.productId === productId)) return { error: 'review_already_exists', status: 409 };
    const review = await productReviews.insertAsync({ id: makeId('rev'), buyerId, orderId, productId, rating: score, comment: String(comment || '').trim() || null, createdAt: nowIso() });
    await recalcProductRating(productId);
    return { review, status: 201 };
  }
  /** Product.rating / reviewCount from the product's published reviews (plain average; none → 0 / 0, as on create). */
  async function recalcProductRating(productId) {
    const reviews = await productReviews.filterAsync(item => item.productId === productId && isPublishedReview(item));
    const rating = reviews.length ? reviews.reduce((sum, item) => sum + Number(item.rating), 0) / reviews.length : 0;
    await products.updateByIdAsync(productId, { rating, reviewCount: reviews.length, updatedAt: nowIso() });
    return { productId, rating, reviewCount: reviews.length };
  }
  /** Moderation (reports queue, UGC_REPORTS.md): hide | restore a product review, then work the product's rating out again. */
  async function moderateProductReview({ reviewId, action, adminId }) {
    const map = { hide: 'hidden', restore: 'published' };
    if (!map[action]) return { error: 'invalid_action', status: 400 };
    const review = await productReviews.findByIdAsync(reviewId);
    if (!review) return { error: 'review_not_found', status: 404 };
    await productReviews.updateByIdAsync(reviewId, { status: map[action], moderatedBy: adminId ?? null, moderatedAt: nowIso() });
    await recalcProductRating(review.productId);
    await auditLog?.insertAsync?.({ id: randomUUID(), at: nowIso(), actor: adminId ?? null, action: `product_review_${action}`, target: reviewId, before: { status: review.status ?? 'published' }, after: { status: map[action] } });
    return { ok: true, reviewId, status: map[action] };
  }
  async function orderInvoice({ buyerId, orderId }) {
    const order = await shopOrders.findByIdAsync(orderId);
    if (!order || order.buyerId !== buyerId) return null;
    return `${['FitFlex Marketplace Invoice', `Order: ${order.id}`, `Date: ${order.createdAt}`, ...order.items.map(item => `${item.qty} x ${item.name} @ ${formatTsh(item.priceTzs)}`), `Total: ${formatTsh(order.totalTzs)}`, `Payment: ${order.paymentStatus} (${order.paymentMethod})`].join('\n')}\n`;
  }
  async function reorder({ buyerId, orderId }) {
    const order = await shopOrders.findByIdAsync(orderId);
    if (!order || order.buyerId !== buyerId) return { error: 'order_not_found', status: 404 };
    return { items: (order.items || []).map(item => ({ productId: item.productId, variant: item.variant ?? null, qty: item.qty })) };
  }
  async function notifications(userId) {
    return (await marketplaceNotifications.filterAsync(notification => notification.userId === userId)).sort((a, b) => +new Date(b.createdAt || 0) - +new Date(a.createdAt || 0));
  }

  return { lookupProductCode, canSeeCost, afterStockMoved, notifyVendor, vendorListProducts, adjustStock, stockMovements, lowStock, getVendorProfile, saveVendorProfile, getVendorStore, listProducts, getProduct, upsertProduct, duplicateProduct, deleteProduct, adminListProducts, adminCreateProduct, adminUpdateProductListing, adminListVendors, adminUpdateVendor, createOrder, applyPaymentToOrder, expireStaleReservations, buyerCancelOrder, markOrderRefunded, raiseMissingRefund, repairOrderPayment, checkOrderPayment, checkOrderPrompt, myOrders, vendorOrders, vendorOrdersPage, vendorOrder, canSeeOrderMoney, vendorMe, updateOrderStatus, vendorPayments, vendorStatement, sendEnquiry, vendorEnquiries, replyEnquiry, resolveEnquiry, createVendorStaff, listVendorStaff, disableVendorStaff, canStaff, authorizeStaff, isActiveStaff, vendorProfileFor, reviewProduct, moderateProductReview, orderInvoice, reorder, notifications };
}
