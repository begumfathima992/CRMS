import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import { z } from 'zod';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import QRCode from 'qrcode';
import { pool, inTransaction } from './db.js';
import { config } from './config.js';
import { encrypt, decrypt, encryptBytes, decryptBytes } from './crypto.js';
import { requireAuth, allowRoles, setSessionCookie, clearSessionCookie } from './auth.js';
import { analysePdf, normaliseCaseId, CASE_ID_PATTERN } from './pdf/importPdf.js';
import { buildBlankForm } from './pdf/blankForm.js';

export const app = express();
app.use(helmet());
app.use((req, res, next) => {
  req.requestId = crypto.randomUUID();
  res.setHeader('X-Request-ID', req.requestId);
  next();
});
app.use(cors({
  origin(origin, callback) {
    if (!origin || config.clientUrls.includes(origin)) return callback(null, true);
    return callback(Object.assign(new Error('CORS origin is not allowed.'), {
      status: 403,
      deniedOrigin: origin,
    }));
  },
  credentials: true,
  exposedHeaders: ['X-Request-ID'],
}));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const audit = (actorId, action, caseId = null, details = {}) =>
  pool.query('INSERT INTO audit_log(actor_id, action, case_id, details) VALUES ($1,$2,$3,$4)', [
    actorId,
    action,
    caseId,
    details,
  ]);
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal('')).optional();
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });

app.post('/api/auth/login', loginLimiter, asyncRoute(async (req, res) => {
  const input = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(req.body);
  const { rows } = await pool.query(
    'SELECT id, name, email, password_hash, role, worker_id, active FROM users WHERE lower(email) = lower($1)',
    [input.email],
  );
  const user = rows[0];
  if (!user || !user.active || !(await bcrypt.compare(input.password, user.password_hash))) {
    return res.status(401).json({ error: 'Email or password is incorrect.' });
  }
  setSessionCookie(res, user);
  await audit(user.id, 'login');
  return res.json({ user: publicUser(user) });
}));

app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(res);
  res.status(204).end();
});
app.get('/api/auth/me', requireAuth, (req, res) => res.json({ user: publicUser(req.user) }));

function publicUser(user) {
  return { id: user.id, name: user.name, email: user.email, role: user.role, workerId: user.worker_id };
}

app.get('/api/public/verify/:certificateId', asyncRoute(async (req, res) => {
  const { rows } = await pool.query('SELECT certificate_id, details_enc, revoked_at, issued_at FROM certificates WHERE certificate_id=$1', [
    req.params.certificateId,
  ]);
  if (!rows[0]) return res.status(404).json({ error: 'Certificate not found.' });
  const details = decrypt(rows[0].details_enc);
  return res.json({
    valid: !rows[0].revoked_at,
    name: details.name,
    course: details.course,
    date: details.date,
  });
}));

app.use('/api', (req, res, next) => {
  if (req.path.startsWith('/public/')) return next();
  return requireAuth(req, res, next);
});

app.get('/api/users', allowRoles('admin'), asyncRoute(async (_req, res) => {
  const { rows } = await pool.query('SELECT id,name,email,role,worker_id,active,created_at FROM users ORDER BY role,name');
  res.json(rows);
}));

app.post('/api/users', allowRoles('admin'), asyncRoute(async (req, res) => {
  const input = z.object({
    name: z.string().trim().min(1).max(120),
    email: z.string().email(),
    role: z.enum(['support_worker', 'safeguarding_lead']),
    password: z.string().min(12),
  }).parse(req.body);
  const user = await inTransaction(async (client) => {
    let workerId = null;
    if (input.role === 'support_worker') {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('crms-worker-id'))");
      const { rows } = await client.query(
        "SELECT coalesce(max(substring(worker_id from 4)::integer),0)+1 AS next FROM users WHERE worker_id LIKE 'SW-%'",
      );
      workerId = `SW-${String(rows[0].next).padStart(3, '0')}`;
    }
    const hash = await bcrypt.hash(input.password, 12);
    const { rows } = await client.query(
      'INSERT INTO users(name,email,password_hash,role,worker_id) VALUES($1,$2,$3,$4,$5) RETURNING id,name,email,role,worker_id,active',
      [input.name, input.email.toLowerCase(), hash, input.role, workerId],
    );
    return rows[0];
  });
  await audit(req.user.id, 'user_created', null, { userId: user.id });
  res.status(201).json(publicUser(user));
}));

app.patch('/api/users/:id', allowRoles('admin'), asyncRoute(async (req, res) => {
  const input = z.object({ active: z.boolean().optional(), password: z.string().min(12).optional() }).refine(
    (value) => value.active !== undefined || value.password !== undefined,
  ).parse(req.body);
  const { rows } = await pool.query('SELECT id FROM users WHERE id=$1', [req.params.id]);
  if (!rows[0]) return res.status(404).json({ error: 'User not found.' });
  if (input.active !== undefined) {
    await pool.query('UPDATE users SET active=$1, updated_at=now() WHERE id=$2', [input.active, req.params.id]);
  }
  if (input.password) {
    await pool.query('UPDATE users SET password_hash=$1, updated_at=now() WHERE id=$2', [
      await bcrypt.hash(input.password, 12),
      req.params.id,
    ]);
  }
  await audit(req.user.id, input.active === false ? 'user_deactivated' : 'user_updated', null, { userId: Number(req.params.id) });
  res.json({ success: true });
}));

app.get('/api/settings', allowRoles('admin'), asyncRoute(async (_req, res) => {
  const { rows } = await pool.query('SELECT key,value FROM app_settings ORDER BY key');
  res.json(Object.fromEntries(rows.map((row) => [row.key, row.value])));
}));

app.put('/api/settings/retention', allowRoles('admin'), asyncRoute(async (req, res) => {
  const { years } = z.object({ years: z.number().int().min(1).max(30) }).parse(req.body);
  await pool.query(
    "INSERT INTO app_settings(key,value) VALUES('retention_years',$1) ON CONFLICT(key) DO UPDATE SET value=$1",
    [JSON.stringify(years)],
  );
  await audit(req.user.id, 'retention_setting_changed', null, { years });
  res.json({ years });
}));

