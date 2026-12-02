// Integration tests: they need PostgreSQL with migrations applied (npm run migrate).
// They create their own users and CR-2099-* records and remove them afterwards.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { app } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';

const PDF = Buffer.from('%PDF-1.4\nfictional test form\n%%EOF\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
let admin;
let staff;
let adminCookie;
let staffCookie;
const createdUserEmails = [];

const cookieFor = (user) => `crms_session=${jwt.sign({ sub: user.id, role: user.role }, config.jwtSecret, { expiresIn: '10m' })}`;
let counter = 100 + Math.floor(Math.random() * 800);
const newCrId = () => `CR-2099-${String(counter++).padStart(3, '0')}${Math.floor(Math.random() * 10)}`;
const binary = (req) => req.buffer(true).parse((res, callback) => {
  const chunks = [];
  res.on('data', (chunk) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
});
const storedNames = async (recordId) => (await pool.query('SELECT stored_name FROM files WHERE record_id = $1', [recordId])).rows.map((row) => row.stored_name);
const onDisk = (name) => fs.access(path.join(config.uploadDir, name)).then(() => true, () => false);

function createRecord(cookie, fields, files = {}) {
  const req = request(app).post('/api/records').set('Cookie', cookie);
  for (const [key, value] of Object.entries(fields)) req.field(key, value);
  if (files.form) req.attach('form', files.form, { filename: 'form.pdf', contentType: 'application/pdf' });
  for (const [i, certificate] of (files.certificates ?? []).entries()) req.attach('certificates', certificate.bytes, certificate.name ?? `certificate-${i}.pdf`);
  return req;
}

before(async () => {
  const hash = await bcrypt.hash('Integration-Test-Only-1!', 4);
  const insert = async (role) => {
    const email = `${role}-${suffix}@test.local`;
    createdUserEmails.push(email);
    return (await pool.query('INSERT INTO users(email, password_hash, role) VALUES ($1, $2, $3) RETURNING id, role', [email, hash, role])).rows[0];
  };
  admin = await insert('admin');
  staff = await insert('staff');
  adminCookie = cookieFor(admin);
  staffCookie = cookieFor(staff);
});

after(async () => {
  const { rows } = await pool.query("SELECT f.stored_name FROM files f JOIN records r ON r.id = f.record_id WHERE r.cr_id LIKE 'CR-2099-%'");
  for (const row of rows) await fs.unlink(path.join(config.uploadDir, row.stored_name)).catch(() => {});
  await pool.query("DELETE FROM records WHERE cr_id LIKE 'CR-2099-%'");
  await pool.query('DELETE FROM users WHERE email = ANY($1) OR email LIKE $2', [createdUserEmails, `%-${suffix}@test.local`]);
  await pool.end();
});

test('a logged-out user can’t list, search, create, view or download anything', async () => {
  const created = await createRecord(staffCookie, { crId: newCrId(), name: 'Logged Out Test' }, { form: PDF });
  const fileId = created.body.files[0].id;
  for (const url of ['/api/records', `/api/records/${created.body.id}`, `/api/records/by-cr-id/${created.body.crId}`, `/api/files/${fileId}`, `/api/files/${fileId}?download=1`]) {
    const response = await request(app).get(url);
    assert.equal(response.status, 401, url);
    assert.equal(response.body.requestId, response.headers['x-request-id']);
  }
  assert.equal((await request(app).post('/api/records').field('crId', newCrId()).field('name', 'x')).status, 401);
  assert.equal((await request(app).delete(`/api/records/${created.body.id}`)).status, 401);
});

test('staff can’t use the admin pages; admins can manage users', async () => {
  assert.equal((await request(app).get('/api/users').set('Cookie', staffCookie)).status, 403);
  assert.equal((await request(app).post('/api/users').set('Cookie', staffCookie).send({ email: 'x@test.local', role: 'admin', password: 'x'.repeat(12) })).status, 403);
  assert.equal((await request(app).patch(`/api/users/${staff.id}`).set('Cookie', staffCookie).send({ active: false })).status, 403);

  const email = `new-${suffix}@test.local`;
  const created = await request(app).post('/api/users').set('Cookie', adminCookie).send({ email, role: 'staff', password: 'A-long-enough-pw-1' });
  assert.equal(created.status, 201);
  assert.equal((await request(app).post('/api/users').set('Cookie', adminCookie).send({ email, role: 'staff', password: 'A-long-enough-pw-1' })).status, 409);
  const reset = await request(app).patch(`/api/users/${created.body.id}`).set('Cookie', adminCookie).send({ password: 'Another-long-pw-2' });
  assert.equal(reset.status, 200);
  const login = await request(app).post('/api/auth/login').send({ email, password: 'Another-long-pw-2' });
  assert.equal(login.status, 200);
  assert.match(login.headers['set-cookie'][0], /HttpOnly/);
  assert.match(login.headers['set-cookie'][0], /SameSite=Lax/);
  const deactivated = await request(app).patch(`/api/users/${created.body.id}`).set('Cookie', adminCookie).send({ active: false });
  assert.equal(deactivated.body.active, false);
  assert.equal((await request(app).post('/api/auth/login').send({ email, password: 'Another-long-pw-2' })).status, 401);
  assert.equal((await request(app).patch(`/api/users/${admin.id}`).set('Cookie', adminCookie).send({ active: false })).status, 400);
});

test('create: the CR ID is cleaned up, files are checked by content and stored under random names', async () => {
  const crId = newCrId();
  const response = await createRecord(staffCookie, { crId: ` ${crId.toLowerCase()}  `, name: '  Test Person ' }, {
    form: PDF, certificates: [{ bytes: PDF, name: 'cert.pdf' }, { bytes: PNG, name: 'cert.png' }, { bytes: JPG, name: 'cert.jpg' }],
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  assert.equal(response.body.crId, crId);
  assert.equal(response.body.name, 'Test Person');
  assert.deepEqual(response.body.files.map((file) => [file.type, file.mimeType]), [
    ['form', 'application/pdf'], ['certificate', 'application/pdf'], ['certificate', 'image/png'], ['certificate', 'image/jpeg'],
  ]);
  for (const name of await storedNames(response.body.id)) {
    assert.match(name, /^[0-9a-f-]{36}$/);
    assert.ok(await onDisk(name));
  }
});

test('create: format, name, file type and size are checked', async () => {
  const bad = await createRecord(staffCookie, { crId: 'CR-26-11', name: 'Test' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'Use the format CR-2026-011');
  assert.equal((await createRecord(staffCookie, { crId: newCrId(), name: '  ' })).status, 400);

  const fake = await createRecord(staffCookie, { crId: newCrId(), name: 'Test' }, { form: Buffer.from('not really a pdf') });
  assert.equal(fake.status, 400);
  assert.match(fake.body.error, /isn’t a PDF, JPG or PNG/);

  const big = Buffer.concat([PDF, Buffer.alloc(config.maxUploadBytes)]);
  const tooBig = await createRecord(staffCookie, { crId: newCrId(), name: 'Test' }, { form: big });
  assert.equal(tooBig.status, 413);
  assert.equal(tooBig.body.error, 'Each file must be 10 MB or smaller.');
});

test('create: a duplicate CR ID is rejected and nothing is saved', async () => {
  const crId = newCrId();
  assert.equal((await createRecord(staffCookie, { crId, name: 'First' })).status, 201);
  const filesBefore = (await fs.readdir(config.uploadDir)).length;
  const duplicate = await createRecord(staffCookie, { crId: crId.toLowerCase(), name: 'Second' }, { form: PDF });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.error, `${crId} is already used`);
  assert.equal((await fs.readdir(config.uploadDir)).length, filesBefore);
});

test('read: the list shows CR ID, name, form yes/no and certificate count, newest first', async () => {
  const older = await createRecord(staffCookie, { crId: newCrId(), name: 'Older' }, { form: PDF });
  const newer = await createRecord(staffCookie, { crId: newCrId(), name: 'Newer' }, { certificates: [{ bytes: PDF }, { bytes: PNG, name: 'c.png' }] });
  const list = await request(app).get('/api/records').set('Cookie', staffCookie);
  assert.equal(list.status, 200);
  const ids = list.body.map((row) => row.id);
  assert.ok(ids.indexOf(newer.body.id) < ids.indexOf(older.body.id));
  const row = list.body.find((item) => item.id === newer.body.id);
  assert.deepEqual({ crId: row.crId, name: row.name, hasForm: row.hasForm, certificateCount: row.certificateCount },
    { crId: newer.body.crId, name: 'Newer', hasForm: false, certificateCount: 2 });
  assert.equal(list.body.find((item) => item.id === older.body.id).hasForm, true);
});

test('search by CR ID accepts lower case and spaces, and says when nothing is found', async () => {
  const crId = newCrId();
  const created = await createRecord(staffCookie, { crId, name: 'Search Test' }, { form: PDF, certificates: [{ bytes: PNG, name: 'c.png' }] });
  const found = await request(app).get(`/api/records/by-cr-id/${encodeURIComponent(` ${crId.toLowerCase()} `)}`).set('Cookie', staffCookie);
  assert.equal(found.status, 200);
  assert.equal(found.body.id, created.body.id);
  assert.equal(found.body.name, 'Search Test');
  assert.equal(found.body.files.length, 2);

  const missing = await request(app).get('/api/records/by-cr-id/cr-2099-000000').set('Cookie', staffCookie);
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, 'No record found for CR-2099-000000');
  const malformed = await request(app).get('/api/records/by-cr-id/hello').set('Cookie', staffCookie);
  assert.equal(malformed.body.error, 'Use the format CR-2026-011');
});

test('files can be previewed inline and downloaded by a logged-in user', async () => {
  const created = await createRecord(staffCookie, { crId: newCrId(), name: 'File Test' }, { form: PDF });
  const fileId = created.body.files[0].id;
  const preview = await binary(request(app).get(`/api/files/${fileId}`).set('Cookie', staffCookie));
  assert.equal(preview.status, 200);
  assert.equal(preview.headers['content-type'], 'application/pdf');
  assert.match(preview.headers['content-disposition'], /^inline; filename="form\.pdf"/);
  assert.deepEqual(preview.body, PDF);
  const download = await binary(request(app).get(`/api/files/${fileId}?download=1`).set('Cookie', staffCookie));
  assert.match(download.headers['content-disposition'], /^attachment; filename="form\.pdf"/);
});

test('update: change CR ID and name, replace the form, add and remove certificates', async () => {
  const created = await createRecord(staffCookie, { crId: newCrId(), name: 'Before' }, {
    form: PDF, certificates: [{ bytes: PDF, name: 'keep.pdf' }, { bytes: PNG, name: 'remove.png' }],
  });
  const oldForm = created.body.files.find((file) => file.type === 'form');
  const removeMe = created.body.files.find((file) => file.originalName === 'remove.png');
  const [oldFormStored] = (await pool.query('SELECT stored_name FROM files WHERE id = $1', [oldForm.id])).rows.map((row) => row.stored_name);
  const [removedStored] = (await pool.query('SELECT stored_name FROM files WHERE id = $1', [removeMe.id])).rows.map((row) => row.stored_name);
  const newId = newCrId();

  const updated = await request(app).put(`/api/records/${created.body.id}`).set('Cookie', staffCookie)
    .field('crId', newId.toLowerCase()).field('name', 'After').field('removeFileIds', String(removeMe.id))
    .attach('form', PDF, { filename: 'new-form.pdf', contentType: 'application/pdf' })
    .attach('certificates', JPG, 'added.jpg');
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.crId, newId);
  assert.equal(updated.body.name, 'After');
  assert.deepEqual(updated.body.files.map((file) => file.originalName).sort(), ['added.jpg', 'keep.pdf', 'new-form.pdf']);
  assert.equal(await onDisk(oldFormStored), false, 'replaced form is deleted from disk');
  assert.equal(await onDisk(removedStored), false, 'removed certificate is deleted from disk');
});

test('update: a duplicate or badly formatted CR ID is rejected and nothing changes', async () => {
  const first = await createRecord(staffCookie, { crId: newCrId(), name: 'First' });
  const second = await createRecord(staffCookie, { crId: newCrId(), name: 'Second' });
  const duplicate = await request(app).put(`/api/records/${second.body.id}`).set('Cookie', staffCookie)
    .field('crId', ` ${first.body.crId.toLowerCase()}`).field('name', 'Changed');
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.error, `${first.body.crId} is already used`);
  const malformed = await request(app).put(`/api/records/${second.body.id}`).set('Cookie', staffCookie).field('crId', 'CR-2026-1').field('name', 'Changed');
  assert.equal(malformed.body.error, 'Use the format CR-2026-011');
  const unchanged = await request(app).get(`/api/records/${second.body.id}`).set('Cookie', staffCookie);
  assert.equal(unchanged.body.crId, second.body.crId);
  assert.equal(unchanged.body.name, 'Second');
  // Saving a record with its own CR ID is not a duplicate.
  const same = await request(app).put(`/api/records/${second.body.id}`).set('Cookie', staffCookie).field('crId', second.body.crId).field('name', 'Renamed');
  assert.equal(same.status, 200);
});

test('delete removes the record and its files', async () => {
  const created = await createRecord(staffCookie, { crId: newCrId(), name: 'Delete Me' }, { form: PDF, certificates: [{ bytes: PNG, name: 'c.png' }] });
  const names = await storedNames(created.body.id);
  assert.equal((await request(app).delete(`/api/records/${created.body.id}`).set('Cookie', staffCookie)).status, 204);
  assert.equal((await request(app).get(`/api/records/${created.body.id}`).set('Cookie', staffCookie)).status, 404);
  assert.equal((await request(app).get(`/api/files/${created.body.files[0].id}`).set('Cookie', staffCookie)).status, 404);
  for (const name of names) assert.equal(await onDisk(name), false);
  assert.equal((await request(app).delete(`/api/records/${created.body.id}`).set('Cookie', staffCookie)).status, 404);
});

test('errors carry a request ID and never a stack trace; LAN origin is allowed', async () => {
  const response = await request(app).get('/api/records/not-a-number').set('Cookie', staffCookie);
  assert.equal(response.status, 404);
  assert.equal(response.body.requestId, response.headers['x-request-id']);
  assert.doesNotMatch(JSON.stringify(response.body), /at .*\.js/);
  for (const origin of ['http://localhost:5173', 'http://192.168.1.141:5173']) {
    const preflight = await request(app).options('/api/auth/login').set('Origin', origin).set('Access-Control-Request-Method', 'POST');
    assert.equal(preflight.headers['access-control-allow-origin'], origin);
  }
  assert.equal((await request(app).get('/api/auth/me').set('Origin', 'http://evil.example')).status, 403);
  // Same-origin requests (page and API on one address, e.g. on Render) don't need to be in CLIENT_URL.
  const sameSite = await request(app).post('/api/auth/login').set('Host', 'crms.example.test').set('Origin', 'http://crms.example.test').send({});
  assert.equal(sameSite.status, 400, 'reaches the login handler instead of a CORS 403');
});
