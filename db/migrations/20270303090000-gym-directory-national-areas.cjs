// Gym directory · national coverage (owner approval 2026-12-15; docs/gym-directory/23-national-areas.md).
//
// ADDITIVE. The directory gets its own administrative geography, separate from "GeoArea".
//   "AdminArea": region > district > ward (mainland) or shehia (Zanzibar). Seeded with all 31 regions (26 mainland, 5 Zanzibar)
//          and their district councils. Wards and shehias are NOT seeded: they come from an official file through
//          scripts/import-admin-areas.mjs. Local areas stay free text ("Gym"."neighbourhood").
//   "AdminAreaGeoLink": which existing GeoArea row matches which AdminArea row, used once to fill the new gym columns and,
//          for partner gyms, to count them in directory coverage. It never changes a GeoArea row.
//   "Gym": adminRegionId, adminDistrictId, adminWardId. Filled here from each gym's existing GeoArea fields where the match
//          is unambiguous. The old regionId / cityId / districtId columns are not touched.
//
// "GeoArea" stays the only list used for promotion targeting, shop delivery and pickup areas, discovery and every other
// commercial setting. Nothing here adds a row to it, so this cannot widen any of them.
//
// Source of the seed: the public list "Districts of Tanzania" (NBS 2016 population tables, TAMISEMI 2021 council count),
// read 2026-12-15. It still has to be checked against the NBS 2022 census administrative units before real listings; in
// particular "Zanzibar West" may now be two districts (Magharibi A and B). Each row says where it came from (source).
const ts = (t, name) => t.timestamp(name, { useTz: true });
const SOURCE = 'districts-of-tanzania-2021-unverified';

