// Identity V2 feature flags (decision C2). IDENTITY_V2 is the umbrella: a
// phase flag is on only when both it and IDENTITY_V2 are on. Everything is
// off unless set, so a deploy never changes behaviour on its own. Writes to
// the new identity tables are not flagged; only reads and behaviour are.
export const IDENTITY_V2_FLAGS = [
  'V2_FOUNDATION', 'V2_LINKING', 'V2_PERSONAS', 'V2_ADD_PERSONA',
  'V2_ORG_WRITE', 'V2_ORG_AUTHZ', 'V2_IDENTIFIERS', 'V2_INVITES', 'V2_RECOVERY',
  // I7 (design confirmed 2 Oct 2026): FitFlex keeps the PIN; sign-in with number or email + PIN.
  'V2_PIN_LOGIN',
];

const TRUE_VALUES = new Set(['1', 'true', 'on', 'yes']);
const on = name => TRUE_VALUES.has(String(process.env[name] ?? '').trim().toLowerCase());

/** True when IDENTITY_V2 and the given phase flag are both enabled. */
export function identityFlag(name) {
  if (!IDENTITY_V2_FLAGS.includes(name)) throw new Error(`unknown Identity V2 flag: ${name}`);
  return on('IDENTITY_V2') && on(name);
}

/**
 * How organisation authorisation is decided (Identity V2 · I5):
 *   'off'     legacy rules only (default)
 *   'shadow'  legacy rules decide; the membership decision is computed
 *             alongside and disagreements are logged (V2_ORG_AUTHZ=shadow)
 *   'enforce' OrgMembership decides (V2_ORG_AUTHZ=true)
 * Both need the IDENTITY_V2 umbrella.
 */
export function orgAuthzMode() {
  if (!on('IDENTITY_V2')) return 'off';
  const value = String(process.env.V2_ORG_AUTHZ ?? '').trim().toLowerCase();
  if (value === 'shadow') return 'shadow';
  return TRUE_VALUES.has(value) ? 'enforce' : 'off';
}

/**
 * Owner check-in lists show who visited by name (GET /owner/gyms/:id/checkins
 * adds `displayName`). Off unless CHECKIN_VISITOR_NAMES is set, so a deploy
 * never changes what owners see on its own.
 */
export function checkinVisitorNamesOn() {
  return on('CHECKIN_VISITOR_NAMES');
}

/**
 * Custom gym passes & flexible membership (GYM_CUSTOM_PASSES; docs/custom-gym-passes-api.md): gym owners design
 * individual / couples / group passes, members buy them with one payment, and every covered person gets their own
 * subscription. Off unless GYM_CUSTOM_PASSES is set: every new route (plans, purchases, owner sales, invitations)
 * answers 404 feature_disabled before any sign-in check, and the legacy daily / weekly / monthly plans are untouched.
 * Payments already made for a pass are still applied while it is off (the money was taken).
 */
export function gymCustomPassesOn() {
  return on('GYM_CUSTOM_PASSES');
}

/**
 * Members may choose a username shown in public places (migration
 * member-usernames, /me/username endpoints, admin clear on reports). Off
 * unless MEMBER_USERNAMES is set: the endpoints answer 404 feature_disabled
 * and /me omits the new fields.
 */
export function memberUsernamesOn() {
  return on('MEMBER_USERNAMES');
}

/**
 * With Identity V2 linking off, a Firebase session also records what it
 * proved (uid, verified email, Firebase phone) as verified LoginIdentifier
 * rows on the signer's own Person, without moving any persona. Contact
 * matching (friend invitations) trusts only those rows, so members verified
 * only by Firebase stay unmatched (fail-closed) until this is on or
 * scripts/identity-reconcile.mjs --firebase --apply has run. Off unless
 * IDENTITY_RECORD_FIREBASE_EVIDENCE is set. Has no effect when V2_LINKING is on.
 */
export function recordFirebaseEvidenceOn() {
  return on('IDENTITY_RECORD_FIREBASE_EVIDENCE');
}


/**
 * Pay by mobile money through AzamPay (POST /me/payments/:id/mobile-money).
 * AzamPay is the only payment provider (owner decision 2026-11-17).
 * Off unless AZAMPAY_PAYMENTS is set (and the AzamPay credentials are present):
 * the endpoint answers 404 feature_disabled and /payments/options says
 * `enabled: false`; payment requests are then settled by staff only.
 */
export function azampayPaymentsOn() {
  return on('AZAMPAY_PAYMENTS');
}

/**
 * Phase B · B6a: trainer products paid by mobile money — TRAINER_SERVICE (a member
 * paying for trainer sessions) and TRAINER_GYM_PASS (a trainer buying a gym's trainer
 * pass). Off unless AZAMPAY_TRAINER_PRODUCTS is set, and effective only while
 * AZAMPAY_PAYMENTS is on too. Off: trainers get 403 on the mobile-money routes,
 * trainer products answer 409 not_payable_this_way, and /payments/options has no
 * `mobileMoney` key.
 */
export function azampayTrainerProductsOn() {
  return on('AZAMPAY_TRAINER_PRODUCTS') && azampayPaymentsOn();
}

/**
 * AzamPay bank checkout (CRDB, NMB): POST /me/payments/:id/bank. Off unless AZAMPAY_BANK_CHECKOUT is set, and
 * effective only while AZAMPAY_PAYMENTS is on too. Off: the route answers 404 feature_disabled and
 * /payments/options does not list the method.
 */
export function azampayBankCheckoutOn() {
  return on('AZAMPAY_BANK_CHECKOUT') && azampayPaymentsOn();
}

/**
 * AzamPay's hosted payment page: POST /me/payments/:id/checkout-page. Off unless AZAMPAY_CHECKOUT_PAGE is set, and
 * effective only while AZAMPAY_PAYMENTS is on too (it also needs AZAMPAY_VENDOR_ID / AZAMPAY_VENDOR_NAME and a
 * configured return address). Off: the route answers 404 feature_disabled and /payments/options does not list it.
 */
export function azampayCheckoutPageOn() {
  return on('AZAMPAY_CHECKOUT_PAGE') && azampayPaymentsOn();
}

/**
 * A member's shop (marketplace) order payable through AzamPay. Off unless
 * AZAMPAY_SHOP_ORDERS is set, and effective only while AZAMPAY_PAYMENTS is on too.
 * Off: a shop order answers 409 not_payable_this_way and is confirmed by staff as before.
 */
export function azampayShopOrdersOn() {
  return on('AZAMPAY_SHOP_ORDERS') && azampayPaymentsOn();
}

/**
 * An AzamPay sandbox payment still activates a real plan in FitFlex, so against
 * the sandbox paying is offered only when AZAMPAY_SANDBOX_SETTLES is set on
 * purpose (a test server). Live needs nothing extra.
 */
export function azampaySandboxSettlesOn() {
  return on('AZAMPAY_SANDBOX_SETTLES');
}

/**
 * AzamPay's sandbox has no public key to check callback signatures with (its
 * /azampay/v1/public-key answered 404 on 2026-11-17), so every sandbox callback
 * was refused (403). Off unless AZAMPAY_SANDBOX_UNSIGNED_CALLBACKS is set, and it
 * never applies to AZAMPAY_ENV=live (owner decision 2026-11-17). On, a sandbox
 * callback whose signature cannot be checked is acted on only when it names an
 * attempt of ours that is open right now — our reference and the transaction id
 * AzamPay gave us when the prompt went out — and the amount matches; else 403.
 */
export function azampaySandboxUnsignedCallbacksOn() {
  return on('AZAMPAY_SANDBOX_UNSIGNED_CALLBACKS');
}

/**
 * A plan paid while the member's current plan of the same product is still
 * running starts when that plan ends, instead of at once (owner decision
 * 2026-11-15). Off unless SCHEDULED_RENEWALS is set: off, every paid plan
 * starts at payment as before.
 */
export function scheduledRenewalsOn() {
  return on('SCHEDULED_RENEWALS');
}

/**
 * The Shop home (GET /shop/home). Off unless SHOP_HOME_V2 is set: the
 * endpoint answers 404 feature_disabled and the app
 * keeps today's shop.
 */
export function shopHomeV2On() {
  return on('SHOP_HOME_V2');
}

/**
 * Shop home Phase 2 · slice 1: hero banners (docs/shop-banners-api.md). Off unless SHOP_BANNERS is
 * set: every /vendor/shop-banners, /admin/shop-banners and /admin/shop-merch route answers 404
 * feature_disabled (before sign-in is checked), GET /shop/home has no `banners` key (byte-identical
 * to before), the lifecycle job does nothing, and /vendor/tools/options says merch.banners: false.
 */
export function shopBannersOn() {
  return on('SHOP_BANNERS');
}

/**
 * Shop home Phase 2 · slice 2: personalisation (docs/shop-personalisation-api.md). Off unless
 * SHOP_PERSONALISATION is set: GET /shop/home is byte-identical to before (no `personalisation`
 * key, no purchase history, gender or age), PUT /shop/preferences answers 404 feature_disabled,
 * GET /shop/preferences says available: false and /vendor/tools/options says
 * merch.productTargets: false. Vendor product tags (targetGender, targetAgeBands) are stored either way.
 */
export function shopPersonalisationOn() {
  return on('SHOP_PERSONALISATION');
}

/**
 * Partner DOB · slice 4 (docs/shop-personalisation-api.md "Trainer and owner mode"). Off unless
 * SHOP_PERSONALISATION_PARTNERS is set, and only has an effect while SHOP_PERSONALISATION is on too.
 * Off: GET /shop/home and GET /shop/preferences are byte-identical to before (trainer/owner-only
 * accounts are not available; gender and age apply in member mode only). On: trainer and owner mode
 * are personalised from the Person's declared date of birth (Person.dateOfBirth, else the member
 * profile's) and gender (trainer mode: TrainerProfile.gender, else Person.gender; owner mode:
 * Person.gender). Security review M1: an invalid or under-18 date of birth on the Person or on any of
 * its member personas then switches personalisation off in EVERY mode (member mode included);
 * otherwise member and vendor_personal mode are unchanged. GET/PUT /shop/preferences carry
 * profileSignals: true in trainer/owner mode only while this is on.
 */