app.post('/api/settings/case-next', allowRoles('admin'), asyncRoute(async (req, res) => {
  const { year, next } = z.object({
    year: z.number().int().min(2000).max(9999),
    next: z.number().int().min(1).max(999999),
  }).parse(req.body);
  await inTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('crms-case-counter-start'))");
    const used = await client.query("SELECT value FROM app_settings WHERE key='case_next_start_used' FOR UPDATE");
    if (used.rows[0]?.value === true) throw Object.assign(new Error('The starting number has already been set.'), { status: 409 });
    const existing = await client.query('SELECT last_number FROM yearly_counters WHERE kind=$1 AND year=$2 FOR UPDATE', ['case', year]);
    if (existing.rows[0] && existing.rows[0].last_number !== 0) {
      throw Object.assign(new Error('This year already has allocated case numbers.'), { status: 409 });
    }
    await client.query(
      `INSERT INTO yearly_counters(kind,year,last_number) VALUES('case',$1,$2)
       ON CONFLICT(kind,year) DO UPDATE SET last_number=EXCLUDED.last_number`,
      [year, next - 1],
    );
    await client.query(
      "INSERT INTO app_settings(key,value) VALUES('case_next_start_used','true') ON CONFLICT(key) DO UPDATE SET value='true'",
    );
  });
  await audit(req.user.id, 'case_counter_start_set', null, { year, next });
  res.json({ year, next });
}));

function nextFormattedId(client, kind, year) {
  return (async () => {
    await client.query(
      'INSERT INTO yearly_counters(kind,year,last_number) VALUES($1,$2,0) ON CONFLICT(kind,year) DO NOTHING',
      [kind, year],
    );
    const { rows } = await client.query(
      'SELECT last_number FROM yearly_counters WHERE kind=$1 AND year=$2 FOR UPDATE',
      [kind, year],
    );
    let next = Number(rows[0].last_number) + 1;
    // Skip numbers already taken by a case ID kept from an imported paper form.
    while (kind === 'case') {
      const taken = await client.query('SELECT 1 FROM cases WHERE case_id=$1', [formatCaseNumber(kind, year, next)]);
      if (!taken.rows[0]) break;
      next += 1;
    }
    await client.query(
      'UPDATE yearly_counters SET last_number=$1 WHERE kind=$2 AND year=$3',
      [next, kind, year],
    );
    return formatCaseNumber(kind, year, next);
  })();
}

function formatCaseNumber(kind, year, number) {
  return `${kind === 'case' ? 'CR' : 'CERT'}-${year}-${String(number).padStart(3, '0')}`;
}

const ukCalendarYear = () => Number(new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  year: 'numeric',
}).format(new Date()));

function casePermission(req, row) {
  return req.user.role === 'admin' || (req.user.role === 'support_worker' && String(row.worker_id) === String(req.user.id));
}

function unpackCase(row) {
  const { form_data_enc: _encrypted, safeguarding_reference, alerted_who, alerted_when, ...publicRow } = row;
  for (const key of ['completed_at']) {
    if (publicRow[key] instanceof Date) publicRow[key] = publicRow[key].toISOString().slice(0, 10);
  }
  return {
    ...(decrypt(_encrypted) ?? {}),
    ...publicRow,
    safeguardingReference: safeguarding_reference ?? '',
    alertedWho: alerted_who ?? '',
    alertedWhen: alerted_when instanceof Date ? alerted_when.toISOString().slice(0, 10) : alerted_when ?? '',
  };
}

const caseData = z.object({
  name: z.string().trim().min(1).max(160),
  firstContactDate: dateSchema,
  workerId: z.number().int().positive().optional(),
  status: z.enum(['open', 'referred', 'closed', 'paused']).optional(),
  source: z.enum(['online', 'paper']).optional(),
  safeguardingReference: z.string().max(200).optional(),
  alertedWho: z.string().max(500).optional(),
  alertedWhen: dateSchema,
}).passthrough();

const supportLogInput = z.object({
  contactDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  type: z.enum(['food', 'clothing', 'travel', 'class', 'referral', 'advice', 'other']),
  description: z.string().max(8000).optional().default(''),
  result: z.enum(['details given', 'referral made', 'access confirmed', 'received', 'attended', 'other']).optional().default('other'),
  // Paper-form columns the log has no field for (minutes, £ value, evidence ref…).
  notes: z.string().max(4000).optional().default(''),
});

const outcomeInput = z.object({
  reviewDate: dateSchema,
  completedBy: z.string().max(160).optional(),
  result: z.enum(['met', 'partly met', 'not met', 'too early', 'unknown', 'mixed']).optional(),
  whatChanged: z.string().max(8000).optional(),
  feedback: z.string().max(8000).optional(),
  evidence: z.array(z.string().max(100)).optional(),
  evidenceReference: z.string().max(500).optional(),
  evidenceLocation: z.string().max(500).optional(),
  outstandingNeeds: z.string().max(8000).optional(),
  nextContactDate: dateSchema,
  completedAt: dateSchema,
  status: z.enum(['open', 'referred', 'closed', 'paused']).optional(),
});

app.get('/api/cases', asyncRoute(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT c.*, u.name AS worker_name FROM cases c LEFT JOIN users u ON u.id=c.worker_id
     WHERE c.deleted_at IS NULL
       AND ($1='admin' OR ($1='support_worker' AND c.worker_id=$2))
     ORDER BY c.updated_at DESC`,
    [req.user.role, req.user.id],
  );
  const results = rows.map(unpackCase);
  const term = String(req.query.q ?? '').toLocaleLowerCase();
  const filtered = results.filter((item) => {
    const workerFilter = !req.query.worker || String(item.worker_id) === String(req.query.worker);
    const statusFilter = !req.query.status || item.status === req.query.status;
    const dateFilter = !req.query.from || String(item.firstContactDate ?? '') >= req.query.from;
    const endFilter = !req.query.to || String(item.firstContactDate ?? '') <= req.query.to;
    const textFilter = !term || [item.case_id, item.name, item.worker_name].some((value) =>
      String(value ?? '').toLocaleLowerCase().includes(term));
    return workerFilter && statusFilter && dateFilter && endFilter && textFilter;
  });
  res.json(filtered);
}));

app.post('/api/cases', asyncRoute(async (req, res) => {
  const input = caseData.parse(req.body);
  if (!input.firstContactDate) return res.status(400).json({ error: 'Date of first contact is required.' });
  if (req.user.role === 'safeguarding_lead') return res.status(403).json({ error: 'Safeguarding leads cannot create case records.' });
  const workerId = req.user.role === 'support_worker' ? req.user.id : (input.workerId ?? req.user.id);
  const { rows: worker } = await pool.query('SELECT id FROM users WHERE id=$1 AND role=$2 AND active=true', [workerId, 'support_worker']);
  if (!worker[0]) return res.status(400).json({ error: 'Choose an active support worker.' });
  const year = ukCalendarYear();
  const saved = await inTransaction(async (client) => {
    const caseId = await nextFormattedId(client, 'case', year);
    const { rows } = await client.query(
      `INSERT INTO cases(case_id,worker_id,status,source,form_data_enc,safeguarding_reference,alerted_who,alerted_when,created_by,recorded_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) RETURNING *`,
      [
        caseId, workerId, input.status ?? 'open', input.source === 'paper' ? 'paper' : 'online',
        encrypt(input), input.safeguardingReference ?? null, input.alertedWho ?? null, input.alertedWhen || null, req.user.id,
      ],
    );
    return rows[0];
  });
  await audit(req.user.id, 'case_created', saved.id, { caseId: saved.case_id, source: saved.source });
  res.status(201).json(unpackCase(saved));
}));

app.post('/api/cases/paper-reserve', allowRoles('admin', 'support_worker'), asyncRoute(async (req, res) => {
  const { year } = z.object({ year: z.number().int().min(2000).max(9999).optional() }).parse(req.body);
  const selectedYear = year ?? ukCalendarYear();
  const saved = await inTransaction(async (client) => {
    const caseId = await nextFormattedId(client, 'case', selectedYear);
    const { rows } = await client.query(
      `INSERT INTO cases(case_id,worker_id,status,source,form_data_enc,created_by,recorded_by)
       VALUES($1,$2,'paper_reserved','paper',$3,$2,$2) RETURNING *`,
      [caseId, req.user.role === 'support_worker' ? req.user.id : null, encrypt({})],
    );
    return rows[0];
  });
  await audit(req.user.id, 'case_id_reserved_for_paper', saved.id, { caseId: saved.case_id });
  res.status(201).json({ id: saved.id, caseId: saved.case_id, status: saved.status });
}));

app.get('/api/cases/:id', asyncRoute(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT c.*,u.name AS worker_name FROM cases c LEFT JOIN users u ON u.id=c.worker_id
     WHERE c.id=$1 AND c.deleted_at IS NULL`,
    [req.params.id],
  );
  if (!rows[0]) return res.status(404).json({ error: 'Case not found.' });
  if (!casePermission(req, rows[0])) return res.status(403).json({ error: 'You cannot access this case.' });
  await audit(req.user.id, 'case_viewed', rows[0].id);
  res.json(unpackCase(rows[0]));
}));

