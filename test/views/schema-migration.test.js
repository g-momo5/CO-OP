const test = require('node:test');
const assert = require('node:assert/strict');

const SchemaMigrator = require('../../src/database-migration');
const { RETIRED_TABLES, isRetiredOperation } = require('../../src/migrations/1.0.18');

test('schema migrator strips PostgreSQL casts from SQLite defaults', () => {
  const migrator = new SchemaMigrator(null, null, '');

  assert.equal(
    migrator.mapPostgreSQLDefaultToSQLite('CURRENT_TIMESTAMP::text'),
    "(strftime('%s', 'now'))"
  );
  assert.equal(migrator.mapPostgreSQLDefaultToSQLite("'operator'::text"), "'operator'");
  assert.equal(migrator.mapPostgreSQLDefaultToSQLite('true'), '1');
});

test('schema sync skips retired tables even if an older client creates them again', async () => {
  const tables = ['products', ...RETIRED_TABLES, 'app_migrations', 'shifts'];
  const pool = { query: async () => ({ rows: tables.map(table_name => ({ table_name })) }) };
  const migrator = new SchemaMigrator(pool, null, '');
  assert.deepEqual(await migrator.getPostgreSQLTables(), ['products', 'app_migrations', 'shifts']);
});

test('offline cleanup matches only the exact table or the target of an unlabelled write', () => {
  const raw = sql => isRetiredOperation({ table_name: 'unknown', sql });
  for (const name of RETIRED_TABLES) {
    assert.ok(isRetiredOperation({ table_name: name }));
    assert.ok(raw(`\n UPDATE ${name} SET notes = $1`));
    assert.ok(raw(`INSERT INTO public."${name}" (id) VALUES ($1)`));
    assert.ok(raw(`DELETE FROM ${name} WHERE id = $1`));
    assert.equal(raw(`UPDATE ${name}_other SET notes = $1`), false);
    assert.equal(raw(`UPDATE sales SET notes = 'DELETE FROM ${name}'`), false);
  }
  assert.equal(raw(null), false);
  assert.equal(isRetiredOperation({ table_name: 'oil_invoices' }), false);
});
