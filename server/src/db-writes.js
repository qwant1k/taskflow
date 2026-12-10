// Knex implements ON CONFLICT for SQLite and PostgreSQL. HOLDLOCK protects
// the equivalent SQL Server operation against concurrent inserts of the same key.
export async function writeUnique(db, table, rows, keys, { update, returning } = {}) {
  if (db.client.config.client !== 'mssql') {
    const insert = db(table).insert(rows).onConflict(keys);
    const query = update ? insert.merge(update) : insert.ignore();
    return returning ? query.returning(returning) : query;
  }

  const values = Array.isArray(rows) ? rows : [rows];
  if (!values.length) return [];
  const columns = Object.keys(values[0]);
  const params = values.map(() => `(${columns.map(() => '?').join(', ')})`).join(', ');
  const identifiers = columns.map(() => '??').join(', ');
  const match = keys.map(() => 'target.?? = incoming.??').join(' AND ');
  const matched = update ? `WHEN MATCHED THEN UPDATE SET ${update.map(() => 'target.?? = incoming.??').join(', ')}` : '';
  const output = returning ? (returning === '*' ? 'OUTPUT inserted.*' : 'OUTPUT inserted.??') : '';
  return db.raw(`
    MERGE INTO ?? WITH (HOLDLOCK) AS target
    USING (VALUES ${params}) AS incoming (${identifiers})
    ON ${match}
    ${matched}
    WHEN NOT MATCHED THEN INSERT (${identifiers}) VALUES (${columns.map(() => 'incoming.??').join(', ')})
    ${output};
  `, [
    table, ...values.flatMap((row) => columns.map((column) => row[column])), ...columns,
    ...keys.flatMap((key) => [key, key]), ...(update || []).flatMap((column) => [column, column]),
    ...columns, ...columns, ...(output && returning !== '*' ? [returning] : []),
  ]);
}