app.put('/api/cases/:id', asyncRoute(async (req, res) => {
  const input = caseData.parse(req.body);
  const { rows } = await pool.query('SELECT * FROM cases WHERE id=$1 AND deleted_at IS NULL', [req.params.id]);
  if (!rows[0]) return res.status(404).json({ error: 'Case not found.' });
  if (!casePermission(req, rows[0])) return res.status(403).json({ error: 'You cannot update this case.' });
  const workerId = req.user.role === 'support_worker' ? req.user.id : (input.workerId ?? rows[0].worker_id);
  const { rows: worker } = await pool.query(
    'SELECT id FROM users WHERE id=$1 AND role=$2 AND active=true',
    [workerId, 'support_worker'],
  );
  if (!worker[0]) return res.status(400).json({ error: 'Choose an active support worker.' });
  const updated = await pool.query(
    `UPDATE cases SET worker_id=$1,status=$2,source=$3,form_data_enc=$4,safeguarding_reference=$5,
       alerted_who=$6,alerted_when=$7,recorded_by=$8,completed_at=$9,updated_at=now() WHERE id=$10 RETURNING *`,
    [
      workerId,
      input.status ?? rows[0].status,
      input.source === 'paper' ? 'paper' : rows[0].source,
      encrypt(input),
      input.safeguardingReference ?? rows[0].safeguarding_reference,
      input.alertedWho ?? rows[0].alerted_who,
      input.alertedWhen || rows[0].alerted_when,
      req.user.id,
      input.completedAt || null,
      req.params.id,
    ],
  );
  await audit(req.user.id, 'case_updated', rows[0].id, { caseId: rows[0].case_id });
  res.json(unpackCase(updated.rows[0]));
}));

async function permittedCase(req, res, id) {
  const { rows } = await pool.query('SELECT * FROM cases WHERE id=$1 AND deleted_at IS NULL', [id]);
  if (!rows[0]) {
    res.status(404).json({ error: 'Case not found.' });
    return null;
  }
  if (!casePermission(req, rows[0])) {
    res.status(403).json({ error: 'You cannot access this case.' });
    return null;
  }
  return rows[0];
}

app.get('/api/cases/:id/logs', asyncRoute(async (req, res) => {
  const row = await permittedCase(req, res, req.params.id);
  if (!row) return;
  const { rows } = await pool.query(
    'SELECT l.*,l.contact_date::text AS contact_date_text,u.name AS worker_name FROM support_logs l LEFT JOIN users u ON u.id=l.created_by WHERE case_id=$1 ORDER BY contact_date DESC,id DESC',
    [row.id],
  );
  res.json(rows.map((item) => ({ id: item.id, ...decrypt(item.payload_enc), contactDate: item.contact_date_text, workerName: item.worker_name })));
}));

app.post('/api/cases/:id/logs', asyncRoute(async (req, res) => {
  const row = await permittedCase(req, res, req.params.id);
  if (!row) return;
  const input = supportLogInput.parse(req.body);
  const { rows } = await pool.query(
    'INSERT INTO support_logs(case_id,payload_enc,contact_date,created_by) VALUES($1,$2,$3,$4) RETURNING id,contact_date',
    [row.id, encrypt(input), input.contactDate, req.user.id],
  );
  await audit(req.user.id, 'support_log_created', row.id, { logId: rows[0].id });
  res.status(201).json({ id: rows[0].id, ...input });
}));

app.put('/api/cases/:id/logs/:logId', asyncRoute(async (req, res) => {
  const row = await permittedCase(req, res, req.params.id);
  if (!row) return;
  const input = supportLogInput.parse(req.body);
  const { rowCount } = await pool.query(
    'UPDATE support_logs SET payload_enc=$1,contact_date=$2,updated_at=now() WHERE id=$3 AND case_id=$4',
    [encrypt(input), input.contactDate, req.params.logId, row.id],
  );
  if (!rowCount) return res.status(404).json({ error: 'Support log entry not found.' });
  await audit(req.user.id, 'support_log_updated', row.id, { logId: Number(req.params.logId) });
  res.json({ id: Number(req.params.logId), ...input });
}));

app.delete('/api/cases/:id/logs/:logId', asyncRoute(async (req, res) => {
  const row = await permittedCase(req, res, req.params.id);
  if (!row) return;
  const { rowCount } = await pool.query('DELETE FROM support_logs WHERE id=$1 AND case_id=$2', [req.params.logId, row.id]);
  if (!rowCount) return res.status(404).json({ error: 'Support log entry not found.' });
  await audit(req.user.id, 'support_log_deleted', row.id, { logId: Number(req.params.logId) });
  res.status(204).end();
}));

app.get('/api/cases/:id/outcome', asyncRoute(async (req, res) => {
  const row = await permittedCase(req, res, req.params.id);
  if (!row) return;
  const { rows } = await pool.query('SELECT * FROM outcomes WHERE case_id=$1', [row.id]);
  res.json(rows[0] ? { id: rows[0].id, ...decrypt(rows[0].payload_enc) } : {});
}));

