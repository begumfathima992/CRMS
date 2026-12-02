// Seeds 1 admin, 1 staff user and 3 fictional records (CR-2026-011 to CR-2026-013) with sample files.
// Pass --users-only to skip the sample records. Safe to run again: users get their seed password back, existing records are left alone.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import bcrypt from 'bcryptjs';
import { pool, inTransaction } from '../src/db.js';
import { config } from '../src/config.js';

const users = [
  { email: 'admin@communityrise.local', role: 'admin', password: process.env.SEED_ADMIN_PASSWORD, variable: 'SEED_ADMIN_PASSWORD' },
  { email: 'staff@communityrise.local', role: 'staff', password: process.env.SEED_STAFF_PASSWORD, variable: 'SEED_STAFF_PASSWORD' },
];
for (const user of users) {
  if (!user.password || user.password.length < 12) throw new Error(`Set ${user.variable} in .env (at least 12 characters).`);
}

/** A one-page PDF with lines of text. */
function samplePdf(lines) {
  const escape = (text) => text.replace(/[\\()]/g, (char) => `\\${char}`);
  const content = `BT /F1 14 Tf 60 770 Td 22 TL ${lines.map((line) => `(${escape(line)}) '`).join(' ')} ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(pdf);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

/** A plain certificate-shaped PNG: a cream card with a green border. */
function samplePng(width = 480, height = 340) {
  const rows = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) {
      const border = x < 16 || y < 16 || x >= width - 16 || y >= height - 16;
      const band = y > 70 && y < 90 && x > 60 && x < width - 60;
      const [r, g, b] = border || band ? [21, 93, 84] : [250, 246, 234];
      row.set([r, g, b], 1 + x * 3);
    }
    rows.push(row);
  }
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type), data])));
    return Buffer.concat([length, Buffer.from(type), data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8-bit RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const form = (crId, name) => ({
  type: 'form', name: `${crId}-support-record.pdf`, mime: 'application/pdf',
  bytes: samplePdf(['Community Rise - support record (SAMPLE)', '', `CR ID: ${crId}`, `Name: ${name}`, '', 'Fictional record for testing only.']),
});
const pdfCertificate = (name, course) => ({
  type: 'certificate', name: `certificate-${course.toLowerCase().replace(/\W+/g, '-')}.pdf`, mime: 'application/pdf',
  bytes: samplePdf(['Community Rise - certificate of participation (SAMPLE)', '', name, `took part in: ${course}`, '', 'Fictional certificate for testing only.']),
});
const pngCertificate = () => ({ type: 'certificate', name: 'certificate-scan.png', mime: 'image/png', bytes: samplePng() });

const records = [
  { crId: 'CR-2026-011', name: 'Alex Example', files: [form('CR-2026-011', 'Alex Example'), pdfCertificate('Alex Example', 'Cooking on a budget')] },
  { crId: 'CR-2026-012', name: 'Sam Example', files: [form('CR-2026-012', 'Sam Example'), pdfCertificate('Sam Example', 'CV workshop'), pngCertificate()] },
  { crId: 'CR-2026-013', name: 'Jo Example', files: [form('CR-2026-013', 'Jo Example')] },
];

try {
  const ids = {};
  for (const user of users) {
    const { rows } = await pool.query(
      `INSERT INTO users(email, password_hash, role) VALUES ($1, $2, $3)
       ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role, active = true
       RETURNING id`,
      [user.email, await bcrypt.hash(user.password, 12), user.role],
    );
    ids[user.role] = rows[0].id;
    console.log(`User ${user.email} (${user.role}) ready`);
  }

  // --users-only: just the two logins, e.g. when seeding a hosted database from your own computer
  // (sample files would otherwise be written to this computer's disk, not the server's).
  const usersOnly = process.argv.includes('--users-only');
  if (!usersOnly) await fs.mkdir(config.uploadDir, { recursive: true, mode: 0o700 });
  for (const record of usersOnly ? [] : records) {
    const written = [];
    try {
      const created = await inTransaction(async (client) => {
        const { rows } = await client.query(
          'INSERT INTO records(cr_id, name, created_by) VALUES ($1, $2, $3) ON CONFLICT (cr_id) DO NOTHING RETURNING id',
          [record.crId, record.name, ids.admin],
        );
        if (!rows[0]) return false;
        for (const file of record.files) {
          const storedName = crypto.randomUUID();
          await fs.writeFile(path.join(config.uploadDir, storedName), file.bytes, { mode: 0o600, flag: 'wx' });
          written.push(storedName);
          await client.query(
            `INSERT INTO files(record_id, type, original_name, stored_name, mime_type, size, uploaded_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [rows[0].id, file.type, file.name, storedName, file.mime, file.bytes.length, ids.admin],
          );
        }
        return true;
      });
      console.log(created ? `Record ${record.crId} created with ${record.files.length} file(s)` : `Record ${record.crId} already exists, left as it is`);
    } catch (error) {
      for (const name of written) await fs.unlink(path.join(config.uploadDir, name)).catch(() => {});
      throw error;
    }
  }
} finally {
  await pool.end();
}
