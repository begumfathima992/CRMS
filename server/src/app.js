import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import { pool, inTransaction } from './db.js';
import { config } from './config.js';
import { requireAuth, adminOnly, setSessionCookie, clearSessionCookie } from './auth.js';
import { cleanCrId, isValidCrId, CR_ID_FORMAT_MESSAGE } from './crId.js';

export const app = express();
const production = process.env.NODE_ENV === 'production';

// In production Express also serves the built React app (one service, one address).
const srcDir = path.dirname(fileURLToPath(import.meta.url));
const clientDist = path.resolve(srcDir, '../../client/dist');
export const frontend = { enabled: production, dir: clientDist, built: existsSync(path.join(clientDist, 'index.html')) };

// ---------------------------------------------------------------- setup

// Render (and most hosts) sit behind one proxy: trust it for the client IP (login rate limit) and https.
if (production) app.set('trust proxy', 1);
app.use(helmet());
app.use((req, res, next) => {
  req.requestId = crypto.randomUUID();
  res.setHeader('X-Request-ID', req.requestId);
  next();
});
// Same-origin requests (the page and API on one address, as in production and through the Vite proxy) are
// always allowed. CLIENT_URL only lists extra origins that may call the API from elsewhere.
app.use(cors((req, callback) => {
  const origin = req.get('Origin');
  const sameOrigin = origin === `${req.protocol}://${req.get('host')}`;
  if (!origin || sameOrigin || config.clientUrls.includes(origin)) {
    return callback(null, { origin: true, credentials: true, exposedHeaders: ['X-Request-ID'] });
  }
  return callback(Object.assign(new Error('This address is not allowed to use the app.'), { status: 403, deniedOrigin: origin }));
}));
app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());

const route = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const fail = (status, message) => Object.assign(new Error(message), { status });

// ---------------------------------------------------------------- login

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });
const publicUser = (user) => ({ id: user.id, email: user.email, role: user.role });

app.post('/api/auth/login', loginLimiter, route(async (req, res) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
    throw fail(400, 'Enter your email and password.');
  }
  const { rows } = await pool.query('SELECT * FROM users WHERE lower(email) = lower($1)', [email.trim()]);
  const user = rows[0];
  if (!user || !user.active || !(await bcrypt.compare(password, user.password_hash))) {
    throw fail(401, 'Email or password is incorrect.');
  }
  setSessionCookie(res, user);
  res.json({ user: publicUser(user) });
}));

app.post('/api/auth/logout', (_req, res) => {
  clearSessionCookie(res);
  res.status(204).end();
});

// Everything below needs a signed-in user.
app.use('/api', requireAuth);

app.get('/api/auth/me', (req, res) => res.json({ user: publicUser(req.user) }));

// ---------------------------------------------------------------- users (admin only)

app.get('/api/users', adminOnly, route(async (_req, res) => {
  const { rows } = await pool.query('SELECT id, email, role, active, created_at FROM users ORDER BY role, email');
  res.json(rows);
}));

app.post('/api/users', adminOnly, route(async (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const { role, password } = req.body ?? {};
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw fail(400, 'Enter a valid email address.');
  if (!['admin', 'staff'].includes(role)) throw fail(400, 'Choose admin or staff.');
  if (typeof password !== 'string' || password.length < 12) throw fail(400, 'The password must be at least 12 characters.');
  const { rows } = await pool.query(
    'INSERT INTO users(email, password_hash, role) VALUES ($1, $2, $3) RETURNING id, email, role, active, created_at',
    [email, await bcrypt.hash(password, 12), role],
  ).catch((error) => {
    if (error.code === '23505') throw fail(409, `${email} is already used`);
    throw error;
  });
  res.status(201).json(rows[0]);
}));

