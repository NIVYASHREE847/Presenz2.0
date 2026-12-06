// Starts Presenz on a host whose disk is wiped on every restart (Render free plan).
// 1. Rebuilds the local database from Turso (the copy that survives restarts).
// 2. Starts the server. Every write is then also sent to Turso (src/replica.js).
// 3. On shutdown, waits for writes that have not reached Turso yet.
//
// Needs: TURSO_DATABASE_URL, TURSO_AUTH_TOKEN, and fixed JWT_SECRET, QR_SECRET, FACE_KEY and FACULTY_SIGNUP_CODE
// (secrets.json would be lost on restart: everyone would be logged out and saved faces could not be read).
const fs = require('node:fs');
const path = require('node:path');

const missing = ['TURSO_DATABASE_URL', 'JWT_SECRET', 'QR_SECRET', 'FACE_KEY', 'FACULTY_SIGNUP_CODE'].filter((k) => !String(process.env[k] || '').trim());
if (missing.length) {
  console.error('Missing settings: ' + missing.join(', ') + '. Set them in the host\'s environment variables.');
  process.exit(1);
}

const replica = require('./src/replica');

(async () => {
  const dir = process.env.DATA_DIR || path.join(__dirname, 'data');
  fs.mkdirSync(dir, { recursive: true });
  const started = Date.now();
  const r = await replica.restore(path.join(dir, 'attendance.db'));
  console.log(`Database copied from Turso: ${r.rows} rows in ${r.tables} tables (${Date.now() - started} ms)`);

  const server = require('./server.js');
  server.start();

  let stopping = false;
  const stop = async (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal}: sending the last writes to Turso...`);
    server.close();
    const left = await replica.drain(25_000);
    if (left) console.error(`${left} writes did not reach Turso.`);
    process.exit(0);
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
})().catch((e) => {
  console.error('Could not copy the database from Turso: ' + e.message);
  process.exit(1);
});
