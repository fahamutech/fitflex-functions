#!/usr/bin/env node
// Partner relationships P1 · made-up UAT gyms, owners and prospects, one at each step of the journey. Run by
// `uat.mjs relations` (scripts/uat/uat.mjs); it never runs on its own against anything but a UAT stack on this Mac.
//
// Almost everything goes through the running backend's own routes, as the people who would do it. Written straight to the
// database, because no route may do it or a person must: test owner accounts, a listing's photo, facilities and pin, two visits
// and one confirmed member payment (no payment provider is involved). Nothing is sent to anyone.
//
// Phone numbers are +44 7700 900xxx, a range the UK regulator keeps for films and tests: tapping one reaches nobody.
//
//   --suspend="UAT Mwamba Gym"   instead of seeding: pause one gym as gyms staff (journey 7 has no portal screen for this)
import fs from 'node:fs';
import { randomInt, randomUUID } from 'node:crypto';

const opt = k => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const stop = (why) => { console.error(`refused: ${why}`); process.exit(3); };
if (process.env.FITFLEX_ENV !== 'uat' || process.env.NODE_ENV === 'production') stop('needs FITFLEX_ENV=uat');
if (process.env.FITFLEX_USE_CI_DB === '1') stop('uses DATABASE_URL only');
const api = opt('api') ?? ''; if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(api)) stop('--api must be this Mac (http://127.0.0.1:<port>)');
const { db } = await import('../../src/infra/knex-store.mjs');
const name = (await db.raw('select current_database() as n')).rows[0].n;
if (!/^fitflex_uat_[a-z0-9_]+$/.test(name) || opt('expect-db') !== name) stop(`"${name}" is not the expected UAT database`);
const { sign } = await import('../../src/auth/jwt.mjs');
const { pinAuthService } = await import('../../src/bootstrap/services.mjs');

