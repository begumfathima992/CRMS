import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projectRoot = path.resolve(serverDirectory, '..');
// server/.env wins over the project-root .env; ENV_FILE overrides both.
dotenv.config({ path: process.env.ENV_FILE ?? [path.join(serverDirectory, '.env'), path.join(projectRoot, '.env')] });

for (const name of ['DATABASE_URL', 'JWT_SECRET']) {
  if (!process.env[name]) throw new Error(`Missing required environment variable: ${name}`);
}

// Optional: extra browser origins allowed by CORS. The app's own address never needs listing.
const clientUrls = (process.env.CLIENT_URL ?? '').split(',').map((url) => url.trim()).filter(Boolean);
for (const url of clientUrls) {
  let valid = false;
  try { valid = new URL(url).origin === url; } catch { /* invalid */ }
  if (!valid) throw new Error(`CLIENT_URL entry "${url}" is not a browser origin like http://localhost:5173`);
}

export const config = {
  databaseUrl: process.env.DATABASE_URL,
  jwtSecret: process.env.JWT_SECRET,
  clientUrls,
  port: Number(process.env.PORT ?? 3000),
  uploadDir: path.resolve(projectRoot, process.env.UPLOAD_DIR ?? 'server/uploads'),
  maxUploadBytes: 10 * 1024 * 1024,
};
