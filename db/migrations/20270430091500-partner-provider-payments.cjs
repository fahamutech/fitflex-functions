// Partner monetisation · P5c: partner invoice payment through the AzamPay SANDBOX (owner decisions P5C-1..P5C-5, 2026-12-23).
//
//  PartnerPaymentAttempt  one checkout against one invoice: the amount is the server's snapshot of the whole balance (P5C-2),
//                         made by the billing-account owner (P5C-3). Status moves forward only (trigger). One live attempt per
//                         invoice; one attempt per (account, idempotency key); one attempt per provider transaction.
//                         Only the last three digits of the phone are kept. P5c.1: the destination is kept only as a keyed
//                         HMAC (destinationKey, for rate limits) and the idempotency fingerprint is a keyed HMAC too
//                         (fingerprintKeyVersion names the key), so a number cannot be recovered from the table.
//  PartnerProviderEvent   every callback that names a P5c reference, allowlisted fields only (no phone, no signature, no
//                         credentials, no raw payload). dedupeKey = transaction + status: a repeat changes nothing.
//  PartnerProviderCase    money that arrived but could not be applied automatically (amount differs, a second success, a
//                         reference already used, retries exhausted, success after a failure or for a closed attempt).
//                         Closed only by a two-person request (kind provider_payment_resolve). P5c.1 adds amount_not_attested
//                         (AzamPay does not sign the amount) and outcome_unknown (no definitive answer: money may have moved);
//                         an outcome_unknown case is also closed by the system as 'superseded' once a SIGNED callback arrives.
// Every row is a TEST row (CHECK "isTest" = true), like the rest of partner billing.
//
// down: refused while any attempt, event, case or provider_payment_resolve request exists.
const NEW_KINDS = ['provider_payment_resolve'];
const STATUSES = ['created', 'initiating', 'pending_provider', 'verification_pending', 'verified', 'allocated', 'paid_unapplied',
  'failed', 'cancelled', 'expired', 'reconciliation_required', 'reversed'];
const LIVE = ['created', 'initiating', 'pending_provider', 'verification_pending', 'verified'];
const list = a => a.map(x => `'${x}'`).join(', ');

