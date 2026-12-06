// Makes a copy of the database in DATA_DIR/backups and keeps the newest 14 copies.
//   DATA_DIR=/var/lib/presenz node tools/backup.js
// Safe while the server is running (SQLite VACUUM INTO writes a consistent copy).
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const dbFile = path.join(dataDir, 'attendance.db');
if (!fs.existsSync(dbFile)) { console.log('No database at ' + dbFile); process.exit(1); }
const dir = path.join(dataDir, 'backups');
fs.mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
const target = path.join(dir, `attendance-${stamp}.db`);
const db = new DatabaseSync(dbFile);
db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
db.close();
const old = fs.readdirSync(dir).filter((f) => /^attendance-.*\.db$/.test(f)).sort().reverse().slice(14);
for (const f of old) fs.rmSync(path.join(dir, f));
console.log('Backup saved: ' + target);
