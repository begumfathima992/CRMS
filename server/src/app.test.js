import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { PDFDocument } from 'pdf-lib';
import request from 'supertest';
import { app } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';

let worker;
let otherWorker;
let admin;
let workerCookie;
let adminCookie;
const createdCaseIds = [];

before(async () => {
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const passwordHash = await bcrypt.hash('IntegrationTest-Only-Password-1!', 4);
  const workerResult = await pool.query(
    `INSERT INTO users(name,email,password_hash,role,worker_id) VALUES($1,$2,$3,'support_worker',$4) RETURNING id`,
    ['Test Worker', `worker-${suffix}@test.local`, passwordHash, `T-${suffix}`],
  );
  const otherResult = await pool.query(
    `INSERT INTO users(name,email,password_hash,role,worker_id) VALUES($1,$2,$3,'support_worker',$4) RETURNING id`,
    ['Other Test Worker', `other-${suffix}@test.local`, passwordHash, `O-${suffix}`],
  );
  const adminResult = await pool.query("SELECT id FROM users WHERE email='admin@communityrise.local'");
  assert.ok(adminResult.rows[0], 'seed the database before running integration tests');
  worker = workerResult.rows[0];
  otherWorker = otherResult.rows[0];
  admin = adminResult.rows[0];
  workerCookie = `crms_session=${jwt.sign({ sub: worker.id, role: 'support_worker' }, config.jwtSecret, { expiresIn: '10m' })}`;
  adminCookie = `crms_session=${jwt.sign({ sub: admin.id, role: 'admin' }, config.jwtSecret, { expiresIn: '10m' })}`;
});

after(async () => {
  if (createdCaseIds.length) {
    const files = await pool.query('SELECT stored_name FROM case_files WHERE case_id=ANY($1::bigint[])', [createdCaseIds]);
    for (const file of files.rows) {
      await fs.unlink(path.join(config.uploadDir, file.stored_name)).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
    await pool.query('DELETE FROM support_logs WHERE case_id=ANY($1::bigint[])', [createdCaseIds]);
    await pool.query('DELETE FROM outcomes WHERE case_id=ANY($1::bigint[])', [createdCaseIds]);
    await pool.query('DELETE FROM safeguarding_records WHERE case_id=ANY($1::bigint[])', [createdCaseIds]);
    await pool.query('DELETE FROM case_files WHERE case_id=ANY($1::bigint[])', [createdCaseIds]);
    await pool.query('DELETE FROM cases WHERE id=ANY($1::bigint[])', [createdCaseIds]);
  }
  await pool.query("DELETE FROM yearly_counters WHERE kind='case' AND year=2091");
  if (worker?.id) await pool.query('DELETE FROM users WHERE id=ANY($1::bigint[])', [[worker.id, otherWorker.id]]);
  await pool.end();
});

test('parallel case saves allocate unique sequential case IDs', async () => {
  const date = '2026-11-18';
  const responses = await Promise.all(['One', 'Two'].map((name) =>
    request(app).post('/api/cases').set('Cookie', workerCookie).send({ name, firstContactDate: date })));
  assert.deepEqual(responses.map((response) => response.status), [201, 201]);
  const ids = responses.map((response) => response.body.case_id).sort();
  assert.equal(new Set(ids).size, 2);
  assert.match(ids[0], /^CR-\d{4}-\d{3,}$/);
  const { rows } = await pool.query('SELECT id FROM cases WHERE case_id=ANY($1::text[])', [ids]);
  createdCaseIds.push(...rows.map((row) => row.id));
});

test('support workers cannot open another worker’s case or a safeguarding record', async () => {
  const response = await request(app).post('/api/cases').set('Cookie', adminCookie).send({
    name: 'Private Test Person',
    firstContactDate: '2026-11-18',
    workerId: Number(otherWorker.id),
  });
  assert.equal(response.status, 201);
  createdCaseIds.push(response.body.id);
  const forbiddenCase = await request(app).get(`/api/cases/${response.body.id}`).set('Cookie', workerCookie);
  const forbiddenSafeguarding = await request(app).get(`/api/cases/${response.body.id}/safeguarding`).set('Cookie', workerCookie);
  assert.equal(forbiddenCase.status, 403);
  assert.equal(forbiddenSafeguarding.status, 403);
});

test('public certificate verification exposes only verification fields', async () => {
  const response = await request(app).get('/api/public/verify/CERT-2026-001');
  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(response.body).sort(), ['course', 'date', 'name', 'valid']);
  assert.equal(typeof response.body.valid, 'boolean');
  assert.equal(typeof response.body.name, 'string');
});

test('login failures include a request ID without exposing stack details', async () => {
  const response = await request(app).post('/api/auth/login').send({});
  assert.equal(response.status, 400);
  assert.match(response.headers['x-request-id'], /^[0-9a-f-]{36}$/i);
  assert.equal(response.body.requestId, response.headers['x-request-id']);
  assert.equal(JSON.stringify(response.body).includes(' at file:'), false);
});

