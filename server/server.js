// Smart Attendance - backend API server
// Run:  npm start      (requires Node.js 22.13 or newer, no "npm install" needed)
const http = require('node:http');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const config = require('./src/config');
const db = require('./src/db');
const sec = require('./src/security');
const { localParts, windowStatus, isValidDate, addDays } = require('./src/time');
const { buildXlsx, S } = require('./src/xlsx');
const { serveStatic } = require('./src/static');
const { verifyGoogleToken } = require('./src/google');

// ------------------------------------------------------------------ helpers
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (msg) => new HttpError(400, msg);

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 1_000_000) { reject(new HttpError(413, 'Request too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      let parsed;
      try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reject(bad('Invalid JSON body')); }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return reject(bad('Invalid JSON body'));
      resolve(parsed);
    });
    req.on('error', reject);
  });
}

const str = (v, max = 100) => String(v ?? '').trim().slice(0, max);
const upper = (v, max = 30) => str(v, max).toUpperCase();
const nowIso = () => new Date().toISOString();
// The same text as SQLite's datetime('now'), made here so a copy of the database (Turso) gets the very same value
const sqlNow = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
// Remembers that a student account used this phone (signup, login, check-in)
function noteDevice(user, deviceHash) {
  const hash = str(deviceHash, 128);
  if (!hash || !user || user.role !== 'student') return;
  const now = nowIso();
  db.prepare(`INSERT INTO device_uses (device_hash, user_id, first_at, last_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (device_hash, user_id) DO UPDATE SET last_at = excluded.last_at`).run(hash, user.id, now, now);
}
// Other students who used this phone in the last SHARED_PHONE_DAYS days (newest first)
const SHARED_PHONE_DAYS = 30;
function otherPhoneUsers(deviceHash, userId) {
  if (!deviceHash) return [];
  const since = new Date(Date.now() - SHARED_PHONE_DAYS * 86400000).toISOString();
  return db.prepare(`SELECT u.id, u.register_no FROM device_uses d JOIN users u ON u.id = d.user_id
    WHERE d.device_hash = ? AND d.user_id != ? AND u.role = 'student' AND d.last_at >= ? ORDER BY d.last_at DESC LIMIT 3`).all(deviceHash, userId, since);
}
const localNow = () => localParts();

function publicUser(u) {
  return {
    id: u.id, role: u.role, name: u.name,
    registerNo: u.register_no, email: u.email,
    department: u.department, section: u.section,
    faceEnrolled: !!u.face_enc,
  };
}

function getUser(id) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

function parseEmbeddings(list) {
  if (!Array.isArray(list) || list.length < 1 || list.length > 5) throw bad('Face data missing. Please capture your face again.');
  for (const e of list) if (!sec.validEmbedding(e)) throw bad('Face data invalid. Please capture your face again.');
  const len = list[0].length;
  if (!list.every((e) => e.length === len)) throw bad('Face data invalid.');
  return sec.averageEmbeddings(list);
}

// ---- One face, one student ----
// Decrypted face templates, kept in memory so each check does not decrypt every student again.
// Keyed by user id; an entry is used only while its encrypted text is the same (a reset or new enrolment changes it).
const faceCache = new Map();
function enrolledFaces() {
  const rows = db.prepare("SELECT id, register_no, face_enc FROM users WHERE role = 'student' AND face_enc IS NOT NULL").all();
  const seen = new Set();
  const out = rows.map((r) => {
    seen.add(r.id);
    let hit = faceCache.get(r.id);
    if (!hit || hit.enc !== r.face_enc) {
      let vec = null;
      try { vec = sec.decryptEmbedding(r.face_enc); } catch { /* unreadable template: skipped */ }
      hit = { enc: r.face_enc, vec };
      faceCache.set(r.id, hit);
    }
    return { id: r.id, registerNo: r.register_no, vec: hit.vec };
  });
  for (const id of faceCache.keys()) if (!seen.has(id)) faceCache.delete(id);
  return out.filter((f) => f.vec);
}
// The other student whose enrolled face is most like [face] (score >= the match threshold), or null.
function sameFace(face, exceptId = null) {
  let best = null;
  for (const f of enrolledFaces()) {
    if (f.id === exceptId) continue;
    const score = sec.cosine(f.vec, face);
    if (score >= config.faceThreshold && (!best || score > best.score)) best = { ...f, score };
  }
  return best;
}
const SAME_FACE = 'This face is already registered to another student. One face can have only one account. If this is a mistake, ask your faculty.';

// Convert a UTC ISO timestamp to local "HH:MM:SS"
const localTime = (iso) => (iso ? localParts(new Date(iso)).time : '');
const signupDate = (u) => localParts(new Date(u.created_at.replace(' ', 'T') + 'Z')).date;
// Dates as people read them (05-Dec-26) and the day of the week
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDate = (d) => { const [y, m, dd] = d.split('-'); return `${dd}-${MONTHS[Number(m) - 1]}-${y.slice(2)}`; };
const weekday = (d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(d + 'T12:00:00Z').getUTCDay()];
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;

// ---- On duty (OD) and attendance totals ----
// Approved OD that shares a day with from..to, by student id
function approvedOd(from = '0000-01-01', to = '9999-12-31') {
  const map = new Map();
  const rows = db.prepare(`SELECT o.*, d.name AS decided_name FROM od_requests o LEFT JOIN users d ON d.id = o.decided_by
    WHERE o.status = 'APPROVED' AND o.from_date <= ? AND o.to_date >= ? ORDER BY o.from_date`).all(to, from);
  for (const o of rows) {
    if (!map.has(o.student_id)) map.set(o.student_id, []);
    map.get(o.student_id).push(o);
  }
  return map;
}
const odOn = (list, date) => (list || []).find((o) => o.from_date <= date && date <= o.to_date) || null;
// Days each student is present (checked in, or marked by a faculty member), by student id
function presentDates(studentId = null) {
  const rows = studentId === null
    ? db.prepare("SELECT student_id, date FROM attendance WHERE status = 'PRESENT'").all()
    : db.prepare("SELECT student_id, date FROM attendance WHERE status = 'PRESENT' AND student_id = ?").all(studentId);
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.student_id)) map.set(r.student_id, new Set());
    map.get(r.student_id).add(r.date);
  }
  return map;
}
// Class days (a session for the student's section, from the day of signup) and how many were attended:
// present + on duty (approved OD on a class day without a check-in). OD counts as attended.
function attendanceSummary(st, classDays, present, od) {
  const from = signupDate(st);
  const days = [...new Set([...(classDays.get(st.section) || []), ...(classDays.get('ALL') || [])])].filter((d) => d >= from);
  const here = present.get(st.id) || new Set();
  let p = 0, o = 0;
  for (const d of days) { if (here.has(d)) p++; else if (odOn(od.get(st.id), d)) o++; }
  return { present: p, od: o, attended: p + o, workingDays: days.length, absent: days.length - p - o,
    percent: days.length ? Math.round(((p + o) / days.length) * 1000) / 10 : 0 };
}

// ------------------------------------------------------------------ router
const routes = [];
function route(method, path, role, handler) {
  const keys = [];
  const regex = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
  routes.push({ method, regex, keys, role, handler });
}

// A login token names the account by id, role and creation time, and the database it was made for:
// a token for a deleted account never works for a newer account that got the same id.
function tokenFor(user) {
  return sec.signToken({ uid: user.id, role: user.role, tv: user.token_version, ca: user.created_at, db: db.instance });
}
// The visitor's address. Behind a proxy (TRUST_PROXY=true) every request comes from 127.0.0.1, so the address the
// proxy added last to X-Forwarded-For is used instead (Caddy replaces any value the visitor sent).
function clientIp(req) {
  const forwarded = config.trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() : '';
  return forwarded || req.socket.remoteAddress || '';
}
function authenticate(req, role) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  const payload = sec.verifyToken(token);
  if (!payload || payload.db !== db.instance) throw new HttpError(401, 'Please log in again.');
  const user = getUser(payload.uid);
  if (!user || payload.role !== user.role || payload.ca !== user.created_at) throw new HttpError(401, 'Account not found. Please sign up again.');
  if ((payload.tv ?? 0) !== user.token_version) throw new HttpError(401, 'Your password was changed. Please log in again.');
  if (role && user.role !== role) throw new HttpError(403, 'Not allowed for this account type.');
  return user;
}

// ------------------------------------------------------------------ guess limits
// Counts failed guesses per key in memory. After maxFails failures the key is blocked until the window ends.
const GUESS_WINDOW_MS = 15 * 60 * 1000;
const guesses = new Map(); // key -> { fails, until }
setInterval(() => {
  const now = Date.now();
  for (const [k, g] of guesses) if (g.until <= now) guesses.delete(k);
}, 60 * 1000).unref();

function checkGuesses(key, maxFails) {
  const g = guesses.get(key);
  if (!g || g.until <= Date.now()) return;
  if (g.fails >= maxFails) throw new HttpError(429, `Too many wrong attempts. Try again in ${Math.ceil((g.until - Date.now()) / 60000)} minutes.`);
}
function failedGuess(key) {
  const g = guesses.get(key);
  if (!g || g.until <= Date.now()) guesses.set(key, { fails: 1, until: Date.now() + GUESS_WINDOW_MS });
  else g.fails++;
}

// ------------------------------------------------------------------ public routes
route('GET', '/', null, () => ({ ok: true, app: 'Smart Attendance API', window: windowStatus() }));
route('GET', '/api/health', null, () => ({
  ok: true, app: 'Smart Attendance API', window: windowStatus(),
  ...(process.env.TURSO_DATABASE_URL ? { cloudCopy: { waiting: require('./src/replica').status().pending } } : {}), // writes not yet in Turso
}));