export function shopPersonalisationPartnersOn() {
  return shopPersonalisationOn() && on('SHOP_PERSONALISATION_PARTNERS');
}

/**
 * Shop home Phase 2 · slice 3: "Popular near you" (docs/shop-near-you-api.md). Off unless SHOP_NEAR_YOU
 * is set: GET /shop/home is byte-identical to before (no `nearYou` key, no popular_near_you section,
 * `areaId` ignored), GET /shop/areas answers 404 feature_disabled, /shop/preferences never lists
 * `location`, and /vendor/tools/options says merch.shopAreas: false. Even on, near-you applies only when
 * personalisation is available and switched on for the person (so SHOP_PERSONALISATION must be on too).
 * Vendor area fields (cityId, regionId, deliveryAreaIds) are validated and stored either way.
 */
export function shopNearYouOn() {
  return on('SHOP_NEAR_YOU');
}

/**
 * Shop home Phase 2 · slice 4: flash sales (docs/shop-flash-sales-api.md). PRICING PATH. Off unless
 * SHOP_FLASH_SALES is set: every /vendor/flash-sales and /admin/flash-sales route answers 404
 * feature_disabled before sign-in, and every price, product list, store, home and checkout answer is
 * byte-identical to before (no sale fields, no flash_sale section, items[].expectedPriceTzs ignored,
 * no price lock). Approved sales stay stored and apply again when it is back on.
 */
export function shopFlashSalesOn() {
  return on('SHOP_FLASH_SALES');
}

/**
 * A1 · second approver on money. Off unless MONEY_SECOND_APPROVER is set, so a
 * deploy never changes how payments and refunds are decided on its own. On:
 *   - a manual payment is verified by one admin and approved by a different one
 *     (403 cannot_approve_own_verification);
 *   - an already-decided payment changes status only by request + confirmation
 *     by a different admin (403 cannot_confirm_own_request);
 *   - an admin-raised refund waits for approval by someone other than the raiser
 *     (403 cannot_approve_own_request), and a refund is marked paid by someone
 *     other than its approver (403 cannot_pay_own_approval).
 * Payments the provider confirms (AzamPay) are not affected.
 */
export function moneySecondApproverOn() {
  return on('MONEY_SECOND_APPROVER');
}

/**
 * Held-payments worklist (audit M5): money a provider confirmed that no request could take
 * (request cancelled or rejected meanwhile, amount or transaction mismatch, reference reused)
 * is listed for staff at GET /admin/payments/held and refunded from POST
 * /admin/payments/held/:paymentRequestId/refund. Off unless HELD_PAYMENTS_WORKLIST is set:
 * both routes answer 404 feature_disabled.
 */
export function heldPaymentsWorklistOn() {
  return on('HELD_PAYMENTS_WORKLIST');
}

/**
 * Phase 1 slice A · split refund scopes. Off unless REFUND_SPLIT_SCOPES is set: refund decisions and
 * paying (POST /admin/refunds/:id/decision, /paid, /batch-decision, /batch-paid) stay open to staff
 * holding `payments`, exactly as before. On, deciding needs `refunds_approve` and paying needs
 * `refunds_pay`; listing and raising stay on `payments`. Super-admins are unaffected. Grant the new
 * scopes to existing staff BEFORE turning it on: a `payments`-only user loses approve and pay.
 */
export function refundSplitScopesOn() {
  return on('REFUND_SPLIT_SCOPES');
}

/**
 * Phase 1 slice D · refund-to-statement clawback. Off unless REFUND_STATEMENT_CLAWBACK is set. On, a PAID pass
 * refund whose cycle was already settled to a gym is clawed back through a proposed SettlementAdjustment
 * (type clawback, linked by refundId, once per refund and statement). Used visits stand; only money moves.
 */
export function refundStatementClawbackOn() {
  return on('REFUND_STATEMENT_CLAWBACK');
}

/**
 * Slice D: REFUND_CLAWBACK_FROM (ISO date). The background sweep of pass-refund clawbacks (after settlement runs, statement
 * rejects and voids) only looks at refunds paid on or after it, and does nothing while it is unset. The markPaid hook and
 * the manual retry endpoint always work. Returns a Date or null.
 */
export function refundClawbackFrom() {
  const t = Date.parse(String(process.env.REFUND_CLAWBACK_FROM ?? '').trim());
  return Number.isFinite(t) ? new Date(t) : null;
}

/**
 * Phase 1 slice D · decision 4. Off unless REFUND_END_ACCESS_DEFAULT is set. On, approving a FULL pass refund
 * ends access unless the admin explicitly sends endAccess: false. Off: access ends only when endAccess is true.
 */
export function refundEndAccessDefaultOn() {
  return on('REFUND_END_ACCESS_DEFAULT');
}

/**
 * Phase 1 slice A · F2. Off unless STATEMENT_PAY_SECOND_PERSON is set. On, the admin who approved a gym,
 * trainer or vendor payout statement cannot mark it paid (403 cannot_pay_own_approval). Independent
 * of MONEY_SECOND_APPROVER.
 */
export function statementPaySecondPersonOn() {
  return on('STATEMENT_PAY_SECOND_PERSON');
}

/**
 * Vendor business tools (plan docs/plans/vendor-business-tools-plan.md).
 * VENDOR_TOOLS is the umbrella: a slice flag is on only when both it and
 * VENDOR_TOOLS are on. Everything is off unless set. Writes that are pure
 * bookkeeping (stock ledger rows, order-line cost snapshots) are not flagged.
 */
export const VENDOR_TOOLS_FLAGS = [
  'VENDOR_STOCK_LEDGER', 'VENDOR_PORTAL', 'VENDOR_ORDER_BUYER_CONTACT', 'VENDOR_WALKIN_SALES', 'VENDOR_CUSTOMERS',
  'VENDOR_DOCUMENTS', 'VENDOR_VAT', 'VENDOR_REPORTS', 'VENDOR_REFUNDS', 'VENDOR_BARCODES', 'VENDOR_PURCHASES', 'VENDOR_FISCAL', 'VENDOR_IMPORT',
  'VENDOR_SALE_REFERENCE_OPTIONAL', 'VENDOR_SALE_CUSTOMER_DETAILS',
];

/** True when VENDOR_TOOLS and the given slice flag are both enabled. */
export function vendorToolsFlag(name) {
  if (!VENDOR_TOOLS_FLAGS.includes(name)) throw new Error(`unknown vendor tools flag: ${name}`);
  return on('VENDOR_TOOLS') && on(name);
}

/** S1: stock history with reasons, per-variant stock, cost price, low stock. */
export function vendorStockLedgerOn() {
  return vendorToolsFlag('VENDOR_STOCK_LEDGER');
}

/**
 * What the vendor apps may show (GET /vendor/tools/options). Fiscal receipts:
 * 'off' unless VENDOR_FISCAL is on; then VENDOR_FISCAL_MODE manual → 'manual',
 * sandbox|live → 'vfd', anything else → 'off'.
 */
export function vendorToolsOptions() {
  const mode = String(process.env.VENDOR_FISCAL_MODE ?? '').trim().toLowerCase();
  const fiscal = !vendorToolsFlag('VENDOR_FISCAL') ? 'off' : mode === 'manual' ? 'manual' : ['sandbox', 'live'].includes(mode) ? 'vfd' : 'off';
  return {
    stockLedger: vendorToolsFlag('VENDOR_STOCK_LEDGER'),
    portal: vendorToolsFlag('VENDOR_PORTAL'),
    buyerContact: vendorToolsFlag('VENDOR_ORDER_BUYER_CONTACT'),
    walkInSales: vendorToolsFlag('VENDOR_WALKIN_SALES'),
    customers: vendorToolsFlag('VENDOR_CUSTOMERS'),
    documents: vendorToolsFlag('VENDOR_DOCUMENTS'),
    vat: vendorToolsFlag('VENDOR_VAT'),
    reports: vendorToolsFlag('VENDOR_REPORTS'),
    // S7: the same answer as the refund routes (VENDOR_TOOLS + VENDOR_WALKIN_SALES + VENDOR_REFUNDS), so options
    // never say true while the routes answer 404.
    refunds: vendorRefundsOn(),
    // S8: the same answer as the barcode routes and fields (VENDOR_TOOLS + VENDOR_STOCK_LEDGER + VENDOR_BARCODES; codes
    // are written inside the ledger's product-form transaction), so options never say true while the lookup answers
    // 404. Changed meaning: before S8 it ignored VENDOR_STOCK_LEDGER.
    barcodes: vendorBarcodesOn(),
    // S9: the same answer as the purchase routes (VENDOR_TOOLS + VENDOR_STOCK_LEDGER + VENDOR_PURCHASES; receiving
    // stock depends on the ledger), so options never say true while the routes answer 404. Changed meaning: before
    // S9 it ignored VENDOR_STOCK_LEDGER.
    purchases: vendorPurchasesOn(),
    // Smart import V1: CSV import of products, stock counts and profile. importLimits tell the apps the caps.
    import: vendorImportOn(),
    importLimits: { ...VENDOR_IMPORT_LIMITS },
    // Sale extras (docs/design/vendor-sale-extras-1110.md §5): app UI switches only. The server already accepts a
    // sale with no reference on any method (cash references kept) and stores customerType whatever these say, so a
    // queued sale still syncs after either is turned off.
    referenceOptional: vendorToolsFlag('VENDOR_SALE_REFERENCE_OPTIONAL'),
    saleCustomerDetails: vendorToolsFlag('VENDOR_SALE_CUSTOMER_DETAILS'),
    fiscal,
    // Shop home Phase 2: what a vendor may propose for the shop home. Not under the VENDOR_TOOLS
    // umbrella (a shop feature, not a vendor tool).
    merch: { banners: shopBannersOn(), productTargets: shopPersonalisationOn(), shopAreas: shopNearYouOn(), flashSales: shopFlashSalesOn() },
  };
}

/** Smart import caps (owner default 2026-11-04: 2 MB, 2,000 rows). Shared with the rules and GET /vendor/tools/options. */
export const VENDOR_IMPORT_LIMITS = Object.freeze({ maxBytes: 2 * 1024 * 1024, maxRows: 2000 });