test('LAN and localhost origins are allowed and local login cookies are usable over HTTP', async () => {
  for (const origin of ['http://localhost:5173', 'http://192.168.1.141:5173']) {
    const preflight = await request(app)
      .options('/api/auth/login')
      .set('Origin', origin)
      .set('Access-Control-Request-Method', 'POST');
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers['access-control-allow-origin'], origin);
  }
  const login = await request(app).post('/api/auth/login').send({
    email: 'admin@communityrise.local',
    password: process.env.SEED_ADMIN_PASSWORD ?? 'ChangeMeAdmin!2026',
  });
  assert.equal(login.status, 200);
  const cookie = login.headers['set-cookie'].find((value) => value.startsWith('crms_session='));
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
  if (process.env.NODE_ENV !== 'production') assert.doesNotMatch(cookie, /;\s*Secure/i);
});

test('disallowed CORS origins are logged with the request ID', async () => {
  const origin = 'http://untrusted.example:5173';
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  let response;
  try {
    response = await request(app).get('/api/auth/me').set('Origin', origin);
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(response.status, 403);
  assert.equal(response.body.requestId, response.headers['x-request-id']);
  assert.ok(warnings.some((warning) => warning.includes(response.body.requestId) && warning.includes(origin)));
});

test('blank two-page form is fillable and imports recognized fields for review', async () => {
  const blank = await request(app)
    .get('/api/documents/blank')
    .set('Cookie', workerCookie)
    .buffer(true)
    .parse((response, callback) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => callback(null, Buffer.concat(chunks)));
    });
  assert.equal(blank.status, 200);
  assert.equal(blank.headers['content-type'], 'application/pdf');
  assert.equal(blank.body.subarray(0, 5).toString(), '%PDF-');
  const document = await PDFDocument.load(blank.body);
  assert.equal(document.getPageCount(), 2);
  const imported = await request(app)
    .post('/api/documents/import')
    .set('Cookie', workerCookie)
    .attach('file', blank.body, { filename: 'blank-form.pdf', contentType: 'application/pdf' });
  assert.equal(imported.status, 200);
  assert.equal(imported.body.status, 'ok');
  assert.equal(imported.body.version.id, 'A');
  assert.equal(imported.body.matchedCount, imported.body.fieldCount);
});

test('case scans are encrypted on disk and decrypt for an authorized download', async () => {
  assert.ok(createdCaseIds[0], 'case ID allocation test runs first');
  const content = Buffer.from('%PDF-1.7\nfictional scan');
  const uploaded = await request(app)
    .post(`/api/cases/${createdCaseIds[0]}/files`)
    .set('Cookie', workerCookie)
    .attach('file', content, { filename: 'private-scan.pdf', contentType: 'application/pdf' });
  assert.equal(uploaded.status, 201);
  const { rows } = await pool.query('SELECT stored_name FROM case_files WHERE case_id=$1', [createdCaseIds[0]]);
  const encrypted = await fs.readFile(path.join(config.uploadDir, rows[0].stored_name));
  assert.equal(encrypted.includes(content), false);
  const downloaded = await request(app)
    .get(`/api/cases/${createdCaseIds[0]}/files/${uploaded.body.id}`)
    .set('Cookie', workerCookie)
    .buffer(true)
    .parse((response, callback) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => callback(null, Buffer.concat(chunks)));
    });
  assert.equal(downloaded.status, 200);
  assert.deepEqual(downloaded.body, content);
});

test('filled case and certificate PDFs are generated', async () => {
  const casePdf = await request(app)
    .get(`/api/cases/${createdCaseIds[0]}/pdf`)
    .set('Cookie', workerCookie)
    .buffer(true)
    .parse((response, callback) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => callback(null, Buffer.concat(chunks)));
    });
  assert.equal(casePdf.status, 200);
  assert.ok((await PDFDocument.load(casePdf.body)).getPageCount() >= 1);

  const certificatePdf = await request(app)
    .get('/api/certificates/CERT-2026-001/pdf')
    .set('Cookie', adminCookie)
    .buffer(true)
    .parse((response, callback) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => callback(null, Buffer.concat(chunks)));
    });
  assert.equal(certificatePdf.status, 200);
  assert.equal((await PDFDocument.load(certificatePdf.body)).getPageCount(), 1);
});

const fixture = (name) => fs.readFile(path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'fixtures', 'pdf', name));
const unusedTestCaseId = async () => {
  // A far-future year keeps test IDs away from real numbering.
  for (;;) {
    const id = `CR-2091-${String(100 + Math.floor(Math.random() * 900))}`;
    const { rows } = await pool.query('SELECT 1 FROM cases WHERE case_id=$1', [id]);
    if (!rows[0]) return id;
  }
};