app.patch('/api/users/:id', adminOnly, route(async (req, res) => {
  const { active, password } = req.body ?? {};
  if (active === undefined && password === undefined) throw fail(400, 'Nothing to change.');
  if (active !== undefined && typeof active !== 'boolean') throw fail(400, 'Active must be true or false.');
  if (active === false && String(req.params.id) === String(req.user.id)) throw fail(400, 'You can’t deactivate your own account.');
  if (password !== undefined && (typeof password !== 'string' || password.length < 12)) {
    throw fail(400, 'The password must be at least 12 characters.');
  }
  const hash = password === undefined ? null : await bcrypt.hash(password, 12);
  const { rows } = await pool.query(
    `UPDATE users SET active = COALESCE($1, active), password_hash = COALESCE($2, password_hash)
     WHERE id = $3 RETURNING id, email, role, active, created_at`,
    [active ?? null, hash, req.params.id],
  );
  if (!rows[0]) throw fail(404, 'User not found.');
  res.json(rows[0]);
}));

// ---------------------------------------------------------------- files on disk

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadBytes, files: 21 },
}).fields([{ name: 'form', maxCount: 1 }, { name: 'certificates', maxCount: 20 }]);

// The file type comes from the file's first bytes, not its name.
function detectType(buffer) {
  if (buffer.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  return null;
}

// Browsers send file names as UTF-8, multer reads them as latin1.
const displayName = (file) => path.basename(Buffer.from(file.originalname, 'latin1').toString('utf8')).slice(0, 200) || 'file';

/** Checks every uploaded file, then writes them to the upload folder under random names. */
async function saveUploads(req) {
  const uploads = [
    ...(req.files?.form ?? []).map((file) => ({ file, type: 'form' })),
    ...(req.files?.certificates ?? []).map((file) => ({ file, type: 'certificate' })),
  ];
  for (const item of uploads) {
    item.mimeType = detectType(item.file.buffer);
    if (!item.mimeType) throw fail(400, `"${displayName(item.file)}" isn’t a PDF, JPG or PNG file.`);
  }
  await fs.mkdir(config.uploadDir, { recursive: true, mode: 0o700 });
  const saved = [];
  try {
    for (const item of uploads) {
      const storedName = crypto.randomUUID();
      await fs.writeFile(path.join(config.uploadDir, storedName), item.file.buffer, { mode: 0o600, flag: 'wx' });
      saved.push({ ...item, storedName, originalName: displayName(item.file), size: item.file.size });
    }
  } catch (error) {
    await deleteFromDisk(saved.map((item) => item.storedName));
    throw error;
  }
  return saved;
}

async function deleteFromDisk(storedNames) {
  for (const name of storedNames) {
    await fs.unlink(path.join(config.uploadDir, name)).catch((error) => {
      if (error.code !== 'ENOENT') console.error(`Could not delete uploaded file ${name}:`, error);
    });
  }
}

async function insertFiles(client, recordId, saved, userId) {
  for (const item of saved) {
    await client.query(
      `INSERT INTO files(record_id, type, original_name, stored_name, mime_type, size, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [recordId, item.type, item.originalName, item.storedName, item.mimeType, item.size, userId],
    );
  }
}

// ---------------------------------------------------------------- records

function readRecordInput(req, current = {}) {
  const crId = cleanCrId(req.body?.crId ?? current.cr_id);
  const name = String(req.body?.name ?? current.name ?? '').trim();
  if (!isValidCrId(crId)) throw fail(400, CR_ID_FORMAT_MESSAGE);
  if (!name) throw fail(400, 'Enter the person’s name.');
  if (name.length > 200) throw fail(400, 'The name must be 200 characters or fewer.');
  return { crId, name };
}

async function ensureCrIdFree(crId, exceptRecordId = null) {
  const { rows } = await pool.query('SELECT id FROM records WHERE cr_id = $1 AND id IS DISTINCT FROM $2', [crId, exceptRecordId]);
  if (rows[0]) throw fail(409, `${crId} is already used`);
}

// A unique-index clash can still happen if two people save the same CR ID at the same moment.
const duplicateCrId = (crId) => (error) => {
  if (error.code === '23505' && error.constraint === 'records_cr_id_key') throw fail(409, `${crId} is already used`);
  throw error;
};

async function loadRecord(column, value) {
  const { rows } = await pool.query(`SELECT * FROM records WHERE ${column === 'cr_id' ? 'cr_id' : 'id'} = $1`, [value]);
  const record = rows[0];
  if (!record) return null;
  const files = await pool.query(
    'SELECT id, type, original_name, mime_type, size, uploaded_at FROM files WHERE record_id = $1 ORDER BY type DESC, uploaded_at, id',
    [record.id],
  );
  return {
    id: record.id,
    crId: record.cr_id,
    name: record.name,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
    files: files.rows.map((file) => ({
      id: file.id, type: file.type, originalName: file.original_name, mimeType: file.mime_type, size: file.size, uploadedAt: file.uploaded_at,
    })),
  };
}

const validId = (value) => /^\d+$/.test(String(value));

app.get('/api/records', route(async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT r.id, r.cr_id, r.name, r.created_at,
            coalesce(bool_or(f.type = 'form'), false) AS has_form,
            count(f.id) FILTER (WHERE f.type = 'certificate')::int AS certificate_count
     FROM records r LEFT JOIN files f ON f.record_id = r.id
     GROUP BY r.id ORDER BY r.created_at DESC, r.id DESC`,
  );
  res.json(rows.map((row) => ({
    id: row.id, crId: row.cr_id, name: row.name, createdAt: row.created_at, hasForm: row.has_form, certificateCount: row.certificate_count,
  })));
}));

