// Gym directory · Zanzibar districts reconciled with the 2022 census (owner approval 2026-12-15, Scope C1;
// docs/gym-directory/31-zanzibar-reconciliation.md).
//
// Source: NBS/OCGS 2022 Population and Housing Census, Administrative Units Population Distribution Report, Tanzania
// Zanzibar (volume 1c), listed 17 December 2022, read 2026-12-15 (db/data/zanzibar-admin-areas-nbs-2022.json). It has
// 5 regions and 11 councils. The seed had 10: "Zanzibar West" is the former Magharibi district, now two councils,
// Magharibi A and Magharibi B.
//
//   - Adds the districts Magharibi A and Magharibi B under Mjini Magharibi.
//   - Retires "Zanzibar West" (active = false). It is NOT deleted and no gym is moved: which of the two a gym is in cannot
//     be told from the old value, so a person chooses (the reconciliation report lists them). Retired areas are still
//     shown on the gyms that have them, and cannot be chosen again.
//   - "Zanzibar City" is the Mjini council: its official name goes in nameSw. Its id is unchanged, so its link to the
//     promotion areas ("AdminAreaGeoLink" tz-znz-city, tz-znz-stone-town) and every gym that uses it stay as they are.
//   - Marks the 5 regions and the 10 districts the report confirms with the report as their source.
//
// Shehias are not in this migration: db/data/zanzibar-shehia-nbs-2022.csv (388, from the same report) is loaded with
// scripts/import-admin-areas.mjs. Loading production needs the owner's separate approval.
// Never touches "GeoArea", so promotion, shop and discovery areas cannot change.
const SOURCE = 'nbs-2022-phc-admin-units-vol1c';
const OLD_SOURCE = 'districts-of-tanzania-2021-unverified';
const WEST = 'tzd-mjini-magharibi-zanzibar-west';
const CITY = 'tzd-mjini-magharibi-zanzibar-city';
const NEW = [
  { id: 'tzd-mjini-magharibi-magharibi-a', name: 'Magharibi A' },
  { id: 'tzd-mjini-magharibi-magharibi-b', name: 'Magharibi B' },
];
const CONFIRMED = [
  'tzr-mjini-magharibi', 'tzr-unguja-north', 'tzr-unguja-south', 'tzr-pemba-north', 'tzr-pemba-south',
  CITY, 'tzd-unguja-north-kaskazini-a', 'tzd-unguja-north-kaskazini-b', 'tzd-unguja-south-kati', 'tzd-unguja-south-kusini',
  'tzd-pemba-north-micheweni', 'tzd-pemba-north-wete', 'tzd-pemba-south-chake-chake', 'tzd-pemba-south-mkoani',
];

exports.up = async function up(knex) {
  await knex('AdminArea').insert(NEW.map(d => ({ ...d, level: 'district', nameSw: null, parentId: 'tzr-mjini-magharibi', zone: 'zanzibar', source: SOURCE })))
    .onConflict('id').ignore();
  await knex('AdminArea').where({ id: WEST }).update({ active: false, updatedAt: knex.fn.now() });
  await knex('AdminArea').where({ id: CITY }).update({ nameSw: 'Mjini', updatedAt: knex.fn.now() });
  await knex('AdminArea').whereIn('id', CONFIRMED).where({ source: OLD_SOURCE }).update({ source: SOURCE, updatedAt: knex.fn.now() });
};

exports.down = async function down(knex) {
  const used = await knex('Gym').whereIn('adminDistrictId', NEW.map(d => d.id)).count({ n: '*' }).first();
  if (Number(used.n)) throw new Error(`${used.n} gym(s) use Magharibi A or B; choose their district again before going back.`);
  const below = await knex('AdminArea').whereIn('parentId', NEW.map(d => d.id)).count({ n: '*' }).first();
  if (Number(below.n)) throw new Error(`${below.n} shehia(s) are under Magharibi A or B; remove them before going back.`);
  await knex('AdminArea').whereIn('id', NEW.map(d => d.id)).del();
  await knex('AdminArea').where({ id: WEST }).update({ active: true, updatedAt: knex.fn.now() });
  await knex('AdminArea').where({ id: CITY }).update({ nameSw: null, updatedAt: knex.fn.now() });
  await knex('AdminArea').whereIn('id', CONFIRMED).where({ source: SOURCE }).update({ source: OLD_SOURCE, updatedAt: knex.fn.now() });
};
