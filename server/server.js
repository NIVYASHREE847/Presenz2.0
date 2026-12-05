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

// ------------------------------------------------------------------ router
const routes = [];
function route(method, path, role, handler) {
  const keys = [];
  const regex = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
  routes.push({ method, regex, keys, role, handler });
}

function authenticate(req, role) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  const payload = sec.verifyToken(token);
  if (!payload) throw new HttpError(401, 'Please log in again.');
  const user = getUser(payload.uid);
  if (!user) throw new HttpError(401, 'Account not found. Please sign up again.');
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
route('GET', '/api/health', null, () => ({ ok: true, app: 'Smart Attendance API', window: windowStatus() }));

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
  const r = db.prepare(`INSERT INTO users (role, name, register_no, department, section, password_hash, face_enc, face_enrolled_at, device_hash)
    VALUES ('student', ?, ?, ?, ?, ?, ?, ?, ?)`).run(name, registerNo, department, section, sec.hashPassword(password), sec.encryptEmbedding(face), nowIso(), str(body.deviceHash, 128));
  const user = getUser(Number(r.lastInsertRowid));
  return { token: sec.signToken({ uid: user.id, role: user.role, tv: user.token_version }), user: publicUser(user) };
});

route('POST', '/api/auth/signup/faculty', null, async (req, body) => {
  const name = str(body.name, 80);
  const email = str(body.email, 120).toLowerCase();
  const department = upper(body.department, 40);
  const section = upper(body.section, 20) === 'ALL' ? '' : upper(body.section, 20); // the class this faculty handles ('' = all classes)
  const password = String(body.password || '');
  const codeKey = `code|${req.socket.remoteAddress}`;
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
  const r = db.prepare(`INSERT INTO users (role, name, email, department, section, password_hash, device_hash) VALUES ('faculty', ?, ?, ?, ?, ?, ?)`)
    .run(name, email, department, section, sec.hashPassword(password), str(body.deviceHash, 128));
  const user = getUser(Number(r.lastInsertRowid));
  return { token: sec.signToken({ uid: user.id, role: user.role, tv: user.token_version }), user: publicUser(user) };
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
  return { token: sec.signToken({ uid: user.id, role: user.role, tv: user.token_version }), user: publicUser(user) };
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
  const from = signupDate(user);
  const workingDays = db.prepare('SELECT COUNT(DISTINCT date) AS n FROM sessions WHERE (section = ? OR section = \'ALL\') AND date >= ?').get(user.section, from).n;
  const present = db.prepare("SELECT COUNT(*) AS n FROM attendance WHERE student_id = ? AND status = 'PRESENT'").get(user.id).n;
  const percent = workingDays ? Math.round((present / workingDays) * 1000) / 10 : 0;
  return { present, workingDays, absent: Math.max(0, workingDays - present), percent };
}

route('GET', '/api/student/dashboard', 'student', (req, body, user) => {
  const w = windowStatus();
  const today = db.prepare('SELECT * FROM attendance WHERE student_id = ? AND date = ?').get(user.id, w.today);
  const dates = db.prepare(`SELECT DISTINCT date FROM sessions WHERE (section = ? OR section = 'ALL') AND date >= ? ORDER BY date DESC LIMIT 30`).all(user.section, signupDate(user)).map((r) => r.date);
  const rows = db.prepare('SELECT date, status, marked_at FROM attendance WHERE student_id = ? ORDER BY date DESC LIMIT 60').all(user.id);
  const byDate = new Map(rows.map((r) => [r.date, r]));
  const history = dates.map((d) => {
    const a = byDate.get(d);
    return { date: d, status: a ? a.status : 'ABSENT', time: a ? localTime(a.marked_at) : '' };
  });
  return {
    user: publicUser(user),
    window: w,
    webCheckin: true, // the server decides per classroom (Wi-Fi check off, or ALLOW_NO_WIFI)
    today: today ? { marked: true, status: today.status, time: localTime(today.marked_at) } : { marked: false },
    stats: studentStats(user),
    history,
  };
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
    if (other) { status = 'FLAGGED'; otherId = other.student_id; flagReason = `Same phone already used today by ${other.register_no}`; }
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
  const res = db.prepare('INSERT INTO classrooms (name, lat, lng, radius_m, max_accuracy_m, bssids, created_by, fence, wifi_check) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(r.name, r.lat, r.lng, r.radiusM, r.maxAccuracyM, JSON.stringify(r.bssids), user.id, fenceText(r.fence), r.wifiCheck ? 1 : 0);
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

function sessionOut(s) {
  const room = db.prepare('SELECT name FROM classrooms WHERE id = ?').get(s.classroom_id);
  const counts = db.prepare("SELECT SUM(status = 'PRESENT') AS present, SUM(status = 'FLAGGED') AS flagged FROM attendance WHERE session_id = ?").get(s.id);
  const total = s.section === 'ALL'
    ? db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'student'").get().n
    : db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'student' AND section = ?").get(s.section).n;
  const w = windowStatus();
  return {
    id: s.id, date: s.date, classroomId: s.classroom_id, classroom: room ? room.name : '?', section: s.section,
    startedAt: localTime(s.started_at), endedAt: s.ended_at ? localTime(s.ended_at) : null,
    active: !s.ended_at && s.date === w.today && w.open,
    present: counts.present || 0, flagged: counts.flagged || 0, totalStudents: total,
    area: s.area ? JSON.parse(s.area) : null, // null = the classroom's saved area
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
  const existing = db.prepare('SELECT * FROM sessions WHERE date = ? AND classroom_id = ? AND section = ? AND ended_at IS NULL').get(w.today, room.id, section);
  if (existing && existing.faculty_id !== user.id) {
    const owner = getUser(existing.faculty_id);
    throw new HttpError(409, `${owner ? owner.name : 'Another faculty member'} is already running a session for this classroom and section.`);
  }
  if (existing) {
    if (body.area !== undefined) db.prepare('UPDATE sessions SET area = ? WHERE id = ?').run(area ? JSON.stringify(area) : null, existing.id); // the area can be set again
    return { session: sessionOut(db.prepare('SELECT * FROM sessions WHERE id = ?').get(existing.id)), resumed: true };
  }
  const id = crypto.randomBytes(9).toString('base64url');
  db.prepare('INSERT INTO sessions (id, date, classroom_id, section, faculty_id, started_at, area) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, w.today, room.id, section, user.id, nowIso(), area ? JSON.stringify(area) : null);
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
  const att = new Map(db.prepare('SELECT * FROM attendance WHERE date = ?').all(date).map((a) => [a.student_id, a]));
  const sessionSections = new Set(db.prepare('SELECT DISTINCT section FROM sessions WHERE date = ?').all(date).map((r) => r.section));
  const out = { date, section, sessionHeld: false, present: [], flagged: [], absent: [], rejected: [] };
  for (const st of students) {
    const held = sessionSections.has('ALL') || sessionSections.has(st.section);
    if (held) out.sessionHeld = true;
    const a = att.get(st.id);
    const item = { id: st.id, attendanceId: a ? a.id : null, name: st.name, registerNo: st.register_no, section: st.section, time: a ? localTime(a.marked_at) : '', reason: a ? a.flag_reason : null };
    if (a && a.status === 'PRESENT') out.present.push(item);
    else if (a && a.status === 'FLAGGED') out.flagged.push(item);
    else if (a && a.status === 'REJECTED') out.rejected.push(item);
    else if (held) out.absent.push(item);
  }
  return out;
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
  const wd = workingDaysBySection();
  const presentCounts = new Map(db.prepare("SELECT student_id, COUNT(*) AS n FROM attendance WHERE status = 'PRESENT' GROUP BY student_id").all().map((r) => [r.student_id, r.n]));
  // Accounts that share one face (enrolled before duplicates were refused): the faculty can reset the wrong one
  const faces = enrolledFaces();
  const twins = new Map();
  for (let i = 0; i < faces.length; i++) {
    for (let j = i + 1; j < faces.length; j++) {
      if (sec.cosine(faces[i].vec, faces[j].vec) < config.faceThreshold) continue;
      for (const [a, b] of [[faces[i], faces[j]], [faces[j], faces[i]]]) twins.set(a.id, [...(twins.get(a.id) || []), b.registerNo]);
    }
  }
  const students = studentsIn(section).map((st) => {
    const from = signupDate(st);
    const days = new Set([...(wd.get(st.section) || []), ...(wd.get('ALL') || [])].filter((d) => d >= from)).size;
    const present = presentCounts.get(st.id) || 0;
    return { id: st.id, name: st.name, registerNo: st.register_no, department: st.department, section: st.section, faceEnrolled: !!st.face_enc, sameFaceAs: twins.get(st.id) || [], present, workingDays: days, percent: days ? Math.round((present / days) * 1000) / 10 : 0 };
  });
  return { section, students };
});

route('POST', '/api/faculty/students/:id/reset-face', 'faculty', (req, body, user, p) => {
  assertStudentInScope(user, Number(p.id));
  const r = db.prepare("UPDATE users SET face_enc = NULL, face_enrolled_at = NULL WHERE id = ? AND role = 'student'").run(Number(p.id));
  if (!r.changes) throw new HttpError(404, 'Student not found.');
  return { ok: true };
});

// ---- Excel export ----
function buildReport(from, to, section, facultyName) {
  const students = studentsIn(section);
  const sessionRows = section === 'ALL'
    ? db.prepare('SELECT DISTINCT date, section FROM sessions WHERE date BETWEEN ? AND ? ORDER BY date').all(from, to)
    : db.prepare("SELECT DISTINCT date, section FROM sessions WHERE date BETWEEN ? AND ? AND (section = ? OR section = 'ALL') ORDER BY date").all(from, to, section);
  const dates = [...new Set(sessionRows.map((r) => r.date))].sort();
  const heldFor = new Map(); // date -> Set(section)
  for (const r of sessionRows) { if (!heldFor.has(r.date)) heldFor.set(r.date, new Set()); heldFor.get(r.date).add(r.section); }
  const att = db.prepare(`SELECT a.*, u.name, u.register_no, u.section AS u_section, c.name AS room
      FROM attendance a JOIN users u ON u.id = a.student_id JOIN sessions s ON s.id = a.session_id JOIN classrooms c ON c.id = s.classroom_id
      WHERE a.date BETWEEN ? AND ? ORDER BY a.date, a.marked_at`).all(from, to);
  const key = (sid, d) => sid + '|' + d;
  const attMap = new Map(att.map((a) => [key(a.student_id, a.date), a]));

  const fmtDate = (d) => { const [y, m, dd] = d.split('-'); return `${dd}-${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(m) - 1]}-${y.slice(2)}`; };
  const header = ['S.No', 'Register No', 'Name', 'Section', ...dates.map(fmtDate), 'Present', 'Working Days', 'Attendance %'];
  const lastCol = header.length - 1;
  const { colName } = require('./src/xlsx');
  const rows = [
    [{ v: 'Attendance Report - Multi-Factor Attendance System', s: S.title }],
    [null, { v: 'Section:', s: S.bold }, section === 'ALL' ? 'All sections' : section],
    [null, { v: 'Period:', s: S.bold }, `${fmtDate(from)} to ${fmtDate(to)}`],
    [null, { v: 'Generated:', s: S.bold }, `${localNow().date} ${localNow().time.slice(0, 5)} by ${facultyName}`],
    [null, { v: 'Legend:', s: S.bold }, 'P = Present,  A = Absent,  F = Flagged (pending review),  - = No session for that section'],
    [],
    header.map((h) => ({ v: h, s: S.header })),
  ];
  students.forEach((st, i) => {
    let present = 0, working = 0;
    const cells = dates.map((d) => {
      const held = heldFor.get(d);
      if (!held || !(held.has('ALL') || held.has(st.section))) return { v: '-', s: S.center };
      working++;
      const a = attMap.get(key(st.id, d));
      if (a && a.status === 'PRESENT') { present++; return { v: 'P', s: S.present }; }
      if (a && a.status === 'FLAGGED') return { v: 'F', s: S.flagged };
      return { v: 'A', s: S.absent };
    });
    rows.push([
      { v: i + 1, s: S.center }, { v: st.register_no, s: S.text }, { v: st.name, s: S.text }, { v: st.section, s: S.center },
      ...cells,
      { v: present, s: S.center }, { v: working, s: S.center }, { v: working ? Math.round((present / working) * 1000) / 10 : 0, s: S.number1 },
    ]);
  });
  if (!students.length) rows.push([{ v: 'No students found for this section.', s: S.text }]);

  const logRows = [
    [{ v: 'Attendance Log (every verified check-in)', s: S.title }],
    [],
    ['Date', 'Time', 'Register No', 'Name', 'Section', 'Status', 'Classroom', 'Distance (m)', 'GPS accuracy (m)', 'Wi-Fi BSSID', 'Face score', 'Note'].map((h) => ({ v: h, s: S.header })),
  ];
  for (const a of att) {
    if (section !== 'ALL' && a.u_section !== section) continue;
    const st = a.status === 'PRESENT' ? S.present : a.status === 'FLAGGED' ? S.flagged : S.absent;
    logRows.push([
      { v: fmtDate(a.date), s: S.center }, { v: localTime(a.marked_at), s: S.center }, { v: a.register_no, s: S.text }, { v: a.name, s: S.text },
      { v: a.u_section, s: S.center }, { v: a.status, s: st }, { v: a.room, s: S.text }, { v: a.distance_m, s: S.center },
      { v: a.accuracy_m, s: S.center }, { v: a.bssid, s: S.text }, { v: a.face_score, s: S.center }, { v: a.flag_reason || '', s: S.text },
    ]);
  }

  return buildXlsx([
    { name: 'Attendance', rows, cols: [6, 14, 26, 9, ...dates.map(() => 10), 9, 9, 12], freeze: { row: 7, col: 4 }, merges: [`A1:${colName(Math.max(lastCol, 8))}1`] },
    { name: 'Log', rows: logRows, cols: [11, 10, 14, 26, 9, 11, 16, 12, 14, 20, 10, 36], freeze: { row: 3, col: 0 }, merges: ['A1:L1'] },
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

if (require.main === module) {
  server.listen(config.port, '0.0.0.0', () => {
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

module.exports = server;