app.get('/api/records/by-cr-id/:crId', route(async (req, res) => {
  const crId = cleanCrId(req.params.crId);
  if (!isValidCrId(crId)) throw fail(400, CR_ID_FORMAT_MESSAGE);
  const record = await loadRecord('cr_id', crId);
  if (!record) throw fail(404, `No record found for ${crId}`);
  res.json(record);
}));

app.get('/api/records/:id', route(async (req, res) => {
  const record = validId(req.params.id) ? await loadRecord('id', req.params.id) : null;
  if (!record) throw fail(404, 'Record not found.');
  res.json(record);
}));

app.post('/api/records', upload, route(async (req, res) => {
  const { crId, name } = readRecordInput(req);
  await ensureCrIdFree(crId);
  const saved = await saveUploads(req);
  try {
    const id = await inTransaction(async (client) => {
      const { rows } = await client.query(
        'INSERT INTO records(cr_id, name, created_by) VALUES ($1, $2, $3) RETURNING id',
        [crId, name, req.user.id],
      ).catch(duplicateCrId(crId));
      await insertFiles(client, rows[0].id, saved, req.user.id);
      return rows[0].id;
    });
    res.status(201).json(await loadRecord('id', id));
  } catch (error) {
    await deleteFromDisk(saved.map((item) => item.storedName));
    throw error;
  }
}));

// Edit the CR ID or name, replace the form, add certificates, and remove the files listed in removeFileIds.
app.put('/api/records/:id', upload, route(async (req, res) => {
  const { rows } = validId(req.params.id) ? await pool.query('SELECT * FROM records WHERE id = $1', [req.params.id]) : { rows: [] };
  const record = rows[0];
  if (!record) throw fail(404, 'Record not found.');
  const { crId, name } = readRecordInput(req, record);
  await ensureCrIdFree(crId, record.id);
  const removeIds = String(req.body?.removeFileIds ?? '').split(',').filter((id) => validId(id.trim())).map(Number);
  const saved = await saveUploads(req);
  const replacesForm = saved.some((item) => item.type === 'form');
  let oldFiles;
  try {
    oldFiles = await inTransaction(async (client) => {
      await client.query('UPDATE records SET cr_id = $1, name = $2, updated_at = now() WHERE id = $3', [crId, name, record.id])
        .catch(duplicateCrId(crId));
      const removed = await client.query(
        `DELETE FROM files WHERE record_id = $1 AND (id = ANY($2::bigint[]) OR (type = 'form' AND $3::boolean))
         RETURNING stored_name`,
        [record.id, removeIds, replacesForm],
      );
      await insertFiles(client, record.id, saved, req.user.id);
      return removed.rows.map((row) => row.stored_name);
    });
  } catch (error) {
    await deleteFromDisk(saved.map((item) => item.storedName));
    throw error;
  }
  await deleteFromDisk(oldFiles);
  res.json(await loadRecord('id', record.id));
}));

