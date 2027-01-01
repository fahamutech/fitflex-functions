// Payout transfers: what the statement workflows need to know about them. The service is payout-transfer-service.mjs.

/** The statement table behind each kind of transfer. */
export const STATEMENT_TABLES = Object.freeze({ gym: 'GymSettlement', trainer: 'TrainerSettlement', vendor: 'VendorSettlement' });

/**
 * The statement's transfer that has not failed, if any: its money has gone, is going, or may have.
 * Call with the statement row locked. Throws for a table it does not know, rather than answer "none".
 */
export async function openTransferFor(q, table, statementId) {
  const statementType = Object.keys(STATEMENT_TABLES).find((k) => STATEMENT_TABLES[k] === table);
  if (!statementType) throw new Error(`no payout transfers for ${table}`);
  return q('PayoutTransfer').where({ statementType, statementId }).whereNot({ status: 'failed' }).first();
}
