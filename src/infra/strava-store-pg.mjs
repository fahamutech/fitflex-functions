// Where "Send to Strava" keeps its two records (STRAVA_SEND; docs/strava-send.md). Tokens arrive and leave sealed.
const STALE_MS = 2 * 60 * 1000;

/** @param {{ db: import('knex').Knex }} deps */
export function createStravaStore({ db }) {
  return {
    connection: userId => db('StravaConnection').where({ userId }).first(),
    saveConnection: ({ userId, accessToken, refreshToken, expiresAt, at }) => db('StravaConnection')
      .insert({ userId, accessToken, refreshToken, expiresAt, connectedAt: at, updatedAt: at })
      .onConflict('userId').merge(['accessToken', 'refreshToken', 'expiresAt', 'connectedAt', 'updatedAt']),
    dropConnection: userId => db('StravaConnection').where({ userId }).del(),
    /**
     * Run `fn(row, save)` with the member's row locked, so that two requests never swap the same refresh token twice:
     * Strava gives a new one each time and the old one stops working at once.
     */
    withConnection: (userId, fn) => db.transaction(async (trx) => {
      const row = await trx('StravaConnection').where({ userId }).forUpdate().first();
      return fn(row ?? null, patch => trx('StravaConnection').where({ userId }).update(patch));
    }),

    send: activityId => db('StravaSend').where({ activityId }).first(),
    /** True for the one request that may send this run. A claim left behind by a request that died frees itself. */
    async claim({ activityId, userId, at }) {
      const row = { activityId, userId, status: 'processing', uploadId: null, startedAt: at, sentAt: null };
      const claimed = await db('StravaSend').insert(row).onConflict('activityId').merge({ startedAt: at })
        .where('StravaSend.status', 'processing').whereNull('StravaSend.uploadId').where('StravaSend.startedAt', '<', new Date(+at - STALE_MS))
        .returning('activityId');
      return claimed.length > 0;
    },
    updateSend: (activityId, patch) => db('StravaSend').where({ activityId }).update(patch),
    dropSend: activityId => db('StravaSend').where({ activityId }).del(),
  };
}