/**
 * Smart import V1: CSV import of products, stock counts and the business profile (/vendor/imports/*). On only with
 * VENDOR_TOOLS + VENDOR_IMPORT. Off → every route answers 404 feature_disabled; options say import: false.
 */
export function vendorImportOn() {
  return vendorToolsFlag('VENDOR_IMPORT');
}

/** S2: the vendor web portal (GET /vendor/me opens it). */
export function vendorPortalOn() {
  return vendorToolsFlag('VENDOR_PORTAL');
}

/**
 * S2: a vendor sees the buyer's phone (and the contact window's end) on an order while their part
 * is open and paid, and for 7 EAT days after they delivered it (O-3).
 */
export function vendorBuyerContactOn() {
  return vendorToolsFlag('VENDOR_ORDER_BUYER_CONTACT');
}

/**
 * Admin-managed app photos (plan docs/plans/photo-hero-sections-footer-admin-plan.md, slice 4).
 * Off unless HERO_IMAGES_CMS is set: every /admin/hero-images and /admin/hero-slots route answers
 * 404 feature_disabled (before sign-in is checked), and the public GET /app/hero-images answers
 * { version: 0, slots: {} }, which tells the apps to drop saved photos and use the bundled ones.
 */
export function heroImagesCmsOn() {
  return on('HERO_IMAGES_CMS');
}

/**
 * Partner hero photo and logo (plan partner-hero-media-plan.md slice 1). Off unless PARTNER_MEDIA is
 * set: every /partner/media* and /admin/partner-media* route (file serving included) answers 404
 * feature_disabled before sign-in is checked.
 */
export function partnerMediaOn() {
  return on('PARTNER_MEDIA');
}

/**
 * S3: walk-in (counter) sales recorded by the vendor — POS, sales history, void. Off → the
 * /vendor/sales endpoints answer 404 feature_disabled.
 */
export function vendorWalkInSalesOn() {
  return vendorToolsFlag('VENDOR_WALKIN_SALES');
}

/**
 * Vendor tools · S7: making, undoing and sharing refunds on walk-in sales. On only with VENDOR_TOOLS +
 * VENDOR_WALKIN_SALES + VENDOR_REFUNDS (refunds live on walk-in sales). Reading refunds already made only
 * needs walk-in sales: they are bookkeeping facts of the sale (design spec docs/design/vendor-refunds-s7.md §0.2).
 */
export function vendorRefundsOn() {
  return vendorWalkInSalesOn() && vendorToolsFlag('VENDOR_REFUNDS');
}

/**
 * Vendor tools · S9: suppliers, receiving stock (GRN), cost price from purchases and payables with instalments.
 * On only with VENDOR_TOOLS + VENDOR_STOCK_LEDGER + VENDOR_PURCHASES (design spec docs/design/vendor-purchases-s9.md
 * §0.2). Off → every /vendor/suppliers, /vendor/purchases and /vendor/payables route answers 404 feature_disabled.
 * FitFlex moves no money for payables: they are records only.
 */
export function vendorPurchasesOn() {
  return vendorStockLedgerOn() && vendorToolsFlag('VENDOR_PURCHASES');
}

/**
 * S8: barcodes on products (design docs/design/vendor-barcodes-s8.md §0.2). Needs the stock ledger too: codes are
 * written inside the ledger's product-form transaction. Off → GET /vendor/products/lookup answers 404
 * feature_disabled, GET /vendor/products has no `barcodes` key, and `barcodes` / `addBarcodes` in a product save
 * are ignored (stored codes untouched). Nothing reads or writes ProductCode while it is off.
 */
export function vendorBarcodesOn() {
  return vendorStockLedgerOn() && vendorToolsFlag('VENDOR_BARCODES');
}

/**
 * S4: vendor customers, pay-later (credit) sales, customer payments, balances and aging, and the
 * daily overdue digest. Off → the /vendor/customers and /vendor/receivables endpoints answer 404
 * feature_disabled, POST /vendor/sales refuses a customer or pay later, and the digest job sends nothing.
 */
export function vendorCustomersOn() {
  return vendorToolsFlag('VENDOR_CUSTOMERS');
}

/**
 * Phase B · B1a: trainer session outcomes (Complete + No-show). Off unless
 * TRAINER_SESSION_OUTCOMES is set. Off: POST /trainer/bookings/:id/no-show
 * answers 404 feature_disabled, admins cannot set no_show, and bookings carry
 * no `actions` key. The start-time check on POST /trainer/bookings/:id/complete
 * is NOT behind this flag: completing a session that has not started is
 * always refused (it made a future session payable at once).
 */
export function trainerSessionOutcomesOn() {
  return on('TRAINER_SESSION_OUTCOMES');
}

/**
 * S5: vendor documents — share links (VendorDocumentLink), the public page /d/:token and its PDF,
 * the logged-in document views, order invoices for vendors and the buyer's invoice in json/html/pdf.
 * Off → those endpoints answer 404 feature_disabled, /d/:token answers the same "not available" page as
 * an unknown token, and GET /me/shop-orders/:id/invoice keeps its plain-text answer only.
 * Links are also refused (503 public_url_not_configured) while PUBLIC_API_URL is not set (Q-1).
 */
export function vendorDocumentsOn() {
  return vendorToolsFlag('VENDOR_DOCUMENTS');
}

/**
 * S6: vendor reports and their CSV / PDF exports (/vendor/reports/*). Off → every /vendor/reports route
 * answers 404 feature_disabled. GET /vendor/tools/options says reports: false.
 */
export function vendorReportsOn() {
  return vendorToolsFlag('VENDOR_REPORTS');
}

/**
 * S5: VAT — the vendor tax profile and its KYC review, product VAT codes, admin tax rates (maker ≠
 * checker) and VAT worked out on walk-in sales and on the vendor's part of paid app orders. Off →
 * those endpoints answer 404 feature_disabled and no sale or order gets VAT. Marketplace prices,
 * commission and payouts never change (O-10).
 */
export function vendorVatOn() {
  return vendorToolsFlag('VENDOR_VAT');
}

/**
 * S5 Q-10 (owner pending): also print the vendor's TIN on documents when they are NOT VAT-registered but
 * their KYC TIN certificate is accepted. Off unless VENDOR_DOCUMENTS_TIN_WITHOUT_VAT is set (and documents
 * are on): by default the TIN appears only together with a verified VRN (O-12).
 */
export function vendorDocumentsTinWithoutVatOn() {
  return vendorDocumentsOn() && on('VENDOR_DOCUMENTS_TIN_WITHOUT_VAT');
}

/**
 * Phase B · B4a: one partner progress tracker (registered → approved →
 * verified → payoutReady) on GET /me/kyc as `progress`. Off unless
 * PARTNER_PROGRESS is set: the field is absent and nothing else changes.
 * Read-only: built from approvalStatus, the KYC case/checklist and payout
 * eligibility (src/shared/partner-progress.mjs).
 */
export function partnerProgressOn() {
  return on('PARTNER_PROGRESS');
}

/**
 * Phase B · B3a: gym staff whose PIN an owner chose must change it before
 * anything else (owner decisions 2026-10-20). Off unless
 * STAFF_PIN_CHANGE_REQUIRED is set: a gym_staff row's passwordChangeRequired
 * is then ignored (no `pwc` on its sessions, no 403 password_change_required),
 * POST /auth/pin/change and POST /owner/staff/:id/pin answer 404
 * feature_disabled, and staff responses are unchanged. Portal admins (#219)
 * are held regardless of this flag. See src/shared/credential-change.mjs.
 */
export function staffPinChangeRequiredOn() {
  return on('STAFF_PIN_CHANGE_REQUIRED');
}

/**
 * A gym shared by several owners has ONE named payout owner (owner decision
 * 2026-10-22; Gym.payoutOwnerId). Off unless GYM_PAYOUT_OWNER is set: payout
 * eligibility, settlement payout gating and invoice payouts keep using the
 * first owner account found for the gym, as before. On: the named payout
 * owner; a gym with exactly one owner uses that owner without any admin step;
 * a gym with two or more owners and none named is not payable
 * (payout_owner_required). See src/services/gym-payout-owner.mjs.
 */
export function gymPayoutOwnerOn() {
  return on('GYM_PAYOUT_OWNER');
}

// ── Default-ON switches ──────────────────────────────────────────────────────
// The exception to "off unless set": these switches keep work that already
// runs today running, so a deploy changes nothing. Only an explicit off value
// pauses them; unset, empty or anything else leaves them on.
const OFF_VALUES = new Set(['0', 'false', 'off', 'no']);
const onUnlessOff = name => !OFF_VALUES.has(String(process.env[name] ?? '').trim().toLowerCase());

/**
 * Phase B · B2: the weekly trainer statement-draft job (functions/jobs.mjs
 * trainerSettlementDrafts, Wednesdays 03:00 UTC). DEFAULT ON — owner decision
 * 2026-10-20. TRAINER_STATEMENT_DRAFTS=off|false|0|no pauses the scheduled job
 * only; staff can still prepare a week by hand (POST /admin/trainer-settlements/prepare).
 * Turning it back on loses nothing: every payable session not yet on a live
 * statement is picked up by the next run.
 */
export function trainerStatementDraftsOn() {
  return onUnlessOff('TRAINER_STATEMENT_DRAFTS');
}

/**
 * Phase B · B2: the weekly vendor statement-draft job (vendorSettlementDrafts,
 * Mondays 03:00 UTC). DEFAULT ON, same rules as TRAINER_STATEMENT_DRAFTS:
 * VENDOR_STATEMENT_DRAFTS=off|false|0|no pauses the scheduled job only
 * (POST /admin/vendor-settlements/prepare is unaffected), and the next run
 * after turning it back on picks up every delivered sale not yet on a statement.
 */
export function vendorStatementDraftsOn() {
  return onUnlessOff('VENDOR_STATEMENT_DRAFTS');
}

/**
 * Marathon & running events module (docs/marathon/PRD-v1.0-2026-10-21.md; reuse map §9). EVENTS_MODULE is
 * the umbrella: off unless set, so a deploy changes nothing. S1 ships only persistence, the domain rules
 * and the eventHoldExpiry job; the job returns at once while this is off. Later slices add their own
 * flags (EVENTS_DISCOVERY, EVENTS_REGISTRATION, EVENTS_PAYMENTS_MANUAL …), each on only together with this one.
 */
