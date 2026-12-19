// P5c entry gate · review R-13: payment reference isolation between payment products.
//
// Reference kinds and their uniqueness boundary:
//   provider transaction id (mobile money)  one APPROVED payment, across every product (this trigger closes the partner gap)
//   member-typed transaction id            unique among pending/approved member requests (memberReferenceKey, unchanged)
//   confirmed shop-order reference          unique among approved order payments (index, unchanged)
//   event merchant reference                ours, unique (EventPayment, unchanged)
//   ADMIN_ references                       staff placeholders, never compared (unchanged)
//   partner payment-notice reference        unique among live partner notices (partner_notice_reference_uq, unchanged).
//                                            Only a notice paid by MOBILE MONEY names a provider transaction; a bank,
//                                            cheque, cash or other reference is a different namespace and never blocks a
//                                            member, shop or event payment.
//
// The trigger: when a PaymentRequest becomes approved with a real reference, it takes a transaction-scoped advisory lock
// on the reference's letters+digits key (so two products approving the same transaction at once are serialised) and
// refuses if the other product family already holds that transaction approved:
//   - a member / shop / event payment, while a partner notice paid by mobile money holds the key;
//   - a partner notice paid by mobile money, while a member / shop / event payment holds the key.
// It raises a unique violation, which every product already maps to `reference_already_used` (member mobile money is
// HELD for staff, as today); partner billing maps it to `reference_used_by_another_payment`.
// Rows already approved are never re-checked: no historical row is invalidated. Provider uniqueness is not weakened.
//
// down: drops the trigger and function.

exports.up = async function up(knex) {
  await knex.raw(`
    CREATE FUNCTION payment_reference_cross_product_guard() RETURNS trigger AS $$
    DECLARE k text; partner_mobile boolean;
    BEGIN
      IF NEW.status IS DISTINCT FROM 'approved' OR NEW.reference IS NULL OR NEW.reference LIKE 'ADMIN\\_%' THEN RETURN NEW; END IF;
      IF TG_OP = 'UPDATE' AND OLD.status = 'approved' AND OLD.reference IS NOT DISTINCT FROM NEW.reference THEN RETURN NEW; END IF;
      k := regexp_replace(upper(NEW.reference), '[^A-Z0-9]', '', 'g');
      IF k = '' THEN RETURN NEW; END IF;
      -- Review F6: the partner side uses the key the service stored (computed once, in JavaScript), so both sides agree.
      IF NEW."partnerNoticeId" IS NOT NULL THEN
        SELECT coalesce(nullif(n."referenceKey", ''), k) INTO k FROM "PartnerPaymentNotice" n WHERE n.id = NEW."partnerNoticeId";
      END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended('payment-reference:' || k, 0));
      IF NEW."partnerNoticeId" IS NULL THEN
        -- Review F7: a sponsor invoice share carries FitFlex's own invoice number, not a provider transaction.
        IF NEW.provider IS NOT DISTINCT FROM 'sponsor_invoice' THEN RETURN NEW; END IF;
        IF EXISTS (SELECT 1 FROM "PaymentRequest" p JOIN "PartnerPaymentNotice" n ON n.id = p."partnerNoticeId"
                   WHERE p.status = 'approved' AND p.id <> NEW.id AND n.method = 'mobile_money' AND n."referenceKey" = k) THEN
          RAISE EXCEPTION 'This transaction already paid a partner invoice' USING ERRCODE = '23505', CONSTRAINT = 'paymentrequest_cross_product_reference';
        END IF;
      ELSE
        SELECT n.method = 'mobile_money' INTO partner_mobile FROM "PartnerPaymentNotice" n WHERE n.id = NEW."partnerNoticeId";
        IF partner_mobile AND EXISTS (SELECT 1 FROM "PaymentRequest" p
                   WHERE p.status = 'approved' AND p.id <> NEW.id AND p."partnerNoticeId" IS NULL AND p.reference IS NOT NULL
                     AND p.reference NOT LIKE 'ADMIN\\_%' AND p.provider IS DISTINCT FROM 'sponsor_invoice' AND regexp_replace(upper(p.reference), '[^A-Z0-9]', '', 'g') = k) THEN
          RAISE EXCEPTION 'This transaction already paid another payment' USING ERRCODE = '23505', CONSTRAINT = 'paymentrequest_cross_product_reference';
        END IF;
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER payment_reference_cross_product_trg BEFORE INSERT OR UPDATE OF status, reference ON "PaymentRequest"
      FOR EACH ROW EXECUTE FUNCTION payment_reference_cross_product_guard();
  `);
};

exports.down = async function down(knex) {
  await knex.raw('DROP TRIGGER IF EXISTS payment_reference_cross_product_trg ON "PaymentRequest"');
  await knex.raw('DROP FUNCTION IF EXISTS payment_reference_cross_product_guard()');
};
