// P5c entry gate · review R-11: database safeguards behind rules the application already enforces.
//
//  1. PartnerCharge: what a charge is for and what it costs (account, source, quantity, prices, tax, currency) never
//     changes after it is written; an invoiced charge on an issued invoice is never deleted. Status, the invoice link,
//     appliedAt and the service period still move as today (no code path rewrites an amount: checked 2026-12-16).
//     isTest is left to the existing test-only CHECKs.
//  2. PartnerPaymentNotice: what was paid (invoice, account, amount, method, reference, date, evidence, who submitted,
//     its payment request) never changes; who verified / decided is set once; status only moves forward
//     (submitted → verified | rejected | withdrawn; verified → approved | rejected; approved → reversed);
//     a notice is never deleted.
//  3. Maker-checker identities: the verifier of a notice is not its submitter; the approver of an observation run is not
//     its creator. Added NOT VALID, then validated only when no existing row breaks it (migration assessment: a
//     historical row that breaks it is reported, kept, and the rule still applies to every new or changed row).
//
// Deletes are allowed only with the CI test bypass (partner_commercial_ci_bypass(): fitflex_ci_* databases only), as
// for every other partner billing guard. Nothing existing is rewritten.
//
// down: drops the triggers, functions and constraints.

const CHECKS = [
  { table: 'PartnerPaymentNotice', name: 'partner_notice_verifier_not_submitter_ck', def: '"verifiedBy" IS NULL OR "verifiedBy" <> "submittedBy"' },
  { table: 'PartnerObservationRun', name: 'partner_obs_run_approver_not_creator_ck', def: '"approvedBy" IS NULL OR "approvedBy" <> "createdBy"' },
];

exports.up = async function up(knex) {
  await knex.raw(`
    CREATE FUNCTION partner_charge_guard() RETURNS trigger AS $$
    DECLARE st text;
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
        IF OLD."invoiceId" IS NOT NULL THEN
          SELECT status INTO st FROM "PartnerInvoice" WHERE id = OLD."invoiceId";
          IF st IS NOT NULL AND st <> 'draft' THEN RAISE EXCEPTION 'partner_charge_kept: a charge on an issued invoice is never deleted' USING ERRCODE = 'P0001'; END IF;
        END IF;
        RETURN OLD;
      END IF;
      IF (NEW."billingAccountId", NEW."sourceType", NEW."sourceKey", NEW.quantity, NEW."unitPriceTzs", NEW."discountTzs", NEW."netTzs", NEW."taxTzs", NEW."grossTzs", NEW.currency)
         IS DISTINCT FROM
         (OLD."billingAccountId", OLD."sourceType", OLD."sourceKey", OLD.quantity, OLD."unitPriceTzs", OLD."discountTzs", OLD."netTzs", OLD."taxTzs", OLD."grossTzs", OLD.currency) THEN
        RAISE EXCEPTION 'partner_charge_fixed: what a charge is for and costs cannot be changed; cancel it and raise another' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_charge_guard_trg BEFORE UPDATE OR DELETE ON "PartnerCharge" FOR EACH ROW EXECUTE FUNCTION partner_charge_guard();

    CREATE FUNCTION partner_notice_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
        RAISE EXCEPTION 'partner_notice_kept: payment notices are never deleted' USING ERRCODE = 'P0001';
      END IF;
      IF (NEW."invoiceId", NEW."billingAccountId", NEW."amountTzs", NEW.method, NEW.reference, NEW."referenceKey", NEW."paidOn", NEW."evidenceRef",
          NEW."submittedBy", NEW."submittedRole", NEW."submittedAt", NEW."paymentRequestId")
         IS DISTINCT FROM
         (OLD."invoiceId", OLD."billingAccountId", OLD."amountTzs", OLD.method, OLD.reference, OLD."referenceKey", OLD."paidOn", OLD."evidenceRef",
          OLD."submittedBy", OLD."submittedRole", OLD."submittedAt", OLD."paymentRequestId") THEN
        RAISE EXCEPTION 'partner_notice_fixed: what was paid cannot be changed after it is submitted' USING ERRCODE = 'P0001';
      END IF;
      IF (OLD."verifiedBy" IS NOT NULL AND NEW."verifiedBy" IS DISTINCT FROM OLD."verifiedBy")
         OR (OLD."verifiedAt" IS NOT NULL AND NEW."verifiedAt" IS DISTINCT FROM OLD."verifiedAt")
         OR (OLD."decidedBy" IS NOT NULL AND NEW."decidedBy" IS DISTINCT FROM OLD."decidedBy")
         OR (OLD."decidedAt" IS NOT NULL AND NEW."decidedAt" IS DISTINCT FROM OLD."decidedAt") THEN
        RAISE EXCEPTION 'partner_notice_people_fixed: who verified or decided is recorded once' USING ERRCODE = 'P0001';
      END IF;
      IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
           (OLD.status = 'submitted' AND NEW.status IN ('verified', 'rejected', 'withdrawn'))
        OR (OLD.status = 'verified' AND NEW.status IN ('approved', 'rejected'))
        OR (OLD.status = 'approved' AND NEW.status = 'reversed')) THEN
        RAISE EXCEPTION 'partner_notice_status: % cannot become %', OLD.status, NEW.status USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_notice_guard_trg BEFORE UPDATE OR DELETE ON "PartnerPaymentNotice" FOR EACH ROW EXECUTE FUNCTION partner_notice_guard();
  `);
  for (const c of CHECKS) {
    await knex.raw(`ALTER TABLE "${c.table}" ADD CONSTRAINT ${c.name} CHECK (${c.def}) NOT VALID`);
    const bad = Number((await knex.raw(`SELECT count(*)::int AS n FROM "${c.table}" WHERE NOT (${c.def})`)).rows[0].n);
    if (bad === 0) await knex.raw(`ALTER TABLE "${c.table}" VALIDATE CONSTRAINT ${c.name}`);
    // eslint-disable-next-line no-console
    else console.warn(`[migration] ${c.name}: ${bad} existing row(s) break the rule; kept as they are, rule applies to new and changed rows. Review them.`);
  }
};

exports.down = async function down(knex) {
  for (const c of CHECKS) await knex.raw(`ALTER TABLE "${c.table}" DROP CONSTRAINT IF EXISTS ${c.name}`);
  await knex.raw('DROP TRIGGER IF EXISTS partner_notice_guard_trg ON "PartnerPaymentNotice"');
  await knex.raw('DROP FUNCTION IF EXISTS partner_notice_guard()');
  await knex.raw('DROP TRIGGER IF EXISTS partner_charge_guard_trg ON "PartnerCharge"');
  await knex.raw('DROP FUNCTION IF EXISTS partner_charge_guard()');
};