export function eventsModuleOn() {
  return on('EVENTS_MODULE');
}

/**
 * Phase B · B5a: company sponsors move from the legacy HR area (/hr) to the
 * organisation area (/org). Off unless ORG_ONLY_SPONSORS is set; off, nothing
 * changes. On:
 *  - a company HR login's session (POST /auth/login, Firebase, PIN, switch)
 *    carries organizationUser / organizationRoles / organizationIds, so the
 *    portal opens /org for it;
 *  - people of a company's organisation are added, changed, linked and
 *    imported through /b2b/organizations/:id/beneficiaries..., which write
 *    through the company staff list (no managed_by_corporate dead end);
 *  - a company HR login only ever reaches its own company's organisation;
 *  - new HR logins are also made organisation users (role hr).
 * The conversion of existing HR logins is scripts/hr-to-org.mjs.
 */
export function orgOnlySponsorsOn() {
  return on('ORG_ONLY_SPONSORS');
}

/** S2: saving events and the Saved filter (GET /events/options.favourites). Needs EVENTS_MODULE too. */
export function eventsFavouritesOn() {
  return eventsModuleOn() && on('EVENTS_FAVOURITES');
}

/**
 * Events beyond running races (docs/events-more-types.md): meet-up, indoor cycling, group workout, jogging and walks, cycling,
 * hiking, and copying an event. Off by default; needs EVENTS_MODULE. While off an organizer cannot choose an added type, the
 * options probe does not mention them and no public list returns one.
 */
export function eventsMoreTypesOn() {
  return eventsModuleOn() && on('EVENTS_MORE_TYPES');
}

/** S3 (read here for the options probe only): member registration. Needs EVENTS_MODULE too. */
export function eventsRegistrationOn() {
  return eventsModuleOn() && on('EVENTS_REGISTRATION');
}

/**
 * Place handover (owner decisions D86–D89, 16 Dec 2026): the purchaser of a paid place nobody has claimed changes who runs
 * it (POST /me/event-registrations/:id/participant), and the runner sees the place's ticket QR from the claim link without
 * signing in (GET /event-claims/ticket/:token). Needs EVENTS_REGISTRATION too. Off by default.
 */
export function eventsPlaceHandoverOn() {
  return eventsRegistrationOn() && on('EVENTS_PLACE_HANDOVER');
}

/**
 * S4: an ORGANISATION's payment notice for its event order (bank transfer or mobile money, checked by FitFlex finance; D1).
 * Needs EVENTS_MODULE and EVENTS_REGISTRATION. Members do not pay by hand any more (owner decision 2026-11-17): a
 * member's event order is paid through AzamPay (EVENTS_PAYMENTS_AZAMPAY) or not at all.
 */
export function eventsPaymentsManualOn() {
  return eventsRegistrationOn() && on('EVENTS_PAYMENTS_MANUAL');
}

/**
 * S4: event orders payable by mobile money through AzamPay (owner decision 2026-11-17). Off unless set. Needs
 * EVENTS_MODULE and EVENTS_REGISTRATION (the client, AZAMPAY_PAYMENTS and canSettle() are checked where the provider is used).
 */
export function eventsPaymentsAzampayOn() {
  return eventsRegistrationOn() && on('EVENTS_PAYMENTS_AZAMPAY');
}

/**
 * S4 launch gate (security review M4): event payments are taken only with two admins on money (MONEY_SECOND_APPROVER) unless the
 * owner explicitly accepts a single approver with EVENTS_ALLOW_SINGLE_APPROVER=1 (default off).
 */
export function eventsApproverGateOpen() {
  return moneySecondApproverOn() || on('EVENTS_ALLOW_SINGLE_APPROVER');
}

/** S4: payment intake (initiate, AzamPay prompt, organisation notice) is on with either switch. */
export function eventsPaymentIntakeOn() {
  return eventsPaymentsManualOn() || eventsPaymentsAzampayOn();
}

const positiveNumber = (name, fallback) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/** S2: an open event is "closing soon" this many hours before registration closes (default 72). */
export const EVENTS_CLOSING_SOON_HOURS_DEFAULT = 72;
export function eventsClosingSoonHours() {
  return positiveNumber('EVENTS_CLOSING_SOON_HOURS', EVENTS_CLOSING_SOON_HOURS_DEFAULT);
}

/** S2: the eventLifecycle job marks an in-progress event completed this many hours after endsAt (default 6). */
export const EVENT_AUTO_COMPLETE_GRACE_HOURS_DEFAULT = 6;
export function eventAutoCompleteGraceHours() {
  const n = Number(process.env.EVENT_AUTO_COMPLETE_GRACE_HOURS);
  return Number.isFinite(n) && n >= 0 ? n : EVENT_AUTO_COMPLETE_GRACE_HOURS_DEFAULT;
}

/** The route guard every events route but GET /events/options uses: 404 feature_disabled while the module is off. */
export function requireEventsModule(req, res, next) {
  if (!eventsModuleOn()) return res.status(404).json({ error: 'feature_disabled' });
  next();
}

/** Copying an event: 404 feature_disabled unless EVENTS_MORE_TYPES (with EVENTS_MODULE) is on. */
export function requireEventsMoreTypes(req, res, next) {
  if (!eventsMoreTypesOn()) return res.status(404).json({ error: 'feature_disabled' });
  next();
}

/** S3: the guard of every registration route (quote, orders, registrations, claims, teams, corporate, organizer / admin order reads): 404 feature_disabled unless EVENTS_MODULE and EVENTS_REGISTRATION are both on. */
export function requireEventsRegistration(req, res, next) {
  if (!eventsRegistrationOn()) return res.status(404).json({ error: 'feature_disabled' });
  next();
}

/** Place handover routes: 404 feature_disabled unless EVENTS_PLACE_HANDOVER (with EVENTS_REGISTRATION) is on. */
export function requireEventsPlaceHandover(req, res, next) {
  if (!eventsPlaceHandoverOn()) return res.status(404).json({ error: 'feature_disabled' });
  next();
}

/** S4: the guard of payment INTAKE routes: 404 feature_disabled unless an events payment flag is on (reads, tickets, cancel and refunds need only EVENTS_REGISTRATION). */
export function requireEventsPaymentIntake(req, res, next) {
  if (!eventsPaymentIntakeOn()) return res.status(404).json({ error: 'feature_disabled' });
  next();
}

/**
 * S5 (docs/design/events-s5-venue-api-and-webhooks.md §11.1): three dormant flags, each on only together with
 * EVENTS_MODULE and EVENTS_REGISTRATION. KIT_OPS: ticket verification, kit handover, bibs, lookup, export and the
 * live ticket wording. ORGANIZER_API: API clients and /v1/organizer. WEBHOOKS: endpoints, deliveries and the
 * dispatcher jobs (which additionally need EVENTS_WEBHOOK_SECRET_KEY; see webhook-signing.mjs).
 */
export const eventsKitOpsOn = () => eventsRegistrationOn() && on('EVENTS_KIT_OPS');
export const eventsOrganizerApiOn = () => eventsRegistrationOn() && on('EVENTS_ORGANIZER_API');
export const eventsWebhooksOn = () => eventsRegistrationOn() && on('EVENTS_WEBHOOKS');
const gate = test => (_req, res, next) => (test() ? next() : res.status(404).json({ error: 'feature_disabled' }));
export const requireEventsKitOps = gate(eventsKitOpsOn);
export const requireEventsOrganizerApi = gate(eventsOrganizerApiOn);
export const requireEventsWebhooks = gate(eventsWebhooksOn);

/**
 * S6 (docs/design/events-s6-runs-results-medals-rewards.md §13.1): five dormant flags, all off by default; every one needs
 * EVENTS_MODULE and EVENTS_REGISTRATION. RESULTS: results, disputes, visibility, /v1 results routes, result webhooks, award jobs.
 * RUNS (needs RESULTS): run links. RESULTS_PUBLIC (needs RESULTS): the signed-in board. REWARDS (needs RESULTS): medals,
 * achievements, ledger, wallet, redemption, the admin reward desk. MEDAL_ART (needs REWARDS): organizer medal artwork.
 */
export const eventsResultsOn = () => eventsRegistrationOn() && on('EVENTS_RESULTS');
export const eventsRunsOn = () => eventsResultsOn() && on('EVENTS_RUNS');
export const eventsResultsPublicOn = () => eventsResultsOn() && on('EVENTS_RESULTS_PUBLIC');
export const eventsRewardsOn = () => eventsResultsOn() && on('EVENTS_REWARDS');
export const eventsMedalArtOn = () => eventsRewardsOn() && on('EVENTS_MEDAL_ART');
export const requireEventsResults = gate(eventsResultsOn);
export const requireEventsRuns = gate(eventsRunsOn);
export const requireEventsResultsPublic = gate(eventsResultsPublicOn);
export const requireEventsRewards = gate(eventsRewardsOn);
export const requireEventsMedalArt = gate(eventsMedalArtOn);

// S7 (docs/design/events-s7-hardening-and-pilot.md §7.1): three dormant flags, each needing EVENTS_MODULE and EVENTS_REGISTRATION
// (the offline desk also needs EVENTS_KIT_OPS). With all three off S6 behaviour is unchanged. Guards answer 404 feature_disabled.
export const eventsKitOfflineOn = () => eventsKitOpsOn() && on('EVENTS_KIT_OFFLINE');
export const eventsWaitlistOn = () => eventsRegistrationOn() && on('EVENTS_WAITLIST');
export const eventsAnalyticsOn = () => eventsRegistrationOn() && on('EVENTS_ANALYTICS');
export const requireEventsKitOffline = gate(eventsKitOfflineOn);
export const requireEventsWaitlist = gate(eventsWaitlistOn);
export const requireEventsAnalytics = gate(eventsAnalyticsOn);

/**
 * Partner date of birth · slice 2 (docs/partner-dob-api.md). Off unless PARTNER_DOB_REQUIRED is set:
 * GET/PUT /me/personal-details and the admin GET /admin/trainers/:id/personal-details and
 * /admin/gym-owners/:id/personal-details answer 404 feature_disabled, and /trainer/register and
 * /gym-owner/register ignore `dateOfBirth` (and the owner's `gender`) exactly as before. On: a date of
 * birth sent there is checked (400 invalid_field, 400 partner_under_18) and saved on the Person. The
 * server never refuses a registration for leaving it out (old app builds keep working); the app asks.
 */
