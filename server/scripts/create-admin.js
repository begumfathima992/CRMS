// Creates an admin, or turns an existing user into an active admin with a new password.
// Asks for the email and password in the terminal (the password isn't shown).
//
//   npm run create-admin
//   DATABASE_URL='<Render External Database URL>?sslmode=require' npm run create-admin
//
// Only DATABASE_URL is needed (from the environment or .env).
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import pg from 'pg';

const MIN_PASSWORD_LENGTH = 10;
const BCRYPT_COST = 12; // same library and cost as the app (src/app.js)

const serverDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: process.env.ENV_FILE ?? [path.join(serverDirectory, '.env'), path.join(serverDirectory, '..', '.env')] });

function fail(message) {
  console.error(message);
  process.exit(1);
}

/** Reads one line. Used for the email, and for everything when input is piped rather than typed. */
let pipedLines;
async function askLine(question) {
  if (!process.stdin.isTTY) {
    pipedLines ??= readline.createInterface({ input: process.stdin })[Symbol.asyncIterator]();
    process.stdout.write(question);
    const { value, done } = await pipedLines.next();
    process.stdout.write('\n');
    return done ? '' : value;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((resolve) => rl.question(question, resolve));
  rl.close();
  return answer;
}

/** Reads a password without showing it. */
function askHidden(question) {
  if (!process.stdin.isTTY) return askLine(question);
  return new Promise((resolve) => {
    process.stdout.write(question);
    let value = '';
    const onData = (chunk) => {
      for (const char of chunk.toString('utf8')) {
        if (char === '\r' || char === '\n') {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off('data', onData);
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (char === '\u0003') { // Ctrl+C
          process.stdin.setRawMode(false);
          process.stdout.write('\n');
          process.exit(130);
        }
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1); // Backspace
        else if (char >= ' ') value += char;
      }
    };
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', onData);
  });
}

if (!process.env.DATABASE_URL) fail('DATABASE_URL is not set. Put it in .env or run: DATABASE_URL=... npm run create-admin');

const email = (await askLine('Admin email: ')).trim().toLowerCase();
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('That is not a valid email address.');

const password = await askHidden(`Password (at least ${MIN_PASSWORD_LENGTH} characters, hidden): `);
if (password.length < MIN_PASSWORD_LENGTH) fail(`The password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
if ((await askHidden('Type the password again: ')) !== password) fail('The passwords don’t match. Nothing was changed.');

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10000 });
try {
  const hash = await bcrypt.hash(password, BCRYPT_COST);
  const updated = await pool.query(
    "UPDATE users SET password_hash = $2, role = 'admin', active = true WHERE lower(email) = lower($1) RETURNING email",
    [email, hash],
  );
  if (updated.rowCount) {
    console.log(`Updated ${updated.rows[0].email}: now an active admin with the new password.`);
  } else {
    await pool.query("INSERT INTO users(email, password_hash, role, active) VALUES ($1, $2, 'admin', true)", [email, hash]);
    console.log(`Created admin ${email}.`);
  }
} catch (error) {
  fail(error.code === '42P01'
    ? 'The database has no users table yet. Run: npm run migrate'
    : `Could not save the admin: ${error.message}`);
} finally {
  await pool.end();
}
