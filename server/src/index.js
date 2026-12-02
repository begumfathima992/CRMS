import { app, frontend } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';

if (frontend.enabled && frontend.built) {
  console.log(`Serving frontend from ${frontend.dir}`);
} else if (frontend.enabled) {
  console.warn(`WARNING: NODE_ENV=production but ${frontend.dir}/index.html was not found, so only the API is served. `
    + 'Build the client first: npm run build --workspaces --if-present');
}

// Say clearly at startup if the database can't be used, instead of failing on the first login.
try {
  await pool.query('SELECT 1 FROM users LIMIT 1');
  console.log('Database connected');
} catch (error) {
  console.error(error.code === '42P01'
    ? 'DATABASE ERROR: the tables are missing. Run: npm run migrate'
    : `DATABASE ERROR: cannot use DATABASE_URL (${error.code ?? ''} ${error.message}). `
      + 'On Render, use the database\'s Internal Database URL; an External URL needs ?sslmode=require at the end.');
}

const server = app.listen(config.port, () => {
  console.log(`Community Rise CRMS listening on port ${config.port}`);
});

async function shutdown() {
  server.close();
  await pool.end();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
