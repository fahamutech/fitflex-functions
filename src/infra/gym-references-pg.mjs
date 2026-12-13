// Which tables mention a gym (gym directory Phase 1A, R-03).
//
// Found from the schema, not from a hand-kept list, so a table added later is
// covered without anyone remembering to add it: every column named like
// `…gymId` / `…GymId` (text) or `…gymIds` / `…GymIds` (text[]) except the Gym
// table's own id. Used to refuse a hard delete of a gym that has any history.
const GYM_COLUMN = /gymids?$/i;

export function createGymReferences({ db }) {
  let columns = null;
  async function load() {
    if (columns) return columns;
    const rows = await db('information_schema.columns')
      .select('table_name', 'column_name', 'data_type')
      .where('table_schema', 'public');
    columns = rows
      .filter(r => GYM_COLUMN.test(r.column_name) && r.table_name !== 'Gym' && r.table_name !== 'knex_migrations')
      .map(r => ({ table: r.table_name, column: r.column_name, isArray: r.data_type === 'ARRAY' }))
      .sort((a, b) => a.table.localeCompare(b.table) || a.column.localeCompare(b.column));
    return columns;
  }

  /** → sorted, distinct names of the tables holding at least one row that mentions this gym. */
  return async function gymReferences(gymId) {
    const hits = new Set();
    for (const { table, column, isArray } of await load()) {
      if (hits.has(table)) continue;
      const q = isArray
        ? db(table).whereRaw('? = ANY(??)', [gymId, column])
        : db(table).where(column, gymId);
      if (await q.first(db.raw('1 as one'))) hits.add(table);
    }
    return [...hits].sort();
  };
}
