import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../src/db.js';

const directory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
const client = await pool.connect();
try {
  await client.query("SELECT pg_advisory_lock(hashtext('community-rise-crms-migrations'))");
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  const files = (await fs.readdir(directory)).filter((file) => file.endsWith('.sql')).sort();
  for (const file of files) {
    const alreadyApplied = await client.query('SELECT 1 FROM schema_migrations WHERE filename=$1', [file]);
    if (alreadyApplied.rowCount) {
      console.log(`Already applied ${file}`);
      continue;
    }
    await client.query('BEGIN');
    try {
      await client.query(await fs.readFile(path.join(directory, file), 'utf8'));
      await client.query('INSERT INTO schema_migrations(filename) VALUES($1)', [file]);
      await client.query('COMMIT');
      console.log(`Applied ${file}`);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }
} finally {
  try {
    await client.query("SELECT pg_advisory_unlock(hashtext('community-rise-crms-migrations'))");
  } finally {
    client.release();
    await pool.end();
  }
}
