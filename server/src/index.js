import { app, frontend } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';

if (frontend.enabled && frontend.built) {
  console.log(`Serving frontend from ${frontend.dir}`);
} else if (frontend.enabled) {
  console.warn(`WARNING: NODE_ENV=production but ${frontend.dir}/index.html was not found, so only the API is served. `
    + 'Build the client first: npm run build --workspaces --if-present');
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