route('POST', '/api/auth/signup/student', null, async (req, body) => {
  const name = str(body.name, 80);
  const registerNo = upper(body.registerNo, 20);
  const department = upper(body.department, 40);
  const section = upper(body.section, 20);
  const password = String(body.password || '');
  if (name.length < 2) throw bad('Enter your full name.');
  if (!/^[A-Z0-9]{3,20}$/.test(registerNo)) throw bad('Register number must be 3-20 letters/digits.');
  if (!department) throw bad('Enter your department.');
  if (!section) throw bad('Enter your section.');
  if (password.length < 6) throw bad('Password must be at least 6 characters.');
  const face = parseEmbeddings(body.faceEmbeddings);
  if (db.prepare('SELECT id FROM users WHERE register_no = ?').get(registerNo)) throw new HttpError(409, 'This register number is already registered. Please log in.');
  if (sameFace(face)) throw new HttpError(409, SAME_FACE);
  const r = db.prepare(`INSERT INTO users (role, name, register_no, department, section, password_hash, face_enc, face_enrolled_at, device_hash, created_at)
    VALUES ('student', ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(name, registerNo, department, section, sec.hashPassword(password), sec.encryptEmbedding(face), nowIso(), str(body.deviceHash, 128), sqlNow());
  const user = getUser(Number(r.lastInsertRowid));
  noteDevice(user, body.deviceHash);
  return { token: tokenFor(user), user: publicUser(user) };
});

route('POST', '/api/auth/signup/faculty', null, async (req, body) => {
  const name = str(body.name, 80);
  const email = str(body.email, 120).toLowerCase();
  const department = upper(body.department, 40);
  const section = upper(body.section, 20) === 'ALL' ? '' : upper(body.section, 20); // the class this faculty handles ('' = all classes)
  const password = String(body.password || '');
  const codeKey = `code|${clientIp(req)}`;
  checkGuesses(codeKey, 20);
  if (!sec.safeEqual(str(body.facultyCode, 100), config.facultySignupCode)) {
    failedGuess(codeKey);
    throw new HttpError(403, 'Invalid faculty signup code. Ask the administrator.');
  }
  if (name.length < 2) throw bad('Enter your full name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('Enter a valid email address.');
  if (!department) throw bad('Enter your department.');
  if (password.length < 6) throw bad('Password must be at least 6 characters.');
  if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) throw new HttpError(409, 'This email is already registered. Please log in.');
  const r = db.prepare(`INSERT INTO users (role, name, email, department, section, password_hash, device_hash, created_at) VALUES ('faculty', ?, ?, ?, ?, ?, ?, ?)`)
    .run(name, email, department, section, sec.hashPassword(password), str(body.deviceHash, 128), sqlNow());
  const user = getUser(Number(r.lastInsertRowid));
  return { token: tokenFor(user), user: publicUser(user) };
});

route('POST', '/api/auth/login', null, async (req, body) => {
  const role = body.role === 'faculty' ? 'faculty' : 'student';
  const loginId = str(body.loginId, 120);
  const loginKey = `login|${role}|${loginId.toLowerCase()}`;
  checkGuesses(loginKey, 8);
  const user = role === 'faculty'
    ? db.prepare("SELECT * FROM users WHERE role = 'faculty' AND email = ?").get(loginId.toLowerCase())
    : db.prepare("SELECT * FROM users WHERE role = 'student' AND register_no = ?").get(loginId.toUpperCase());
  if (!user || !sec.verifyPassword(String(body.password || ''), user.password_hash)) {
    failedGuess(loginKey);
    throw new HttpError(401, 'Wrong login ID or password.');
  }
  guesses.delete(loginKey);
  if (body.deviceHash) db.prepare('UPDATE users SET device_hash = ? WHERE id = ?').run(str(body.deviceHash, 128), user.id);
  noteDevice(user, body.deviceHash);
  return { token: tokenFor(user), user: publicUser(user) };
});

// ------------------------------------------------------------------ Continue with Google
// The page signs in with Google through Firebase and sends the ID token; the server checks it itself.
// Faculty are found by their email. Students first link their college Google account (POST /api/student/google).
route('GET', '/api/auth/google/config', null, () => {
  const g = config.google;
  return g ? { enabled: true, domain: g.domain, apiKey: g.apiKey, authDomain: g.authDomain, projectId: g.projectId, appId: g.appId } : { enabled: false };
});
async function googleEmail(body) {
  if (!config.google) throw new HttpError(404, 'Google sign-in is turned off.');
  try { return (await verifyGoogleToken(body.idToken, config.google)).email; } catch (e) { throw new HttpError(401, e.message); }
}
route('POST', '/api/auth/google', null, async (req, body) => {
  const role = body.role === 'faculty' ? 'faculty' : 'student';
  const email = await googleEmail(body);
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user) {
    throw new HttpError(404, role === 'faculty'
      ? `No faculty account uses ${email}. Create an account first.`
      : `${email} is not linked yet. Log in with your register number once, then tap "Link Google account" on your home page.`);
  }
  if (user.role !== role) throw new HttpError(409, `${email} is a ${user.role} account. Switch to ${user.role === 'faculty' ? 'Faculty' : 'Student'} above.`);
  if (body.deviceHash) db.prepare('UPDATE users SET device_hash = ? WHERE id = ?').run(str(body.deviceHash, 128), user.id);
  noteDevice(user, body.deviceHash);
  return { token: tokenFor(user), user: publicUser(user) };
});
route('POST', '/api/student/google', 'student', async (req, body, user) => {
  const email = await googleEmail(body);
  const other = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (other && other.id !== user.id) throw new HttpError(409, `${email} is already linked to another account.`);
  db.prepare('UPDATE users SET email = ? WHERE id = ?').run(email, user.id);
  return { user: publicUser(getUser(user.id)) };
});

route('GET', '/api/me', 'any', (req, body, user) => ({ user: publicUser(user), window: windowStatus() }));

// ------------------------------------------------------------------ student routes
route('POST', '/api/student/face', 'student', (req, body, user) => {
  if (user.face_enc) throw new HttpError(409, 'Face is already enrolled. Ask your faculty to reset it if needed.');
  const face = parseEmbeddings(body.faceEmbeddings);
  if (sameFace(face, user.id)) throw new HttpError(409, SAME_FACE);
  db.prepare('UPDATE users SET face_enc = ?, face_enrolled_at = ? WHERE id = ?').run(sec.encryptEmbedding(face), nowIso(), user.id);
  return { ok: true, user: publicUser(getUser(user.id)) };
});

function studentStats(user) {
  return attendanceSummary(user, workingDaysBySection(), presentDates(user.id), approvedOd());
}

route('GET', '/api/student/dashboard', 'student', (req, body, user) => {
  const w = windowStatus();
  const today = db.prepare('SELECT * FROM attendance WHERE student_id = ? AND date = ?').get(user.id, w.today);
  const dates = db.prepare(`SELECT DISTINCT date FROM sessions WHERE (section = ? OR section = 'ALL') AND date >= ? ORDER BY date DESC LIMIT 30`).all(user.section, signupDate(user)).map((r) => r.date);
  const rows = db.prepare(`SELECT a.date, a.status, a.marked_at, a.method, c.name AS room FROM attendance a
    LEFT JOIN sessions s ON s.id = a.session_id LEFT JOIN classrooms c ON c.id = s.classroom_id
    WHERE a.student_id = ? ORDER BY a.date DESC LIMIT 60`).all(user.id);
  const byDate = new Map(rows.map((r) => [r.date, r]));
  const myOd = approvedOd().get(user.id);
  // Each class day: present (at academics, in which classroom), on duty (where), in review, rejected or absent
  const history = dates.map((d) => {
    const a = byDate.get(d);
    const o = a?.status === 'PRESENT' ? null : odOn(myOd, d);
    if (o) return { date: d, status: 'OD', time: '', place: o.place };
    return { date: d, status: a ? a.status : 'ABSENT', time: a && a.method !== 'MANUAL' ? localTime(a.marked_at) : '', place: a?.status === 'PRESENT' ? a.room || '' : '' };
  });
  const odToday = odOn(myOd, w.today);
  return {
    user: publicUser(user),
    window: w,
    webCheckin: true, // the server decides per classroom (Wi-Fi check off, or ALLOW_NO_WIFI)
    today: today ? { marked: true, status: today.status, time: localTime(today.marked_at) } : { marked: false },
    onDuty: odToday ? { place: odToday.place, purpose: odToday.purpose, from: odToday.from_date, to: odToday.to_date } : null,
    stats: studentStats(user),
    history,
  };
});

// ---- On duty (OD) requests ----
const OD_SELECT = `SELECT o.*, u.name, u.register_no, u.section, r.name AS requested_name, r.role AS requested_role, d.name AS decided_name
  FROM od_requests o JOIN users u ON u.id = o.student_id LEFT JOIN users r ON r.id = o.requested_by LEFT JOIN users d ON d.id = o.decided_by`;
function odOut(o) {
  return {
    id: o.id, studentId: o.student_id, name: o.name, registerNo: o.register_no, section: o.section,
    from: o.from_date, to: o.to_date, days: daysBetween(o.from_date, o.to_date), place: o.place, purpose: o.purpose, status: o.status,
    requestedBy: o.requested_role === 'faculty' ? o.requested_name : 'Student', requestedAt: o.requested_at,
    decidedBy: o.decided_name || '', decidedAt: o.decided_at || '',
  };
}
function odInput(body) {
  const from = str(body.from, 10), to = str(body.to || body.from, 10);
  const place = str(body.place, 120), purpose = str(body.purpose, 200);
  if (!isValidDate(from) || !isValidDate(to) || from > to) throw bad('Choose valid OD dates: the "To" date cannot be before the "From" date.');
  if (daysBetween(from, to) > 31) throw bad('One OD can be at most 31 days. Make another request for the rest.');
  const today = windowStatus().today;
  if (from < addDays(today, -90) || to > addDays(today, 180)) throw bad('OD dates must be within the last 90 days or the next 180 days.');
  if (place.length < 2) throw bad('Enter where the student will be (college, venue or city).');
  return { from, to, place, purpose };
}
// A waiting or approved OD of this student that shares a day with from..to
const odClash = (studentId, from, to, exceptId = 0) => db.prepare(
  "SELECT * FROM od_requests WHERE student_id = ? AND status != 'REJECTED' AND from_date <= ? AND to_date >= ? AND id != ? LIMIT 1").get(studentId, to, from, exceptId);
const odRange = (o) => (o.from_date === o.to_date ? fmtDate(o.from_date) : `${fmtDate(o.from_date)} to ${fmtDate(o.to_date)}`);

route('GET', '/api/student/od', 'student', (req, body, user) => ({
  requests: db.prepare(`${OD_SELECT} WHERE o.student_id = ? ORDER BY o.from_date DESC, o.id DESC LIMIT 60`).all(user.id).map(odOut),
}));

route('POST', '/api/student/od', 'student', (req, body, user) => {
  const o = odInput(body);
  if (o.purpose.length < 2) throw bad('Enter the purpose (the event or college work).');
  const waiting = db.prepare("SELECT COUNT(*) AS n FROM od_requests WHERE student_id = ? AND status = 'PENDING'").get(user.id).n;
  if (waiting >= 10) throw new HttpError(409, 'You already have 10 OD requests waiting. Wait for your faculty to decide on them.');
  const clash = odClash(user.id, o.from, o.to);
  if (clash) throw new HttpError(409, `You already have an OD for ${odRange(clash)} (${clash.status === 'PENDING' ? 'waiting' : 'approved'}).`);
  const r = db.prepare("INSERT INTO od_requests (student_id, from_date, to_date, place, purpose, status, requested_by, requested_at) VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?)")
    .run(user.id, o.from, o.to, o.place, o.purpose, user.id, nowIso());
  return { request: odOut(db.prepare(`${OD_SELECT} WHERE o.id = ?`).get(Number(r.lastInsertRowid))) };
});

route('DELETE', '/api/student/od/:id', 'student', (req, body, user, p) => {
  const r = db.prepare("DELETE FROM od_requests WHERE id = ? AND student_id = ? AND status = 'PENDING'").run(Number(p.id), user.id);
  if (!r.changes) throw new HttpError(404, 'Only a request that is still waiting can be cancelled.');
  return { ok: true };
});

// Shared checks used by both the precheck (after QR scan) and the final submission.
// mode 'qr'     -> body.qrToken is the freshly scanned dynamic QR (valid 15 s + one grace window)
// mode 'ticket' -> body.ticket is the short-lived ticket returned by precheck (valid 120 s, bound to this student)
function presenceChecks(user, body, mode) {
  const w = windowStatus();
  const deviceHash = str(body.deviceHash, 128);
  const ctx = { w, deviceHash, sessionId: null, checks: { time: false, qr: false, wifi: false, location: false, liveness: false, face: false, device: false } };
  const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);
  // the reported location is kept with every attempt, so a wrong "far away" can be looked into later
  const log = (result, reason) => db.prepare('INSERT INTO attempts (student_id, session_id, at, result, reason, device_hash, lat, lng, accuracy_m) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(user.id, ctx.sessionId, nowIso(), result, reason || null, deviceHash, num(body.lat), num(body.lng), num(body.accuracy));
  ctx.finish = (result, reason, extra = {}) => { log(result, reason); return { status: result, reason: reason || '', checks: ctx.checks, ...extra }; };
  const fail = (reason) => { ctx.error = ctx.finish('REJECTED', reason); return ctx; };
  noteDevice(user, deviceHash);

  // 1. Time window (server clock)
  if (!w.open) return fail(`Attendance can be marked only between ${w.start} and ${w.end}. Server time now: ${w.serverTime.slice(0, 5)}.`);
  ctx.checks.time = true;

  // 2. One attendance per day
  const existing = db.prepare('SELECT * FROM attendance WHERE student_id = ? AND date = ?').get(user.id, w.today);
  if (existing) return fail(`Attendance already recorded today at ${localTime(existing.marked_at).slice(0, 5)} (${existing.status}).`);

  // 3. Dynamic QR (or the ticket issued after a valid QR scan)
  let session;
  if (mode === 'qr') {
    const parsed = sec.parseQrToken(body.qrToken);
    if (!parsed) return fail('This is not a valid attendance QR code.');
    session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(parsed.sessionId);
    if (session) ctx.sessionId = session.id;
    if (!session || session.date !== w.today || session.ended_at) return fail('This attendance session is not active.');
    const qr = sec.checkQrToken(parsed, session.classroom_id);
    if (!qr.ok) return fail(qr.reason);
  } else {
    const t = sec.checkTicket(body.ticket, user.id);
    if (!t.ok) return fail(t.reason);
    session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(t.sessionId);
    if (session) ctx.sessionId = session.id;
    if (!session || session.date !== w.today || session.ended_at) return fail('This attendance session is not active.');
  }
  if (session.section !== 'ALL' && session.section !== user.section) return fail(`This session is for section ${session.section}. Your section is ${user.section}.`);
  const room = db.prepare('SELECT * FROM classrooms WHERE id = ?').get(session.classroom_id);
  ctx.session = session;
  ctx.room = room;
  ctx.checks.qr = true;

  // 4. Campus Wi-Fi (access point BSSID), only for classrooms where the faculty turned the Wi-Fi check on.
  //    iPhone browsers cannot read it: if ALLOW_NO_WIFI is on, such check-ins are accepted but always
  //    FLAGGED, so a faculty member decides.
  if (!room.wifi_check) {
    const bssid = sec.normalizeBssid(body.bssid);
    ctx.bssid = bssid && bssid !== '02:00:00:00:00:00' ? bssid : ''; // kept for the record, not checked
    ctx.checks.wifi = true; // not needed for this classroom
  } else if (body.noWifi === true) {
    if (!config.allowNoWifi) return fail('Check-in without Wi-Fi is turned off. Use the Android app.');
    ctx.noWifi = true;
    ctx.bssid = '';
  } else {
    const allowed = JSON.parse(room.bssids || '[]').map(sec.normalizeBssid);
    const bssid = sec.normalizeBssid(body.bssid);
    if (!bssid || bssid === '02:00:00:00:00:00') return fail('Could not read Wi-Fi details. Connect to the classroom Wi-Fi and turn on Location.');
    if (!allowed.includes(bssid)) return fail(`Connected Wi-Fi is not the authorised network for ${room.name}.`);
    ctx.bssid = bssid;
    ctx.checks.wifi = true;
  }

  // 5. GPS geofence
  const lat = Number(body.lat), lng = Number(body.lng), accuracy = Number(body.accuracy);
  if (body.isMock === true) return fail('Mock (fake) location detected. Turn off fake GPS apps.');
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return fail('Location not available.');
  if (!Number.isFinite(accuracy) || accuracy <= 0 || accuracy > room.max_accuracy_m) return fail(`Location not accurate enough (±${Math.round(accuracy) || '?'} m). Move near a window and retry.`);
  // The area set when this session started (by the faculty member's phone or a map link), else the classroom's saved area
  const area = session.area ? JSON.parse(session.area) : null;
  const place = area ? { lat: area.lat, lng: area.lng, radius_m: area.radiusM, fence: area.fence ? JSON.stringify(area.fence) : null } : room;
  const distance = sec.distanceMeters(lat, lng, place.lat, place.lng);
  // A phone's position can be off by its reported accuracy, so that much is allowed (at most GPS_SLACK_M)
  const outside = sec.outsideRoom(lat, lng, place);
  if (outside > Math.min(accuracy, GPS_SLACK_M)) {
    const far = outside >= 1000 ? `${(outside / 1000).toFixed(1)} km` : `${Math.round(outside)} m`;
    return fail(`You are ${far} away from ${area ? "today's class area" : `the ${room.name} area`} (your phone: ±${Math.round(accuracy)} m). `
      + (outside >= 1000 ? 'If you are in class, turn on GPS / Precise Location, wait a few seconds and try again.' : 'Move inside the classroom and try again.'));
  }
  Object.assign(ctx, { lat, lng, accuracy, distance });
  ctx.checks.location = true;
  return ctx;
}

// Step 1 (right after scanning the QR): verify time, QR, Wi-Fi and location. Returns a 120-second ticket.
route('POST', '/api/student/precheck', 'student', (req, body, user) => {
  const ctx = presenceChecks(user, body, 'qr');
  if (ctx.error) return ctx.error;
  return {
    status: 'OK', reason: '', checks: ctx.checks,
    ticket: sec.makeTicket(user.id, ctx.session.id),
    classroom: ctx.room.name, section: ctx.session.section, distance: Math.round(ctx.distance),
  };
});

// Step 2 (after the face + liveness step): re-verify everything, match the face, check the device, record attendance.
route('POST', '/api/student/attendance', 'student', (req, body, user) => {
  const ctx = presenceChecks(user, body, 'ticket');
  if (ctx.error) return ctx.error;
  const { w, deviceHash, checks, session, room, bssid, lat, lng, accuracy, distance } = ctx;
  const reject = (reason) => ctx.finish('REJECTED', reason);
  const finish = ctx.finish;

  // 6. Liveness + face match
  if (!body.liveness || body.liveness.passed !== true) return reject('Liveness check not completed.');
  checks.liveness = true;
  if (!user.face_enc) return reject('Your face is not enrolled. Open the app to enrol your face.');
  if (!sec.validEmbedding(body.faceEmbedding)) return reject('Face data missing. Please retry.');
  const enrolled = sec.decryptEmbedding(user.face_enc);
  const score = sec.cosine(enrolled, body.faceEmbedding);
  if (score < config.faceThreshold) return reject(`Face did not match the enrolled student (score ${score.toFixed(2)}).`);
  checks.face = true;

  // 7. Single-device monitoring: same phone already used today by another student -> FLAG for review
  let status = 'PRESENT', flagReason = null, otherId = null;
  if (deviceHash) {
    const other = db.prepare('SELECT a.student_id, u.register_no FROM attendance a JOIN users u ON u.id = a.student_id WHERE a.date = ? AND a.device_hash = ? AND a.student_id != ? LIMIT 1')
      .get(w.today, deviceHash, user.id);
    if (other) { status = 'FLAGGED'; otherId = other.student_id; flagReason = `Same phone already used today by ${other.register_no}`; } else {
      // Another student logged in or checked in on this phone recently: one phone, two accounts -> the faculty decides
      const others = otherPhoneUsers(deviceHash, user.id);
      if (others.length) { status = 'FLAGGED'; otherId = others[0].id; flagReason = `This phone is also used by ${others.map((o) => o.register_no).join(', ')}`; }
    }
  } else {
    status = 'FLAGGED'; flagReason = 'Device ID missing';
  }
  checks.device = status === 'PRESENT';
  // 8. One face, one student: if this face is also enrolled on another account (from before duplicate
  //    faces were refused at signup), the faculty decides
  const twin = sameFace(body.faceEmbedding, user.id);
  if (twin) {
    status = 'FLAGGED';
    otherId ??= twin.id;
    flagReason = [flagReason, `Same face is also enrolled as ${twin.registerNo}`].filter(Boolean).join('; ');
  }
  if (ctx.noWifi) {
    status = 'FLAGGED';
    flagReason = ['iPhone/web check-in: Wi-Fi not verified', flagReason].filter(Boolean).join('; ');
  }

  const markedAt = nowIso();
  try {
    db.prepare(`INSERT INTO attendance (student_id, date, session_id, marked_at, status, device_hash, bssid, ssid, lat, lng, distance_m, accuracy_m, face_score, flag_reason, other_student_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(user.id, w.today, session.id, markedAt, status, deviceHash, bssid, str(body.ssid, 64), lat, lng, Math.round(distance * 10) / 10, accuracy, Math.round(score * 1000) / 1000, flagReason, otherId);
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return reject('Attendance already recorded today.');
    throw e;
  }
  return finish(status, status === 'FLAGGED' ? `${flagReason}. Your attendance is waiting for faculty review.` : '', {
    time: localTime(markedAt), classroom: room.name, distance: Math.round(distance), faceScore: Math.round(score * 100) / 100,
  });
});

// ------------------------------------------------------------------ faculty routes
const GPS_SLACK_M = 25; // most a check-in may be outside the area because of GPS error
function roomOut(r) {
  return { id: r.id, name: r.name, lat: r.lat, lng: r.lng, radiusM: r.radius_m, maxAccuracyM: r.max_accuracy_m, bssids: JSON.parse(r.bssids || '[]'),
    wifiCheck: !!r.wifi_check, fence: r.fence ? JSON.parse(r.fence) : null };
}

// A drawn classroom area: { type: 'polygon', points: [[lat, lng], ...] }. null = use the circle. undefined = not sent (keep it).
function fenceInput(fence, lat, lng) {
  if (fence === undefined || fence === null) return fence;
  const points = Array.isArray(fence?.points) ? fence.points.map((p) => (Array.isArray(p) ? [Number(p[0]), Number(p[1])] : [NaN, NaN])) : [];
  if (fence?.type !== 'polygon' || points.length < 3 || points.length > 40) throw bad('Draw the classroom area with 3 to 40 corners.');
  if (points.some(([a, b]) => !Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180)) throw bad('A corner of the area is not a valid location.');
  if (points.some(([a, b]) => sec.distanceMeters(a, b, lat, lng) > 2000)) throw bad('The area is too big: keep every corner within 2 km of the classroom.');
  const round = (x) => Math.round(x * 1e7) / 1e7;
  return { type: 'polygon', points: points.map(([a, b]) => [round(a), round(b)]) };
}

function roomInput(body) {
  const name = str(body.name, 60);
  const lat = Number(body.lat), lng = Number(body.lng);
  const radiusM = Number(body.radiusM ?? 40), maxAccuracyM = Number(body.maxAccuracyM ?? 50);
  if (!name) throw bad('Enter a classroom name.');
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) throw bad('Set the classroom location (tap "Use my current location").');
  if (!(radiusM >= 5 && radiusM <= 1000)) throw bad('Radius must be between 5 and 1000 metres.');
  if (!(maxAccuracyM >= 5 && maxAccuracyM <= 500)) throw bad('GPS accuracy limit must be between 5 and 500 metres.');
  const list = Array.isArray(body.bssids) ? body.bssids : [];
  const bssids = [...new Set(list.map(sec.normalizeBssid).filter((b) => /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(b) && b !== '02:00:00:00:00:00'))];
  // Wi-Fi check: on only when asked for. Not sent (the Android app): off for a new classroom, unchanged on an edit
  const wifiCheck = body.wifiCheck === undefined ? undefined : body.wifiCheck === true;
  if (wifiCheck && !bssids.length) throw bad('Add at least one Wi-Fi ID, or turn the Wi-Fi check off.');
  return { name, lat, lng, radiusM, maxAccuracyM, bssids, wifiCheck, fence: fenceInput(body.fence, lat, lng) };
}
const fenceText = (fence) => (fence ? JSON.stringify(fence) : null);

