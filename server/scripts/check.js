import dotenv from 'dotenv';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const serverDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projectRoot = path.resolve(serverDirectory, '..');
dotenv.config({
  path: process.env.ENV_FILE ?? [path.join(serverDirectory, '.env'), path.join(projectRoot, '.env')],
});

let failures = 0;
const pass = (label, detail) => console.log(`PASS ${label}: ${detail}`);
const fail = (label, detail) => {
  failures += 1;
  console.error(`FAIL ${label}: ${detail}`);
};

const databaseUrl = process.env.DATABASE_URL;
let databaseUrlValid = false;
let databaseName = '';
if (!databaseUrl) {
  fail('DATABASE_URL', 'not set');
} else {
  try {
    const parsed = new URL(databaseUrl);
    databaseName = parsed.pathname.replace(/^\/+/, '');
    databaseUrlValid = ['postgres:', 'postgresql:'].includes(parsed.protocol) && databaseName.length > 0;
    if (databaseUrlValid) pass('DATABASE_URL', `valid PostgreSQL URL for database "${databaseName}"`);
    else fail('DATABASE_URL', 'must be a PostgreSQL URL with a database name');
  } catch {
    fail('DATABASE_URL', 'not a valid URL');
  }
}

const jwtSecret = process.env.JWT_SECRET ?? '';
if (!jwtSecret.startsWith('replace_') && jwtSecret.length >= 32) {
  pass('JWT_SECRET', 'present and at least 32 characters');
} else {
  fail('JWT_SECRET', 'must be set to a non-placeholder value of at least 32 characters');
}

const clientOrigins = (process.env.CLIENT_URL ?? '').split(',').map((item) => item.trim()).filter(Boolean);
const validOrigins = clientOrigins.length > 0 && clientOrigins.every((origin) => {
  try {
    return new URL(origin).origin === origin;
  } catch {
    return false;
  }
});
if (clientOrigins.length === 0) pass('CLIENT_URL', 'not set: only same-origin requests are allowed (fine for one-address deployments)');
else if (validOrigins) pass('CLIENT_URL', `valid browser origins: ${clientOrigins.join(', ')}`);
else fail('CLIENT_URL', 'must contain one or more comma-separated browser origins');

let pool;
let connected = false;
if (databaseUrlValid) {
  pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
  try {
    const result = await pool.query('SELECT current_database() AS database_name');
    connected = true;
    pass('PostgreSQL connection', `connected to "${result.rows[0].database_name}"`);
  } catch (error) {
    fail('PostgreSQL connection', error.message);
  }
} else {
  fail('PostgreSQL connection', 'skipped because DATABASE_URL is invalid');
}

if (connected) {
  try {
    const migrationTable = await pool.query("SELECT to_regclass('public.schema_migrations') AS table_name");
    if (!migrationTable.rows[0].table_name) {
      fail('Migrations', 'schema_migrations table is missing; run npm run migrate');
    } else {
      const directory = path.join(serverDirectory, 'migrations');
      const expected = (await fs.readdir(directory)).filter((name) => name.endsWith('.sql')).sort();
      const appliedRows = await pool.query('SELECT filename FROM schema_migrations ORDER BY filename');
      const applied = new Set(appliedRows.rows.map((row) => row.filename));
      const missing = expected.filter((name) => !applied.has(name));
      if (missing.length) fail('Migrations', `not applied: ${missing.join(', ')}`);
      else pass('Migrations', `${expected.length} migration(s) recorded as applied`);
    }
  } catch (error) {
    fail('Migrations', error.message);
  }

  try {
    const table = await pool.query("SELECT to_regclass('public.users') AS table_name");
    if (!table.rows[0].table_name) {
      fail('Users table', 'missing; run npm run migrate');
      fail('Seeded admin', 'cannot check because the users table is missing');
    } else {
      pass('Users table', 'exists');
      for (const name of ['records', 'files']) {
        const found = await pool.query('SELECT to_regclass($1) AS table_name', [`public.${name}`]);
        if (found.rows[0].table_name) pass(`${name} table`, 'exists');
        else fail(`${name} table`, 'missing; run npm run migrate');
      }
      const admin = await pool.query(
        "SELECT password_hash FROM users WHERE lower(email)='admin@communityrise.local' AND role='admin' AND active=true",
      );
      if (!admin.rows[0]) {
        fail('Seeded admin', 'admin@communityrise.local is missing or inactive; run npm run seed');
      } else if (!/^\$2[aby]\$\d\d\$/.test(admin.rows[0].password_hash)) {
        fail('Seeded admin', 'admin exists, but its password is not bcrypt-hashed');
      } else {
        pass('Seeded admin', 'active admin exists and has a bcrypt-hashed password');
      }
    }
  } catch (error) {
    fail('Users/admin checks', error.message);
  }
} else {
  fail('Migrations', 'not checked because PostgreSQL connection failed');
  fail('Users table', 'not checked because PostgreSQL connection failed');
  fail('Seeded admin', 'not checked because PostgreSQL connection failed');
}

if (pool) await pool.end();
console.log(failures ? `\nCheck failed: ${failures} problem(s) found.` : '\nAll checks passed.');
if (failures) process.exitCode = 1;
