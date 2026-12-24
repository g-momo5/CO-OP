// Children precede their parents so SQLite can keep foreign keys enabled.
const RETIRED_TABLES = Object.freeze([
  'land_receipts',
  'land_payments',
  'land_installments',
  'land_assignments',
  'land_plot_terms',
  'land_tenants',
  'land_plots',
  'land_seasons',
  'land_settings'
]);

function isRetiredOperation({ table_name, sql }) {
  const table = table_name.trim().toLowerCase();
  if (table && table !== 'unknown') return RETIRED_TABLES.includes(table);

  // Offline updates stored only the SQL target. Never match text in notes or parameters.
  const target = /^\s*(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:"?public"?\.)?"?(\w+)"?/i.exec(sql);
  return Boolean(target && RETIRED_TABLES.includes(target[1].toLowerCase()));
}

function removeRetiredTables(db) {
  db.transaction(() => {
    const operations = db.prepare(`
      SELECT id, table_name,
        CASE WHEN json_valid(data) THEN json_extract(data, '$.sql') END AS sql
      FROM sync_queue
    `).all();
    const remove = db.prepare('DELETE FROM sync_queue WHERE id = ?');
    for (const operation of operations) {
      if (isRetiredOperation(operation)) remove.run(operation.id);
    }

    for (const table of RETIRED_TABLES) {
      db.exec(`DROP TABLE IF EXISTS "${table}"`);
    }
  }).immediate();
}

module.exports = { RETIRED_TABLES, isRetiredOperation, removeRetiredTables };