const slug = s => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// [region, Swahili name or null when the same, zone, districts]
const REGIONS = [
  ['Arusha', null, 'mainland', ['Arusha City', 'Arusha', 'Karatu', 'Longido', 'Meru', 'Monduli', 'Ngorongoro']],
  ['Dar es Salaam', null, 'mainland', ['Ilala', 'Kigamboni', 'Kinondoni', 'Temeke', 'Ubungo']],
  ['Dodoma', null, 'mainland', ['Dodoma City', 'Kondoa Urban', 'Bahi', 'Chamwino', 'Chemba', 'Kondoa', 'Kongwa', 'Mpwapwa']],
  ['Geita', null, 'mainland', ['Geita Urban', 'Bukombe', 'Chato', 'Geita', 'Mbogwe', "Nyang'hwale"]],
  ['Iringa', null, 'mainland', ['Iringa City', 'Mafinga Urban', 'Iringa', 'Kilolo', 'Mufindi']],
  ['Kagera', null, 'mainland', ['Bukoba City', 'Biharamulo', 'Bukoba', 'Karagwe', 'Kyerwa', 'Missenyi', 'Muleba', 'Ngara']],
  ['Katavi', null, 'mainland', ['Mpanda Urban', 'Mlele', 'Mpanda', 'Mpimbwe', 'Nsimbo']],
  ['Kigoma', null, 'mainland', ['Kigoma-Ujiji', 'Kasulu Urban', 'Buhigwe', 'Kakonko', 'Kasulu', 'Kibondo', 'Kigoma', 'Uvinza']],
  ['Kilimanjaro', null, 'mainland', ['Moshi City', 'Hai', 'Moshi', 'Mwanga', 'Rombo', 'Same', 'Siha']],
  ['Lindi', null, 'mainland', ['Lindi City', 'Kilwa', 'Lindi', 'Liwale', 'Nachingwea', 'Ruangwa']],
  ['Manyara', null, 'mainland', ['Babati Urban', 'Mbulu Urban', 'Babati', 'Hanang', 'Kiteto', 'Mbulu', 'Simanjiro']],
  ['Mara', null, 'mainland', ['Musoma City', 'Bunda Urban', 'Tarime Urban', 'Bunda', 'Butiama', 'Musoma', 'Rorya', 'Serengeti', 'Tarime']],
  ['Mbeya', null, 'mainland', ['Mbeya City', 'Busokelo', 'Chunya', 'Kyela', 'Mbarali', 'Mbeya', 'Rungwe']],
  ['Morogoro', null, 'mainland', ['Morogoro City', 'Ifakara Urban', 'Gairo', 'Kilombero', 'Kilosa', 'Malinyi', 'Morogoro', 'Mvomero', 'Ulanga']],
  ['Mtwara', null, 'mainland', ['Mtwara City', 'Masasi Urban', 'Nanyumbu Urban', 'Newala Urban', 'Masasi', 'Mtwara', 'Nanyumbu', 'Newala', 'Tandahimba']],
  ['Mwanza', null, 'mainland', ['Mwanza City', 'Ilemela Urban', 'Buchosa', 'Kwimba', 'Magu', 'Misungwi', 'Sengerema', 'Ukerewe']],
  ['Njombe', null, 'mainland', ['Njombe Urban', 'Makambako Urban', 'Ludewa', 'Makete', 'Njombe Rural', "Wanging'ombe"]],
  ['Pwani', null, 'mainland', ['Kibaha Urban', 'Bagamoyo', 'Chalinze', 'Kibaha', 'Kisarawe', 'Mafia', 'Mkuranga', 'Rufiji']],
  ['Rukwa', null, 'mainland', ['Sumbawanga City', 'Kalambo', 'Nkasi', 'Sumbawanga']],
  ['Ruvuma', null, 'mainland', ['Songea City', 'Mbinga Urban', 'Madaba', 'Mbinga', 'Namtumbo', 'Nyasa', 'Songea', 'Tunduru']],
  ['Shinyanga', null, 'mainland', ['Shinyanga City', 'Kahama City', 'Kishapu', 'Msalala', 'Shinyanga', 'Ushetu']],
  ['Simiyu', null, 'mainland', ['Bariadi Urban', 'Bariadi', 'Busega', 'Itilima', 'Maswa', 'Meatu']],
  ['Singida', null, 'mainland', ['Singida Urban', 'Ikungi', 'Iramba', 'Itigi', 'Manyoni', 'Mkalama', 'Singida']],
  ['Songwe', null, 'mainland', ['Tunduma Urban', 'Ileje', 'Mbozi', 'Momba', 'Songwe']],
  ['Tabora', null, 'mainland', ['Tabora Urban', 'Nzega Urban', 'Igunga', 'Kaliua', 'Nzega', 'Sikonge', 'Urambo', 'Uyui']],
  ['Tanga', null, 'mainland', ['Tanga City', 'Handeni Urban', 'Korogwe Urban', 'Bumbuli', 'Handeni', 'Kilindi', 'Korogwe', 'Lushoto', 'Mkinga', 'Muheza', 'Pangani']],
  ['Mjini Magharibi', null, 'zanzibar', ['Zanzibar City', 'Zanzibar West']],
  ['Unguja North', 'Kaskazini Unguja', 'zanzibar', ['Kaskazini A', 'Kaskazini B']],
  ['Unguja South', 'Kusini Unguja', 'zanzibar', ['Kati', 'Kusini']],
  ['Pemba North', 'Kaskazini Pemba', 'zanzibar', ['Micheweni', 'Wete']],
  ['Pemba South', 'Kusini Pemba', 'zanzibar', ['Chake Chake', 'Mkoani']],
];
const regionId = name => `tzr-${slug(name)}`;
const districtId = (region, name) => `tzd-${slug(region)}-${slug(name)}`;

// GeoArea id → [AdminArea region, AdminArea district or null]. "tz-znz" ("Zanzibar") is five regions, so it maps to none:
// a listing that only says "Zanzibar" shows as having no region until someone chooses one.
const LINKS = [
  ['tz-dar', 'Dar es Salaam', null], ['tz-dar-city', 'Dar es Salaam', null],
  ['tz-arusha', 'Arusha', null], ['tz-arusha-city', 'Arusha', 'Arusha City'],
  ['tz-dodoma', 'Dodoma', null], ['tz-dodoma-city', 'Dodoma', 'Dodoma City'],
  ['tz-mwanza', 'Mwanza', null], ['tz-mwanza-city', 'Mwanza', 'Mwanza City'],
  ['tz-znz-city', 'Mjini Magharibi', 'Zanzibar City'], ['tz-znz-stone-town', 'Mjini Magharibi', 'Zanzibar City'],
];

