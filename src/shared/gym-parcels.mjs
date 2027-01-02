// Shop orders collected at a gym (GYM_PARCELS; docs/gym-parcels.md). Pure, no I/O.
import { createHmac } from 'node:crypto';
import { canonicalStatus, fulfilmentsOf } from './order-lifecycle.mjs';
import { shortRef } from './vendor-order-view.mjs';

export const NO_CODE_REASONS = Object.freeze(new Set(['phone_off', 'no_phone', 'other']));
export const PARCEL_PROBLEMS = Object.freeze(new Set(['wrong_item', 'damaged', 'missing', 'other']));
/** Wrong codes and numbers one person may type before a pause, and how long the count looks back. */
export const MAX_WRONG_TRIES = 8;
export const WRONG_TRIES_MINUTES = 15;
/** ShopOrderParcel.answer while no gym has agreed to take it. */
export const UNANSWERED = Object.freeze(['waiting', 'no']);
/** After an owner's no, how long until members may ask that gym again. */
export const ASK_AGAIN_DAYS = 30;
/** How long a gym may stay silent before its buyer is told that they can choose again. */
export const SILENT_HOURS = 48;
/** As at checkout (MAX_TEXT in shop-service.mjs). */
export const MAX_ADDRESS = 300;

/**
 * The buyer's six digits for one order at one gym. Worked out again from the server's secret each time, so no table
 * holds it and the buyer can open it again on any phone (the message sent to the buyer has it too).
 * The gym's staff and the seller are never sent it.
 */
export function pickupCode({ secret, orderId, gymId }) {
  const mac = createHmac('sha256', String(secret)).update(`shop-parcel:${gymId}:${orderId}`).digest();
  return String(mac.readUIntBE(0, 6) % 1_000_000).padStart(6, '0');
}
/** What staff typed, as six digits, or null. */
export const readCode = (v) => {
  const digits = typeof v === 'string' ? v.replace(/\s/g, '') : '';
  return /^\d{6}$/.test(digits) ? digits : null;
};
/** An order number as people say it, or null. */
export const readOrderRef = (v) => {
  const ref = typeof v === 'string' ? v.replace(/\s/g, '').toUpperCase() : '';
  return /^[A-Z0-9_]{6}$/.test(ref) ? ref : null;
};
/** The name of who collected it: a short line of plain text, or null. */
export const readName = (v) => {
  const name = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
  return /^[\p{L}][\p{L}\p{M} .'’-]{1,59}$/u.test(name) ? name : null;
};

/** The order can still be handed over: paid, and neither cancelled nor being refunded. */
export const orderIsLive = order => Boolean(order) && order.paymentStatus === 'paid' && order.status !== 'cancelled';
/** This seller's part of it can: a seller may cancel their part while another's goes on. */
export const partIsLive = (order, vendorId) => orderIsLive(order) && canonicalStatus(fulfilmentsOf(order).find(f => f.vendorId === vendorId)?.status) !== 'cancelled';
const sellerPart = (order, vendorId) => (order.fulfilments || []).find(f => f.vendorId === vendorId) ?? null;
/** Where a parcel the gym does not have yet is: with the seller, or on its way. */
export const comingStage = (order, vendorId) => (canonicalStatus(sellerPart(order, vendorId)?.status ?? order.status) === 'dispatched' ? 'on_the_way' : 'preparing');
export const itemsOf = (order, vendorId) => (order.items || []).filter(i => i && i.vendorId === vendorId)
  .map(i => ({ name: i.name ?? null, variant: i.variant ?? null, qty: Number(i.qty || 0) }));
export { shortRef };