export function partnerDobRequiredOn() {
  return on('PARTNER_DOB_REQUIRED');
}

/**
 * Admin-portal audit S4. Off unless ADMIN_EMAILS_STRICT is set. On, in production
 * with FITFLEX_ADMIN_EMAILS unset or blank: no email is trusted as a configured
 * super-admin (the built-in fallback address is not used). Off: the fallback
 * stays in use and a one-time warning is logged. Set FITFLEX_ADMIN_EMAILS before
 * switching this on, or nobody signs in as an env super-admin. Note: with strict on and the
 * variable unset, isConfiguredAdminEmail() is false for everyone, so the `env_admin_immutable`
 * protection (env super-admins cannot be edited or deleted in the portal) also stops applying.
 * A variable that is set but blank trusts nobody whether or not this flag is on.
 */
export function adminEmailsStrictOn(env = process.env) {
  return TRUE_VALUES.has(String(env.ADMIN_EMAILS_STRICT ?? '').trim().toLowerCase());
}

/**
 * Browser gym profile: the open, read-only gym page behind the printed gym QR (POST /public/gyms/resolve).
 * Off unless WEB_GYM_PROFILE is set: the route answers 404 not_found, as if it did not exist.
 */
export function webGymProfileOn() {
  return on('WEB_GYM_PROFILE');
}

/**
 * Browser gym QR check-in (S2): the intent / preview / confirm routes and the short-lived web check-in session.
 * Off unless WEB_QR_CHECKIN is set: every one of those routes answers 404 not_found, as if it did not exist.
 * Also needs QR_HMAC_SECRET (without it the routes stay 404).
 */
export function webQrCheckinOn() {
  return on('WEB_QR_CHECKIN');
}

/**
 * Browser check-in security alert (S3): a push + inbox message to the member when a gym check-in was made from a web
 * browser, and the "Security activity" list. Off unless WEB_CHECKIN_ALERTS is set, and only effective while
 * WEB_QR_CHECKIN is also on. With it off the SecurityEvent record is still written but nothing is sent.
 * Launch gate: keep OFF until the app's security-activity screen (S4) is live.
 */
export function webCheckinAlertsOn() {
  return webQrCheckinOn() && on('WEB_CHECKIN_ALERTS');
}

/**
 * Security incident reports (S4b): the member reports a web check-in they did not make (POST
 * /me/security-activity/:eventId/report) and staff work the report (/admin/security-incidents*). Off unless
 * SECURITY_INCIDENT_REPORTS is set, and only effective while WEB_QR_CHECKIN is also on. Dormant: the report route
 * answers 404 not_found and the staff routes answer 404 feature_disabled.
 * Launch gate: WEB_CHECKIN_ALERTS stays off until the app's S4a + S4b + S4c are all live.
 */
export function securityIncidentReportsOn() {
  return webQrCheckinOn() && on('SECURITY_INCIDENT_REPORTS');
}

/** New incidents one member may create per rolling 24 hours (SECURITY_REPORT_MAX_PER_DAY, default 3). */
export function securityReportMaxPerDay() {
  const n = Math.floor(Number(process.env.SECURITY_REPORT_MAX_PER_DAY));
  return Number.isFinite(n) && n >= 1 ? n : 3;
}

/**
 * Admin-portal audit S2/S3. Off unless ADMIN_REASONS_REQUIRED is set. On, an admin must give a non-empty `reason`
 * to suspend a member, delete a gym owner, or change pricing/payout/payment platform settings: 400 reason_required
 * otherwise. Off, a reason is optional (and stored in AuditLog.reason when given).
 */
export function adminReasonsRequiredOn() {
  return on('ADMIN_REASONS_REQUIRED');
}

/**
 * Programmes P1 (docs/specs/programmes-nutrition.md in the parent repo): free day-by-day programmes members can
 * start, and gym days completed by a check-in. Off unless PROGRAMMES_CATALOGUE is set: member routes answer 404
 * feature_disabled. FitFlex's authoring screens (/admin/programmes*) work while it is off, so programmes can be
 * prepared before launch; they report the flag as `catalogueOn`.
 */
export function programmesCatalogueOn() {
  return on('PROGRAMMES_CATALOGUE');
}

/**
 * Partner plans · P1 foundation (parent repo docs/plans/partner-monetisation-assessment-2026-11-29.md;
 * docs/partner-plans-api.md). Off unless PARTNER_PLANS is set: every /partner/plans, /me/partner-plan and
 * /admin/partner-* route answers 404 feature_disabled before sign-in is checked. On, the routes only READ:
 * nothing is charged and nothing is refused because of a plan.
 */
export function partnerPlansOn() {
  return on('PARTNER_PLANS');
}

/**
 * How plan entitlements are applied (PARTNER_PLANS_ENFORCE), the pattern of orgAuthzMode:
 *   'off'     entitlements are computed and shown only (default)
 *   'shadow'  as off; later phases will also log what would have been refused
 *   'enforce' later phases will refuse what a plan does not include
 * Needs PARTNER_PLANS. P1 reports this value to admins and does nothing else with it: no route
 * consults a plan in any mode.
 */
export function partnerPlansEnforceMode() {
  if (!on('PARTNER_PLANS')) return 'off';
  const value = String(process.env.PARTNER_PLANS_ENFORCE ?? '').trim().toLowerCase();
  return value === 'shadow' || value === 'enforce' ? value : 'off';
}

/**
 * Partner monetisation · P2 Commercial Management Centre (docs/partner-commercial-api.md). Off unless
 * PARTNER_COMMERCIAL is set AND PARTNER_PLANS is on: every /admin/partner-commercial* route answers 404
 * feature_disabled before sign-in is checked. On, admins configure plans, cohorts, arrangements, complimentary
 * subscriptions and overrides, each approved by a second person. Still nothing is charged and nothing is refused.
 */
export function partnerCommercialOn() {
  return on('PARTNER_PLANS') && on('PARTNER_COMMERCIAL');
}

/**
 * Partner monetisation · P4 billing (docs/partner-billing-api.md). Independent switches, ALL OFF by default:
 *   PARTNER_BILLING                the billing engine and its admin routes (needs PARTNER_PLANS + PARTNER_COMMERCIAL).
 *   PARTNER_BILLING_INVOICING      issuing an invoice (giving it a number). Off: invoices stay drafts.
 *   PARTNER_BILLING_PAYMENTS       payment notices, verification and approval.
 *   PARTNER_BILLING_JOBS           the scheduled lifecycle run (renewals, trial end, grace, expiry).
 *   PARTNER_BILLING_NOTIFICATIONS  preparing billing notifications. P4 never sends one.
 *   PARTNER_BILLING_PROVIDER       reserved for a payment provider. P4 reads it and does nothing with it.
 * None of them restricts a partner: enforcement stays PARTNER_PLANS_ENFORCE, capped at shadow. Every document
 * made while these are on is a TEST document (the database refuses anything else).
 */
export function partnerBillingOn() {
  return partnerCommercialOn() && on('PARTNER_BILLING');
}
export const partnerBillingInvoicingOn = () => partnerBillingOn() && on('PARTNER_BILLING_INVOICING');
/**
 * P6.1 §5: PARTNER_BILLING_STANDARD_AUTO_ISSUE (default OFF; needs PARTNER_BILLING_INVOICING). When on, the FIRST invoice
 * of a partner's own standard request (a published plan or add-on at its approved price, no discount, exemption,
 * commitment, hold, override or negotiated term) is issued by the system at once, through the same numbering, tax
 * and invoice controls finance uses. Anything discretionary stays a draft for a person (maker-checker unchanged).
 * Renewals already issue this way under PARTNER_BILLING_INVOICING. Never on in production without authorisation.
 */
export const partnerBillingStandardAutoIssueOn = () => partnerBillingInvoicingOn() && on('PARTNER_BILLING_STANDARD_AUTO_ISSUE');
export const partnerBillingPaymentsOn = () => partnerBillingOn() && on('PARTNER_BILLING_PAYMENTS');
export const partnerBillingJobsOn = () => partnerBillingOn() && on('PARTNER_BILLING_JOBS');
export const partnerBillingNotificationsOn = () => partnerBillingOn() && on('PARTNER_BILLING_NOTIFICATIONS');
export const partnerBillingProviderOn = () => partnerBillingOn() && on('PARTNER_BILLING_PROVIDER');

/**
 * Partner monetisation · P5c provider payments (AzamPay SANDBOX only; docs/partner-provider-payments-api.md). ALL OFF by
 * default, each one needs PARTNER_BILLING_PROVIDER (and so PARTNER_BILLING):
 *   PARTNER_BILLING_PROVIDER_INITIATION  sending a checkout to AzamPay at all (the kill switch for provider calls).
 *   PARTNER_BILLING_PROVIDER_CHECKOUT    the partner-facing checkout and attempt routes.
 *   PARTNER_BILLING_PROVIDER_ADMIN       the Revenue Centre provider views and actions.
 *   PARTNER_BILLING_PROVIDER_RECONCILE   the scheduled recovery and daily reconciliation.
 * A callback for an attempt that already exists is processed whatever these say: switching off never strands money.
 */
export const partnerProviderInitiationOn = () => partnerBillingProviderOn() && on('PARTNER_BILLING_PROVIDER_INITIATION');
export const partnerProviderCheckoutOn = () => partnerBillingProviderOn() && on('PARTNER_BILLING_PROVIDER_CHECKOUT');
export const partnerProviderAdminOn = () => partnerBillingProviderOn() && on('PARTNER_BILLING_PROVIDER_ADMIN');
export const partnerProviderReconcileOn = () => partnerBillingProviderOn() && on('PARTNER_BILLING_PROVIDER_RECONCILE');
/**
 * P5c.1 §3: AzamPay does not sign the callback amount and sends no currency, and its documentation does not guarantee that a
 * signed success equals the checkout amount. While this is off (default), every signed success is HELD for two-person,
 * evidenced reconciliation (case amount_not_attested) and nothing is applied automatically. Turn on only after AzamPay confirms
 * in writing (or signs the amount) that a signed success is for exactly the requested amount and currency.
 */
