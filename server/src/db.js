// SQLite database (built into Node.js 22.13+). The whole database is one file: data/attendance.db
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

const db = new DatabaseSync(config.dbFile);
// On a host whose disk is wiped on restart (Render free), every write is also kept in Turso (see replica.js)
if (process.env.TURSO_DATABASE_URL) require('./replica').attach(db);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  role            TEXT NOT NULL CHECK (role IN ('student','faculty')),
  name            TEXT NOT NULL,
  register_no     TEXT UNIQUE,          -- students log in with this
  email           TEXT UNIQUE,          -- faculty log in with this
  department      TEXT NOT NULL DEFAULT '',
  section         TEXT NOT NULL DEFAULT '',
  password_hash   TEXT NOT NULL,
  face_enc        TEXT,                 -- AES-256-GCM encrypted face embedding (never a photo)
  face_enrolled_at TEXT,
  device_hash     TEXT,
  token_version   INTEGER NOT NULL DEFAULT 0,   -- raised on password reset, which ends all older logins
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS classrooms (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT NOT NULL,
  lat             REAL NOT NULL,
  lng             REAL NOT NULL,
  radius_m        REAL NOT NULL DEFAULT 40,
  max_accuracy_m  REAL NOT NULL DEFAULT 50,
  bssids          TEXT NOT NULL DEFAULT '[]',   -- JSON array of allowed Wi-Fi access point BSSIDs
  created_by      INTEGER REFERENCES users(id),
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id              TEXT PRIMARY KEY,
  date            TEXT NOT NULL,
  classroom_id    INTEGER NOT NULL REFERENCES classrooms(id),
  section         TEXT NOT NULL,
  faculty_id      INTEGER NOT NULL REFERENCES users(id),
  started_at      TEXT NOT NULL,
  ended_at        TEXT
);

-- One row per student per day (UNIQUE) => only one attendance per day
CREATE TABLE IF NOT EXISTS attendance (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date            TEXT NOT NULL,
  session_id      TEXT NOT NULL REFERENCES sessions(id),
  marked_at       TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('PRESENT','FLAGGED','REJECTED')),
  device_hash     TEXT,
  bssid           TEXT,
  ssid            TEXT,
  lat             REAL,
  lng             REAL,
  distance_m      REAL,
  accuracy_m      REAL,
  face_score      REAL,
  flag_reason     TEXT,
  other_student_id INTEGER,
  reviewed_by     INTEGER,
  reviewed_at     TEXT,
  UNIQUE (student_id, date)
);

-- Audit log of every attempt (accepted or rejected)
CREATE TABLE IF NOT EXISTS attempts (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id      INTEGER,
  session_id      TEXT,
  at              TEXT NOT NULL,
  result          TEXT NOT NULL,
  reason          TEXT,
  device_hash     TEXT
);

-- On duty (OD): a student away for college work (an event, a sports meet, a symposium...).
-- Approved OD counts as attended on class days without a check-in.
CREATE TABLE IF NOT EXISTS od_requests (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_date       TEXT NOT NULL,
  to_date         TEXT NOT NULL,
  place           TEXT NOT NULL,                -- where the student is (college, venue, city)
  purpose         TEXT NOT NULL DEFAULT '',     -- why (event name, sports meet...)
  status          TEXT NOT NULL CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  requested_by    INTEGER NOT NULL,             -- the student, or the faculty member who gave the OD
  requested_at    TEXT NOT NULL,
  decided_by      INTEGER,
  decided_at      TEXT
);

CREATE INDEX IF NOT EXISTS idx_att_date ON attendance(date);
CREATE INDEX IF NOT EXISTS idx_od_student ON od_requests(student_id, from_date);
CREATE INDEX IF NOT EXISTS idx_att_device ON attendance(date, device_hash);
CREATE INDEX IF NOT EXISTS idx_sessions_date ON sessions(date);
`);

// Upgrade databases created before token_version existed
// Columns added after the first release
const hasColumn = (table, column) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
if (!hasColumn('classrooms', 'fence')) db.exec('ALTER TABLE classrooms ADD COLUMN fence TEXT'); // drawn area (JSON), or NULL for a circle
for (const column of ['lat', 'lng', 'accuracy_m']) if (!hasColumn('attempts', column)) db.exec(`ALTER TABLE attempts ADD COLUMN ${column} REAL`);
if (!hasColumn('sessions', 'area')) db.exec('ALTER TABLE sessions ADD COLUMN area TEXT'); // area set at the start of this session (JSON), or NULL = the classroom's area
// 1 = students must be on one of the classroom's Wi-Fi access points. 0 (default) = Wi-Fi is not checked (GPS + face only)
if (!hasColumn('classrooms', 'wifi_check')) db.exec('ALTER TABLE classrooms ADD COLUMN wifi_check INTEGER NOT NULL DEFAULT 0');
// Where the faculty member's phone was when the session started (for the report), if it shared its location
for (const column of ['faculty_lat', 'faculty_lng', 'faculty_accuracy_m']) if (!hasColumn('sessions', column)) db.exec(`ALTER TABLE sessions ADD COLUMN ${column} REAL`);
// How attendance was marked: 'QR' = the student checked in (QR + location + face), 'MANUAL' = a faculty member marked it (reviewed_by)
if (!hasColumn('attendance', 'method')) db.exec("ALTER TABLE attendance ADD COLUMN method TEXT NOT NULL DEFAULT 'QR'");
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'token_version')) {
  db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0');
}

// Phones each student account has used (signup, login, check-in), to catch two students using one phone
const hadDeviceUses = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'device_uses'").get();
db.exec(`CREATE TABLE IF NOT EXISTS device_uses (
  device_hash TEXT NOT NULL,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  first_at    TEXT NOT NULL,
  last_at     TEXT NOT NULL,
  PRIMARY KEY (device_hash, user_id)
)`);
if (!hadDeviceUses) { // fill it once from what is already known
  db.exec(`INSERT OR IGNORE INTO device_uses (device_hash, user_id, first_at, last_at)
    SELECT device_hash, id, replace(created_at, ' ', 'T') || 'Z', replace(created_at, ' ', 'T') || 'Z' FROM users WHERE role = 'student' AND device_hash IS NOT NULL AND device_hash != ''`);
  db.exec(`INSERT INTO device_uses (device_hash, user_id, first_at, last_at)
    SELECT device_hash, student_id, MIN(at), MAX(at) FROM attempts WHERE device_hash IS NOT NULL AND device_hash != '' GROUP BY device_hash, student_id
    ON CONFLICT (device_hash, user_id) DO UPDATE SET first_at = MIN(first_at, excluded.first_at), last_at = MAX(last_at, excluded.last_at)`);
}

// A random id made once per database file. Login tokens carry it, so a token from an earlier (deleted) database
// never works on a new one, even when a new account gets the same id number as the old account.
db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('instance', ?)").run(require('node:crypto').randomBytes(12).toString('hex'));
db.instance = db.prepare("SELECT value FROM meta WHERE key = 'instance'").get().value;

module.exports = db;