const staff = async (id) => { const u = await db('User').where({ id }).first('id', 'aclPermissions'); if (!u) stop(`${id} is missing: make the accounts first`); return { sub: u.id, userType: 'admin', portalUser: true, aclPermissions: u.aclPermissions }; };
const [A, B, BOSS, KYC, SUP, GYMS] = await Promise.all(['uat_pr_officer_a', 'uat_pr_officer_b', 'uat_pr_manager', 'uat_pr_kyc', 'uat_gd_supervisor', 'uat_gd_gyms'].map(staff));
async function call(as, method, path, body, form) {
  const r = await fetch(`${api}${path}`, { method, headers: { authorization: `Bearer ${sign(as)}`, ...(form ? {} : { 'content-type': 'application/json' }) }, body: form ?? (body ? JSON.stringify(body) : undefined) });
  const out = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${method} ${path} as ${as.sub}: ${r.status} ${JSON.stringify(out).slice(0, 400)}`); return out;
}
const day = n => new Date(Date.now() + 3 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const ago = n => new Date(Date.now() - n * 86_400_000); let phones = 100; const phone = () => `+44 7700 900${phones++}`;

const suspend = gymId => call(GYMS, 'POST', `/admin/gyms/${gymId}/state`, { commercialStatus: 'suspended', reason: 'UAT: the partner paused' });
if (opt('suspend')) {
  const g = await db('Gym').where({ name: opt('suspend') }).first('id'); if (!g) stop('no gym with that name');
  await suspend(g.id); console.log(`${opt('suspend')} is paused.`); await db.destroy(); process.exit(0);
}
if (await db('PartnerRelationship').first('id')) stop('this database already has partner relationships. Start again with: uat.mjs reset --yes, start, relations');

// ── Owners ──────────────────────────────────────────────────────────────────
const owners = [];
async function owner(key, displayName, { listed = true } = {}) {
  const id = `uat_owner_${key}`; const person = `per_${id}`; const email = `uat-owner-${key}@example.test`; const pin = String(randomInt(0, 10_000)).padStart(4, '0');
  await db('Person').insert({ id: person, status: 'active' });
  await db('User').insert({ id, userType: 'gym_operator', displayName, email, personId: person, accountStatus: 'active', approvalStatus: 'approved', onboardingCompleted: true, updatedAt: new Date() });
  await db('LoginIdentifier').insert({ id: `lid_${id}`, personId: person, type: 'email', value: email, normalizedValue: email, verifiedAt: new Date(), status: 'active' });
  await pinAuthService.setPin(person, pin); if (listed) owners.push({ displayName, email, pin });
  return { sub: id, userType: 'gym_operator', displayName, email };
}
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 58>>stream\nBT /F1 14 Tf 40 100 Td (UAT test document, not real) Tj ET\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
/** Everything the owner must give for verification, except sending it. */
async function papers(o) {
  const address = { line1: 'Mtaa wa Majaribio 1', city: 'Dar es Salaam' }; const n = String(randomInt(100_000, 999_999));
  await call(o, 'PUT', '/me/kyc/business', { legalName: `UAT ${o.displayName} Ltd`, tradingName: `UAT ${o.displayName}`, registrationNumber: `UAT-${n}`, tin: `000-${n.slice(0, 3)}-${n.slice(3)}`, registeredAddress: address });
  await call(o, 'PUT', '/me/kyc/people/principal', { fullName: o.displayName, idType: 'passport', idNumber: `UAT${n}`, phone: phone(), email: o.email, address, relationship: 'owner' });
  for (const [key, docType] of [['owner_id', 'passport'], ['business_registration', 'business_registration'], ['tin_certificate', 'tin_certificate'], ['business_licence', 'business_licence']]) {
    await call(o, 'PUT', `/me/kyc/documents/${key}`, { docType, documentNumber: `UAT-${key}-${n}`, issuer: 'UAT test office', issuedOn: '2026-01-05', expiresOn: '2029-01-05' });
    const form = new FormData(); form.append('file', new Blob([PDF], { type: 'application/pdf' }), `${key}.pdf`); await call(o, 'POST', `/me/kyc/documents/${key}/file`, null, form);
  }
  await call(o, 'POST', '/me/kyc/settlement-accounts', { method: 'bank', provider: 'UAT Test Bank', accountName: o.displayName, accountNumber: `0000${n}` });
  for (const a of (await call(o, 'GET', '/me/kyc/agreements')).agreements) await call(o, 'POST', '/me/kyc/agreements', { agreementType: a.agreementType, version: a.version });
}

// ── Gyms, step by step ──────────────────────────────────────────────────────
const area = await db('AdminArea as d').join('AdminArea as r', 'r.id', 'd.parentId').where({ 'd.level': 'district' }).where('r.name', 'Dar es Salaam').orderBy('d.name').first('d.id as district', 'r.id as region');
const place = area ? { adminRegionId: area.region, adminDistrictId: area.district } : {}; let spot = 0;
const PHOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
async function draft(gymName) {
  spot += 1;
  const { listing } = await call(SUP, 'POST', '/admin/gym-directory/records', { name: gymName, infoSource: 'UAT: made up', location: `Mtaa wa Majaribio ${spot}`, neighbourhood: 'Majaribio', ...place });
  await db('Gym').where({ id: listing.id }).update({ images: [PHOTO], amenities: ['Showers'], equipment: ['Free weights'], coordinates: JSON.stringify({ lat: -6.7 - spot / 100, lng: 39.2 + spot / 100 }) });
  return listing.id;
}
async function publish(id) {
  await call(SUP, 'POST', `/admin/gym-directory/records/${id}/permission`, { decision: 'granted', saidBy: 'The owner (made up)', method: 'visit', decidedOn: day(-9) });
  await call(SUP, 'POST', `/admin/gym-directory/records/${id}/visibility`, { listingVisibility: 'published', reason: 'UAT: the owner agreed' });
}
const claim = async (id, o) => (await call(o, 'POST', '/owner/gym-claims', { gymId: id, role: 'owner', contactPhone: '0712 000 999' })).claim.id;
const own = async (id, o) => call(SUP, 'POST', `/admin/gym-claims/${await claim(id, o)}/decision`, { decision: 'approve', checks: ['site_visit'] });
const terms = id => call(GYMS, 'POST', `/admin/gym-activation/${id}/start`, { tier: 'standard', commissionRate: 10, ratePerDay: 1000, perVisitRate: 1000 });
async function verify(id, o, { first = true } = {}) {
  await call(KYC, 'POST', `/admin/kyc/gyms/${id}/site-visit`, { result: 'passed', score: 80, maxScore: 100, tier: 'standard' }); if (!first) return;
  await call(o, 'POST', '/me/kyc/submit', {});
  const c = await db('PartnerKycCase').where({ userId: o.sub }).first('id'); const at = `/admin/kyc/cases/${c.id}`;
  await call(KYC, 'POST', `${at}/claim`, {});
  for (const d of await db('PartnerDocument').where({ caseId: c.id, status: 'pending' }).select('id')) await call(KYC, 'POST', `${at}/documents/${d.id}/review`, { decision: 'accept' });
  for (const s of await db('PartnerSettlementAccount').where({ caseId: c.id, status: 'pending_verification' }).select('id')) await call(KYC, 'POST', `${at}/settlement-accounts/${s.id}/review`, { decision: 'verify' });
  await call(KYC, 'POST', `${at}/decision`, { decision: 'approve' });
}
const activate = id => call(GYMS, 'POST', `/admin/gym-activation/${id}/activate`, {});
async function trade(gymId, tag) {
  const memberId = `uat_member_${tag}`; await db('User').insert({ id: memberId, userType: 'member', displayName: `UAT Member ${tag}`, updatedAt: new Date() });
  await db('Checkin').insert({ id: `chk_uat_${tag}`, memberId, gymId, timestamp: ago(3), method: 'qr', subscriptionType: 'gym', gymTier: 'standard', visitConsumed: true, status: 'valid' });
  await db('PaymentRequest').insert({ id: `pay_uat_${tag}`, memberId, gymId, amountTzs: 1000, status: 'approved', provider: 'manual', requestedAt: ago(4), decidedAt: ago(4) });
}

// ── Relationships ───────────────────────────────────────────────────────────
const REL = '/admin/partner-relationships/records';
const relation = async (as, body) => (await call(as, 'POST', REL, { requestId: randomUUID(), partnerType: 'gym', source: 'field_visit', ...(body.gymId ? {} : { areaText: 'Dar es Salaam' }), ...body })).relationship;
const act = async (as, id, action, body) => (await call(as, 'POST', `${REL}/${id}/${action}`, { requestId: randomUUID(), ...body })).relationship;
const person = (as, id, body) => act(as, id, 'contacts', { role: 'owner', source: 'the_person', phone: phone(), ...body });
const move = async (as, id, stage, reason) => call(as, 'POST', `${REL}/${id}/stage`, { version: (await call(as, 'GET', `${REL}/${id}`)).relationship.version, stage, reason });

// Journey 3: a draft listing and a prospect nobody has linked yet.
await draft('UAT Kilima Fitness');
const kilima = await relation(A, { name: 'Kilima Fitness', priority: 'high', priorityReason: 'Busy road, no partner near it' }); await person(A, kilima.id, { name: 'Neema Mfano' });
await act(A, kilima.id, 'activities', { kind: 'visit', note: 'UAT: met the owner, left our number', responseStatus: 'interested' }); await act(A, kilima.id, 'follow-ups', { kind: 'call', dueOn: day(0), note: 'UAT: ask for a meeting' });
// Journey 4: ready for the whole road, on the phone. The owner's papers are filled in; the owner sends them.
const bahari = await draft('UAT Bahari Gym'); const baraka = await owner('baraka', 'Baraka Mfano'); await papers(baraka);
const rBahari = await relation(A, { gymId: bahari }); await person(A, rBahari.id, { name: 'Baraka Mfano', mayContact: 'yes', mayContactBasis: 'Asked us to call' }); await move(A, rBahari.id, 'contacted');
// Journey 5: an owner who registered in the app. Not verified, not linked to anybody's work.
const zawadi = await owner('zawadi', 'Zawadi Mfano', { listed: false }); await call(zawadi, 'POST', '/owner/gyms', { name: 'UAT Pwani Fit', location: 'Mtaa wa Majaribio 50', ratePerDay: 1000 });
// Journey 6: one business, three branches, each at its own step.
const chain = await owner('chausiku', 'Chausiku Mfano'); await papers(chain); const [c1, c2, c3] = [await draft('UAT Simba Gym Masaki'), await draft('UAT Simba Gym Mbezi'), await draft('UAT Simba Gym Kigamboni')];
await publish(c1); await own(c1, chain); await terms(c1); await verify(c1, chain); await activate(c1); await publish(c2); await own(c2, chain);
const simba = await relation(A, { name: 'Simba Gym', knownBranches: 3 }); await person(A, simba.id, { name: 'Chausiku Mfano', role: 'owner' }); for (const g of [c1, c2, c3]) await act(A, simba.id, 'links', { gymId: g });
// Journey 7: open for business with a visit and a payment (Mwamba), and the same thing already paused (Jiwe).
const partner = async (key, displayName, gymName) => { const o = await owner(key, displayName, { listed: false }); await papers(o); const g = await draft(gymName); await publish(g); await own(g, o); await terms(g); await verify(g, o); await activate(g); await trade(g, key); return g; };
const mwamba = await partner('mosi', 'Mosi Mfano', 'UAT Mwamba Gym'); const jiwe = await partner('juma', 'Juma Mfano', 'UAT Jiwe Gym');
await relation(A, { gymId: mwamba, source: 'existing_partner' }); await relation(A, { gymId: jiwe, source: 'existing_partner' }); await suspend(jiwe);
// Journeys 8 and 9: Officer B's own work. Officer A must not see it, and cannot link its gym again.
const taken = await draft('UAT Nyota Fitness'); const nyota = await relation(B, { gymId: taken }); await person(B, nyota.id, { name: 'Subira Mfano' }); await act(B, nyota.id, 'activities', { kind: 'note', note: 'UAT: only Officer B and the manager may read this' });
const upepo = await relation(B, { name: 'Upepo Gym' }); await act(B, upepo.id, 'follow-ups', { kind: 'visit', dueOn: day(2) });
// Journey 10: a contact with a mistake in the name, and someone who asked us to stop.
const mto = await relation(A, { name: 'Mto Gym' }); await person(A, mto.id, { name: 'Halma Mfanno', role: 'manager', email: 'halima@example.test', source: 'referral' });
const ziwa = await relation(A, { name: 'Ziwa Gym' }); await person(A, ziwa.id, { name: 'Rashidi Mfano', mayContact: 'no', phone: '+44 7700 900999' });
// Journey 11: something overdue. A new follow-up cannot be dated in the past, so this date is moved in the database.
await act(A, ziwa.id, 'follow-ups', { kind: 'other', dueOn: day(0), note: 'UAT: decide whether to close this one' }); await db('PartnerFollowUp').where({ relationshipId: ziwa.id }).update({ dueOn: day(-2) });
await relation(BOSS, { name: 'Jangwa Gym', source: 'referral', sourceRef: 'UAT: told us by a partner' }); // the manager's; can be given to an officer

if (opt('owners')) fs.writeFileSync(opt('owners'), `Test gym owners on ${name}. Sign in: the portal's sign-in page > business sign-in, with this address and PIN.\nMade up. Delete with the UAT stack; never send these in chat.\n\n${owners.map(o => `${o.displayName.padEnd(18)} ${o.email.padEnd(34)} PIN ${o.pin}`).join('\n')}\n`, { mode: 0o600 });
const n = async t => Number((await db(t).count({ n: '*' }).first()).n);
console.log(`Made-up partner data ready on ${name}: ${await n('PartnerRelationship')} relationships, ${await db('Gym').where('name', 'like', 'UAT %').count({ n: '*' }).first().then(r => r.n)} gyms, ${await n('PartnerContact')} contacts.${opt('owners') ? ` Owner sign-in details are in ${opt('owners')} (private file, not shown).` : ''}`);
await db.destroy(); process.exit(0);