// The area for one session: { lat, lng, radiusM, fence } (fence = a drawn area or null). null = use the classroom's area.
function areaInput(a) {
  if (a === undefined || a === null) return null;
  const lat = Number(a.lat), lng = Number(a.lng), radiusM = Number(a.radiusM ?? 50);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) throw bad('Set the area for this session: tap "Use my location" or paste a map link.');
  if (!(radiusM >= 5 && radiusM <= 1000)) throw bad('Radius must be between 5 and 1000 metres.');
  return { lat, lng, radiusM, fence: fenceInput(a.fence, lat, lng) ?? null };
}

// A phone's position { lat, lng, accuracy }, or null if it is missing or not a real place
function pointInput(a) {
  if (!a || typeof a !== 'object') return null;
  const lat = Number(a.lat), lng = Number(a.lng), accuracy = Number(a.accuracy);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  return { lat, lng, accuracy: Number.isFinite(accuracy) && accuracy > 0 ? Math.round(accuracy) : null };
}

// A Google Maps link or coordinates -> { lat, lng }. Short links (maps.app.goo.gl) are opened on the server, Google hosts only.
const MAP_HOSTS = new Set(['maps.app.goo.gl', 'goo.gl', 'www.google.com', 'google.com', 'maps.google.com', 'www.google.co.in', 'maps.google.co.in']);
route('POST', '/api/faculty/map-link', 'faculty', async (req, body) => {
  const text = str(body.text, 2000);
  const direct = sec.coordsFromText(text);
  if (direct) return direct;
  let url;
  try { url = new URL(text); } catch { throw bad('Paste a Google Maps link, or coordinates like 13.0201, 80.1053.'); }
  for (let hop = 0; hop < 5; hop++) {
    if (url.protocol !== 'https:' || !MAP_HOSTS.has(url.hostname)) throw bad('Only Google Maps links can be opened.');
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Presenz)' } }).catch(() => null);
    if (!res) throw bad('Could not open the link. Copy the coordinates from Google Maps instead.');
    const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    res.body?.cancel().catch(() => {});
    if (!next) break;
    url = new URL(next, url);
    const found = sec.coordsFromText(url.href);
    if (found) return found;
  }
  throw bad('No location found in this link. In Google Maps, press and hold the spot, then copy the numbers shown (like 13.0201, 80.1053).');
});

