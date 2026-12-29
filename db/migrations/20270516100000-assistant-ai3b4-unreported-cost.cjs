// Flexi AI-3B.4 (brief §3) · how much of a settled cost the provider never reported.
//
// "actualUsd" is what counts against the cap: what the provider reported, plus the most each request can have cost where
// it reported nothing (a timeout, a refused request). This column keeps the second part apart, so a screen can say which
// is which. Additive and nullable: an older row stays as it is. Nothing is sent, switched on or changed for a customer.
exports.up = async function up(knex) {
  await knex.schema.alterTable('AssistantModelUsage', (t) => { t.decimal('unreportedUsd', 12, 6); });
  await knex.raw('ALTER TABLE "AssistantModelUsage" ADD CONSTRAINT assistant_model_usage_unreported_ck CHECK ("unreportedUsd" IS NULL OR ("unreportedUsd" >= 0 AND "unreportedUsd" <= "actualUsd"))');
};

exports.down = async function down(knex) {
  const [{ n }] = await knex('AssistantModelUsage').whereNotNull('unreportedUsd').count({ n: '*' });
  if (Number(n) > 0) throw new Error('AI-3B.4 cost records exist; they are not dropped. Export and clear them deliberately first.');
  await knex.raw('ALTER TABLE "AssistantModelUsage" DROP CONSTRAINT assistant_model_usage_unreported_ck');
  await knex.schema.alterTable('AssistantModelUsage', (t) => { t.dropColumn('unreportedUsd'); });
};