app.delete('/api/records/:id', route(async (req, res) => {
  if (!validId(req.params.id)) throw fail(404, 'Record not found.');
  const storedNames = await inTransaction(async (client) => {
    const files = await client.query('DELETE FROM files WHERE record_id = $1 RETURNING stored_name', [req.params.id]);
    const deleted = await client.query('DELETE FROM records WHERE id = $1', [req.params.id]);
    if (!deleted.rowCount) throw fail(404, 'Record not found.');
    return files.rows.map((row) => row.stored_name);
  });
  await deleteFromDisk(storedNames);
  res.status(204).end();
}));

// Preview in the browser, or download with ?download=1.
app.get('/api/files/:id', route(async (req, res) => {
  const { rows } = validId(req.params.id) ? await pool.query('SELECT * FROM files WHERE id = $1', [req.params.id]) : { rows: [] };
  const file = rows[0];
  if (!file) throw fail(404, 'File not found.');
  res.attachment(file.original_name);
  if (req.query.download !== '1') res.set('Content-Disposition', res.get('Content-Disposition').replace(/^attachment/, 'inline'));
  res.type(file.mime_type);
  res.set('Cache-Control', 'private, no-store');
  // helmet's page policy stops the browser's built-in PDF viewer. The file type was checked on upload.
  res.removeHeader('Content-Security-Policy');
  res.sendFile(file.stored_name, { root: config.uploadDir }, (error) => {
    if (!error) return;
    console.error(`[${req.requestId}] Sending file ${file.id} failed:`, error);
    if (!res.headersSent) res.status(500).json({ error: 'The file could not be read.', requestId: req.requestId });
  });
}));

// ---------------------------------------------------------------- frontend (production)

if (production) {
  app.use(express.static(clientDist, {
    index: false,
    // Vite puts a content hash in asset file names, so they can be cached for a long time.
    setHeaders: (res, file) => res.set('Cache-Control', file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache'),
  }));
  // Every other GET that isn't /api gets the React app, so React Router pages work on refresh.
  app.get(/^(?!\/api(?:\/|$))/, (req, res, next) => {
    if (!frontend.built) return res.status(503).type('text').send('The frontend has not been built. Run: npm run build');
    res.set('Cache-Control', 'no-cache');
    return res.sendFile(path.join(clientDist, 'index.html'), (error) => error && next(error));
  });
}

// ---------------------------------------------------------------- errors

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.', requestId: req.requestId }));

app.use((error, req, res, _next) => {
  const requestId = req.requestId ?? crypto.randomUUID();
  res.setHeader('X-Request-ID', requestId);
  if (error instanceof multer.MulterError) {
    const message = error.code === 'LIMIT_FILE_SIZE' ? 'Each file must be 10 MB or smaller.'
      : error.code === 'LIMIT_UNEXPECTED_FILE' ? 'Upload one form and up to 20 certificates at a time.'
        : 'The upload could not be read.';
    return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: message, requestId });
  }
  if (error.deniedOrigin) console.warn(`[${requestId}] Origin not in CLIENT_URL: ${JSON.stringify(error.deniedOrigin)}`);
  if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'The request could not be read.', requestId });
  if (error.status && error.status < 500) return res.status(error.status).json({ error: error.message, requestId });
  console.error(`[${requestId}] Request failed:`, error);
  return res.status(500).json({ error: 'Something went wrong on the server.', requestId });
});
