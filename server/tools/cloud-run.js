// Runs one of the admin tools on the Turso copy of the database (when the server runs on Render, which has no shell).
//   In PowerShell, in the server folder:
//   $env:TURSO_DATABASE_URL = "libsql://..."; $env:TURSO_AUTH_TOKEN = "..."
//   node tools/cloud-run.js reset-password.js faculty@cit.edu NewPass123
//   node tools/cloud-run.js set-faculty-section.js faculty@cit.edu L
// The change is written to Turso. Then restart the Render service (Manual Deploy > Restart) so it reads the change.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const [tool, ...args] = process.argv.slice(2);
const tools = ['reset-password.js', 'set-faculty-section.js'];
if (!tools.includes(tool) || !process.env.TURSO_DATABASE_URL) {
  console.log('Usage: set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN, then: node tools/cloud-run.js <' + tools.join(' | ') + '> <arguments>');
  process.exit(1);
}
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'presenz-admin-'));

require('../src/replica').restore(path.join(process.env.DATA_DIR, 'attendance.db')).then(() => {
  process.argv = [process.argv[0], path.join(__dirname, tool), ...args];
  require(path.join(__dirname, tool));
}).catch((e) => {
  console.error('Could not read the database from Turso: ' + e.message);
  process.exit(1);
});