export const partnerProviderAmountAttestedOn = () => partnerBillingProviderOn() && on('PARTNER_BILLING_PROVIDER_AMOUNT_ATTESTED');
/**
 * P6 (P5c.1 follow-up F-2): the emergency pause for AUTOMATED allocation of provider money. Off (default) = not paused.
 * While on, signed callbacks are still received, checked and recorded (verifications, held cases, events), but neither the
 * callback nor the scheduled job turns a recorded verification into a notice or an allocation; the backlog shows in the
 * Revenue Centre health and figures. Two-person case resolution is unaffected. Turning it off lets the job allocate the
 * backlog once (allocation is idempotent). Independent of the other switches, so it works even while they are being changed.
 */
export const partnerProviderAllocationPaused = () => on('PARTNER_BILLING_PROVIDER_ALLOCATION_PAUSED');

/**
 * Partner monetisation · P4b modular add-ons (docs/partner-addons-api.md). Off unless PARTNER_ADDONS is set AND
 * PARTNER_BILLING is on: every add-on route answers 404 feature_disabled, the resolver ignores add-ons, and the
 * lifecycle run leaves them alone. On, add-ons are TEST records like everything in billing; they can only ADD to
 * what a partner is entitled to, and nothing is restricted (enforcement stays PARTNER_PLANS_ENFORCE, capped at shadow).
 */
export const partnerAddOnsOn = () => partnerBillingOn() && on('PARTNER_ADDONS');
/**
 * P4b.1: whether a PARTNER may place an add-on order themself (POST /partner/addons/orders, renew). Off by default and
 * not to be set anywhere real: live partner purchases are not authorised. Off, a partner can read, preview and ask to
 * cancel; orders are placed by billing staff on test accounts only. Needs PARTNER_ADDONS.
 */
export const partnerAddOnsSelfServiceOn = () => partnerAddOnsOn() && on('PARTNER_ADDONS_SELF_SERVICE');

/**
 * Partner monetisation · P4c usage (docs/partner-usage-api.md). All off by default; each needs PARTNER_BILLING.
 *   PARTNER_USAGE           the meter registry, consumption ledger, allowances, packs, rating, periods, reconciliation,
 *                           disputes and the Usage Management Centre routes. TEST records only; nothing is restricted.
 *   PARTNER_USAGE_ADAPTERS  the real adapters that read gym messages, campaigns, vendor import rows and delivered services
 *                           into the ledger. Off: only explicit test events are recorded.
 *   PARTNER_USAGE_SYNTHETIC the synthetic adapter for meters with no reliable source (test fixtures). Never on outside tests.
 * Partner-placed overage authorisations and budgets follow PARTNER_ADDONS_SELF_SERVICE (off).
 */
export const partnerUsageOn = () => partnerBillingOn() && on('PARTNER_USAGE');
export const partnerUsageAdaptersOn = () => partnerUsageOn() && on('PARTNER_USAGE_ADAPTERS');
export const partnerUsageSyntheticOn = () => partnerUsageOn() && on('PARTNER_USAGE_SYNTHETIC');
/** P5a: the service-cost registry, provider reconciliation, margin reports and the pricing simulator (TEST). Off by default. */
export const partnerCostsOn = () => partnerUsageOn() && on('PARTNER_USAGE_COSTS');
/** P5b: retention policies, legal holds and archival manifests (BL-52; nothing is ever deleted or moved). Off by default. */
export const partnerRetentionOn = () => partnerUsageOn() && on('PARTNER_USAGE_RETENTION');
/** P5b: the finance-only billing-account lookup (BL-50, scope partner_billing_lookup). Off by default. */
export const partnerBillingLookupOn = () => partnerBillingOn() && on('PARTNER_BILLING_LOOKUP');
/**
 * P5b: the isolated usage observation store and the Commercial Intelligence routes. TEST / synthetic data only;
 * observation of production sources is NOT authorised. PARTNER_OBSERVATION_ENVIRONMENTS lists where it may run (no default).
 */
export const partnerObservationOn = () => partnerUsageOn() && on('PARTNER_USAGE_OBSERVATION');
/**
 * Partner monetisation P5b.1 · controlled removal of an ENDED observation run's records and aggregates (two people),
 * PARTNER_OBSERVATION_REMOVAL. Off by default. Needs observation on and an allowlisted non-production environment;
 * production deletion is not authorised.
 */
export const partnerObservationRemovalOn = () => partnerObservationOn() && on('PARTNER_OBSERVATION_REMOVAL');

/**
 * Gym directory Phase 1 · the central gym commerce gate (src/services/gym-commerce-gate.mjs), GYM_COMMERCE_GATE:
 *   'off'      (default) only the mandatory rules apply: a directory-only, onboarding, suspended, closed or merged gym
 *              sells and admits nothing. These match what the legacy status checks already refused, and a directory
 *              listing is refused in EVERY mode.
 *   'shadow'   as off, and the extra rules for existing partners (an active gym with no owner, flagged for review)
 *              are assessed and logged as "would refuse", never applied.
 *   'enforce'  the extra rules refuse too.
 */
export function gymCommerceGateMode() {
  const value = String(process.env.GYM_COMMERCE_GATE ?? '').trim().toLowerCase();
  if (value === 'shadow') return 'shadow';
  if (value === 'enforce') return 'enforce';
  return 'off';
}
/**
 * Gym directory Phase 1 · admin directory tools (GYM_DIRECTORY). Off: the admin state-change endpoint answers 404
 * feature_disabled. There are no public directory endpoints or screens in Phase 1 whatever this says.
 */
export const gymDirectoryOn = () => on('GYM_DIRECTORY');

/**
 * Gym directory Phase 2 · on what basis a gym that is not a partner may be published (GYM_DIRECTORY_PUBLICATION_BASES, a
 * comma-separated list). Owner decision 2026-12-14: only the owner's recorded permission, until a separate policy decision
 * is made. Unset, empty or with any word it does not know: owner permission only. Whatever this says, an owner who
 * declined or withdrew is never published, and publishing shows nothing to the public by itself.
 */
export function directoryPublicationBases() {
  const known = ['owner_consent', 'public_source', 'admin_decision'];
  const asked = String(process.env.GYM_DIRECTORY_PUBLICATION_BASES ?? '').split(',').map(s => s.trim()).filter(Boolean);
  return asked.length && asked.every(b => known.includes(b)) ? [...new Set(['owner_consent', ...asked])] : ['owner_consent'];
}
/** Months after which a listing's details are due another check (GYM_DIRECTORY_REVERIFY_MONTHS, 1 to 36; default 6). */
export function directoryReverifyMonths() {
  const n = Number(process.env.GYM_DIRECTORY_REVERIFY_MONTHS);
  return Number.isInteger(n) && n >= 1 && n <= 36 ? n : 6;
}
/**
 * Gym directory Phase 4 · owners claim their gym's listing, and supervisors decide (GYM_CLAIMS; docs/gym-claims.md). Needs
 * GYM_DIRECTORY too. Off: every claim route answers 404 feature_disabled. An approved claim never lets a gym sell anything.
 */
export const gymClaimsOn = () => gymDirectoryOn() && on('GYM_CLAIMS');
/**
 * Gym directory Phase 5 · a claimed listing becomes a partner gym (GYM_ACTIVATION; docs/gym-activation.md). Needs GYM_DIRECTORY
 * too. Off: the activation routes answer 404 feature_disabled and every other route behaves as before. On, a gym that began
 * as a listing becomes active only through its checklist, also from the older state route and after KYC approval.
 */
export const gymActivationOn = () => gymDirectoryOn() && on('GYM_ACTIVATION');
/**
 * Gym directory Phase 6 · members ask for a listed gym or report a mistake (GYM_DEMAND; docs/gym-demand.md). Needs GYM_DIRECTORY
 * and GYM_DIRECTORY_PUBLIC too: there is nothing to ask for while nobody can see the listings. Off: 404 feature_disabled.
 */
export const gymDemandOn = () => gymDirectoryOn() && on('GYM_DIRECTORY_PUBLIC') && on('GYM_DEMAND');
/**
 * Gym directory Phase 8 · a supervisor adds many draft listings from one file (GYM_IMPORT; docs/gym-import.md). Needs
 * GYM_DIRECTORY too. Off: 404 feature_disabled.
 */
export const gymImportOn = () => gymDirectoryOn() && on('GYM_IMPORT');

/**
 * Every FitFlex Pass opens every gym level, with fewer visits at the higher ones (PASS_ALL_GYMS; docs/pass-all-gyms.md).
 * A tier follows it only when its Settings row also has `allGyms`. Off, or without that setting: a pass opens the levels
 * its gymAccess covers and every visit counts once, as before.
 */
export const passAllGymsOn = () => on('PASS_ALL_GYMS');

/**
 * A gym's own payment QR also checks members in (GYM_PAYMENT_QR; docs/gym-payment-qr.md): staff link it once, and a member
 * who scans it confirms the gym and checks in. Off: the admin routes answer 404 feature_disabled and a scanned payment QR is
 * refused as before (invalid_gym_qr).
 */
export const gymPaymentQrOn = () => on('GYM_PAYMENT_QR');

/**
 * Members may pay FitFlex's own Lipa Namba by hand and send the SMS, a receipt or the transaction ID; staff check it and
 * approve (LIPA_NAMBA_PAYMENTS; docs/lipa-namba-payments.md). Needs the Lipa Namba in Settings too. Meant for the time
 * before AzamPay is live. Off: GET /payments/options has no `lipaNamba` block and the member's routes answer 404 feature_disabled.
 */
export const lipaNambaPaymentsOn = () => on('LIPA_NAMBA_PAYMENTS');

/**
 * A gym owner's own book of money in and out (GYM_CASH_BOOK; docs/gym-cash-book.md). Off: every route answers
 * 404 feature_disabled and nothing else reads or writes the book.
 */
export const gymCashBookOn = () => on('GYM_CASH_BOOK');

/**
 * A gym owner sees the gym's own plans sold in the app, FitFlex's commission and the gym's share (GYM_PLAN_SALES;
 * docs/gym-plan-sales.md). Off: the route answers 404 feature_disabled.
 */
