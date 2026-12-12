import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { pool } from './client.js';

// Applies schema.sql, then exits. Safe to run repeatedly:
// every statement uses IF NOT EXISTS.
async function migrate() {
  const here = dirname(fileURLToPath(import.meta.url));
  const schema = readFileSync(join(here, 'schema.sql'), 'utf8');

  await pool.query(schema);
  console.log('Database schema applied.');
  await pool.end();
}

migrate().catch((error) => {
  console.error('Migration failed:', error);
  process.exit(1);
});