exports.up = async function up(knex) {
  await knex.schema.createTable('PartnerPaymentAttempt', (t) => {
    t.text('id').primary();
    t.text('reference').notNullable().unique(); // our externalId (30 characters, starts "pbk")
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('invoiceId').notNullable().references('id').inTable('PartnerInvoice').onDelete('RESTRICT');
    t.text('invoiceNumber').notNullable();
    t.bigInteger('amountTzs').notNullable();
    t.text('currency').notNullable().defaultTo('TZS');
    t.text('provider').notNullable().defaultTo('azampay');
    t.text('environment').notNullable();
    t.text('channel').notNullable().defaultTo('mno');
    t.text('operator').notNullable();
    t.text('phoneLast3');
    t.text('initiatedBy').notNullable();
    t.text('idempotencyKey').notNullable();
    t.text('requestHash').notNullable();
    t.text('fingerprintKeyVersion').notNullable();
    t.text('destinationKey').notNullable();
    t.text('status').notNullable();
    t.text('initiationOutcome'); // accepted | refused | unknown
    t.text('providerRequestRef');
    t.text('providerTransactionId');
    t.text('failureReason');
    t.jsonb('verification');
    t.bigInteger('verifiedAmountTzs');
    t.text('noticeId');
    t.text('paymentRequestId');
    t.jsonb('allocation');
    t.integer('allocationTries').notNullable().defaultTo(0);
    t.text('lastAllocationError');
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('initiatedAt', { useTz: true });
    t.timestamp('expiresAt', { useTz: true });
    t.timestamp('verifiedAt', { useTz: true });
    t.timestamp('allocatedAt', { useTz: true });
    t.timestamp('closedAt', { useTz: true });
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.boolean('isTest').notNullable().defaultTo(true);
    t.index(['billingAccountId', 'createdAt'], 'partner_attempt_account_idx');
    t.index(['invoiceId'], 'partner_attempt_invoice_idx');
    t.index(['destinationKey', 'createdAt'], 'partner_attempt_destination_idx');
    t.index(['status', 'updatedAt'], 'partner_attempt_status_idx');
  });
  await knex.raw(`ALTER TABLE "PartnerPaymentAttempt" ADD CONSTRAINT partner_attempt_ck CHECK (
    "isTest" = true AND status IN (${list(STATUSES)}) AND "amountTzs" > 0 AND currency = 'TZS' AND provider = 'azampay'
    AND environment IN ('sandbox', 'live') AND channel = 'mno' AND reference ~ '^pbk[0-9a-z]{27}$'
    AND ("phoneLast3" IS NULL OR "phoneLast3" ~ '^[0-9]{3}$')
    AND "fingerprintKeyVersion" ~ '^[a-z0-9]{1,16}$'
    AND "requestHash" ~ ('^' || "fingerprintKeyVersion" || '[.][0-9a-f]{64}$')
    AND "destinationKey" ~ ('^' || "fingerprintKeyVersion" || '[.][0-9a-f]{64}$')
    AND (status NOT IN ('allocated', 'paid_unapplied') OR ("noticeId" IS NOT NULL AND "paymentRequestId" IS NOT NULL AND "providerTransactionId" IS NOT NULL)))`);
  await knex.raw('CREATE UNIQUE INDEX partner_attempt_idem_uq ON "PartnerPaymentAttempt" ("billingAccountId", "idempotencyKey")');
  await knex.raw(`CREATE UNIQUE INDEX partner_attempt_live_uq ON "PartnerPaymentAttempt" ("invoiceId") WHERE status IN (${list(LIVE)})`);
  await knex.raw('CREATE UNIQUE INDEX partner_attempt_txn_uq ON "PartnerPaymentAttempt" ("providerTransactionId") WHERE "providerTransactionId" IS NOT NULL');
  await knex.raw(`
    CREATE FUNCTION partner_attempt_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
        RAISE EXCEPTION 'partner_attempt_kept: payment attempts are never deleted' USING ERRCODE = 'P0001';
      END IF;
      IF (NEW.reference, NEW."billingAccountId", NEW."invoiceId", NEW."amountTzs", NEW.currency, NEW.environment, NEW."initiatedBy", NEW."idempotencyKey", NEW."requestHash", NEW."fingerprintKeyVersion", NEW."destinationKey")
         IS DISTINCT FROM (OLD.reference, OLD."billingAccountId", OLD."invoiceId", OLD."amountTzs", OLD.currency, OLD.environment, OLD."initiatedBy", OLD."idempotencyKey", OLD."requestHash", OLD."fingerprintKeyVersion", OLD."destinationKey") THEN
        RAISE EXCEPTION 'partner_attempt_fixed: what was asked cannot be changed' USING ERRCODE = 'P0001';
      END IF;
      IF (OLD."providerTransactionId" IS NOT NULL AND NEW."providerTransactionId" IS DISTINCT FROM OLD."providerTransactionId")
         OR (OLD."noticeId" IS NOT NULL AND NEW."noticeId" IS DISTINCT FROM OLD."noticeId") THEN
        RAISE EXCEPTION 'partner_attempt_once: the provider transaction and the notice are recorded once' USING ERRCODE = 'P0001';
      END IF;
      IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
           (OLD.status = 'created' AND NEW.status IN ('initiating', 'cancelled', 'failed'))
        OR (OLD.status = 'initiating' AND NEW.status IN ('pending_provider', 'failed', 'expired', 'verification_pending', 'reconciliation_required'))
        OR (OLD.status = 'pending_provider' AND NEW.status IN ('verification_pending', 'failed', 'expired', 'cancelled', 'reconciliation_required'))
        OR (OLD.status IN ('failed', 'expired', 'cancelled') AND NEW.status IN ('verification_pending', 'reconciliation_required'))
        OR (OLD.status = 'expired' AND NEW.status = 'failed')
        OR (OLD.status = 'verification_pending' AND NEW.status IN ('verified', 'allocated', 'paid_unapplied', 'reconciliation_required'))
        OR (OLD.status = 'verified' AND NEW.status IN ('allocated', 'paid_unapplied', 'reconciliation_required'))
        OR (OLD.status = 'paid_unapplied' AND NEW.status IN ('allocated', 'reversed'))
        OR (OLD.status = 'reconciliation_required' AND NEW.status IN ('allocated', 'paid_unapplied', 'failed'))
        OR (OLD.status = 'allocated' AND NEW.status = 'reversed')) THEN
        RAISE EXCEPTION 'partner_attempt_status: % cannot become %', OLD.status, NEW.status USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_attempt_guard_trg BEFORE UPDATE OR DELETE ON "PartnerPaymentAttempt" FOR EACH ROW EXECUTE FUNCTION partner_attempt_guard();
  `);

  await knex.schema.createTable('PartnerProviderEvent', (t) => {
    t.text('id').primary();
    t.text('attemptId').references('id').inTable('PartnerPaymentAttempt').onDelete('RESTRICT');
    t.text('reference');
    t.text('dedupeKey').unique();
    t.boolean('signed').notNullable();
    t.text('environment');
    t.text('providerStatus');
    t.text('operator');
    t.text('providerTransactionId');
    t.bigInteger('amountTzs');
    t.text('outcome').notNullable();
    t.text('detail');
    t.timestamp('receivedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.boolean('isTest').notNullable().defaultTo(true);
    t.index(['attemptId', 'receivedAt'], 'partner_provider_event_attempt_idx');
    t.index(['receivedAt'], 'partner_provider_event_time_idx');
  });
  await knex.raw(`ALTER TABLE "PartnerProviderEvent" ADD CONSTRAINT partner_provider_event_ck CHECK ("isTest" = true AND outcome IN (
    'applied', 'verification_recorded', 'duplicate', 'unmatched', 'unsigned_ignored', 'malformed', 'held', 'failure_recorded',
    'late_failure_ignored', 'environment_mismatch'))`);
  await knex.raw(`
    CREATE FUNCTION partner_provider_event_append_only() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' AND partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
      RAISE EXCEPTION 'partner_provider_event_kept: provider events are append-only' USING ERRCODE = 'P0001';
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_provider_event_ao BEFORE UPDATE OR DELETE ON "PartnerProviderEvent" FOR EACH ROW EXECUTE FUNCTION partner_provider_event_append_only();
  `);

  await knex.schema.createTable('PartnerProviderCase', (t) => {
    t.text('id').primary();
    t.text('attemptId').notNullable().references('id').inTable('PartnerPaymentAttempt').onDelete('RESTRICT');
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('invoiceId').notNullable().references('id').inTable('PartnerInvoice').onDelete('RESTRICT');
    t.text('kind').notNullable();
    t.text('providerTransactionId');
    t.bigInteger('reportedAmountTzs');
    t.bigInteger('expectedAmountTzs').notNullable();
    t.text('status').notNullable().defaultTo('open');
    t.text('resolution');
    t.text('requestId');
    t.text('noticeId');
    t.text('resolvedBy');
    t.timestamp('resolvedAt', { useTz: true });
    t.timestamp('openedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.boolean('isTest').notNullable().defaultTo(true);
    t.index(['status', 'openedAt'], 'partner_provider_case_status_idx');
  });
  await knex.raw(`ALTER TABLE "PartnerProviderCase" ADD CONSTRAINT partner_provider_case_ck CHECK ("isTest" = true
    AND kind IN ('amount_mismatch', 'second_success', 'reference_conflict', 'allocation_retries_exhausted', 'success_after_failure', 'success_for_closed_attempt', 'unreadable_success',
      'amount_not_attested', 'outcome_unknown')
    AND status IN ('open', 'resolved')
    AND (status = 'open') = (resolution IS NULL)
    AND (resolution IS NULL OR resolution IN ('allocate', 'no_funds', 'superseded'))
    AND (resolution IS DISTINCT FROM 'superseded' OR (kind = 'outcome_unknown' AND "requestId" IS NULL))
    AND (status = 'open' OR ("resolvedBy" IS NOT NULL AND "resolvedAt" IS NOT NULL AND ("requestId" IS NOT NULL OR resolution = 'superseded'))))`);
  // A case is opened once and closed once: what was reported is fixed, an open case can only be resolved (with the request,
  // the person and the time), a resolved case never changes, and nothing is deleted outside CI (review info item).
  await knex.raw(`
    CREATE FUNCTION partner_provider_case_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
        RAISE EXCEPTION 'partner_provider_case_kept: provider cases are never deleted' USING ERRCODE = 'P0001';
      END IF;
      IF (NEW."attemptId", NEW."billingAccountId", NEW."invoiceId", NEW.kind, NEW."reportedAmountTzs", NEW."expectedAmountTzs", NEW."openedAt")
         IS DISTINCT FROM (OLD."attemptId", OLD."billingAccountId", OLD."invoiceId", OLD.kind, OLD."reportedAmountTzs", OLD."expectedAmountTzs", OLD."openedAt")
         OR (OLD."providerTransactionId" IS NOT NULL AND NEW."providerTransactionId" IS DISTINCT FROM OLD."providerTransactionId") THEN
        RAISE EXCEPTION 'partner_provider_case_fixed: what was reported cannot be changed' USING ERRCODE = 'P0001';
      END IF;
      IF OLD.status = 'resolved' THEN
        RAISE EXCEPTION 'partner_provider_case_closed: a resolved case never changes' USING ERRCODE = 'P0001';
      END IF;
      -- Resolved only inside the decision of a provider_payment_resolve request (applied before it is marked approved, in the
      -- same transaction), by someone other than the person who asked.
      -- P5c.1: an outcome_unknown case is superseded by the system only when a SIGNED callback for its attempt has been recorded
      -- (the outcome is then known and handled by its own verification or case).
      IF NEW.status = 'resolved' AND NEW.resolution = 'superseded' THEN
        IF NEW."resolvedBy" = 'system:azampay-verifier' AND EXISTS (SELECT 1 FROM "PartnerProviderEvent" e WHERE e."attemptId" = NEW."attemptId" AND e.signed
             AND e.outcome IN ('verification_recorded', 'held', 'failure_recorded')) THEN
          RETURN NEW;
        END IF;
        RAISE EXCEPTION 'partner_provider_case_superseded: only a recorded signed callback supersedes an unknown outcome' USING ERRCODE = 'P0001';
      END IF;
      IF NEW.status = 'resolved' AND NOT EXISTS (SELECT 1 FROM "PartnerFinancialRequest" r WHERE r.id = NEW."requestId" AND r.kind = 'provider_payment_resolve'
           AND r.status IN ('pending', 'approved') AND r."requestedBy" IS DISTINCT FROM NEW."resolvedBy") THEN
        RAISE EXCEPTION 'partner_provider_case_request: a case is resolved only by a provider_payment_resolve request decided by someone else' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_provider_case_guard_trg BEFORE UPDATE OR DELETE ON "PartnerProviderCase" FOR EACH ROW EXECUTE FUNCTION partner_provider_case_guard();
  `);
  await knex.raw(`CREATE UNIQUE INDEX partner_provider_case_open_uq ON "PartnerProviderCase" ("attemptId", coalesce("providerTransactionId", '')) WHERE status = 'open'`);

  const def = (await knex.raw(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'partner_fin_request_kind_ck'`)).rows[0].d;
  const kinds = [...def.matchAll(/'([a-z_0-9]+)'::text/g)].map(m => m[1]);
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${list([...kinds, ...NEW_KINDS.filter(k => !kinds.includes(k))])}))`);
};

exports.down = async function down(knex) {
  const count = async (table, where) => Number((await knex(table).where(where || {}).count({ c: '*' }).first())?.c);
  const attempts = await count('PartnerPaymentAttempt');
  const events = await count('PartnerProviderEvent');
  const cases = await count('PartnerProviderCase');
  const used = Number((await knex('PartnerFinancialRequest').whereIn('kind', NEW_KINDS).count({ c: '*' }).first())?.c);
  if (attempts || events || cases || used) throw new Error(`Rollback refused: ${attempts} attempt(s), ${events} provider event(s), ${cases} case(s), ${used} resolve request(s) exist. Export them first, or keep the migration.`);
  const def = (await knex.raw(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'partner_fin_request_kind_ck'`)).rows[0].d;
  const kinds = [...def.matchAll(/'([a-z_0-9]+)'::text/g)].map(m => m[1]).filter(k => !NEW_KINDS.includes(k));
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${list(kinds)}))`);
  await knex.schema.dropTableIfExists('PartnerProviderCase');
  await knex.raw('DROP FUNCTION IF EXISTS partner_provider_case_guard()');
  await knex.raw('DROP TRIGGER IF EXISTS partner_provider_event_ao ON "PartnerProviderEvent"');
  await knex.raw('DROP FUNCTION IF EXISTS partner_provider_event_append_only()');
  await knex.schema.dropTableIfExists('PartnerProviderEvent');
  await knex.raw('DROP TRIGGER IF EXISTS partner_attempt_guard_trg ON "PartnerPaymentAttempt"');
  await knex.raw('DROP FUNCTION IF EXISTS partner_attempt_guard()');
  await knex.schema.dropTableIfExists('PartnerPaymentAttempt');
};