app.put('/api/cases/:id/outcome', asyncRoute(async (req, res) => {
  const row = await permittedCase(req, res, req.params.id);
  if (!row) return;
  const input = outcomeInput.parse(req.body);
  await pool.query(
    `INSERT INTO outcomes(case_id,payload_enc,review_date,completed_by)
     VALUES($1,$2,$3,$4) ON CONFLICT(case_id) DO UPDATE
     SET payload_enc=EXCLUDED.payload_enc,review_date=EXCLUDED.review_date,completed_by=EXCLUDED.completed_by,updated_at=now()`,
    [row.id, encrypt(input), input.reviewDate || null, req.user.id],
  );
  if (input.status) {
    await pool.query('UPDATE cases SET status=$1,completed_at=$2,updated_at=now() WHERE id=$3', [
      input.status,
      input.completedAt || null,
      row.id,
    ]);
  }
  await audit(req.user.id, 'outcome_updated', row.id);
  res.json(input);
}));

app.get('/api/cases/:id/safeguarding', allowRoles('safeguarding_lead'), asyncRoute(async (req, res) => {
  const { rows } = await pool.query(
    'SELECT id,case_id FROM cases WHERE (id::text=$1 OR case_id=$1) AND deleted_at IS NULL',
    [req.params.id],
  );
  if (!rows[0]) return res.status(404).json({ error: 'Case not found.' });
  const record = await pool.query('SELECT * FROM safeguarding_records WHERE case_id=$1', [rows[0].id]);
  await audit(req.user.id, 'safeguarding_record_viewed', rows[0].id);
  res.json(record.rows[0] ? { id: record.rows[0].id, ...decrypt(record.rows[0].payload_enc) } : {});
}));

app.put('/api/cases/:id/safeguarding', allowRoles('safeguarding_lead'), asyncRoute(async (req, res) => {
  const input = z.object({
    details: z.string().max(12000).optional().default(''),
    reference: z.string().max(200).optional().default(''),
    alertedWho: z.string().max(500).optional().default(''),
    alertedWhen: dateSchema,
  }).parse(req.body);
  const { rows: cases } = await pool.query(
    'SELECT id FROM cases WHERE (id::text=$1 OR case_id=$1) AND deleted_at IS NULL',
    [req.params.id],
  );
  if (!cases[0]) return res.status(404).json({ error: 'Case not found.' });
  await pool.query(
    `INSERT INTO safeguarding_records(case_id,payload_enc,updated_by) VALUES($1,$2,$3)
     ON CONFLICT(case_id) DO UPDATE SET payload_enc=EXCLUDED.payload_enc,updated_by=EXCLUDED.updated_by,updated_at=now()`,
    [cases[0].id, encrypt(input), req.user.id],
  );
  await pool.query(
    'UPDATE cases SET safeguarding_reference=$1,alerted_who=$2,alerted_when=$3,updated_at=now() WHERE id=$4',
    [input.reference || null, input.alertedWho || null, input.alertedWhen || null, cases[0].id],
  );
  await audit(req.user.id, 'safeguarding_record_updated', cases[0].id);
  res.json({ reference: input.reference, alertedWho: input.alertedWho, alertedWhen: input.alertedWhen });
}));

app.get('/api/workers', asyncRoute(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id,name,worker_id FROM users WHERE role='support_worker' AND active=true
     AND ($1='admin' OR id=$2) ORDER BY name`,
    [req.user.role, req.user.id],
  );
  res.json(rows);
}));

function makePdfTextPage(page, font, title, lines) {
  page.drawText(title, { x: 42, y: 755, size: 15, font, color: rgb(0.08, 0.3, 0.28) });
  let y = 723;
  for (const [label, field] of lines) {
    page.drawText(label, { x: 42, y, size: 9, font });
    y -= 13;
    field(y);
    y -= 32;
    if (y < 45) break;
  }
}

app.get('/api/documents/blank', asyncRoute(async (req, res) => {
  const reserveId = req.query.reserveId === 'true';
  let caseId = typeof req.query.caseId === 'string' ? req.query.caseId : '';
  if (reserveId) {
    const year = ukCalendarYear();
    const reserved = await inTransaction(async (client) => {
      const allocatedId = await nextFormattedId(client, 'case', year);
      const { rows } = await client.query(
        `INSERT INTO cases(case_id,worker_id,status,source,form_data_enc,created_by,recorded_by)
         VALUES($1,$2,'paper_reserved','paper',$3,$2,$2) RETURNING id,case_id`,
        [allocatedId, req.user.role === 'support_worker' ? req.user.id : null, encrypt({})],
      );
      return rows[0];
    });
    caseId = reserved.case_id;
    await audit(req.user.id, 'case_id_reserved_for_paper', reserved.id, { caseId });
  }
  const pdf = await buildBlankForm({ caseId });
  const bytes = await pdf.save();
  res.type('application/pdf').set('Content-Disposition', 'attachment; filename="community-rise-case-form.pdf"').send(Buffer.from(bytes));
}));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadBytes, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (!['application/pdf', 'image/jpeg', 'image/png'].includes(file.mimetype)) {
      return callback(Object.assign(new Error('Upload a PDF, JPG or PNG file.'), { status: 400 }));
    }
    return callback(null, true);
  },
});

function validFileBytes(file) {
  if (file.mimetype === 'application/pdf') return file.buffer.subarray(0, 5).toString() === '%PDF-';
  if (file.mimetype === 'image/png') return file.buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  return file.buffer.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
}

// Step 1 of a PDF import: read the form and return a preview. Nothing is saved here.
app.post('/api/documents/import', allowRoles('admin', 'support_worker'), upload.single('file'), asyncRoute(async (req, res) => {
  if (!req.file || req.file.mimetype !== 'application/pdf' || !validFileBytes(req.file)) {
    console.info(`[${req.requestId}] PDF import rejected: upload is not a PDF (${req.file?.mimetype ?? 'no file'})`);
    return res.status(400).json({ error: 'Upload a PDF file.', requestId: req.requestId });
  }
  const result = await analysePdf(req.file.buffer);
  // Field names only: the values are personal data and must not reach the log.
  console.info(`[${req.requestId}] PDF import: status=${result.status} fields=${result.fieldCount}`
    + ` version=${result.version ? `${result.version.id}${result.version.layout ? ` (${result.version.layout})` : ''}` : 'none'}`
    + `${result.status === 'ok' ? ` matched=${result.matchedCount} skipped=${result.skippedFields.length}` : ''}`
    + `${result.reason ? ` reason=${JSON.stringify(result.reason)}` : ''}`
    + ` names=${JSON.stringify(result.fieldNames)}`);
  await audit(req.user.id, 'fillable_pdf_import_previewed', null, {
    status: result.status, version: result.version?.id ?? null, fieldCount: result.fieldCount,
  });
  const { reason: _reason, ...body } = result;
  if (result.status !== 'ok') return res.json({ ...body, requestId: req.requestId });

  const caseId = await checkImportedCaseId(req, result.caseIdFromPdf);
  const worker = await suggestWorker(req, result.case.workerName);
  const warnings = [...result.warnings, ...(caseId.warning ? [caseId.warning] : []), ...(worker.warning ? [worker.warning] : [])];
  return res.json({ ...body, case: { ...result.case, workerId: worker.workerId ?? '' }, caseId, warnings, requestId: req.requestId });
}));

async function checkImportedCaseId(req, raw, client = pool) {
  if (!raw) return { fromPdf: '', use: '', state: 'new', note: 'The form has no case ID. A new case ID will be created when you save.' };
  const id = normaliseCaseId(raw);
  if (!CASE_ID_PATTERN.test(id)) {
    return { fromPdf: raw, use: '', state: 'new', warning: `The case ID on the form ("${raw}") isn't in the CR-YYYY-NNN format, so a new case ID will be created when you save.` };
  }
  const { rows } = await client.query('SELECT id,status,worker_id,deleted_at FROM cases WHERE case_id=$1', [id]);
  const row = rows[0];
  if (!row) return { fromPdf: id, use: id, state: 'unused', note: `The form's case ID ${id} isn't used yet, so it will be kept.` };
  if (canFillReserved(req, row)) {
    return { fromPdf: id, use: id, state: 'reserved', note: `${id} was reserved for this paper form. Saving fills in that reserved case.` };
  }
  return { fromPdf: id, use: '', state: 'new', warning: `Case ID ${id} is already used by another case, so a new case ID will be created when you save.` };
}

