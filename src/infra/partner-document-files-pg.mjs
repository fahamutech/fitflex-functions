// The files of partner KYC documents, kept in this database ("PartnerDocumentFile", one per document).
// A file is written in the same transaction as its document's record, so neither is ever saved alone.

export const DATABASE_PROVIDER = 'database';

export function createPgPartnerDocumentFiles({ db }) {
  return {
    provider: DATABASE_PROVIDER,
    transaction: work => db.transaction(work),
    /** Save (or replace) a document's file inside the caller's transaction. */
    async save(trx, documentId, buffer) {
      await trx('PartnerDocumentFile').insert({ documentId, data: buffer }).onConflict('documentId').merge(['data']);
    },
    /** The file's bytes, or null when there is none. */
    async read(documentId) {
      const row = await db('PartnerDocumentFile').where({ documentId }).first('data');
      return row ? row.data : null;
    },
  };
}