exports.up = async function up(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.createTable('AdminArea', (t) => {
    t.text('id').primary();
    t.text('level').notNullable();
    t.text('name').notNullable();
    t.text('nameSw');
    t.text('parentId').references('id').inTable('AdminArea');
    t.text('zone').notNullable();
    t.text('officialCode');
    t.text('source').notNullable();
    t.boolean('active').notNullable().defaultTo(true);
    ts(t, 'createdAt').notNullable().defaultTo(knex.fn.now());
    ts(t, 'updatedAt').notNullable().defaultTo(knex.fn.now());
    t.index(['parentId']);
  });
  await knex.raw(`ALTER TABLE "AdminArea" ADD CONSTRAINT adminarea_level_ck CHECK ("level" IN ('region', 'district', 'ward', 'shehia'))`);
  await knex.raw(`ALTER TABLE "AdminArea" ADD CONSTRAINT adminarea_zone_ck CHECK ("zone" IN ('mainland', 'zanzibar'))`);
  await knex.raw(`ALTER TABLE "AdminArea" ADD CONSTRAINT adminarea_parent_ck CHECK (("level" = 'region') = ("parentId" IS NULL))`);
  await knex.raw(`CREATE UNIQUE INDEX adminarea_name_ux ON "AdminArea" (COALESCE("parentId", ''), lower("name"))`);

  const rows = [];
  for (const [name, nameSw, zone, districts] of REGIONS) {
    rows.push({ id: regionId(name), level: 'region', name, nameSw, parentId: null, zone, source: SOURCE });
    for (const d of districts) rows.push({ id: districtId(name, d), level: 'district', name: d, nameSw: null, parentId: regionId(name), zone, source: SOURCE });
  }
  await knex('AdminArea').insert(rows);

  await knex.schema.createTable('AdminAreaGeoLink', (t) => {
    t.text('geoAreaId').primary().references('id').inTable('GeoArea').onDelete('CASCADE');
    t.text('regionId').notNullable().references('id').inTable('AdminArea');
    t.text('districtId').references('id').inTable('AdminArea');
  });
  const known = new Set((await knex('GeoArea').select('id')).map(r => r.id));
  const links = LINKS.filter(([geo]) => known.has(geo))
    .map(([geo, region, district]) => ({ geoAreaId: geo, regionId: regionId(region), districtId: district ? districtId(region, district) : null }));
  if (links.length) await knex('AdminAreaGeoLink').insert(links);

  await knex.schema.alterTable('Gym', (t) => {
    t.text('adminRegionId').references('id').inTable('AdminArea').onDelete('SET NULL');
    t.text('adminDistrictId').references('id').inTable('AdminArea').onDelete('SET NULL');
    t.text('adminWardId').references('id').inTable('AdminArea').onDelete('SET NULL');
  });
  // The most precise existing area wins: district, then city, then region. Only rows with nothing in the new columns.
  await knex.raw(`
    UPDATE "Gym" g SET "adminRegionId" = l."regionId", "adminDistrictId" = l."districtId"
    FROM "AdminAreaGeoLink" l
    WHERE g."adminRegionId" IS NULL
      AND l."geoAreaId" = COALESCE(
        (SELECT "geoAreaId" FROM "AdminAreaGeoLink" WHERE "geoAreaId" = g."districtId"),
        (SELECT "geoAreaId" FROM "AdminAreaGeoLink" WHERE "geoAreaId" = g."cityId"),
        (SELECT "geoAreaId" FROM "AdminAreaGeoLink" WHERE "geoAreaId" = g."regionId"))`);
};

exports.down = async function down(knex) {
  await knex.schema.alterTable('Gym', (t) => { t.dropColumn('adminWardId'); t.dropColumn('adminDistrictId'); t.dropColumn('adminRegionId'); });
  await knex.schema.dropTableIfExists('AdminAreaGeoLink');
  await knex.schema.dropTableIfExists('AdminArea');
};