function canFillReserved(req, row) {
  return row.status === 'paper_reserved' && !row.deleted_at
    && (req.user.role === 'admin' || row.worker_id === null || String(row.worker_id) === String(req.user.id));
}

async function suggestWorker(req, workerName) {
  // pg returns bigint IDs as strings; the case schema wants numbers.
  const own = req.user.role === 'support_worker' ? Number(req.user.id) : undefined;
  const name = String(workerName ?? '').trim().toLowerCase();
  if (!name) return { workerId: own };
  const { rows } = await pool.query("SELECT id,name,worker_id FROM users WHERE role='support_worker' AND active=true");
  const match = rows.find((row) => row.name.toLowerCase() === name || String(row.worker_id).toLowerCase() === name);
  if (own !== undefined) {
    return match && String(match.id) !== String(own)
      ? { workerId: own, warning: `The form names ${workerName} as the worker. The case will be saved to your caseload.` }
      : { workerId: own };
  }
  return match ? { workerId: Number(match.id) } : { warning: `Support worker "${workerName}" on the form doesn't match an active worker. Choose one before saving.` };
}

const withoutBlanks = (value) => (value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).filter(([, item]) => item !== '' && item !== null))
  : value);

const importConfirmInput = z.object({
  caseId: z.string().max(40).optional().default(''),
  case: caseData,
  supportLogs: z.array(supportLogInput).max(50).optional().default([]),
  outcome: outcomeInput.optional().default({}),
});

// Step 2: the worker has reviewed (and possibly corrected) the preview. Save it all in one transaction.
app.post('/api/documents/import/confirm', allowRoles('admin', 'support_worker'), asyncRoute(async (req, res) => {
  const input = importConfirmInput.parse({
    ...req.body,
    case: withoutBlanks(req.body?.case),
    outcome: withoutBlanks(req.body?.outcome),
    supportLogs: Array.isArray(req.body?.supportLogs) ? req.body.supportLogs.map(withoutBlanks) : [],
  });
  if (!input.case.firstContactDate) return res.status(400).json({ error: 'Date of first contact is required.', requestId: req.requestId });
  const workerId = req.user.role === 'support_worker' ? req.user.id : input.case.workerId;
  const { rows: worker } = await pool.query('SELECT id FROM users WHERE id=$1 AND role=$2 AND active=true', [workerId ?? 0, 'support_worker']);
  if (!worker[0]) return res.status(400).json({ error: 'Choose an active support worker.', requestId: req.requestId });

  const warnings = [];
  const caseFields = { ...input.case, source: 'paper', workerId: Number(workerId) };
  const saved = await inTransaction(async (client) => {
    let row;
    const wanted = normaliseCaseId(input.caseId);
    if (wanted && !CASE_ID_PATTERN.test(wanted)) {
      warnings.push(`"${input.caseId}" isn't in the CR-YYYY-NNN format, so a new case ID was created.`);
    } else if (wanted) {
      const year = Number(wanted.slice(3, 7));
      // Lock the year's counter so this can't race with a normal case ID allocation.
      await client.query('INSERT INTO yearly_counters(kind,year,last_number) VALUES($1,$2,0) ON CONFLICT(kind,year) DO NOTHING', ['case', year]);
      await client.query('SELECT last_number FROM yearly_counters WHERE kind=$1 AND year=$2 FOR UPDATE', ['case', year]);
      const { rows: existing } = await client.query('SELECT * FROM cases WHERE case_id=$1 FOR UPDATE', [wanted]);
      if (!existing[0]) {
        row = await insertImportedCase(client, wanted, caseFields, req.user.id);
      } else if (canFillReserved(req, existing[0])) {
        const { rows } = await client.query(
          `UPDATE cases SET worker_id=$1,status=$2,source='paper',form_data_enc=$3,safeguarding_reference=$4,alerted_who=$5,
             alerted_when=$6,recorded_by=$7,completed_at=$8,updated_at=now() WHERE id=$9 RETURNING *`,
          [caseFields.workerId, caseFields.status ?? 'open', encrypt(caseFields), caseFields.safeguardingReference ?? null,
            caseFields.alertedWho ?? null, caseFields.alertedWhen || null, req.user.id, caseFields.completedAt || null, existing[0].id],
        );
        row = rows[0];
      } else {
        warnings.push(`Case ID ${wanted} is already used by another case, so a new case ID was created.`);
      }
    }
    if (!row) row = await insertImportedCase(client, await nextFormattedId(client, 'case', ukCalendarYear()), caseFields, req.user.id);
    for (const log of input.supportLogs) {
      await client.query('INSERT INTO support_logs(case_id,payload_enc,contact_date,created_by) VALUES($1,$2,$3,$4)',
        [row.id, encrypt(log), log.contactDate, req.user.id]);
    }
    if (Object.keys(input.outcome).length) {
      await client.query('INSERT INTO outcomes(case_id,payload_enc,review_date,completed_by) VALUES($1,$2,$3,$4)',
        [row.id, encrypt(input.outcome), input.outcome.reviewDate || null, req.user.id]);
    }
    return row;
  });
  await audit(req.user.id, 'fillable_pdf_imported', saved.id, {
    caseId: saved.case_id, supportLogs: input.supportLogs.length, outcome: Object.keys(input.outcome).length > 0,
  });
  return res.status(201).json({ case: unpackCase(saved), warnings });
}));

