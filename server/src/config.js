import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projectRoot = path.resolve(serverDirectory, '..');
dotenv.config({ path: process.env.ENV_FILE ?? [path.join(serverDirectory, '.env'), path.join(projectRoot, '.env')] });

const required = ['DATABASE_URL', 'ENCRYPTION_KEY', 'JWT_SECRET', 'CLIENT_URL'];
for (const name of required) {
  if (!process.env[name]) throw new Error(`Missing required environment variable: ${name}`);
}

const key = Buffer.from(process.env.ENCRYPTION_KEY, 'base64');
if (key.length !== 32) throw new Error('ENCRYPTION_KEY must decode to exactly 32 bytes.');
const clientUrls = process.env.CLIENT_URL.split(',').map((url) => url.trim()).filter(Boolean);
if (clientUrls.length === 0 || clientUrls.some((url) => {
  try {
    return new URL(url).origin !== url;
  } catch {
    return true;
  }
})) {
  throw new Error('CLIENT_URL must be a comma-separated list of valid browser origins.');
}

export const config = {
  databaseUrl: process.env.DATABASE_URL,
  encryptionKey: key,
  jwtSecret: process.env.JWT_SECRET,
  clientUrl: clientUrls[0],
  clientUrls,
  port: Number(process.env.PORT ?? 3000),
  uploadDir: path.resolve(projectRoot, process.env.UPLOAD_DIR ?? 'server/uploads'),
  maxUploadBytes: Number(process.env.MAX_UPLOAD_BYTES ?? 10 * 1024 * 1024),
};
