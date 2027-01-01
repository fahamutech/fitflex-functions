// The payment QRs FitFlex staff have linked to a gym (GYM_PAYMENT_QR, off by default; docs/gym-payment-qr.md).
//   - Staff scan the QR on the gym's counter during a visit. One QR points at one gym; a gym can have several.
//   - A member who scans a linked QR in the app is asked "check in at <gym>?" and checks in under the ordinary rules.
//     No money moves, and nothing is asked of the payment provider.
import { randomUUID } from 'node:crypto';
import { readPaymentQr } from '../shared/payment-qr.mjs';

export const MAX_PER_GYM = 10;
const fail = (error, status, extra = {}) => ({ error, status, ...extra });
/** Whose QR it is, as staff say it ("M-Pesa", "CRDB Bank"): a short line of plain text → string, null to clear, undefined when it is not one. */
const providerName = (v) => {
  if (v === null) return null;
  const name = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
  return /^[\p{L}\p{N}][\p{L}\p{N} .,&'()/-]{1,39}$/u.test(name) ? name : undefined;
};
const view = (r, by) => ({ id: r.id, merchantName: r.merchantName, last4: r.last4, provider: r.provider ?? null, linkedAt: new Date(r.createdAt).toISOString(), linkedBy: by ?? null });

export function createGymPaymentQrService({ db, enabled = () => false, now = () => new Date() }) {
  const off = () => fail('feature_disabled', 404);
  const audit = (q, actor, action, gymId, row) => q('AuditLog').insert({
    id: randomUUID(), at: now(), actor: actor.sub, action, target: gymId, reason: null, before: null,
    after: JSON.stringify({ paymentQrId: row.id, merchantName: row.merchantName, last4: row.last4 }),
  });

  /** The gym a scanned payment QR belongs to → { gymId, id } | null. Never throws for a text that is no payment QR. */
  async function find(raw) {
    if (!enabled()) return null;
    const read = readPaymentQr(raw);
    if (!read.ok) return null;
    return (await db('GymPaymentQr').where({ codeKey: read.key }).first('id', 'gymId')) ?? null;
  }

  async function list({ gymId }) {
    if (!enabled()) return off();
    if (!await db('Gym').where({ id: String(gymId) }).first('id')) return fail('gym_not_found', 404);
    const rows = await db('GymPaymentQr as p').leftJoin('User as u', 'u.id', 'p.createdBy').where('p.gymId', String(gymId)).orderBy('p.createdAt').orderBy('p.id').select('p.*', 'u.displayName as by');
    return { codes: rows.map(r => view(r, r.by)), max: MAX_PER_GYM };
  }

  async function link({ gymId, body = {}, actor }) {
    if (!enabled()) return off();
    const read = readPaymentQr(body.qr);
    if (!read.ok) return fail(read.error, 400);
    // A code made for one payment can carry the payment company's own account, which many shops share.
    if (read.oneTime) return fail('payment_qr_one_time', 400);
    return db.transaction(async (q) => {
      const gym = await q('Gym').where({ id: String(gymId) }).whereNull('mergedIntoGymId').forUpdate().first('id');
      if (!gym) return fail('gym_not_found', 404);
      const taken = () => q('GymPaymentQr as p').join('Gym as g', 'g.id', 'p.gymId').where('p.codeKey', read.key).first('p.*', 'g.name as gymName');
      const answer = old => (old.gymId === gym.id ? { code: view(old), already: true } : fail('payment_qr_linked_elsewhere', 409, { gym: { id: old.gymId, name: old.gymName } }));
      const old = await taken();
      if (old) return answer(old);
      const [{ n }] = await q('GymPaymentQr').where({ gymId: gym.id }).count({ n: '*' });
      if (Number(n) >= MAX_PER_GYM) return fail('too_many_payment_qrs', 409, { max: MAX_PER_GYM });
      // Staff have named a QR of the same bank or company before: name this one the same. They can change it.
      const known = read.acquirer && await q('GymPaymentQr').where({ acquirer: read.acquirer }).whereNotNull('provider').groupBy('provider').orderByRaw('count(*) desc, max("createdAt") desc').first('provider');
      const [row] = await q('GymPaymentQr').insert({
        id: `gpq_${randomUUID().replace(/-/g, '').slice(0, 20)}`, gymId: gym.id, codeKey: read.key, merchantName: read.merchantName, last4: read.last4, acquirer: read.acquirer, provider: known?.provider ?? null, createdBy: actor.sub, createdAt: now(),
      }).onConflict('codeKey').ignore().returning('*');
      if (!row) return answer(await taken()); // linked by someone else a moment ago
      await audit(q, actor, 'gym_payment_qr_linked', gym.id, row);
      return { code: view(row), already: false };
    });
  }

  /** Staff say whose QR it is, for a gym with more than one on its counter. It changes nothing about checking in. */
  async function name({ gymId, id, body = {}, actor }) {
    if (!enabled()) return off();
    const provider = providerName(body.provider);
    if (provider === undefined) return fail('invalid_provider', 400);
    return db.transaction(async (q) => {
      const mine = { id: String(id), gymId: String(gymId) };
      const old = await q('GymPaymentQr').where(mine).forUpdate().first();
      if (!old) return fail('payment_qr_not_found', 404);
      if (old.provider === provider) return { code: view(old) };
      const [row] = await q('GymPaymentQr').where(mine).update({ provider }).returning('*');
      await q('AuditLog').insert({
        id: randomUUID(), at: now(), actor: actor.sub, action: 'gym_payment_qr_named', target: row.gymId, reason: null,
        before: JSON.stringify({ paymentQrId: row.id, provider: old.provider }), after: JSON.stringify({ paymentQrId: row.id, provider }),
      });
      return { code: view(row) };
    });
  }

  async function unlink({ gymId, id, actor }) {
    if (!enabled()) return off();
    return db.transaction(async (q) => {
      const [row] = await q('GymPaymentQr').where({ id: String(id), gymId: String(gymId) }).del().returning('*');
      if (!row) return fail('payment_qr_not_found', 404);
      await audit(q, actor, 'gym_payment_qr_unlinked', row.gymId, row);
      return { ok: true };
    });
  }

  return { find, list, link, name, unlink };
}