route('GET', '/api/faculty/classrooms', 'faculty', () => ({ classrooms: db.prepare('SELECT * FROM classrooms ORDER BY name').all().map(roomOut) }));

route('POST', '/api/faculty/classrooms', 'faculty', (req, body, user) => {
  const r = roomInput(body);
  const res = db.prepare('INSERT INTO classrooms (name, lat, lng, radius_m, max_accuracy_m, bssids, created_by, fence, wifi_check, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(r.name, r.lat, r.lng, r.radiusM, r.maxAccuracyM, JSON.stringify(r.bssids), user.id, fenceText(r.fence), r.wifiCheck ? 1 : 0, sqlNow());
  return { classroom: roomOut(db.prepare('SELECT * FROM classrooms WHERE id = ?').get(Number(res.lastInsertRowid))) };
});

// Every faculty member can use a classroom, but only its creator can change or delete it
function assertOwnRoom(user, id) {
  const room = db.prepare('SELECT created_by FROM classrooms WHERE id = ?').get(id);
  if (!room) throw new HttpError(404, 'Classroom not found.');
  if (room.created_by !== null && room.created_by !== user.id) {
    const owner = getUser(room.created_by);
    throw new HttpError(403, `Only ${owner ? owner.name : 'its creator'} can change this classroom.`);
  }
}

route('PUT', '/api/faculty/classrooms/:id', 'faculty', (req, body, user, p) => {
  assertOwnRoom(user, Number(p.id));
  const r = roomInput(body);
  // Apps that do not send "fence" (the Android app) keep the drawn area as it is
  const res = r.fence === undefined
    ? db.prepare('UPDATE classrooms SET name = ?, lat = ?, lng = ?, radius_m = ?, max_accuracy_m = ?, bssids = ? WHERE id = ?')
      .run(r.name, r.lat, r.lng, r.radiusM, r.maxAccuracyM, JSON.stringify(r.bssids), Number(p.id))
    : db.prepare('UPDATE classrooms SET name = ?, lat = ?, lng = ?, radius_m = ?, max_accuracy_m = ?, bssids = ?, fence = ? WHERE id = ?')
      .run(r.name, r.lat, r.lng, r.radiusM, r.maxAccuracyM, JSON.stringify(r.bssids), fenceText(r.fence), Number(p.id));
  if (!res.changes) throw new HttpError(404, 'Classroom not found.');
  if (r.wifiCheck !== undefined) db.prepare('UPDATE classrooms SET wifi_check = ? WHERE id = ?').run(r.wifiCheck ? 1 : 0, Number(p.id));
  if (!r.bssids.length) db.prepare('UPDATE classrooms SET wifi_check = 0 WHERE id = ?').run(Number(p.id)); // nothing to check against
  return { classroom: roomOut(db.prepare('SELECT * FROM classrooms WHERE id = ?').get(Number(p.id))) };
});

route('DELETE', '/api/faculty/classrooms/:id', 'faculty', (req, body, user, p) => {
  assertOwnRoom(user, Number(p.id));
  if (db.prepare('SELECT 1 FROM sessions WHERE classroom_id = ? LIMIT 1').get(Number(p.id))) throw new HttpError(409, 'This classroom already has attendance sessions, so it cannot be deleted. You can edit it instead.');
  db.prepare('DELETE FROM classrooms WHERE id = ?').run(Number(p.id));
  return { ok: true };
});

// ---- Class-wise scoping: a faculty with a section sees ONLY students of that section ----
// facultySection(user) = 'L' for a class faculty, or null for a faculty without a section (sees all classes)
const facultySection = (user) => (user && user.role === 'faculty' && user.section ? user.section : null);
const scopeSection = (user, requested) => facultySection(user) || upper(requested || 'ALL') || 'ALL';
function assertStudentInScope(user, studentId) {
  const fs = facultySection(user);
  if (!fs) return;
  const st = db.prepare('SELECT section FROM users WHERE id = ?').get(studentId);
  if (!st || st.section !== fs) throw new HttpError(403, `This student is not in your class (${fs}).`);
}

route('GET', '/api/faculty/sections', 'faculty', (req, body, user) => ({
  sections: facultySection(user)
    ? [facultySection(user)]
    : db.prepare("SELECT DISTINCT section FROM users WHERE role = 'student' AND section != '' ORDER BY section").all().map((r) => r.section),
}));

// Students on approved OD on [date] who did not check in (not present, not in review): they are not expected in class
function onDutyOnly(date, section = null) {
  const sql = `SELECT COUNT(DISTINCT o.student_id) AS n FROM od_requests o JOIN users u ON u.id = o.student_id
    WHERE o.status = 'APPROVED' AND o.from_date <= ? AND o.to_date >= ?${section ? ' AND u.section = ?' : ''}
      AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.student_id = o.student_id AND a.date = ? AND a.status IN ('PRESENT', 'FLAGGED'))`;
  return db.prepare(sql).get(...[date, date, ...(section ? [section] : []), date]).n;
}

function sessionOut(s) {
  const room = db.prepare('SELECT name FROM classrooms WHERE id = ?').get(s.classroom_id);
  const counts = db.prepare("SELECT SUM(status = 'PRESENT') AS present, SUM(status = 'FLAGGED') AS flagged FROM attendance WHERE session_id = ?").get(s.id);
  const total = s.section === 'ALL'
    ? db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'student'").get().n
    : db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'student' AND section = ?").get(s.section).n;
  const onDuty = onDutyOnly(s.date, s.section === 'ALL' ? null : s.section);
  const w = windowStatus();
  return {
    id: s.id, date: s.date, classroomId: s.classroom_id, classroom: room ? room.name : '?', section: s.section,
    startedAt: localTime(s.started_at), endedAt: s.ended_at ? localTime(s.ended_at) : null,
    active: !s.ended_at && s.date === w.today && w.open,
    // OD students are not expected in class, so they are left out of the total
    present: counts.present || 0, flagged: counts.flagged || 0, onDuty: onDuty, totalStudents: total - onDuty,
    area: s.area ? JSON.parse(s.area) : null, // null = the classroom's saved area
    startedBy: getUser(s.faculty_id)?.name || '',
  };
}

route('GET', '/api/faculty/dashboard', 'faculty', (req, body, user) => {
  const w = windowStatus();
  const sessions = db.prepare('SELECT * FROM sessions WHERE faculty_id = ? AND date = ? ORDER BY started_at DESC').all(user.id, w.today).map(sessionOut);
  // The dashboard header shows "email · department"; add the class here so it is visible without an app update
  const shown = publicUser(user);
  shown.department = `${user.department}  ·  ${facultySection(user) ? 'Class: Section ' + facultySection(user) : 'All sections'}`;
  return {
    user: shown,
    window: w,
    sessions,
    counts: (() => {
      const fs = facultySection(user);
      const sec = fs ? ' AND u.section = ?' : '';
      const args = fs ? [fs] : [];
      return {
        students: db.prepare(`SELECT COUNT(*) AS n FROM users u WHERE u.role = 'student'${sec}`).get(...args).n,
        presentToday: db.prepare(`SELECT COUNT(*) AS n FROM attendance a JOIN users u ON u.id = a.student_id WHERE a.date = ? AND a.status = 'PRESENT'${sec}`).get(w.today, ...args).n,
        pendingFlags: db.prepare(`SELECT COUNT(*) AS n FROM attendance a JOIN users u ON u.id = a.student_id WHERE a.status = 'FLAGGED'${sec}`).get(...args).n,
        classrooms: db.prepare('SELECT COUNT(*) AS n FROM classrooms').get().n,
        pendingOd: db.prepare(`SELECT COUNT(*) AS n FROM od_requests o JOIN users u ON u.id = o.student_id WHERE o.status = 'PENDING'${sec}`).get(...args).n,
        odToday: db.prepare(`SELECT COUNT(DISTINCT o.student_id) AS n FROM od_requests o JOIN users u ON u.id = o.student_id
          WHERE o.status = 'APPROVED' AND o.from_date <= ? AND o.to_date >= ?${sec}`).get(w.today, w.today, ...args).n,
        onDutyOnly: onDutyOnly(w.today, fs), // on OD and not checked in: left out of today's class percentage
      };
    })(),
  };
});

route('POST', '/api/faculty/sessions', 'faculty', (req, body, user) => {
  const w = windowStatus();
  if (!w.open) throw new HttpError(409, `Sessions can be started only between ${w.start} and ${w.end}. Server time now: ${w.serverTime.slice(0, 5)}.`);
  const room = db.prepare('SELECT * FROM classrooms WHERE id = ?').get(Number(body.classroomId));
  if (!room) throw bad('Choose a classroom.');
  if (room.wifi_check && JSON.parse(room.bssids || '[]').length === 0) throw bad('Add at least one classroom Wi-Fi access point before starting, or turn the Wi-Fi check off.');
  const section = facultySection(user) || upper(body.section, 20) || 'ALL';
  const area = areaInput(body.area);
  const me = pointInput(body.facultyAt); // where the faculty member's phone is now, if it shared its location (for the report)
  const existing = db.prepare('SELECT * FROM sessions WHERE date = ? AND classroom_id = ? AND section = ? AND ended_at IS NULL').get(w.today, room.id, section);
  if (existing && existing.faculty_id !== user.id) {
    const owner = getUser(existing.faculty_id);
    throw new HttpError(409, `${owner ? owner.name : 'Another faculty member'} is already running a session for this classroom and section.`);
  }
  if (existing) {
    if (body.area !== undefined) db.prepare('UPDATE sessions SET area = ? WHERE id = ?').run(area ? JSON.stringify(area) : null, existing.id); // the area can be set again
    if (me && existing.faculty_lat === null) db.prepare('UPDATE sessions SET faculty_lat = ?, faculty_lng = ?, faculty_accuracy_m = ? WHERE id = ?').run(me.lat, me.lng, me.accuracy, existing.id);
    return { session: sessionOut(db.prepare('SELECT * FROM sessions WHERE id = ?').get(existing.id)), resumed: true };
  }
  const id = crypto.randomBytes(9).toString('base64url');
  db.prepare('INSERT INTO sessions (id, date, classroom_id, section, faculty_id, started_at, area, faculty_lat, faculty_lng, faculty_accuracy_m) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, w.today, room.id, section, user.id, nowIso(), area ? JSON.stringify(area) : null, me?.lat ?? null, me?.lng ?? null, me?.accuracy ?? null);
  return { session: sessionOut(db.prepare('SELECT * FROM sessions WHERE id = ?').get(id)), resumed: false };
});

function ownSession(user, id) {
  const s = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
  if (!s) throw new HttpError(404, 'Session not found.');
  if (s.faculty_id !== user.id) throw new HttpError(403, 'This session belongs to another faculty member.');
  return s;
}

route('GET', '/api/faculty/sessions/:id/qr', 'faculty', (req, body, user, p) => {
  const s = ownSession(user, p.id);
  const w = windowStatus();
  if (s.ended_at) throw new HttpError(409, 'Session has ended.');
  if (s.date !== w.today || !w.open) throw new HttpError(409, `Attendance window is closed (${w.start}-${w.end}).`);
  const q = sec.makeQrToken(s.id, s.classroom_id);
  return { token: q.token, secondsLeft: q.secondsLeft, refreshSeconds: config.qrWindowSeconds, window: w };
});

route('GET', '/api/faculty/sessions/:id/live', 'faculty', (req, body, user, p) => {
  const s = ownSession(user, p.id);
  const rows = db.prepare(`SELECT a.*, u.name, u.register_no FROM attendance a JOIN users u ON u.id = a.student_id WHERE a.session_id = ? ORDER BY a.marked_at DESC`).all(s.id);
  return {
    session: sessionOut(s),
    records: rows.map((r) => ({ id: r.id, name: r.name, registerNo: r.register_no, status: r.status, time: localTime(r.marked_at), reason: r.flag_reason })),
  };
});

route('POST', '/api/faculty/sessions/:id/end', 'faculty', (req, body, user, p) => {
  const s = ownSession(user, p.id);
  if (!s.ended_at) db.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run(nowIso(), s.id);
  return { session: sessionOut(db.prepare('SELECT * FROM sessions WHERE id = ?').get(s.id)) };
});

function studentsIn(section) {
  return section && section !== 'ALL'
    ? db.prepare("SELECT * FROM users WHERE role = 'student' AND section = ? ORDER BY register_no").all(section)
    : db.prepare("SELECT * FROM users WHERE role = 'student' ORDER BY section, register_no").all();
}

route('GET', '/api/faculty/attendance', 'faculty', (req, body, user, p, q) => {
  const date = q.get('date') || windowStatus().today;
  if (!isValidDate(date)) throw bad('Invalid date.');
  const section = scopeSection(user, q.get('section'));
  const students = studentsIn(section);
  const att = new Map(db.prepare(`SELECT a.*, c.name AS room, r.name AS reviewer FROM attendance a
    LEFT JOIN sessions s ON s.id = a.session_id LEFT JOIN classrooms c ON c.id = s.classroom_id LEFT JOIN users r ON r.id = a.reviewed_by
    WHERE a.date = ?`).all(date).map((a) => [a.student_id, a]));
  const od = approvedOd(date, date);
  const sessionSections = new Set(db.prepare('SELECT DISTINCT section FROM sessions WHERE date = ?').all(date).map((r) => r.section));
  const out = { date, section, sessionHeld: false, present: [], od: [], flagged: [], absent: [], rejected: [] };
  for (const st of students) {
    const held = sessionSections.has('ALL') || sessionSections.has(st.section);
    if (held) out.sessionHeld = true;
    const a = att.get(st.id);
    const o = odOn(od.get(st.id), date);
    const item = {
      id: st.id, attendanceId: a ? a.id : null, name: st.name, registerNo: st.register_no, section: st.section,
      time: a && a.method !== 'MANUAL' ? localTime(a.marked_at) : '', reason: a ? a.flag_reason : null, room: a?.room || '',
      manual: a?.method === 'MANUAL', markedBy: a?.method === 'MANUAL' ? a.reviewer || '' : '', held,
      place: o ? o.place : '', purpose: o ? o.purpose : '',
    };
    if (a && a.status === 'PRESENT') out.present.push(item);
    else if (a && a.status === 'FLAGGED') out.flagged.push(item);
    else if (o) out.od.push(item); // on duty: counted as attended
    else if (a && a.status === 'REJECTED') out.rejected.push(item);
    else if (held) out.absent.push(item);
  }
  return out;
});

// A faculty member marks a student present by hand (phone not working, no camera...). The report shows who did it.
route('POST', '/api/faculty/attendance/manual', 'faculty', (req, body, user) => {
  const st = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'student'").get(Number(body.studentId));
  if (!st) throw new HttpError(404, 'Student not found.');
  assertStudentInScope(user, st.id);
  const date = str(body.date, 10);
  if (!isValidDate(date) || date > windowStatus().today) throw bad('Choose a date up to today.');
  // the session for that day: one of this faculty member's if there is one, else the latest
  const s = db.prepare("SELECT * FROM sessions WHERE date = ? AND (section = ? OR section = 'ALL') ORDER BY faculty_id = ? DESC, started_at DESC LIMIT 1").get(date, st.section, user.id);
  if (!s) throw new HttpError(409, `No session was held for Section ${st.section} on ${fmtDate(date)}. Start a session first.`);
  const note = `Marked present by ${user.name}` + (str(body.note, 120) ? `: ${str(body.note, 120)}` : '');
  const existing = db.prepare('SELECT * FROM attendance WHERE student_id = ? AND date = ?').get(st.id, date);
  if (existing?.status === 'PRESENT') throw new HttpError(409, `${st.name} is already present on ${fmtDate(date)}.`);
  const now = nowIso();
  if (existing) { // a check-in that was flagged or rejected: its evidence is kept, only the result changes
    db.prepare("UPDATE attendance SET status = 'PRESENT', reviewed_by = ?, reviewed_at = ?, flag_reason = ? WHERE id = ?")
      .run(user.id, now, [existing.flag_reason, note].filter(Boolean).join('; '), existing.id);
  } else {
    try {
      db.prepare("INSERT INTO attendance (student_id, date, session_id, marked_at, status, method, flag_reason, reviewed_by, reviewed_at) VALUES (?, ?, ?, ?, 'PRESENT', 'MANUAL', ?, ?, ?)")
        .run(st.id, date, s.id, now, note, user.id, now);
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) throw new HttpError(409, `${st.name} has just checked in. Refresh the list.`);
      throw e;
    }
  }
  return { ok: true };
});

// Undo a mark made by hand (only those: a student's own check-in is never deleted)
route('DELETE', '/api/faculty/attendance/:id', 'faculty', (req, body, user, p) => {
  const a = db.prepare('SELECT * FROM attendance WHERE id = ?').get(Number(p.id));
  if (!a) throw new HttpError(404, 'Record not found.');
  assertStudentInScope(user, a.student_id);
  if (a.method !== 'MANUAL') throw new HttpError(409, "A student's own check-in cannot be removed. Reject it instead.");
  db.prepare('DELETE FROM attendance WHERE id = ?').run(a.id);
  return { ok: true };
});

route('GET', '/api/faculty/flags', 'faculty', (req, body, user) => {
  const fs = facultySection(user);
  const rows = db.prepare(`SELECT a.*, u.name, u.register_no, u.section, o.register_no AS other_reg, o.name AS other_name
    FROM attendance a JOIN users u ON u.id = a.student_id LEFT JOIN users o ON o.id = a.other_student_id
    WHERE a.status = 'FLAGGED'${fs ? ' AND u.section = ?' : ''} ORDER BY a.date DESC, a.marked_at DESC`).all(...(fs ? [fs] : []));
  return {
    flags: rows.map((r) => ({ attendanceId: r.id, date: r.date, time: localTime(r.marked_at), name: r.name, registerNo: r.register_no, section: r.section, reason: r.flag_reason, otherRegisterNo: r.other_reg, otherName: r.other_name })),
  };
});

route('POST', '/api/faculty/flags/:id', 'faculty', (req, body, user, p) => {
  const decision = body.decision === 'approve' ? 'PRESENT' : body.decision === 'reject' ? 'REJECTED' : null;
  if (!decision) throw bad('Decision must be approve or reject.');
  const flagged = db.prepare('SELECT student_id FROM attendance WHERE id = ?').get(Number(p.id));
  if (flagged) assertStudentInScope(user, flagged.student_id);
  const r = db.prepare("UPDATE attendance SET status = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ? AND status = 'FLAGGED'").run(decision, user.id, nowIso(), Number(p.id));
  if (!r.changes) throw new HttpError(404, 'Flag not found or already reviewed.');
  return { ok: true, status: decision };
});

// ---- On duty (OD) for faculty ----
route('GET', '/api/faculty/od', 'faculty', (req, body, user) => {
  const fs = facultySection(user);
  const rows = db.prepare(`${OD_SELECT}${fs ? ' WHERE u.section = ?' : ''} ORDER BY o.status = 'PENDING' DESC, o.from_date DESC, o.id DESC LIMIT 300`).all(...(fs ? [fs] : []));
  return { requests: rows.map(odOut) };
});

route('POST', '/api/faculty/od/:id', 'faculty', (req, body, user, p) => {
  const decision = body.decision === 'approve' ? 'APPROVED' : body.decision === 'reject' ? 'REJECTED' : null;
  if (!decision) throw bad('Decision must be approve or reject.');
  const o = db.prepare('SELECT * FROM od_requests WHERE id = ?').get(Number(p.id));
  if (!o) throw new HttpError(404, 'OD request not found.');
  assertStudentInScope(user, o.student_id);
  if (decision === 'APPROVED' && o.status === 'REJECTED') {
    const clash = odClash(o.student_id, o.from_date, o.to_date, o.id);
    if (clash) throw new HttpError(409, `This student already has an OD for ${odRange(clash)}.`);
  }
  db.prepare('UPDATE od_requests SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?').run(decision, user.id, nowIso(), o.id);
  return { ok: true, status: decision };
});

// A faculty member gives OD to one or more students (approved at once). All or nothing, so a typo is never half-saved.
route('POST', '/api/faculty/od', 'faculty', (req, body, user) => {
  const o = odInput(body);
  const list = Array.isArray(body.registerNos) ? body.registerNos : String(body.registerNos ?? '').split(/[\s,;]+/);
  const wanted = [...new Set(list.map((x) => upper(x, 20)).filter(Boolean))];
  if (!wanted.length) throw bad('Enter at least one register number.');
  if (wanted.length > 200) throw bad('Give OD to at most 200 students at a time.');
  const fs = facultySection(user);
  const students = [], missing = [], clashes = [];
  for (const reg of wanted) {
    const st = db.prepare("SELECT * FROM users WHERE role = 'student' AND register_no = ?").get(reg);
    if (!st || (fs && st.section !== fs)) { missing.push(reg); continue; }
    const clash = odClash(st.id, o.from, o.to);
    if (clash) clashes.push(`${reg} (${odRange(clash)}, ${clash.status === 'PENDING' ? 'waiting: approve it in the list' : 'approved'})`);
    else students.push(st);
  }
  if (missing.length) throw bad(`No student${fs ? ` in Section ${fs}` : ''} with register number ${missing.join(', ')}. Nothing was saved.`);
  if (clashes.length) throw new HttpError(409, `Already has OD on these days: ${clashes.join('; ')}. Nothing was saved.`);
  const now = nowIso();
  const add = db.prepare("INSERT INTO od_requests (student_id, from_date, to_date, place, purpose, status, requested_by, requested_at, decided_by, decided_at) VALUES (?, ?, ?, ?, ?, 'APPROVED', ?, ?, ?, ?)");
  db.exec('BEGIN');
  try {
    for (const st of students) add.run(st.id, o.from, o.to, o.place, o.purpose, user.id, now, user.id, now);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { ok: true, count: students.length };
});

function workingDaysBySection() {
  const map = new Map();
  for (const r of db.prepare('SELECT DISTINCT date, section FROM sessions').all()) {
    if (!map.has(r.section)) map.set(r.section, new Set());
    map.get(r.section).add(r.date);
  }
  return map;
}

route('GET', '/api/faculty/students', 'faculty', (req, body, user, p, q) => {
  const section = scopeSection(user, q.get('section'));
  const classDays = workingDaysBySection();
  const present = presentDates();
  const od = approvedOd();
  // Accounts that share one face (enrolled before duplicates were refused): the faculty can reset the wrong one
  const faces = enrolledFaces();
  const twins = new Map();
  for (let i = 0; i < faces.length; i++) {
    for (let j = i + 1; j < faces.length; j++) {
      if (sec.cosine(faces[i].vec, faces[j].vec) < config.faceThreshold) continue;
      for (const [a, b] of [[faces[i], faces[j]], [faces[j], faces[i]]]) twins.set(a.id, [...(twins.get(a.id) || []), b.registerNo]);
    }
  }
  // Accounts used on one phone in the last SHARED_PHONE_DAYS days
  const since = new Date(Date.now() - SHARED_PHONE_DAYS * 86400000).toISOString();
  const phones = new Map();
  for (const r of db.prepare(`SELECT a.user_id AS id, u.register_no AS other FROM device_uses a JOIN device_uses b ON b.device_hash = a.device_hash AND b.user_id != a.user_id
    JOIN users u ON u.id = b.user_id WHERE a.last_at >= ? AND b.last_at >= ? AND u.role = 'student'`).all(since, since)) {
    const list = phones.get(r.id) || [];
    if (!list.includes(r.other)) list.push(r.other);
    phones.set(r.id, list);
  }
  const students = studentsIn(section).map((st) => ({
    id: st.id, name: st.name, registerNo: st.register_no, department: st.department, section: st.section, faceEnrolled: !!st.face_enc, sameFaceAs: twins.get(st.id) || [],
    samePhoneAs: phones.get(st.id) || [],
    ...attendanceSummary(st, classDays, present, od), // present, od, attended, workingDays, absent, percent
  }));
  return { section, students };
});

route('POST', '/api/faculty/students/:id/reset-face', 'faculty', (req, body, user, p) => {
  assertStudentInScope(user, Number(p.id));
  const r = db.prepare("UPDATE users SET face_enc = NULL, face_enrolled_at = NULL WHERE id = ? AND role = 'student'").run(Number(p.id));
  if (!r.changes) throw new HttpError(404, 'Student not found.');
  return { ok: true };
});

// A student forgot the password: the faculty gets a new one to tell the student. Phones logged in to the account are logged out.
route('POST', '/api/faculty/students/:id/reset-password', 'faculty', (req, body, user, p) => {
  assertStudentInScope(user, Number(p.id));
  const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ'; // no I, L, O (they look like 1 and 0)
  const password = Array.from({ length: 3 }, () => letters[crypto.randomInt(letters.length)]).join('') + String(crypto.randomInt(1000, 10000));
  const r = db.prepare("UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ? AND role = 'student'").run(sec.hashPassword(password), Number(p.id));
  if (!r.changes) throw new HttpError(404, 'Student not found.');
  return { ok: true, password };
});

// ---- Excel export ----
const timeOf = (iso) => (iso ? localTime(iso).slice(0, 5) : '');
const stampOf = (iso) => { if (!iso) return ''; const l = localParts(new Date(iso)); return `${fmtDate(l.date)} ${l.time.slice(0, 5)}`; };
const metresText = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);
// A cell that opens Google Maps at a point. The link and its text are built only from numbers, never from typed text.
function mapCell(lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { v: '', s: S.text };
  const at = `${lat.toFixed(6)},${lng.toFixed(6)}`;
  return { f: `HYPERLINK("https://www.google.com/maps?q=${at}","${at.replace(',', ', ')}")`, v: at.replace(',', ', '), s: S.link };
}
const SESSION_SELECT = `SELECT s.*, c.name AS room, c.lat AS room_lat, c.lng AS room_lng, c.radius_m AS room_radius, c.fence AS room_fence,
    f.name AS faculty_name, f.email AS faculty_email
  FROM sessions s JOIN classrooms c ON c.id = s.classroom_id LEFT JOIN users f ON f.id = s.faculty_id`;
// The area students had to be in: the one set when the session started, else the classroom's saved area
function sessionPlace(s) {
  const area = s.area ? JSON.parse(s.area) : null;
  const place = area
    ? { lat: area.lat, lng: area.lng, radius_m: area.radiusM, fence: area.fence ? JSON.stringify(area.fence) : null }
    : { lat: s.room_lat, lng: s.room_lng, radius_m: s.room_radius, fence: s.room_fence };
  const fence = place.fence ? JSON.parse(place.fence) : null;
  return {
    place,
    kind: area ? 'Set at session start' : 'Classroom saved area',
    shape: fence ? `Drawn area, ${fence.points.length} corners` : `Circle, ${Math.round(place.radius_m)} m radius`,
  };
}

function buildReport(from, to, section, facultyName) {
  const { colName } = require('./src/xlsx');
  const one = section !== 'ALL';
  const students = studentsIn(section);
  const sessions = db.prepare(`${SESSION_SELECT} WHERE s.date BETWEEN ? AND ?${one ? " AND (s.section = ? OR s.section = 'ALL')" : ''} ORDER BY s.date, s.started_at`)
    .all(from, to, ...(one ? [section] : []));
  const sessionById = new Map(sessions.map((s) => [s.id, s]));
  const sessionOf = (a) => sessionById.get(a.session_id) || db.prepare(`${SESSION_SELECT} WHERE s.id = ?`).get(a.session_id) || null;
  const dates = [...new Set(sessions.map((s) => s.date))].sort();
  const heldOn = new Map(); // date -> the sessions held that day
  for (const s of sessions) { if (!heldOn.has(s.date)) heldOn.set(s.date, []); heldOn.get(s.date).push(s); }
  const att = db.prepare(`SELECT a.*, u.name, u.register_no, u.section AS u_section, r.name AS reviewer
      FROM attendance a JOIN users u ON u.id = a.student_id LEFT JOIN users r ON r.id = a.reviewed_by
      WHERE a.date BETWEEN ? AND ? ORDER BY a.date, a.marked_at`).all(from, to);
  const key = (id, d) => id + '|' + d;
  const attMap = new Map(att.map((a) => [key(a.student_id, a.date), a]));
  const od = approvedOd(from, to);

  // One student on one day: null (no class for the section that day, or not signed up yet), or what happened.
  // P = present, OD = on duty (approved OD, no check-in), F = check-in waiting for review, A = absent (or check-in rejected)
  function day(st, d) {
    const held = (heldOn.get(d) || []).filter((s) => s.section === 'ALL' || s.section === st.section);
    if (!held.length || d < signupDate(st)) return null;
    const a = attMap.get(key(st.id, d));
    const o = a?.status === 'PRESENT' ? null : odOn(od.get(st.id), d);
    return { code: a?.status === 'PRESENT' ? 'P' : o ? 'OD' : a?.status === 'FLAGGED' ? 'F' : 'A', a, o, held };
  }
  const look = { P: S.present, OD: S.od, F: S.flagged, A: S.absent };
  const head = (list) => list.map((h) => ({ v: h, s: S.header }));
  const t = (v) => ({ v: v ?? '', s: S.text });
  const c = (v) => ({ v: v ?? '', s: S.center });
  const now = localNow();

  // 1. Summary: one row per student, one column per class day
  const header = ['S.No', 'Register No', 'Name', 'Section', ...dates.map(fmtDate), 'Present', 'OD', 'Attended', 'Working Days', 'Attendance %', 'Status'];
  const lastCol = header.length - 1;
  const rows = [
    [{ v: 'Attendance Report - Presenz', s: S.title }],
    [null, { v: 'Section:', s: S.bold }, one ? section : 'All sections'],
    [null, { v: 'Period:', s: S.bold }, `${fmtDate(from)} to ${fmtDate(to)}`],
    [null, { v: 'Generated:', s: S.bold }, `${fmtDate(now.date)} ${now.time.slice(0, 5)} by ${facultyName}`],
    [null, { v: 'Legend:', s: S.bold }, 'P = Present in class (at academics),  OD = On duty (counted as attended),  A = Absent,  F = Flagged (waiting for review),  - = No class'],
    [null, { v: 'Attendance %:', s: S.bold }, '(Present + OD) / Working days. Below 75% is shown in red. See the other sheets for times, places and who ran each session.'],
    [],
    head(header),
  ];
  students.forEach((st, i) => {
    let present = 0, onDuty = 0, working = 0;
    const cells = dates.map((d) => {
      const x = day(st, d);
      if (!x) return c('-');
      working++;
      if (x.code === 'P') present++;
      if (x.code === 'OD') onDuty++;
      return { v: x.code, s: look[x.code] };
    });
    const percent = working ? Math.round(((present + onDuty) / working) * 1000) / 10 : 0;
    const low = working > 0 && percent < 75;
    rows.push([
      c(i + 1), t(st.register_no), t(st.name), c(st.section), ...cells,
      c(present), c(onDuty), c(present + onDuty), c(working),
      { v: percent, s: low ? S.low : S.number1 }, working ? { v: low ? 'Below 75%' : 'OK', s: low ? S.absent : S.present } : c(''),
    ]);
  });
  if (!students.length) rows.push([t('No students found for this section.')]);

  // 2. Day-wise: where each student was on each class day (at academics in which classroom, or on duty where)
  const span = (s) => `${timeOf(s.started_at)} - ${s.ended_at ? timeOf(s.ended_at) : 'not ended'}`;
  const join = (list, f) => [...new Set(list.map(f).filter(Boolean))].join('; ');
  const dayRows = [
    [{ v: 'Day-wise: where each student was on each class day', s: S.title }],
    [],
    head(['Date', 'Day', 'Register No', 'Name', 'Section', 'Status', 'At', 'Where', 'Check-in time', 'Classroom (QR)', 'Session by', 'Session time', 'How it was marked', 'OD purpose', 'Note']),
  ];
  for (const d of dates) {
    for (const st of students) {
      const x = day(st, d);
      if (!x) continue;
      const { a, o } = x;
      const s = a ? sessionOf(a) : null;
      const shown = s ? [s] : x.held; // the session the student checked in to, else the classes held that day
      const status = { P: 'Present', OD: 'On duty', F: 'In review', A: a?.status === 'REJECTED' ? 'Absent (check-in rejected)' : 'Absent' }[x.code];
      const how = x.code === 'OD' ? `OD approved by ${o.decided_name || 'faculty'}`
        : !a ? ''
          : a.method === 'MANUAL' ? `Marked by ${a.reviewer || 'faculty'} on ${stampOf(a.reviewed_at)}`
            : a.reviewed_by ? `QR check-in, ${a.status === 'REJECTED' ? 'rejected' : 'approved'} by ${a.reviewer || 'faculty'}` : 'QR check-in';
      dayRows.push([
        c(fmtDate(d)), c(weekday(d)), t(st.register_no), t(st.name), c(st.section),
        { v: status, s: look[x.code] }, c(x.code === 'P' ? 'Academics' : x.code === 'OD' ? 'OD' : ''),
        t(x.code === 'OD' ? o.place : (x.code === 'P' || x.code === 'F') && s ? s.room : ''),
        c(a && a.method !== 'MANUAL' && x.code !== 'OD' ? timeOf(a.marked_at) : ''),
        t(join(shown, (y) => y.room)), t(join(shown, (y) => y.faculty_name)), c(join(shown, span)),
        t(how), t(x.code === 'OD' ? o.purpose : ''), t(a?.flag_reason || ''),
      ]);
    }
  }
  if (dayRows.length === 3) dayRows.push([t('No class days in this period.')]);

  // 3. Check-ins: every attendance record, with the student's location and the session's area
  const logRows = [
    [{ v: 'Check-ins: every attendance record, with locations', s: S.title }],
    [],
    head(['Date', 'Day', 'Check-in time', 'Register No', 'Name', 'Section', 'Status', 'How', 'Classroom (QR)', 'Session by', 'Session start', 'Session end',
      'Class area', 'Class area centre (map)', 'Student location (map)', 'Distance from centre (m)', 'Inside the area?', 'GPS accuracy (m)', 'Wi-Fi BSSID', 'Face score', 'Reviewed by', 'Note']),
  ];
  for (const a of att) {
    if (one && a.u_section !== section) continue;
    const s = sessionOf(a);
    const pl = s ? sessionPlace(s) : null;
    const point = Number.isFinite(a.lat) && Number.isFinite(a.lng);
    const outside = pl && point ? sec.outsideRoom(a.lat, a.lng, pl.place) : null;
    const inside = outside === null ? '' : outside === 0 ? 'Yes'
      : outside <= Math.min(a.accuracy_m || 0, GPS_SLACK_M) ? `${metresText(outside)} outside (within GPS error)` : `${metresText(outside)} outside`;
    logRows.push([
      c(fmtDate(a.date)), c(weekday(a.date)), c(a.method === 'MANUAL' ? '' : timeOf(a.marked_at)), t(a.register_no), t(a.name), c(a.u_section),
      { v: a.status, s: a.status === 'PRESENT' ? S.present : a.status === 'FLAGGED' ? S.flagged : S.absent },
      t(a.method === 'MANUAL' ? `Marked by ${a.reviewer || 'faculty'} on ${stampOf(a.reviewed_at)}` : 'QR check-in'),
      t(s?.room), t(s?.faculty_name), c(s ? timeOf(s.started_at) : ''), c(s ? (s.ended_at ? timeOf(s.ended_at) : 'not ended') : ''),
      t(pl ? `${pl.kind}: ${pl.shape}` : ''), pl ? mapCell(pl.place.lat, pl.place.lng) : t(''), point ? mapCell(a.lat, a.lng) : t(''),
      c(a.distance_m), c(inside), c(a.accuracy_m), t(a.bssid), c(a.face_score), t(a.method === 'MANUAL' ? '' : a.reviewer), t(a.flag_reason || ''),
    ]);
  }
  if (logRows.length === 3) logRows.push([t('No check-ins in this period.')]);

  // 4. Sessions: who started each session, from where, for which classroom, and when
  const sizes = new Map();
  const studentsFor = (s) => {
    if (!sizes.has(s)) sizes.set(s, s === 'ALL' ? db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'student'").get().n
      : db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'student' AND section = ?").get(s).n);
    return sizes.get(s);
  };
  const sessRows = [
    [{ v: 'Sessions: who started each attendance session, where and when', s: S.title }],
    [],
    head(['Date', 'Day', 'Classroom (QR)', 'Section', 'Started by', 'Faculty email', 'Start time', 'End time', 'Duration (min)', 'Class area', 'Area shape',
      'Class area centre (map)', 'Faculty location at start (map)', 'Faculty GPS accuracy (m)', 'Faculty distance from class area', 'Present', 'In review', 'Students']),
  ];
  for (const s of sessions) {
    const pl = sessionPlace(s);
    const n = db.prepare("SELECT SUM(status = 'PRESENT') AS present, SUM(status = 'FLAGGED') AS flagged FROM attendance WHERE session_id = ?").get(s.id);
    const me = Number.isFinite(s.faculty_lat) && Number.isFinite(s.faculty_lng);
    const away = me ? sec.outsideRoom(s.faculty_lat, s.faculty_lng, pl.place) : null;
    sessRows.push([
      c(fmtDate(s.date)), c(weekday(s.date)), t(s.room), c(s.section === 'ALL' ? 'All' : s.section), t(s.faculty_name), t(s.faculty_email),
      c(timeOf(s.started_at)), c(s.ended_at ? timeOf(s.ended_at) : 'Not ended'),
      c(s.ended_at ? Math.max(0, Math.round((Date.parse(s.ended_at) - Date.parse(s.started_at)) / 60000)) : ''),
      t(pl.kind), t(pl.shape), mapCell(pl.place.lat, pl.place.lng), me ? mapCell(s.faculty_lat, s.faculty_lng) : t('Not shared'), c(s.faculty_accuracy_m),
      c(away === null ? '' : away === 0 ? 'Inside the area' : `${metresText(away)} outside`), c(n.present || 0), c(n.flagged || 0), c(studentsFor(s.section)),
    ]);
  }
  if (!sessions.length) sessRows.push([t('No sessions in this period.')]);

  // 5. On duty: every OD request that touches the period
  const odList = db.prepare(`${OD_SELECT} WHERE o.from_date <= ? AND o.to_date >= ?${one ? ' AND u.section = ?' : ''} ORDER BY o.from_date, u.register_no`)
    .all(to, from, ...(one ? [section] : [])).map(odOut);
  const odRows = [
    [{ v: 'On duty (OD): approved OD days count as attended', s: S.title }],
    [],
    head(['Register No', 'Name', 'Section', 'From', 'To', 'Days', 'Where', 'Purpose', 'Status', 'Requested by', 'Requested on', 'Decided by', 'Decided on']),
  ];
  for (const o of odList) {
    odRows.push([
      t(o.registerNo), t(o.name), c(o.section), c(fmtDate(o.from)), c(fmtDate(o.to)), c(o.days), t(o.place), t(o.purpose),
      { v: { PENDING: 'Waiting', APPROVED: 'Approved', REJECTED: 'Rejected' }[o.status], s: { PENDING: S.flagged, APPROVED: S.od, REJECTED: S.absent }[o.status] },
      t(o.requestedBy), c(stampOf(o.requestedAt)), t(o.decidedBy), c(stampOf(o.decidedAt)),
    ]);
  }
  if (!odList.length) odRows.push([t('No OD in this period.')]);

  return buildXlsx([
    { name: 'Summary', rows, cols: [6, 14, 26, 9, ...dates.map(() => 10), 9, 7, 10, 10, 13, 12], freeze: { row: 8, col: 4 }, merges: [`A1:${colName(Math.max(lastCol, 8))}1`] },
    { name: 'Day-wise', rows: dayRows, cols: [11, 6, 14, 24, 9, 14, 11, 24, 12, 18, 20, 16, 34, 24, 34], freeze: { row: 3, col: 0 }, merges: ['A1:O1'] },
    { name: 'Check-ins', rows: logRows, cols: [11, 6, 12, 14, 24, 9, 11, 30, 18, 20, 12, 12, 34, 24, 24, 12, 26, 12, 20, 10, 18, 36], freeze: { row: 3, col: 0 }, merges: ['A1:V1'] },
    { name: 'Sessions', rows: sessRows, cols: [11, 6, 18, 9, 20, 26, 11, 11, 11, 20, 26, 24, 24, 12, 18, 9, 10, 10], freeze: { row: 3, col: 0 }, merges: ['A1:R1'] },
    { name: 'On duty', rows: odRows, cols: [14, 24, 9, 11, 11, 7, 28, 30, 11, 20, 16, 20, 16], freeze: { row: 3, col: 0 }, merges: ['A1:M1'] },
  ]);
}

route('GET', '/api/faculty/export', 'faculty', (req, body, user, p, q, res) => {
  const today = windowStatus().today;
  const to = q.get('to') || today;
  const from = q.get('from') || addDays(to, -30);
  if (!isValidDate(from) || !isValidDate(to) || from > to) throw bad('Choose a valid date range.');
  if ((Date.parse(to) - Date.parse(from)) / 86400000 > 366) throw bad('Date range can be at most one year.');
  const section = scopeSection(user, q.get('section'));
  const buf = buildReport(from, to, section, user.name);
  const fullName = `Attendance_${section}_${from}_to_${to}.xlsx`;
  const fileName = fullName.replace(/[^A-Za-z0-9._-]/g, '_'); // HTTP headers allow only plain characters
  const utf8Name = encodeURIComponent(fullName.replace(/[^\p{L}\p{M}\p{N}._-]/gu, '_'));
  res.writeHead(200, {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="${fileName}"; filename*=UTF-8''${utf8Name}`,
    'Content-Length': buf.length,
    'X-File-Name': fileName,
    'Cache-Control': 'no-store',
  });
  res.end(buf);
  return undefined; // response already sent
});

// ------------------------------------------------------------------ server
const server = http.createServer(async (req, res) => {
  const started = Date.now();
  let pathname = '(invalid URL)';
  try {
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { throw bad('Invalid URL'); }
    pathname = url.pathname;
    if (await serveStatic(req, res, pathname)) return;
    const r = routes.find((x) => x.method === req.method && x.regex.test(url.pathname));
    if (!r) throw new HttpError(404, 'Not found');
    const m = r.regex.exec(url.pathname);
    const params = {};
    r.keys.forEach((k, i) => {
      try { params[k] = decodeURIComponent(m[i + 1]); } catch { throw bad('Invalid URL'); }
    });
    const user = r.role ? authenticate(req, r.role === 'any' ? null : r.role) : null;
    const body = req.method === 'POST' || req.method === 'PUT' ? await readJson(req) : {};
    const result = await r.handler(req, body, user, params, url.searchParams, res);
    if (result !== undefined) sendJson(res, 200, result);
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    if (!res.headersSent) sendJson(res, status, { error: status === 500 ? 'Server error. Please try again.' : e.message });
  } finally {
    console.log(`${new Date().toISOString()} ${req.method} ${pathname} ${res.statusCode} ${Date.now() - started}ms`);
  }
});

function start() {
  return server.listen(config.port, '0.0.0.0', () => {
    const w = windowStatus();
    console.log('\n  Smart Attendance API is running');
    console.log(`  Local:    http://localhost:${config.port}`);
    for (const list of Object.values(os.networkInterfaces())) {
      for (const n of list || []) if (n.family === 'IPv4' && !n.internal) console.log(`  Network:  http://${n.address}:${config.port}   <- use this in the app (same Wi-Fi)`);
    }
    console.log(`  Attendance window: ${w.start} - ${w.end} (${w.timeZone}). Server time now: ${w.today} ${w.serverTime}`);
    console.log(`  Faculty signup code: ${config.facultyCodeGenerated ? 'random code saved in ' + path.join(config.dataDir, 'secrets.json') : 'taken from FACULTY_SIGNUP_CODE'}\n`);
  });
}
server.start = start; // used by cloud.js

if (require.main === module) start();

module.exports = server;
