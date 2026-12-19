// Gym directory · two Mainland districts corrected against the 2022 census (owner approval 2026-12-15;
// docs/gym-directory/31-zanzibar-reconciliation.md §6).
//
// Source: NBS 2022 Population and Housing Census, Administrative Units Population Distribution Report, Tanzania
// (volume 1a), the council table that opens each region's chapter (db/data/mainland-councils-nbs-2022.csv). It lists
// 184 Mainland councils; the seed (20270303090000) had 183, and one of them under a name that is not a council.
//
//   - Adds Kibiti (Pwani). Kibiti District Council was split from Rufiji and was missing from the seed.
//   - Adds Nanyamba Urban (Mtwara): Nanyamba Town Council, named the way the seed names town councils ("… Urban").
//   - Retires "Nanyumbu Urban" (active = false). There is no such council: the urban council in Mtwara the seed
//     meant is Nanyamba Town, in Mtwara District. Nanyumbu District itself is correct and unchanged. The row is NOT
//     deleted and no gym is moved: a person confirms where a gym really is (a retired area is still shown on the gyms
//     that have it and cannot be chosen again).
//
// Other councils whose official name differs (Ilala, Mpanda, Lindi, Kilombero, "City" vs "Municipal") are not touched.
// Never touches "GeoArea", so promotion, shop and discovery areas cannot change.
const SOURCE = 'nbs-2022-phc-admin-units-vol1a';
const RETIRED = 'tzd-mtwara-nanyumbu-urban';
const NEW = [
  { id: 'tzd-pwani-kibiti', name: 'Kibiti', parentId: 'tzr-pwani' },
  { id: 'tzd-mtwara-nanyamba-urban', name: 'Nanyamba Urban', parentId: 'tzr-mtwara' },
];

exports.up = async function up(knex) {
  await knex('AdminArea').insert(NEW.map(d => ({ ...d, level: 'district', nameSw: null, zone: 'mainland', source: SOURCE })))
    .onConflict('id').ignore();
  await knex('AdminArea').where({ id: RETIRED }).update({ active: false, updatedAt: knex.fn.now() });
};

exports.down = async function down(knex) {
  const ids = NEW.map(d => d.id);
  const used = await knex('Gym').whereIn('adminDistrictId', ids).count({ n: '*' }).first();
  if (Number(used.n)) throw new Error(`${used.n} gym(s) use Kibiti or Nanyamba Urban; choose their district again before going back.`);
  const below = await knex('AdminArea').whereIn('parentId', ids).count({ n: '*' }).first();
  if (Number(below.n)) throw new Error(`${below.n} ward(s) are under Kibiti or Nanyamba Urban; remove them before going back.`);
  await knex('AdminArea').whereIn('id', ids).del();
  await knex('AdminArea').where({ id: RETIRED }).update({ active: true, updatedAt: knex.fn.now() });
};