export const gymPlanSalesOn = () => on('GYM_PLAN_SALES');
/**
 * The first EAT day whose sales count (GYM_PLAN_SALES_FROM, YYYY-MM-DD), so that sales made while testing are never shown
 * as money for the gym. As it was written: when it is no real day the service stays off, whatever GYM_PLAN_SALES says.
 */
export const gymPlanSalesFrom = () => String(process.env.GYM_PLAN_SALES_FROM ?? '').trim();
/**
 * The weekly statement that pays a gym for those sales (GYM_PLAN_STATEMENTS; docs/gym-plan-statements.md). Needs GYM_PLAN_SALES
 * and its first day too. Off: every route answers 404 feature_disabled, the weekly job does nothing, and the owner's page of
 * sales says nothing about being paid.
 */
export const gymPlanStatementsOn = () => on('GYM_PLAN_STATEMENTS');

/**
 * Shop orders collected at a gym (GYM_PARCELS; docs/gym-parcels.md): the gym takes the parcel in, the buyer shows a code and
 * the gym hands it over. Off: every route answers 404 feature_disabled, and sellers mark pickup orders ready and delivered
 * themselves, as before.
 */
export const gymParcelsOn = () => on('GYM_PARCELS');

/**
 * A member sends their own recorded runs to their own Strava (STRAVA_SEND; docs/strava-send.md). Off: every route
 * answers 404 feature_disabled and nothing is ever sent to Strava. The routes are also off while a Strava setting is
 * missing (stravaConfig in strava.mjs).
 */
export const stravaSendOn = () => on('STRAVA_SEND');

/**
 * FitFlex Rewards (internal name Loyalty) · M1 foundation (docs/loyalty-m1-foundation.md; parent repo
 * docs/plans/rewards-m0-assessment-2026-12-16.md; owner approval 2026-12-16). ALL OFF unless set. Precedence:
 *   LOYALTY                    umbrella. Off: every /admin/loyalty*, /owner/loyalty*, /me/loyalty* and /loyalty* route
 *                              answers 404 feature_disabled before sign-in, and nothing reads or writes Loyalty tables.
 *   LOYALTY_STAMPS             stamp collection (processor + reconciliation, M3/4). Needs LOYALTY. Off = a processing
 *                              pause: no stamp is written; earned stamps and rewards are untouched.
 *   LOYALTY_REDEEM             reward codes and redemption (M6). Needs LOYALTY. Off: rewards stay listed and keep their
 *                              expiry; nothing is redeemed.
 *   LOYALTY_NOTIFICATIONS      loyalty notices (M9). Needs LOYALTY.
 *   LOYALTY_PLATFORM_MEMBERS   lets FitFlex ALLOW the platform_pass category at a gym (D-R01). Needs LOYALTY.
 *   LOYALTY_SPONSORED_MEMBERS  lets FitFlex ALLOW the sponsored (company / insurer, b2b_benefit) category. Needs LOYALTY.
 *   LOYALTY_CAMPAIGNS          M2: partner campaign management and FitFlex approval routes (/owner/loyalty/…/campaigns,
 *                              /admin/loyalty/campaigns…). Needs LOYALTY. Off: those routes answer 404 feature_disabled.
 *   LOYALTY_LIFECYCLE          M2: the campaign lifecycle processor (activation, end → closing, restriction watch,
 *                              finalisation). Needs LOYALTY. Runs when called, and every hour only while
 *                              LOYALTY_LIFECYCLE_JOB is also true (functions/loyalty-jobs.mjs, docs/loyalty-rollout.md).
 *   LOYALTY_ENROLMENT          M3: member discovery, joining, withdrawal and stamp-card routes (/me/loyalty…), and the
 *                              admin availability and enrolment-removal routes. Needs LOYALTY. Off: those routes answer
 *                              404 feature_disabled; existing enrolments, stamps and reservations are untouched.
 *   LOYALTY_WELCOME_CREDITS    M5B (D-R41): lets approved terms credit up to 3 recent qualifying visits when a member joins.
 *                              Needs LOYALTY + LOYALTY_STAMPS. Off: terms may not set it and nothing is credited.
 *   LOYALTY_AVAILABILITY_CONTROL  D-R26: the admin availability and first-activation records ONLY. Deliberately does NOT need
 *                              LOYALTY, so an intentional shutdown can be recorded while the programme is switched off.
 *   LOYALTY_RECONCILIATION     M4: the reconciler (compares check-ins with the stamp ledger, repairs missed stamps and
 *                              reversals, produces finalisation-ready runs) and its read-only admin views; the lifecycle
 *                              reconciles closing campaigns before finalising. Needs LOYALTY and LOYALTY_STAMPS.
 *   LOYALTY_ADMIN_REPLAY       M4: admin-started runs, previews and replays (campaign, gym, period). Needs
 *                              LOYALTY_RECONCILIATION. Off: reads only.
 *   LOYALTY_ISSUANCE           M6a (D-R49): turns completed cards (LoyaltyCompletion pending_issuance) into issued rewards;
 *                              validity starts at issuance. Needs LOYALTY. Off: completed cards wait, nothing is lost.
 *                              Independent of LOYALTY_REDEEM: issued while redemption is off, a reward's validity is
 *                              protected by a global redemption interruption (D-R17/D-R50).
 *   LOYALTY_REDEEM             (above) M6a: member reward codes, partner validate/confirm, recent redemptions. Off: issued
 *                              rewards keep their (protected) expiry; nothing is redeemed.
 *   LOYALTY_REDEMPTION_CORRECTIONS  M6b: partner correction requests, member disputes and FitFlex decisions. Needs
 *                              LOYALTY only (A3, 2026-12-21): a redemption interruption never stops reporting a past
 *                              problem, reviewing a case or recording a decision. Restoring a reward never overrides the
 *                              redemption switch: a restored reward is redeemable only while LOYALTY_REDEEM is on.
 *   LOYALTY_AUTO_ENABLE        founder 2026-12-30: every approved partner gym gets Rewards without an admin opening it, as soon
 *                              as it is approved and, for gyms that already are partners, from the hourly job. Needs
 *                              LOYALTY. Never touches a gym an admin opened or turned off. Off: no gym is opened by itself;
 *                              gyms already opened stay as they are. docs/loyalty-rollout.md §4.
 * Settings (platform-only, never partner-editable): LOYALTY_CODE_TTL_MINUTES (5), LOYALTY_CODE_MAX_ATTEMPTS (5),
 * LOYALTY_CORRECTION_WINDOW_MINUTES (15). Secret: LOYALTY_CODE_HMAC_KEYS ("keyId:secret,…", each secret ≥ 32
 * characters) with LOYALTY_CODE_KEY_ID naming the current key; owner-provisioned, checked at start (src/shared/loyalty-redemption-config.mjs).
 * A category is usable by a campaign only when its env switch is on (where it has one) AND the admin's per-gym
 * enablement allows it AND the campaign's terms include it: a gym can narrow FitFlex's choice, never widen it, and no
 * client or partner setting can turn any of these on. Trainer attendance is never eligible in the MVP (D-R02).
 */
export const LOYALTY_FLAGS = Object.freeze(['LOYALTY', 'LOYALTY_STAMPS', 'LOYALTY_REDEEM', 'LOYALTY_NOTIFICATIONS',
  'LOYALTY_PLATFORM_MEMBERS', 'LOYALTY_SPONSORED_MEMBERS', 'LOYALTY_CAMPAIGNS', 'LOYALTY_LIFECYCLE', 'LOYALTY_ENROLMENT',
  'LOYALTY_AVAILABILITY_CONTROL', 'LOYALTY_RECONCILIATION', 'LOYALTY_ADMIN_REPLAY', 'LOYALTY_WELCOME_CREDITS',
  'LOYALTY_ISSUANCE', 'LOYALTY_REDEMPTION_CORRECTIONS', 'LOYALTY_AUTO_ENABLE']);
export const loyaltyOn = () => on('LOYALTY');
export const loyaltyStampsOn = () => loyaltyOn() && on('LOYALTY_STAMPS');
export const loyaltyRedeemOn = () => loyaltyOn() && on('LOYALTY_REDEEM');
export const loyaltyNotificationsOn = () => loyaltyOn() && on('LOYALTY_NOTIFICATIONS');
export const loyaltyPlatformMembersOn = () => loyaltyOn() && on('LOYALTY_PLATFORM_MEMBERS');
export const loyaltySponsoredMembersOn = () => loyaltyOn() && on('LOYALTY_SPONSORED_MEMBERS');
export const loyaltyCampaignsOn = () => loyaltyOn() && on('LOYALTY_CAMPAIGNS');
export const loyaltyLifecycleOn = () => loyaltyOn() && on('LOYALTY_LIFECYCLE');
export const loyaltyEnrolmentOn = () => loyaltyOn() && on('LOYALTY_ENROLMENT');
export const loyaltyAvailabilityControlOn = () => on('LOYALTY_AVAILABILITY_CONTROL') || loyaltyEnrolmentOn();
export const loyaltyWelcomeCreditsOn = () => loyaltyStampsOn() && on('LOYALTY_WELCOME_CREDITS');
export const loyaltyReconciliationOn = () => loyaltyStampsOn() && on('LOYALTY_RECONCILIATION');
export const loyaltyAdminReplayOn = () => loyaltyReconciliationOn() && on('LOYALTY_ADMIN_REPLAY');
export const loyaltyIssuanceOn = () => loyaltyOn() && on('LOYALTY_ISSUANCE');
export const loyaltyRedemptionCorrectionsOn = () => loyaltyOn() && on('LOYALTY_REDEMPTION_CORRECTIONS');
export const loyaltyAutoEnableOn = () => loyaltyOn() && on('LOYALTY_AUTO_ENABLE');

