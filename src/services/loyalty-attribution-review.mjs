// FitFlex Rewards (Loyalty) · D-R112 (F-1) — review of terms copies made before the attribution fix.
//
// Before D-R112, the editable copy made when FitFlex rejected a new campaign (or the owner withdrew it) was credited
// to the person who caused the copy (`createdBy: actor.id`). This finds those copies and, only when asked, corrects
// the ones that are still unsubmitted drafts.
//
//   - Nothing is written unless `apply` is true.
//   - Only copies still in `draft` and never submitted are corrected (author set back to the source version's author).
//     Submitted, decided or withdrawn copies are evidence and are reported, never changed.
//   - History is never rewritten: each correction APPENDS a LoyaltyEvent (FitFlex System, no ids in its data) and an
//     AuditLog row with the before/after author. Existing events and audit rows are not touched.
import { randomUUID } from 'node:crypto';

const plain = r => (r && typeof r.toJSON === 'function' ? r.toJSON() : r);
const parse = v => (typeof v === 'string' ? JSON.parse(v) : v || {});

/** → { scanned, affected: [{ campaignId, copyId, sourceId, cause, copyStatus, outcome }], counts } */
export async function reviewRedraftAttribution(db, { apply = false, now = () => new Date() } = {}) {
  const events = (await db('LoyaltyEvent').where({ entityType: 'terms', toState: 'draft' }).whereNull('fromState')
    .whereRaw(`jsonb_exists(data::jsonb, 'copiedFrom')`).select('entityId', 'campaignId', 'gymId', 'data').orderBy('at')).map(plain);
  const affected = [];
  for (const e of events) {
    const data = parse(e.data);
    const [copy, source] = await Promise.all([
      db('LoyaltyCampaignTerms').where({ id: e.entityId }).first('id', 'campaignId', 'status', 'createdBy', 'submittedBy'),
      db('LoyaltyCampaignTerms').where({ id: data.copiedFrom }).first('id', 'status', 'createdBy', 'decidedBy'),
    ]).then(rs => rs.map(plain));
    if (!copy || !source || copy.createdBy === source.createdBy) continue;
    const cause = data.cause ?? (source.status === 'rejected' ? 'rejected' : 'withdrawn');
    const correctable = copy.status === 'draft' && !copy.submittedBy;
    affected.push({ campaignId: copy.campaignId, gymId: e.gymId, copyId: copy.id, sourceId: source.id, cause, copyStatus: copy.status,
      reviewerIsAuthor: Boolean(source.decidedBy && copy.createdBy === source.decidedBy),
      outcome: correctable ? (apply ? 'corrected' : 'would_correct') : 'kept_as_evidence', _from: copy.createdBy, _to: source.createdBy });
  }
  if (apply) {
    for (const a of affected.filter(x => x.outcome === 'corrected')) {
      await db.transaction(async (trx) => {
        const at = now();
        const n = await trx('LoyaltyCampaignTerms').where({ id: a.copyId, status: 'draft', createdBy: a._from }).whereNull('submittedBy')
          .update({ createdBy: a._to, updatedAt: at });
        if (!n) { a.outcome = 'changed_meanwhile'; return; }
        await trx('LoyaltyEvent').insert({ id: `lev_${randomUUID().replace(/-/g, '').slice(0, 16)}`, entityType: 'terms', entityId: a.copyId, gymId: a.gymId,
          campaignId: a.campaignId, termsId: a.copyId, fromState: 'draft', toState: 'draft', actorId: 'system', actorRole: 'system',
          reason: 'Author of the editable copy corrected (D-R112)', data: JSON.stringify({ attributionCorrected: true, cause: a.cause, actorRole: 'system' }), at });
        await trx('AuditLog').insert({ id: `aud_${randomUUID().slice(0, 12)}`, at, actor: 'system:loyalty-attribution-review', action: 'loyalty.terms_attribution_corrected',
          target: a.campaignId, before: JSON.stringify({ termsId: a.copyId, createdBy: a._from }), after: JSON.stringify({ termsId: a.copyId, createdBy: a._to, cause: a.cause }),
          reason: 'D-R112: a rejection or withdrawal copy keeps the commercial author of the version it copies' });
      });
    }
  }
  const counts = {};
  for (const a of affected) counts[a.outcome] = (counts[a.outcome] || 0) + 1;
  return { scanned: events.length, counts, affected: affected.map(({ _from, _to, gymId, ...rest }) => rest) };
}