test('PDF import previews each form version and logs field names (never values) with the request ID', async (t) => {
  const logged = [];
  t.mock.method(console, 'info', (...args) => logged.push(args.join(' ')));
  for (const [file, version] of [['version-a.pdf', 'A'], ['version-b.pdf', 'B'], ['version-c-5col.pdf', 'C'], ['version-c-8col.pdf', 'C']]) {
    const response = await request(app).post('/api/documents/import').set('Cookie', workerCookie)
      .attach('file', await fixture(file), { filename: file, contentType: 'application/pdf' });
    assert.equal(response.status, 200, file);
    assert.equal(response.body.status, 'ok', file);
    assert.equal(response.body.version.id, version, file);
    assert.equal(response.body.requestId, response.headers['x-request-id']);
    // Support workers always save to their own caseload.
    assert.equal(String(response.body.case.workerId), String(worker.id));
    const line = logged.find((entry) => entry.includes(response.body.requestId));
    assert.ok(line, `log line for ${file}`);
    assert.match(line, /names=\[/);
    assert.ok(!line.includes(response.body.case.name), 'personal values must not be logged');
  }
  // Nothing is saved by a preview.
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM cases WHERE case_id LIKE 'CR-2031-%'");
  assert.equal(rows[0].n, 0);
});

test('PDF import of a flattened PDF explains it and is logged with zero fields', async (t) => {
  const logged = [];
  t.mock.method(console, 'info', (...args) => logged.push(args.join(' ')));
  const response = await request(app).post('/api/documents/import').set('Cookie', workerCookie)
    .attach('file', await fixture('flattened.pdf'), { filename: 'flat.pdf', contentType: 'application/pdf' });
  assert.equal(response.status, 200);
  assert.equal(response.body.status, 'no_fields');
  assert.match(response.body.message, /^This PDF has no fillable fields\. It may have been printed or scanned\./);
  assert.ok(logged.some((entry) => entry.includes(response.body.requestId) && entry.includes('fields=0')));
});

test('confirming an import keeps an unused PDF case ID and saves logs and outcome together', async () => {
  const caseId = await unusedTestCaseId();
  const response = await request(app).post('/api/documents/import/confirm').set('Cookie', workerCookie).send({
    caseId: caseId.toLowerCase(),
    case: { name: 'Imported Test Person', firstContactDate: '2026-11-03', status: '', safeMethods: ['text'] },
    supportLogs: [{ contactDate: '2026-11-04', type: 'food', description: 'Parcel', result: 'received', notes: 'Minutes: 45' }],
    outcome: { result: 'partly met', reviewDate: '' },
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  createdCaseIds.push(response.body.case.id);
  assert.equal(response.body.case.case_id, caseId);
  assert.equal(response.body.case.source, 'paper');
  assert.deepEqual(response.body.warnings, []);
  const logs = await request(app).get(`/api/cases/${response.body.case.id}/logs`).set('Cookie', workerCookie);
  assert.equal(logs.body.length, 1);
  assert.equal(logs.body[0].notes, 'Minutes: 45');
  const outcome = await request(app).get(`/api/cases/${response.body.case.id}/outcome`).set('Cookie', workerCookie);
  assert.equal(outcome.body.result, 'partly met');
});

test('confirming an import with a used or malformed case ID creates a new ID and warns', async () => {
  const { rows } = await pool.query("SELECT case_id FROM cases WHERE status <> 'paper_reserved' LIMIT 1");
  for (const caseId of [rows[0].case_id, 'Case 11']) {
    const response = await request(app).post('/api/documents/import/confirm').set('Cookie', workerCookie).send({
      caseId, case: { name: 'Imported Test Person', firstContactDate: '2026-11-03' },
    });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    createdCaseIds.push(response.body.case.id);
    assert.notEqual(response.body.case.case_id, caseId);
    assert.match(response.body.case.case_id, /^CR-\d{4}-\d{3,}$/);
    assert.equal(response.body.warnings.length, 1);
  }
});

test('the preview reports whether the PDF case ID is unused, reserved or taken', async () => {
  const reserved = await request(app).post('/api/cases/paper-reserve').set('Cookie', workerCookie).send({});
  assert.equal(reserved.status, 201);
  createdCaseIds.push(reserved.body.id);
  const pdf = await (await import('./pdf/blankForm.js')).buildBlankForm({ caseId: reserved.body.caseId });
  pdf.getForm().getTextField('name').setText('Reserved Test Person');
  pdf.getForm().getTextField('firstContactDate').setText('03/11/2026');
  const preview = await request(app).post('/api/documents/import').set('Cookie', workerCookie)
    .attach('file', Buffer.from(await pdf.save()), { filename: 'reserved.pdf', contentType: 'application/pdf' });
  assert.equal(preview.body.caseId.state, 'reserved');
  assert.equal(preview.body.caseId.use, reserved.body.caseId);

  const confirmed = await request(app).post('/api/documents/import/confirm').set('Cookie', workerCookie).send({
    caseId: preview.body.caseId.use, case: preview.body.case,
  });
  assert.equal(confirmed.status, 201, JSON.stringify(confirmed.body));
  assert.equal(confirmed.body.case.id, reserved.body.id, 'fills the reserved case instead of creating another');
  assert.equal(confirmed.body.case.status, 'open');

  const again = await request(app).post('/api/documents/import').set('Cookie', workerCookie)
    .attach('file', Buffer.from(await pdf.save()), { filename: 'reserved.pdf', contentType: 'application/pdf' });
  assert.equal(again.body.caseId.state, 'new');
  assert.ok(again.body.warnings.some((warning) => warning.includes('already used')));
});