/** Every Loyalty switch as the server sees it now (what loyalty-rules takes as `env`). */
export function loyaltyFlags() {
  return {
    loyalty: loyaltyOn(), stamps: loyaltyStampsOn(), redeem: loyaltyRedeemOn(), notifications: loyaltyNotificationsOn(),
    platformMembers: loyaltyPlatformMembersOn(), sponsoredMembers: loyaltySponsoredMembersOn(),
    campaigns: loyaltyCampaignsOn(), lifecycle: loyaltyLifecycleOn(), enrolment: loyaltyEnrolmentOn(),
    reconciliation: loyaltyReconciliationOn(), adminReplay: loyaltyAdminReplayOn(), welcomeCredits: loyaltyWelcomeCreditsOn(),
    issuance: loyaltyIssuanceOn(), corrections: loyaltyRedemptionCorrectionsOn(), autoEnable: loyaltyAutoEnableOn(),
  };
}

/** First guard on every Loyalty route: 404 feature_disabled while LOYALTY is off (before sign-in is checked). */
export function requireLoyalty(_req, res, next) {
  if (!loyaltyOn()) return res.status(404).json({ error: 'feature_disabled' });
  next();
}

/** Availability records (D-R26): reachable with LOYALTY off, given LOYALTY_AVAILABILITY_CONTROL. */
export function requireLoyaltyAvailabilityControl(_req, res, next) {
  if (!loyaltyAvailabilityControlOn()) return res.status(404).json({ error: 'feature_disabled' });
  next();
}

/** M3 member and enrolment routes: 404 feature_disabled unless LOYALTY and LOYALTY_ENROLMENT are both on (before sign-in). */
export function requireLoyaltyEnrolment(_req, res, next) {
  if (!loyaltyEnrolmentOn()) return res.status(404).json({ error: 'feature_disabled' });
  next();
}

/** M4 reconciliation reads: 404 feature_disabled unless LOYALTY, LOYALTY_STAMPS and LOYALTY_RECONCILIATION are on. */
export function requireLoyaltyReconciliation(_req, res, next) {
  if (!loyaltyReconciliationOn()) return res.status(404).json({ error: 'feature_disabled' });
  next();
}

/** M4 admin runs and replays: also need LOYALTY_ADMIN_REPLAY. */
export function requireLoyaltyAdminReplay(_req, res, next) {
  if (!loyaltyAdminReplayOn()) return res.status(404).json({ error: 'feature_disabled' });
  next();
}

/** M6a member codes and partner redemption routes: 404 feature_disabled unless LOYALTY and LOYALTY_REDEEM are on. */
export function requireLoyaltyRedeem(_req, res, next) {
  if (!loyaltyRedeemOn()) return res.status(404).json({ error: 'feature_disabled' });
  next();
}

/** M6b redemption cases (A3): 404 feature_disabled unless LOYALTY and LOYALTY_REDEMPTION_CORRECTIONS are on. Not LOYALTY_REDEEM. */
export function requireLoyaltyRedemptionCorrections(_req, res, next) {
  if (!loyaltyRedemptionCorrectionsOn()) return res.status(404).json({ error: 'feature_disabled' });
  next();
}

/** M2 campaign routes: 404 feature_disabled unless LOYALTY and LOYALTY_CAMPAIGNS are both on (before sign-in). */
export function requireLoyaltyCampaigns(_req, res, next) {
  if (!loyaltyCampaignsOn()) return res.status(404).json({ error: 'feature_disabled' });
  next();
}

/**
 * FBS-1.0b (owner approval 2026-12-17), dormant by default.
 * STAFF_SESSION_REVOCATION: a gym staff member's existing sessions end when they are removed, lose a permission or
 * a gym, are suspended, or when an owner leaves a gym they work at (they are then taken off that gym).
 * STRICT_GYM_SCOPE: a gymId that is not the caller's is refused (403 not_your_gym) instead of being replaced by
 * their own gyms; the operator dashboard's settlement block follows the account's current scope; removing a trainer
 * who is not at the caller's gyms is refused; one owner's edits to a staff member shared with another owner are
 * limited to their own gyms.
 */
export function staffSessionRevocationOn() {
  return on('STAFF_SESSION_REVOCATION');
}
export function strictGymScopeOn() {
  return on('STRICT_GYM_SCOPE');
}

/**
 * Website intake: POST /website/leads and POST /website/events take the public website's lead forms and button counts
 * (moved from the website's own Supabase project). Off unless WEBSITE_INTAKE is set, so a deploy changes nothing.
 */
export const websiteIntakeOn = () => on('WEBSITE_INTAKE');
export function requireWebsiteIntake(req, res, next) {
  if (!websiteIntakeOn()) return res.status(404).json({ error: 'feature_disabled' });
  next();
}

/**
 * Acquisition gateway (initiative IOS; ACQUISITION_GATEWAY.md): the permanent install link's store addresses
 * (GET /public/app-distribution, /admin/app-distribution), the /join page's cookie-less events
 * (POST /public/acquisition/events), a person's own "how did you hear of us" (/me/acquisition-source), the funnel
 * report (/admin/acquisition/overview) and the TestFlight expiry check. Off unless ACQUISITION_GATEWAY is set, so a
 * deploy changes nothing: the public config answers { enabled: false }, every other route 404 feature_disabled
 * (before sign-in is checked), and the job does nothing.
 */
export const acquisitionGatewayOn = () => on('ACQUISITION_GATEWAY');
export function requireAcquisitionGateway(req, res, next) {
  if (!acquisitionGatewayOn()) return res.status(404).json({ error: 'feature_disabled' });
  next();
}

/**
 * Partner monetisation · P6 Partner Commercial Centre (docs/partner-centre-api.md). Both OFF by default.
 *   PARTNER_COMMERCIAL_CENTRE          the partner-facing centre reads (overview, entitlements, plans, notices, terms) and billing
 *                                      enquiries. Needs PARTNER_PLANS. Reads only; nothing is charged or restricted.
 *   PARTNER_SUBSCRIPTION_SELF_SERVICE  the billing-account owner may ask for a plan change themself (subscribe or upgrade, trial,
 *                                      downgrade or cancel at the period end, resume, withdraw an unissued request). Needs the
 *                                      centre and PARTNER_BILLING. Every request runs through the existing lifecycle rules; an
 *                                      invoice stays a DRAFT until finance issues it; nothing is active before a verified payment.
 * A client switch (portal NEXT_PUBLIC_PARTNER_COMMERCIAL_CENTRE, mobile PARTNER_COMMERCIAL_CENTRE) only shows the entry: every
 * route checks these and the caller's own account.
 */
export const partnerCentreOn = () => partnerPlansOn() && on('PARTNER_COMMERCIAL_CENTRE');
export const partnerSubscriptionSelfServiceOn = () => partnerCentreOn() && partnerBillingOn() && on('PARTNER_SUBSCRIPTION_SELF_SERVICE');

/**
 * Flexi, the FitFlex assistant · AI-1 foundation (docs/ai/flexi-ai1-foundation.md). Mock-only and in-process: no route,
 * no table and no provider call exists yet, so these switches currently gate nothing a customer can reach.
 *   AI_ASSISTANT            umbrella. Off: the assistant service answers feature_disabled before anything else runs.
 *   AI_PUBLIC_ASSISTANT     answers for callers without a session (and public topics for signed-in callers).
 *   AI_MEMBER_ASSISTANT     a signed-in caller's own records (plan, payments, orders).
 *   AI_LIVE_INFERENCE       a paid external model. No live provider exists in AI-1; on or off, only the mock answers.
 *   AI_PARTNER_ASSISTANT    gym owner / trainer / vendor tools (AI-7; none exist yet).
 *   AI_WHATSAPP_ASSISTANT   the WhatsApp channel (AI-8; not wired).
 *   AI_ACTIONS              anything that writes (AI-9; no write tool exists).
 * Every switch needs AI_ASSISTANT. Fail closed: only 1 / true / on / yes switch one on; a missing, empty or
 * unrecognised value ("enabled", "maybe", "2") is off, and a name outside this list is always off.
 */
export const AI_ASSISTANT_FLAGS = Object.freeze(['AI_ASSISTANT', 'AI_PUBLIC_ASSISTANT', 'AI_MEMBER_ASSISTANT',
  'AI_LIVE_INFERENCE', 'AI_PARTNER_ASSISTANT', 'AI_WHATSAPP_ASSISTANT', 'AI_ACTIONS']);
/** The assistant switches as booleans, read from `env` (the process environment unless a spec passes its own). */
export function aiAssistantFlags(env = process.env) {
  const set = name => TRUE_VALUES.has(String(env?.[name] ?? '').trim().toLowerCase());
  const umbrella = set('AI_ASSISTANT');
  return Object.freeze(Object.fromEntries(AI_ASSISTANT_FLAGS.map(name => [name, umbrella && set(name)])));
}
/** True when the named assistant switch (and the umbrella) is on. Unknown names are off. */
export const aiAssistantFlagOn = (name, env = process.env) => aiAssistantFlags(env)[name] === true;
/**
 * AI_KNOWLEDGE_ADMIN (AI-2B): the staff API for writing, reviewing and publishing what Flexi may say, and its
 * retrieval simulator (functions/assistant-knowledge-admin.mjs). Off by default: every route answers 404
 * feature_disabled. Deliberately NOT under AI_ASSISTANT, so the knowledge base can be prepared and reviewed while
 * every customer-facing assistant switch stays off; turning it on shows nothing to any customer.
 */
export const aiKnowledgeAdminOn = () => on('AI_KNOWLEDGE_ADMIN');
export const requireAiKnowledgeAdmin = gate(aiKnowledgeAdminOn);

/**
 * Reporting reviews and enquiry threads (slice R8-A; UGC_REPORTS.md): POST /social/reports also takes gym_review,
 * trainer_review, product_review, trainer_enquiry and shop_enquiry, from members, trainers, vendors and gym
 * accounts, and moderators act on them in the same queue. Off unless UGC_REPORTS_EXTENDED is set: the new target
 * types answer 400 invalid_report as any unknown type does, and the route stays member-only.
 */
export const ugcReportsExtendedOn = () => on('UGC_REPORTS_EXTENDED');

/**
 * Service messages on WhatsApp (WHATSAPP_SERVICE_MESSAGES; WHATSAPP_SETUP.md): session and pass reminders go by WhatsApp
 * first with SMS as the way back, and some in-app notices go by WhatsApp when no phone took the push. Off unless set.
 * It also needs a configured provider, the admin switch and Meta's approval of each template.
 */
export function whatsappServiceMessagesOn() {
  return on('WHATSAPP_SERVICE_MESSAGES');
}
