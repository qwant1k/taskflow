export function idList(db, ids) {
  // SQL Server limits the total number of parameters per statement.
  if (db.client.config.client === 'mssql' && ids.length > 1000) {
    return db.select('id').from(db.raw("OPENJSON(?) WITH (id int '$') AS ids", [JSON.stringify(ids)]));
  }
  return ids;
}
