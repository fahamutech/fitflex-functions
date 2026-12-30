// A partner gym written without a commission rate now starts at 17% (it was 12%).
//
// Only the default changes: the trigger function gym_terms_defaults (20270227090100-gym-directory-m2-metadata.cjs) is
// replaced with the same body and the new number. It runs on INSERT only, so no gym already in the table is touched, and a
// directory record (commercialStatus 'none') still gets no commission and no prices.
//
// down: the 12% default again. Gyms added meanwhile keep the rate they were given.

const defaults = rate => `CREATE OR REPLACE FUNCTION gym_terms_defaults() RETURNS trigger AS $$
    BEGIN
      IF NEW."commercialStatus" <> 'none' THEN
        NEW."commissionRate" := COALESCE(NEW."commissionRate", ${rate});
        NEW."perVisitRate" := COALESCE(NEW."perVisitRate", 0);
        NEW."ratePerDay" := COALESCE(NEW."ratePerDay", 0);
        NEW."ratePerWeek" := COALESCE(NEW."ratePerWeek", 0);
        NEW."ratePerMonth" := COALESCE(NEW."ratePerMonth", 0);
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`;

exports.up = knex => knex.raw(defaults(17));
exports.down = knex => knex.raw(defaults(12));