async function insertImportedCase(client, caseId, fields, userId) {
  const { rows } = await client.query(
    `INSERT INTO cases(case_id,worker_id,status,source,form_data_enc,safeguarding_reference,alerted_who,alerted_when,completed_at,created_by,recorded_by)
     VALUES($1,$2,$3,'paper',$4,$5,$6,$7,$8,$9,$9) RETURNING *`,
    [caseId, fields.workerId, fields.status ?? 'open', encrypt(fields), fields.safeguardingReference ?? null,
      fields.alertedWho ?? null, fields.alertedWhen || null, fields.completedAt || null, userId],
  );
  return rows[0];
}

app.post('/api/cases/:id/files', upload.single('file'), asyncRoute(async (req, res) => {
  const row = await permittedCase(req, res, req.params.id);
  if (!row) return;
  if (!req.file || !validFileBytes(req.file)) return res.status(400).json({ error: 'The uploaded file content does not match its type.' });
  await fs.mkdir(config.uploadDir, { recursive: true, mode: 0o700 });
  const storedName = `${crypto.randomUUID()}.enc`;
  const extension = req.file.mimetype === 'application/pdf' ? 'pdf' : req.file.mimetype === 'image/png' ? 'png' : 'jpg';
  const displayName = `case-document-${crypto.randomUUID().slice(0, 8)}.${extension}`;
  await fs.writeFile(`${config.uploadDir}/${storedName}`, encryptBytes(req.file.buffer), { mode: 0o600, flag: 'wx' });
  try {
    const { rows } = await pool.query(
      `INSERT INTO case_files(case_id,original_name,stored_name,mime_type,size_bytes,created_by)
       VALUES($1,$2,$3,$4,$5,$6) RETURNING id,original_name,mime_type,size_bytes,created_at`,
      [row.id, displayName, storedName, req.file.mimetype, req.file.size, req.user.id],
    );
    await audit(req.user.id, 'case_file_uploaded', row.id, { fileId: rows[0].id });
    res.status(201).json(rows[0]);
  } catch (error) {
    await fs.unlink(`${config.uploadDir}/${storedName}`);
    throw error;
  }
}));

app.get('/api/cases/:id/files', asyncRoute(async (req, res) => {
  const row = await permittedCase(req, res, req.params.id);
  if (!row) return;
  const { rows } = await pool.query(
    'SELECT id,original_name,mime_type,size_bytes,created_at FROM case_files WHERE case_id=$1 ORDER BY created_at DESC',
    [row.id],
  );
  res.json(rows);
}));

app.get('/api/cases/:id/files/:fileId', asyncRoute(async (req, res) => {
  const row = await permittedCase(req, res, req.params.id);
  if (!row) return;
  const { rows } = await pool.query('SELECT * FROM case_files WHERE id=$1 AND case_id=$2', [req.params.fileId, row.id]);
  if (!rows[0]) return res.status(404).json({ error: 'File not found.' });
  const path = `${config.uploadDir}/${rows[0].stored_name}`;
  const content = decryptBytes(await fs.readFile(path));
  await audit(req.user.id, 'case_file_downloaded', row.id, { fileId: rows[0].id });
  res.type(rows[0].mime_type).attachment(rows[0].original_name).send(content);
}));

app.get('/api/cases/:id/pdf', asyncRoute(async (req, res) => {
  const row = await permittedCase(req, res, req.params.id);
  if (!row) return;
  const data = unpackCase(row);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const { rows: supportRows } = await pool.query(
    'SELECT payload_enc,contact_date FROM support_logs WHERE case_id=$1 ORDER BY contact_date,id',
    [row.id],
  );
  const { rows: outcomeRows } = await pool.query('SELECT payload_enc FROM outcomes WHERE case_id=$1', [row.id]);
  const ignoredFields = new Set([
    'id', 'case_id', 'worker_id', 'worker_name', 'created_by', 'recorded_by', 'deleted_at', 'form_data_enc',
    'safeguarding_reference', 'alerted_who', 'alerted_when', 'created_at', 'updated_at', 'completed_at',
  ]);
  const entries = Object.entries(data)
    .filter(([key, value]) => !ignoredFields.has(key) && value !== null && value !== undefined && value !== '')
    .map(([key, value]) => [key, typeof value === 'object' ? JSON.stringify(value) : String(value)]);
  for (const [index, item] of supportRows.entries()) {
    const support = decrypt(item.payload_enc);
    entries.push([`Support contact ${index + 1}`, `${item.contact_date} | ${support.type ?? ''} | ${support.description ?? ''} | ${support.result ?? ''}`]);
  }
  if (outcomeRows[0]) {
    for (const [key, value] of Object.entries(decrypt(outcomeRows[0].payload_enc))) {
      if (value !== null && value !== undefined && value !== '') entries.push([`Outcome ${key}`, Array.isArray(value) ? value.join(', ') : String(value)]);
    }
  }
  const lines = entries.flatMap(([key, value]) => {
    const text = `${key}: ${value}`.replace(/\s+/g, ' ');
    const wrapped = [];
    for (let offset = 0; offset < text.length; offset += 92) wrapped.push(text.slice(offset, offset + 92));
    return wrapped.length ? wrapped : [''];
  });
  const linesPerPage = 27;
  const pageCount = Math.max(1, Math.ceil(lines.length / linesPerPage));
  for (let index = 0; index < pageCount; index++) {
    const page = pdf.addPage([612, 792]);
    page.drawText(`Community Rise | Charity no. 1220618 | ${row.case_id}`, { x: 42, y: 760, size: 10, font });
    page.drawText('Case record', { x: 42, y: 735, size: 14, font, color: rgb(0.08, 0.3, 0.28) });
    let y = 700;
    for (const text of lines.slice(index * linesPerPage, (index + 1) * linesPerPage)) {
      page.drawText(text, { x: 42, y, size: 9, font });
      y -= 23;
    }
    page.drawText('Don’t record detailed abuse histories, diagnoses or immigration documents here.', { x: 42, y: 30, size: 8, font });
  }
  await audit(req.user.id, 'case_pdf_downloaded', row.id);
  res.type('application/pdf').set('Content-Disposition', `attachment; filename="${row.case_id}.pdf"`).send(Buffer.from(await pdf.save()));
}));

app.get('/api/cases/:id/certificates', asyncRoute(async (req, res) => {
  const row = await permittedCase(req, res, req.params.id);
  if (!row) return;
  const { rows } = await pool.query('SELECT * FROM certificates WHERE case_id=$1 ORDER BY issued_at DESC', [row.id]);
  res.json(rows.map((item) => ({ certificateId: item.certificate_id, ...decrypt(item.details_enc), issuedAt: item.issued_at, revoked: Boolean(item.revoked_at) })));
}));

