// The read-only count of gyms, people and payments (scripts/rewards-readiness-count.sh): right totals with psql and with
// node, nothing personal, nothing written. Isolated CI database, synthetic data, removed afterwards.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { db } from '../src/infra/knex-store.mjs';

assert.equal(process.env.FITFLEX_USE_CI_DB, '1');
const uid = p => `${p}_cnt_${randomUUID().slice(0, 8)}`;
const gym = uid('gym'); const person = uid('usr'); const payment = uid('pay');
const count = (engine, address = process.env.DATABASE_URL_CI) => spawnSync('bash', ['scripts/rewards-readiness-count.sh'],
  { input: `${address}\n`, encoding: 'utf8', env: { ...process.env, COUNT_ENGINE: engine, FITFLEX_BACKEND: process.cwd() } });
const line = (text, label) => Number(new RegExp(`^ {2}${label}\\.* (\\d+)$`, 'm').exec(text)?.[1] ?? NaN);
const total = async t => Number((await db(t).count({ n: '*' }).first()).n);

before(async () => {
  await db('Gym').insert({ id: gym, name: 'Kijiji Secret Strength', tier: 'standard', location: 'Masaki', updatedAt: new Date() });
  await db('User').insert({ id: person, userType: 'member', displayName: 'Neema Personname', email: `${person}@private-mail.invalid`, phone: `+2557${Math.floor(1e7 + Math.random() * 8e7)}`, updatedAt: new Date() });
  await db('PaymentRequest').insert({ id: payment, memberId: person, amountTzs: 98765, status: 'approved', provider: 'azampay', payerPhone: '+255700111222' });
});
after(async () => {
  await db('PaymentRequest').where({ id: payment }).del();
  await db('User').where({ id: person }).del();
  await db('Gym').where({ id: gym }).del();
  await db.destroy();
});

for (const engine of ['psql', 'node']) {
  test(`${engine}: totals match the database; nothing personal; nothing written`, async () => {
    const before = [await total('Gym'), await total('User'), await total('PaymentRequest'), await total('AuditLog')];
    const out = count(engine);
    assert.equal(out.status, 0, out.stdout);
    assert.deepEqual([line(out.stdout, 'Gym zote'), line(out.stdout, 'Akaunti zote'), line(out.stdout, 'Maombi yote ya malipo')], before.slice(0, 3));
    const approved = Number((await db('PaymentRequest').where({ status: 'approved', provider: 'azampay' }).count({ n: '*' }).first()).n);
    assert.equal(line(out.stdout, 'Yaliyokamilika kupitia azampay'), approved);
    for (const secret of ['Neema', 'Kijiji', 'private-mail', '+255', '98765', gym, person, process.env.DATABASE_URL_CI]) assert.ok(!(out.stdout + out.stderr).includes(secret), 'only totals are printed');
    assert.deepEqual([await total('Gym'), await total('User'), await total('PaymentRequest'), await total('AuditLog')], before);
  });
}

test('a wrong address says so without showing it', () => {
  for (const address of ['hello', 'postgres://someone:secretpass@127.0.0.1:1/none']) {
    const out = count('node', address);
    assert.equal(out.status, 1);
    assert.ok(!(out.stdout + out.stderr).includes('secretpass') && !(out.stdout + out.stderr).includes('hello'));
  }
});