app.post('/api/certificates', allowRoles('admin'), asyncRoute(async (req, res) => {
  const input = z.object({
    recipientType: z.enum(['client', 'worker']),
    caseId: z.number().int().positive().optional(),
    workerUserId: z.number().int().positive().optional(),
    name: z.string().trim().min(1).max(160),
    course: z.string().trim().min(1).max(200),
    date: dateSchema,
    startDate: dateSchema,
    endDate: dateSchema,
    hours: z.number().min(0).max(10000).optional(),
    issuedBy: z.string().trim().min(1).max(120),
  }).parse(req.body);
  if (input.recipientType === 'client' && !input.caseId) return res.status(400).json({ error: 'A client certificate must be linked to a case.' });
  if (input.recipientType === 'worker' && !input.workerUserId) return res.status(400).json({ error: 'A worker certificate must be linked to a worker.' });
  const certificate = await inTransaction(async (client) => {
    const year = ukCalendarYear();
    const certificateId = await nextFormattedId(client, 'certificate', year);
    const { rows } = await client.query(
      `INSERT INTO certificates(certificate_id,recipient_type,case_id,worker_user_id,details_enc,issued_by)
       VALUES($1,$2,$3,$4,$5,$6) RETURNING certificate_id,issued_at`,
      [certificateId, input.recipientType, input.caseId ?? null, input.workerUserId ?? null, encrypt(input), req.user.id],
    );
    return rows[0];
  });
  await audit(req.user.id, 'certificate_issued', input.caseId ?? null, { certificateId: certificate.certificate_id });
  res.status(201).json({ ...certificate, ...input });
}));

app.get('/api/certificates', allowRoles('admin'), asyncRoute(async (_req, res) => {
  const { rows } = await pool.query('SELECT * FROM certificates ORDER BY issued_at DESC');
  res.json(rows.map((row) => ({
    certificateId: row.certificate_id,
    ...decrypt(row.details_enc),
    issuedAt: row.issued_at,
    revoked: Boolean(row.revoked_at),
    caseId: row.case_id,
    workerUserId: row.worker_user_id,
  })));
}));

app.post('/api/certificates/:certificateId/revoke', allowRoles('admin'), asyncRoute(async (req, res) => {
  const { rowCount } = await pool.query(
    'UPDATE certificates SET revoked_at=now(),revoked_by=$1 WHERE certificate_id=$2 AND revoked_at IS NULL',
    [req.user.id, req.params.certificateId],
  );
  if (!rowCount) return res.status(404).json({ error: 'Certificate not found or already revoked.' });
  await audit(req.user.id, 'certificate_revoked', null, { certificateId: req.params.certificateId });
  res.json({ success: true });
}));

app.get('/api/certificates/:certificateId/pdf', allowRoles('admin'), asyncRoute(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM certificates WHERE certificate_id=$1', [req.params.certificateId]);
  if (!rows[0]) return res.status(404).json({ error: 'Certificate not found.' });
  const details = decrypt(rows[0].details_enc);
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  page.drawRectangle({ x: 25, y: 25, width: 562, height: 742, borderColor: rgb(0.08, 0.3, 0.28), borderWidth: 3 });
  page.drawText('COMMUNITY RISE', { x: 70, y: 690, size: 24, font: bold, color: rgb(0.08, 0.3, 0.28) });
  page.drawText(rows[0].certificate_id, { x: 420, y: 710, size: 10, font });
  page.drawText('Certificate of Attendance / Participation', { x: 70, y: 625, size: 17, font: bold });
  page.drawText(details.name, { x: 70, y: 565, size: 22, font: bold });
  page.drawText(`for attendance or participation in ${details.course}`, { x: 70, y: 515, size: 12, font });
  page.drawText(`Date(s): ${details.startDate || details.date || ''} to ${details.endDate || details.date || ''}`, { x: 70, y: 470, size: 11, font });
  page.drawText(`Hours: ${details.hours ?? 'Not specified'}`, { x: 70, y: 445, size: 11, font });
  page.drawText(`Issued by: ${details.issuedBy}`, { x: 70, y: 400, size: 11, font });
  page.drawText('Community Rise | Registered charity no. 1220618', { x: 70, y: 340, size: 10, font });
  page.drawText('This certificate records attendance or participation. It is not an accredited qualification.', {
    x: 70, y: 90, size: 9, font,
  });
  const qrUrl = `${config.clientUrl}/verify/${encodeURIComponent(rows[0].certificate_id)}`;
  const qr = await QRCode.toDataURL(qrUrl);
  const qrImage = await pdf.embedPng(qr);
  page.drawImage(qrImage, { x: 450, y: 90, width: 90, height: 90 });
  await audit(req.user.id, 'certificate_pdf_downloaded', rows[0].case_id, { certificateId: rows[0].certificate_id });
  res.type('application/pdf').set('Content-Disposition', `attachment; filename="${rows[0].certificate_id}.pdf"`).send(Buffer.from(await pdf.save()));
}));

app.get('/api/dashboard', asyncRoute(async (req, res) => {
  const ownerClause = req.user.role === 'admin' ? '' : 'AND worker_id=$1';
  const params = req.user.role === 'admin' ? [] : [req.user.id];
  const { rows } = await pool.query(
    `SELECT c.id,c.case_id,c.worker_id,c.status,c.form_data_enc,c.created_at,c.updated_at,c.completed_at,
       (SELECT max(contact_date) FROM support_logs WHERE case_id=c.id) AS last_contact
     FROM cases c
     WHERE c.deleted_at IS NULL AND c.status <> 'paper_reserved' AND c.status <> 'closed' ${ownerClause}
     ORDER BY c.updated_at`,
    params,
  );
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const dueSoon = new Date(today);
  dueSoon.setDate(today.getDate() + 7);
  const data = rows.map((row) => ({ ...row, ...decrypt(row.form_data_enc) }));
  const stale = data.filter((row) => (today - new Date(String(row.last_contact ?? row.created_at ?? row.updated_at))) / 86400000 >= 30);
  const reviewsDue = data.filter((row) => row.reviewDate && new Date(row.reviewDate) <= dueSoon && new Date(row.reviewDate) >= today);
  res.json({ openCases: data.length, reviewsDueThisWeek: reviewsDue.length, noContact30Days: stale.length });
}));

app.get('/api/reports', allowRoles('admin'), asyncRoute(async (req, res) => {
  const filters = z.object({
    from: dateSchema,
    to: dateSchema,
    project: z.string().optional(),
    area: z.string().optional(),
    worker: z.string().optional(),
  }).parse(req.query);
  const { rows: cases } = await pool.query(
    `SELECT c.*,u.name AS worker_name FROM cases c LEFT JOIN users u ON u.id=c.worker_id
     WHERE c.deleted_at IS NULL AND c.status <> 'paper_reserved'
       AND ($1::date IS NULL OR c.created_at::date >= $1)
       AND ($2::date IS NULL OR c.created_at::date <= $2)
       AND ($3::bigint IS NULL OR c.worker_id=$3)`,
    [filters.from || null, filters.to || null, filters.worker || null],
  );
  let selected = cases.map(unpackCase);
  if (filters.project) selected = selected.filter((item) => item.project === filters.project);
  if (filters.area) selected = selected.filter((item) => item.area === filters.area);
  const casePk = selected.map((row) => row.id);
  const logs = casePk.length ? (await pool.query(
    'SELECT case_id,payload_enc FROM support_logs WHERE case_id=ANY($1::bigint[])',
    [casePk],
  )).rows : [];
  const outcomes = casePk.length ? (await pool.query(
    'SELECT payload_enc FROM outcomes WHERE case_id=ANY($1::bigint[])',
    [casePk],
  )).rows : [];
  const counts = (values) => values.reduce((result, value) => {
    const key = value || 'unspecified';
    result[key] = (result[key] || 0) + 1;
    return result;
  }, {});
  const supportTypes = counts(logs.map((row) => decrypt(row.payload_enc).type));
  const referralStages = counts(logs.map((row) => decrypt(row.payload_enc)).filter((item) => item.type === 'referral').map((item) => item.result));
  const outcomeResults = counts(outcomes.map((row) => decrypt(row.payload_enc).result));
  const circumstances = counts(selected.flatMap((row) => Array.isArray(row.circumstances) ? row.circumstances : []));
  const { rows: certificateRows } = await pool.query(
    `SELECT count(*)::int AS count FROM certificates WHERE issued_at::date >= coalesce($1::date,'0001-01-01')
     AND issued_at::date <= coalesce($2::date,'9999-12-31')`,
    [filters.from || null, filters.to || null],
  );
  const report = {
    peopleSupported: selected.length,
    newCases: selected.filter((item) => item.created_at >= (filters.from || '0001-01-01')).length,
    contacts: logs.length,
    supportByType: supportTypes,
    referralsByStage: referralStages,
    outcomesByResult: outcomeResults,
    circumstances,
    certificatesIssued: certificateRows[0].count,
  };
  if (req.query.format === 'csv') {
    const lines = [['metric', 'category', 'count'], ['people_supported', '', report.peopleSupported], ['new_cases', '', report.newCases], ['contacts', '', report.contacts], ['certificates_issued', '', report.certificatesIssued]];
    for (const [name, values] of Object.entries({ support_by_type: supportTypes, referrals_by_stage: referralStages, outcomes_by_result: outcomeResults, circumstances })) {
      for (const [category, count] of Object.entries(values)) lines.push([name, category, count]);
    }
    const csvCell = (value) => {
      const text = String(value);
      const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
      return `"${safe.replaceAll('"', '""')}"`;
    };
    return res.type('text/csv').set('Content-Disposition', 'attachment; filename="community-rise-report.csv"')
      .send(lines.map((line) => line.map(csvCell).join(',')).join('\r\n'));
  }
  res.json(report);
}));

app.get('/api/audit', allowRoles('admin'), asyncRoute(async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  const { rows } = await pool.query(
    `SELECT a.id,a.action,a.details,a.occurred_at,a.case_id,u.name AS actor_name,u.email AS actor_email,c.case_id AS public_case_id
     FROM audit_log a LEFT JOIN users u ON u.id=a.actor_id LEFT JOIN cases c ON c.id=a.case_id
     ORDER BY a.occurred_at DESC LIMIT $1`,
    [limit],
  );
  res.json(rows);
}));

app.get('/api/retention/due', allowRoles('admin'), asyncRoute(async (_req, res) => {
  const setting = await pool.query("SELECT value FROM app_settings WHERE key='retention_years'");
  const years = Number(setting.rows[0]?.value ?? 6);
  const { rows } = await pool.query(
    `SELECT id,case_id,completed_at::text AS completed_at,updated_at FROM cases WHERE deleted_at IS NULL AND status='closed'
     AND coalesce(completed_at,updated_at::date) < current_date - ($1::int * interval '1 year')
     ORDER BY completed_at NULLS FIRST`,
    [years],
  );
  res.json(rows);
}));

app.delete('/api/retention/:id', allowRoles('admin'), asyncRoute(async (req, res) => {
  const row = await pool.query("SELECT id,case_id FROM cases WHERE id=$1 AND status='closed' AND deleted_at IS NULL", [req.params.id]);
  if (!row.rows[0]) return res.status(404).json({ error: 'Closed case not found or already deleted.' });
  const files = await pool.query('SELECT stored_name FROM case_files WHERE case_id=$1', [req.params.id]);
  await inTransaction(async (client) => {
    await client.query('DELETE FROM support_logs WHERE case_id=$1', [req.params.id]);
    await client.query('DELETE FROM outcomes WHERE case_id=$1', [req.params.id]);
    await client.query('DELETE FROM safeguarding_records WHERE case_id=$1', [req.params.id]);
    await client.query('DELETE FROM case_files WHERE case_id=$1', [req.params.id]);
    await client.query(
      `UPDATE cases SET form_data_enc=$1,safeguarding_reference=NULL,alerted_who=NULL,alerted_when=NULL,
       deleted_at=now(),updated_at=now() WHERE id=$2`,
      [encrypt({ redacted: true }), req.params.id],
    );
    await client.query(
      "INSERT INTO audit_log(actor_id,action,case_id,details) VALUES($1,'case_content_deleted',$2,$3)",
      [req.user.id, req.params.id, { caseId: row.rows[0].case_id }],
    );
  });
  for (const file of files.rows) {
    try {
      await fs.unlink(`${config.uploadDir}/${file.stored_name}`);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  res.json({ success: true });
}));

app.use((error, req, res, _next) => {
  const requestId = req.requestId ?? crypto.randomUUID();
  res.setHeader('X-Request-ID', requestId);
  if (error instanceof z.ZodError) {
    return res.status(400).json({ error: 'Invalid input.', details: error.flatten(), requestId });
  }
  if (error instanceof multer.MulterError) {
    return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: error.message, requestId });
  }
  if (error.deniedOrigin) {
    console.warn(`[${requestId}] CORS origin is not allowed: ${JSON.stringify(error.deniedOrigin)}`);
  }
  if (error.status) return res.status(error.status).json({ error: error.message, requestId });
  if (error.code === '23505') {
    return res.status(409).json({ error: 'A record with that value already exists.', requestId });
  }
  console.error(`[${requestId}] Request failed:`, error);
  return res.status(500).json({ error: 'An unexpected server error occurred.', requestId });
});
