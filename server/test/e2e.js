// End-to-end test: starts two servers (window open / window closed) in temp folders and exercises every API.
// Run: npm test
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const net = require('node:net');
const { execFileSync } = require('node:child_process');

function hhmm(d) { return d.toTimeString().slice(0, 5); }
function tzNowParts(tz) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const [h, m] = f.format(new Date()).split(':').map(Number);
  return h * 60 + m;
}
const pad = (n) => String(n).padStart(2, '0');
const toHHMM = (min) => `${pad(Math.floor(((min + 1440) % 1440) / 60))}:${pad(((min + 1440) % 1440) % 60)}`;

// E2E_CLOUD=1 npm test: every server runs as on Render (cloud.js), with a local file standing in for Turso.
// At the end the test checks that the Turso copy equals the server's database, and that a restart rebuilds it.
const CLOUD = process.env.E2E_CLOUD === '1';
const cloudEnv = (dir) => ({ TURSO_DATABASE_URL: 'file:' + path.join(dir, 'remote.db').replace(/\\/g, '/'), JWT_SECRET: 'j'.repeat(64), QR_SECRET: 'q'.repeat(64), FACE_KEY: 'f'.repeat(64) });
function startServer(port, env, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'att-')), remoteDir = dir) {
  const p = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', path.join(__dirname, '..', CLOUD ? 'cloud.js' : 'server.js')], {
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, FACULTY_SIGNUP_CODE: 'TEST-CODE', ALLOW_NO_WIFI: 'false', ...(CLOUD ? cloudEnv(remoteDir) : {}), ...env }, // the tests set it themselves, whatever .env says
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  p.dataDir = dir;
  p.env = env;
  p.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
  return new Promise((resolve) => p.stdout.on('data', (d) => { if (String(d).includes('running')) resolve(p); }));
}

function api(port) {
  return async (method, url, body, token) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, data: ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()), headers: res.headers };
  };
}

// Sends a raw request line, for URLs that fetch() would refuse to send. Returns the HTTP status.
function rawGet(port, target) {
  return new Promise((resolve, reject) => {
    let out = '';
    const s = net.connect(port, '127.0.0.1', () => s.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
    s.on('data', (d) => { out += d; });
    s.on('end', () => resolve(Number(out.split(' ')[1])));
    s.on('error', reject);
  });
}

function randomEmbedding(seed) {
  let x = seed;
  return Array.from({ length: 192 }, () => { x = (x * 9301 + 49297) % 233280; return x / 233280 - 0.5; });
}
function noisy(v, amt, seed) {
  const n = randomEmbedding(seed);
  return v.map((x, i) => x + n[i] * amt);
}

// All the XML inside an .xlsx file (a ZIP), to look for text in the report
function xlsxText(buf) {
  const zlib = require('node:zlib');
  let out = '', i = 0;
  while (i + 30 <= buf.length && buf.readUInt32LE(i) === 0x04034b50) {
    const method = buf.readUInt16LE(i + 8), size = buf.readUInt32LE(i + 18), nameLen = buf.readUInt16LE(i + 26), extra = buf.readUInt16LE(i + 28);
    const start = i + 30 + nameLen + extra;
    const data = buf.subarray(start, start + size);
    out += (method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8');
    i = start + size;
  }
  return out;
}

let passed = 0;
function ok(cond, msg) { assert.ok(cond, msg); passed++; console.log('  ✓ ' + msg); }

(async () => {
  const tz = 'Asia/Kolkata';
  const nowMin = tzNowParts(tz);
  // Google sign-in: the server trusts a test key, and the tests sign their own Firebase-style tokens with it
  const crypto = require('node:crypto');
  const gKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const badKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const GOOGLE_TEST_JWKS = JSON.stringify({ keys: [{ ...gKey.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] });
  const gToken = (email, { key = gKey.privateKey, aud = 'smart-attendance-system-a42b9', exp = 3600, provider = 'google.com', verified = true } = {}) => {
    const t = Math.floor(Date.now() / 1000);
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const head = b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' });
    const body = b64({ iss: 'https://securetoken.google.com/' + aud, aud, sub: 'u-' + email, iat: t - 10, exp: t + exp, email, email_verified: verified, firebase: { sign_in_provider: provider } });
    return `${head}.${body}.${crypto.sign('RSA-SHA256', Buffer.from(head + '.' + body), key).toString('base64url')}`;
  };
  const googleEnv = { GOOGLE_TEST_JWKS, GOOGLE_EMAIL_DOMAIN: 'cit.edu' };
  const openEnv = { TIME_ZONE: tz, WINDOW_START: toHHMM(nowMin - 5), WINDOW_END: toHHMM(nowMin + 30), ...googleEnv };
  const closedEnv = { TIME_ZONE: tz, WINDOW_START: toHHMM(nowMin + 60), WINDOW_END: toHHMM(nowMin + 90) };
  if (nowMin < 10 || nowMin > 1300) { console.log('Run the test between 00:10 and 21:40 local time.'); process.exit(0); }

  const s1 = await startServer(4101, openEnv);
  const s2 = await startServer(4102, closedEnv);
  let s3 = null;
  const A = api(4101), C = api(4102);
  try {
    console.log('Window OPEN server');
    let r = await A('GET', '/api/health');
    ok(r.status === 200 && r.data.window.open === true, 'health reports window open');

    r = await A('POST', '/api/auth/signup/faculty', { name: 'Dr Priya', email: 'priya@cit.edu', department: 'CSE', password: 'secret1', facultyCode: 'WRONG' });
    ok(r.status === 403, 'faculty signup rejected with wrong code');
    r = await A('POST', '/api/auth/signup/faculty', { name: 'Dr Priya', email: 'priya@cit.edu', department: 'CSE', password: 'secret1', facultyCode: 'TEST-CODE', deviceHash: 'fac-dev' });
    ok(r.status === 200 && r.data.token, 'faculty signup ok');
    const F = r.data.token;

    const e1 = randomEmbedding(1), e2 = randomEmbedding(2), e3 = randomEmbedding(3);
    r = await A('POST', '/api/auth/signup/student', { name: 'Nivya', registerNo: '24cs0616', department: 'cse', section: 'l', password: 'pass12', faceEmbeddings: [noisy(e1, 0.05, 11), noisy(e1, 0.05, 12), e1], deviceHash: 'dev-1' });
    ok(r.status === 200 && r.data.user.registerNo === '24CS0616' && r.data.user.section === 'L', 'student 1 signup ok (normalised upper case)');
    const T1 = r.data.token;
    r = await A('POST', '/api/auth/signup/student', { name: 'Harshini', registerNo: '24CS0697', department: 'CSE', section: 'L', password: 'pass12', faceEmbeddings: [e2], deviceHash: 'dev-2' });
    const T2 = r.data.token;
    r = await A('POST', '/api/auth/signup/student', { name: 'Other', registerNo: '24CS0700', department: 'CSE', section: 'M', password: 'pass12', faceEmbeddings: [e3], deviceHash: 'dev-3' });
    const T3 = r.data.token;
    r = await A('POST', '/api/auth/signup/student', { name: 'Dup', registerNo: '24CS0616', department: 'CSE', section: 'L', password: 'pass12', faceEmbeddings: [e3] });
    ok(r.status === 409, 'duplicate register number rejected');
    r = await A('POST', '/api/auth/signup/student', { name: 'Copy', registerNo: '24CS0701', department: 'CSE', section: 'L', password: 'pass12', faceEmbeddings: [noisy(e2, 0.05, 21)] });
    ok(r.status === 409 && /already registered to another student/.test(r.data.error), 'the same face cannot sign up for a second account');
    r = await A('POST', '/api/auth/login', { role: 'student', loginId: '24cs0616', password: 'bad' });
    ok(r.status === 401, 'wrong password rejected');
    r = await A('POST', '/api/auth/login', { role: 'student', loginId: '24cs0616', password: 'pass12', deviceHash: 'dev-1' });
    ok(r.status === 200 && r.data.user.role === 'student', 'student login ok');
    r = await A('GET', '/api/faculty/dashboard', null, T1);
    ok(r.status === 403, 'student cannot call faculty API');

    // Continue with Google
    r = await A('GET', '/api/auth/google/config');
    ok(r.data.enabled === true && r.data.domain === 'cit.edu' && r.data.projectId, 'Google sign-in config is published');
    r = await A('POST', '/api/auth/google', { role: 'faculty', idToken: gToken('priya@cit.edu', { key: badKey.privateKey }) });
    ok(r.status === 401, 'Google token with a forged signature is rejected');
    r = await A('POST', '/api/auth/google', { role: 'faculty', idToken: gToken('priya@cit.edu', { aud: 'other-project' }) });
    ok(r.status === 401, 'Google token for another Firebase project is rejected');
    r = await A('POST', '/api/auth/google', { role: 'faculty', idToken: gToken('priya@cit.edu', { exp: -60 }) });
    ok(r.status === 401, 'expired Google token is rejected');
    r = await A('POST', '/api/auth/google', { role: 'faculty', idToken: gToken('priya@cit.edu', { provider: 'password' }) });
    ok(r.status === 401, 'a non-Google Firebase sign-in is rejected');
    r = await A('POST', '/api/auth/google', { role: 'faculty', idToken: gToken('priya@cit.edu', { verified: false }) });
    ok(r.status === 401, 'Google account without a verified email is rejected');
    r = await A('POST', '/api/auth/google', { role: 'faculty', idToken: gToken('priya@gmail.com') });
    ok(r.status === 401 && /cit\.edu/.test(r.data.error), 'Google account outside the college domain is rejected');
    r = await A('POST', '/api/auth/google', { role: 'faculty', idToken: 'not.a.token' });
    ok(r.status === 401, 'garbage Google token is rejected');
    r = await A('POST', '/api/auth/google', { role: 'faculty', idToken: gToken('priya@cit.edu'), deviceHash: 'fac-dev' });
    ok(r.status === 200 && r.data.user.role === 'faculty' && r.data.user.email === 'priya@cit.edu', 'faculty logs in with Google by email');
    r = await A('POST', '/api/auth/google', { role: 'student', idToken: gToken('priya@cit.edu') });
    ok(r.status === 409, 'a faculty Google account cannot log in as a student');
    r = await A('POST', '/api/auth/google', { role: 'student', idToken: gToken('24cs0616@cit.edu') });
    ok(r.status === 404 && /not linked/.test(r.data.error), 'unlinked student Google account gets "link first"');
    r = await A('POST', '/api/student/google', { idToken: gToken('24cs0616@cit.edu') });
    ok(r.status === 401, 'linking Google needs a student login');
    r = await A('POST', '/api/student/google', { idToken: gToken('priya@cit.edu') }, T1);
    ok(r.status === 409, "a student cannot link a faculty member's Google account");
    r = await A('POST', '/api/student/google', { idToken: gToken('24cs0616@cit.edu') }, F);
    ok(r.status === 403, 'faculty cannot use the student link route');
    r = await A('POST', '/api/student/google', { idToken: gToken('24cs0616@cit.edu') }, T1);
    ok(r.status === 200 && r.data.user.email === '24cs0616@cit.edu', 'student links their college Google account');
    r = await A('POST', '/api/auth/google', { role: 'student', idToken: gToken('24cs0616@cit.edu'), deviceHash: 'dev-1' });
    ok(r.status === 200 && r.data.user.registerNo === '24CS0616', 'linked student logs in with Google');

    // Class-wise faculty: a faculty of section M sees only section M students
    r = await A('POST', '/api/auth/signup/faculty', { name: 'Dr M', email: 'm@cit.edu', department: 'CSE', section: 'm', password: 'secret1', facultyCode: 'TEST-CODE' });
    const FM = r.data.token;
    ok(r.status === 200 && r.data.user.section === 'M', 'faculty signup with section M');
    r = await A('GET', '/api/faculty/dashboard', null, FM);
    ok(r.data.counts.students === 1, 'section-M faculty dashboard counts only 1 student (not 3)');
    r = await A('GET', '/api/faculty/students?section=ALL', null, FM);
    ok(r.data.students.length === 1 && r.data.students[0].section === 'M', 'section-M faculty student list shows only section M');
    r = await A('GET', '/api/faculty/sections', null, FM);
    ok(r.data.sections.length === 1 && r.data.sections[0] === 'M', 'section-M faculty sees only its own section');
    r = await A('GET', '/api/faculty/dashboard', null, FM);
    ok(/Section M/.test(r.data.user.department), 'dashboard header shows the faculty class: ' + r.data.user.department);
    r = await A('GET', '/api/faculty/dashboard', null, F);
    ok(r.data.counts.students === 3, 'faculty without a section still sees all 3 students');

    r = await A('POST', '/api/faculty/classrooms', { name: 'Room 301', lat: 13.0, lng: 80.0, radiusM: 40, maxAccuracyM: 50, bssids: ['AA:BB:CC:DD:EE:FF', '02:00:00:00:00:00', 'junk'], wifiCheck: true }, F);
    ok(r.status === 200 && r.data.classroom.bssids.length === 1 && r.data.classroom.bssids[0] === 'aa:bb:cc:dd:ee:ff', 'classroom created, BSSIDs cleaned');
    const room = r.data.classroom;

    r = await A('POST', '/api/faculty/sessions', { classroomId: room.id, section: 'l' }, F);
    ok(r.status === 200 && r.data.session.active && r.data.session.section === 'L', 'session started for section L');
    const sess = r.data.session;
    r = await A('POST', '/api/faculty/sessions', { classroomId: room.id, section: 'L' }, F);
    ok(r.data.resumed === true && r.data.session.id === sess.id, 'starting again resumes same session');

    r = await A('GET', `/api/faculty/sessions/${sess.id}/qr`, null, F);
    ok(r.status === 200 && r.data.token.startsWith('ATT1.') && r.data.secondsLeft <= 15, 'QR token issued');
    const qr = r.data.token;

    // Full student flow: precheck (QR + Wi-Fi + GPS) -> ticket -> final submit (face + device)
    const mark = async (payload, token) => {
      const fresh = payload.qrToken === qr ? (await A('GET', `/api/faculty/sessions/${sess.id}/qr`, null, F)).data.token : payload.qrToken;
      const pre = await A('POST', '/api/student/precheck', { ...payload, qrToken: fresh }, token);
      if (pre.data.status !== 'OK') return pre;
      const { qrToken, ...rest } = payload;
      return A('POST', '/api/student/attendance', { ...rest, ticket: pre.data.ticket }, token);
    };
    const good = { qrToken: qr, bssid: 'AA:BB:CC:DD:EE:FF', ssid: 'CIT', lat: 13.0001, lng: 80.0001, accuracy: 12, isMock: false, liveness: { passed: true }, faceEmbedding: noisy(e1, 0.08, 99), deviceHash: 'dev-1' };
    r = await mark({ ...good, bssid: '11:22:33:44:55:66' }, T1);
    ok(r.data.status === 'REJECTED' && /Wi-Fi/.test(r.data.reason), 'wrong Wi-Fi rejected');
    r = await mark({ ...good, lat: 13.01 }, T1);
    ok(r.data.status === 'REJECTED' && /away/.test(r.data.reason), 'outside geofence rejected: ' + r.data.reason);
    r = await mark({ ...good, isMock: true }, T1);
    ok(r.data.status === 'REJECTED' && /Mock/.test(r.data.reason), 'mock location rejected');
    r = await mark({ ...good, accuracy: 300 }, T1);
    ok(r.data.status === 'REJECTED' && /accurate/.test(r.data.reason), 'poor GPS accuracy rejected');
    r = await mark({ ...good, liveness: { passed: false } }, T1);
    ok(r.data.status === 'REJECTED' && /Liveness/.test(r.data.reason), 'liveness failure rejected');
    r = await mark({ ...good, faceEmbedding: e2 }, T1);
    ok(r.data.status === 'REJECTED' && /Face did not match/.test(r.data.reason), 'different face rejected: ' + r.data.reason);
    const [, sid, w, sig] = qr.split('.');
    r = await mark({ ...good, qrToken: `ATT1.${sid}.${Number(w) - 2}.${sig}` }, T1);
    ok(r.data.status === 'REJECTED' && /expired/.test(r.data.reason), 'expired QR rejected');
    r = await mark({ ...good, qrToken: `ATT1.${sid}.${w}.forged` }, T1);
    ok(r.data.status === 'REJECTED' && /Invalid QR/.test(r.data.reason), 'forged QR rejected');
    r = await A('POST', '/api/student/attendance', { ...good, ticket: 'x.1.y' }, T1);
    ok(r.data.status === 'REJECTED' && /Invalid check-in/.test(r.data.reason), 'forged ticket rejected');
    const preOther = await A('POST', '/api/student/precheck', { ...good, deviceHash: 'dev-2', qrToken: (await A('GET', `/api/faculty/sessions/${sess.id}/qr`, null, F)).data.token }, T2);
    ok(preOther.data.status === 'OK' && preOther.data.classroom === 'Room 301', 'precheck OK returns ticket + classroom');
    r = await A('POST', '/api/student/attendance', { ...good, ticket: preOther.data.ticket }, T1);
    ok(r.data.status === 'REJECTED' && /Invalid check-in/.test(r.data.reason), 'ticket of another student rejected');
    r = await mark(good, T1);
    ok(r.data.status === 'PRESENT' && r.data.checks.face && r.data.checks.device, 'valid attempt -> PRESENT (face score ' + r.data.faceScore + ')');
    r = await mark(good, T1);
    ok(r.data.status === 'REJECTED' && /already recorded/.test(r.data.reason), 'second attempt same day rejected');
    r = await mark({ ...good, faceEmbedding: e2, deviceHash: 'dev-1' }, T2);
    ok(r.data.status === 'FLAGGED', 'same phone used for second student -> FLAGGED');
    r = await mark({ ...good, faceEmbedding: e3, deviceHash: 'dev-3' }, T3);
    ok(r.data.status === 'REJECTED' && /section/.test(r.data.reason), 'student of another section rejected');

    r = await A('GET', `/api/faculty/sessions/${sess.id}/live`, null, F);
    ok(r.data.records.length === 2 && r.data.session.present === 1 && r.data.session.flagged === 1, 'live list shows 1 present + 1 flagged');
    r = await A('GET', '/api/faculty/flags', null, F);
    ok(r.data.flags.length === 1 && r.data.flags[0].otherRegisterNo === '24CS0616', 'flag lists the other account');
    const flagId = r.data.flags[0].attendanceId;
    r = await A('POST', `/api/faculty/flags/${flagId}`, { decision: 'approve' }, F);
    ok(r.data.status === 'PRESENT', 'faculty approved flag');
    r = await A('GET', '/api/faculty/attendance?section=L', null, F);
    ok(r.data.present.length === 2 && r.data.absent.length === 0, 'records for section L: 2 present');
    r = await A('GET', '/api/faculty/attendance?section=ALL', null, F);
    ok(r.data.present.length === 2 && r.data.absent.length === 0 && r.data.rejected.length === 0, 'section M not counted absent (no session for M)');
    r = await A('GET', '/api/faculty/students', null, F);
    ok(r.data.students.length === 3 && r.data.students.find((s) => s.registerNo === '24CS0616').percent === 100, 'students list with 100%');
    r = await A('GET', '/api/student/dashboard', null, T1);
    ok(r.data.today.marked && r.data.stats.present === 1 && r.data.stats.workingDays === 1 && r.data.history.length === 1, 'student dashboard shows today marked');
    r = await A('GET', '/api/faculty/dashboard', null, F);
    ok(r.data.counts.presentToday === 2 && r.data.sessions.length === 1, 'faculty dashboard counts');

    r = await A('GET', '/api/faculty/export?section=ALL', null, F);
    ok(r.status === 200 && r.data.length > 1000 && r.data[0] === 0x50 && r.data[1] === 0x4b, 'xlsx export downloaded (' + r.data.length + ' bytes)');
    const out = path.join(__dirname, 'sample_export.xlsx');
    fs.writeFileSync(out, r.data);

    const otherId = (await A('GET', '/api/faculty/students', null, F)).data.students.find((s) => s.registerNo === '24CS0700').id;
    r = await A('POST', `/api/faculty/students/${otherId}/reset-face`, null, F);
    ok(r.data.ok, 'faculty reset a student face');
    r = await A('POST', '/api/student/face', { faceEmbeddings: [noisy(e1, 0.05, 31)] }, T3);
    ok(r.status === 409 && /already registered/.test(r.data.error), "a student cannot enrol another student's face");
    r = await A('POST', '/api/student/face', { faceEmbeddings: [e3] }, T3);
    ok(r.data.ok && r.data.user.faceEnrolled, 'student re-enrolled face');

    r = await A('POST', `/api/faculty/sessions/${sess.id}/end`, null, F);
    ok(r.data.session.active === false, 'session ended');
    r = await A('GET', `/api/faculty/sessions/${sess.id}/qr`, null, F);
    ok(r.status === 409, 'no QR after session ended');

    console.log('Security and bad input');
    ok(await rawGet(4101, '//') === 400, 'URL "//" gives 400');
    r = await A('GET', '/api/health');
    ok(r.status === 200, 'server still running after URL "//"');
    ok(await rawGet(4101, '/api/faculty/sessions/%E0%A4%A/qr') === 400, 'broken URL encoding gives 400');
    ok((await fetch('http://127.0.0.1:4101/api/auth/login', { method: 'POST', body: 'null' })).status === 400, 'JSON null body gives 400');
    r = await A('PUT', `/api/faculty/classrooms/${room.id}`, { ...room, name: 'Changed' }, FM);
    ok(r.status === 403, 'another faculty cannot edit the classroom');
    r = await A('DELETE', `/api/faculty/classrooms/${room.id}`, null, FM);
    ok(r.status === 403, 'another faculty cannot delete the classroom');
    r = await A('PUT', `/api/faculty/classrooms/${room.id}`, room, F);
    ok(r.status === 200, 'the creator can edit the classroom');
    const s2nd = await A('POST', '/api/faculty/sessions', { classroomId: room.id, section: 'M' }, F);
    r = await A('POST', '/api/faculty/sessions', { classroomId: room.id }, FM);
    ok(s2nd.status === 200 && r.status === 409 && /Dr Priya is already running/.test(r.data.error), 'second faculty gets a clear message for a running session');
    r = await A('POST', '/api/auth/signup/student', { name: 'Zero', registerNo: '24CS0800', department: 'CSE', section: 'L', password: 'pass12', faceEmbeddings: [new Array(192).fill(0)] });
    ok(r.status === 400, 'all-zero face rejected');
    const qrM = (await A('GET', `/api/faculty/sessions/${s2nd.data.session.id}/qr`, null, F)).data.token;
    r = await A('POST', '/api/student/precheck', { ...good, qrToken: qrM, accuracy: -5 }, T3);
    ok(r.data.status === 'REJECTED' && /accurate/.test(r.data.reason), 'negative GPS accuracy rejected');
    r = await A('GET', '/api/faculty/attendance?date=2026-02-31', null, F);
    ok(r.status === 400, 'impossible date rejected');
    r = await A('GET', '/api/faculty/export?section=' + encodeURIComponent('ENG-அ'), null, F);
    ok(r.status === 200 && r.data[0] === 0x50, 'export works for a Tamil section name');
    const codes = [];
    for (let i = 0; i < 9; i++) codes.push((await A('POST', '/api/auth/login', { role: 'student', loginId: '24CS0697', password: 'bad' + i })).status);
    ok(codes.slice(0, 8).every((c) => c === 401) && codes[8] === 429, 'ninth wrong password is blocked');
    r = await A('POST', '/api/auth/login', { role: 'student', loginId: '24cs0616', password: 'pass12' });
    ok(r.status === 200, 'other accounts are not blocked');
    execFileSync(process.execPath, ['--no-warnings=ExperimentalWarning', path.join(__dirname, '..', 'tools', 'reset-password.js'), '24CS0616', 'newpass1'], { env: { ...process.env, DATA_DIR: s1.dataDir, ...(CLOUD ? cloudEnv(s1.dataDir) : {}) } });
    r = await A('GET', '/api/me', null, T1);
    ok(r.status === 401, 'password reset ends old logins');
    r = await A('POST', '/api/auth/login', { role: 'student', loginId: '24CS0616', password: 'newpass1' });
    ok(r.status === 200 && (await A('GET', '/api/me', null, r.data.token)).status === 200, 'login works with the new password');

    console.log('Web app and check-in without Wi-Fi');
    r = await A('POST', '/api/student/precheck', { ...good, bssid: undefined, noWifi: true, qrToken: (await A('GET', `/api/faculty/sessions/${s2nd.data.session.id}/qr`, null, F)).data.token }, T3);
    ok(r.data.status === 'REJECTED' && /turned off/.test(r.data.reason), 'check-in without Wi-Fi is off by default');
    const page = await fetch('http://127.0.0.1:4101/app/');
    ok(page.status === 200 && /Presenz/.test(await page.text()) && /wasm-unsafe-eval/.test(page.headers.get('content-security-policy')), 'web app page is served');
    const plain = await fetch('http://127.0.0.1:4101/', { headers: { Accept: 'text/html' }, redirect: 'manual' });
    ok(plain.status === 302 && plain.headers.get('location') === '/app/', 'plain address opens the web app in a browser');
    ok(await rawGet(4101, '/app/../server.js') === 404 && await rawGet(4101, '/app/%2e%2e/server.js') === 404 && await rawGet(4101, '/app/..%2f..%2fserver.js') === 404, 'web app cannot read other server files');

    console.log('Published faculty code');
    s3 = await startServer(4103, { ...openEnv, FACULTY_SIGNUP_CODE: 'CIT-FACULTY-2026', ALLOW_NO_WIFI: 'true' });
    const D = api(4103);
    const fac = { name: 'Dr Y', email: 'y@cit.edu', department: 'CSE', password: 'secret1' };
    r = await D('POST', '/api/auth/signup/faculty', { ...fac, facultyCode: 'CIT-FACULTY-2026' });
    ok(r.status === 403, 'published example code is refused');
    const generated = JSON.parse(fs.readFileSync(path.join(s3.dataDir, 'secrets.json'), 'utf8')).FACULTY_SIGNUP_CODE;
    r = await D('POST', '/api/auth/signup/faculty', { ...fac, facultyCode: generated });
    ok(r.status === 200, 'generated code works');

    console.log('Check-in without Wi-Fi turned on');
    const F3 = r.data.token;
    const W = (await D('POST', '/api/auth/signup/student', { name: 'Web', registerNo: '24CS0900', department: 'CSE', section: 'L', password: 'pass12', faceEmbeddings: [e1] })).data.token;
    const room3 = (await D('POST', '/api/faculty/classrooms', { ...room, name: 'Room 9' }, F3)).data.classroom;
    const sess3 = (await D('POST', '/api/faculty/sessions', { classroomId: room3.id, section: 'L' }, F3)).data.session;
    const web = { noWifi: true, lat: 13.0001, lng: 80.0001, accuracy: 12, deviceHash: 'web-1' };
    const qr3 = async () => (await D('GET', `/api/faculty/sessions/${sess3.id}/qr`, null, F3)).data.token;
    r = await D('POST', '/api/student/precheck', { ...web, lat: 14, qrToken: await qr3() }, W);
    ok(r.data.status === 'REJECTED' && /away/.test(r.data.reason), 'location is still checked');

    console.log('Classroom area');
    r = await D('POST', '/api/student/precheck', { ...web, lat: 13.00045, lng: 80, qrToken: await qr3() }, W); // 50 m from the centre, radius 40, GPS ±12
    ok(r.data.status === 'OK', 'GPS error is allowed for (10 m outside with ±12 m)');
    r = await D('POST', '/api/student/precheck', { ...web, lat: 13.0006, lng: 80, qrToken: await qr3() }, W); // 67 m from the centre
    ok(r.data.status === 'REJECTED' && /away/.test(r.data.reason), 'more than the GPS error outside is rejected');
    r = await D('POST', '/api/student/precheck', { ...web, lat: 14, lng: 80, qrToken: await qr3() }, W);
    ok(/km away/.test(r.data.reason) && /GPS/.test(r.data.reason), 'far away message is in km with a GPS tip: ' + r.data.reason);
    const square = { type: 'polygon', points: [[13.001, 80.001], [13.001, 80.002], [13.002, 80.002], [13.002, 80.001]] };
    const { fence: _f, id: _id, ...room3Fields } = room3;
    r = await D('PUT', `/api/faculty/classrooms/${room3.id}`, { ...room3Fields, lat: 13.0015, lng: 80.0015, fence: { type: 'polygon', points: square.points.slice(0, 2) } }, F3);
    ok(r.status === 400 && /3 to 40 corners/.test(r.data.error), 'an area needs at least 3 corners');
    r = await D('PUT', `/api/faculty/classrooms/${room3.id}`, { ...room3Fields, lat: 13.0015, lng: 80.0015, fence: { type: 'polygon', points: [...square.points, [13.1, 80.1]] } }, F3);
    ok(r.status === 400 && /too big/.test(r.data.error), 'an area cannot be huge');
    r = await D('PUT', `/api/faculty/classrooms/${room3.id}`, { ...room3Fields, lat: 13.0015, lng: 80.0015, fence: square }, F3);
    ok(r.status === 200 && r.data.classroom.fence?.points.length === 4, 'faculty can save a drawn area');
    r = await D('POST', '/api/student/precheck', { ...web, lat: 13.0015, lng: 80.0015, qrToken: await qr3() }, W);
    ok(r.data.status === 'OK', 'inside the drawn area is accepted');
    r = await D('POST', '/api/student/precheck', { ...web, lat: 13.0001, lng: 80.0001, qrToken: await qr3() }, W);
    ok(r.data.status === 'REJECTED' && /away/.test(r.data.reason), 'outside the drawn area is rejected, even near the old centre');
    r = await D('PUT', `/api/faculty/classrooms/${room3.id}`, { ...room3Fields, lat: 13.0015, lng: 80.0015, name: 'Room 9b' }, F3);
    ok(r.data.classroom.fence?.points.length === 4, 'an app that does not send the area keeps it');
    r = await D('PUT', `/api/faculty/classrooms/${room3.id}`, { ...room3Fields, fence: null }, F3);
    ok(r.data.classroom.fence === null, 'the area can be changed back to a circle');

    console.log('Area set at the start of a session');
    r = await D('POST', '/api/faculty/sessions', { classroomId: room3.id, section: 'L', area: { lat: 0, lng: 0, radiusM: 50 } }, F3);
    ok(r.status === 400 && /Set the area/.test(r.data.error), 'a session area needs a real location');
    r = await D('POST', '/api/faculty/sessions', { classroomId: room3.id, section: 'L', area: { lat: 12, lng: 79.2, radiusM: 50 } }, F3);
    ok(r.data.session?.area?.lat === 12 && r.data.resumed === true, "faculty can set today's area where they are");
    r = await D('POST', '/api/student/precheck', { ...web, lat: 12.0002, lng: 79.2, qrToken: await qr3() }, W);
    ok(r.data.status === 'OK', "a student in today's area is accepted (far from the saved classroom)");
    r = await D('POST', '/api/student/precheck', { ...web, lat: 13.0001, lng: 80.0001, qrToken: await qr3() }, W);
    ok(r.data.status === 'REJECTED' && /today's class area/.test(r.data.reason), "the saved classroom area is not used then: " + r.data.reason);
    r = await D('POST', '/api/faculty/sessions', { classroomId: room3.id, section: 'L', area: null }, F3);
    ok(r.data.session?.area === null, 'faculty can go back to the saved classroom area');
    r = await D('POST', '/api/faculty/map-link', { text: '11.967817, 79.206781' }, F3);
    ok(r.data.lat === 11.967817 && r.data.lng === 79.206781, 'coordinates can be pasted');
    r = await D('POST', '/api/faculty/map-link', { text: 'https://www.google.com/maps/place/College/@13.02,80.10,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d13.0201563!4d80.1053429' }, F3);
    ok(r.data.lat === 13.0201563 && r.data.lng === 80.1053429, 'a Google Maps link gives the place pin');
    r = await D('POST', '/api/faculty/map-link', { text: '13°01\'12.6"N 80°06\'19.2"E' }, F3);
    ok(Math.abs(r.data.lat - 13.0201667) < 1e-6 && Math.abs(r.data.lng - 80.1053333) < 1e-6, 'degree-minute-second text works');
    r = await D('POST', '/api/faculty/map-link', { text: 'https://example.com/maps' }, F3);
    ok(r.status === 400 && /Only Google Maps/.test(r.data.error), 'other websites are never opened');
    r = await D('POST', '/api/student/precheck', { ...web, noWifi: false, bssid: '11:22:33:44:55:66', qrToken: await qr3() }, W);
    ok(r.data.status === 'REJECTED' && /Wi-Fi/.test(r.data.reason), 'a wrong Wi-Fi is still rejected');
    r = await D('POST', '/api/student/precheck', { ...web, qrToken: await qr3() }, W);
    const ticket3 = r.data.ticket;
    r = await D('POST', '/api/student/attendance', { ...web, ticket: ticket3, faceEmbedding: e2, liveness: { passed: true } }, W);
    ok(r.data.status === 'REJECTED' && /Face/.test(r.data.reason), 'face is still checked');
    r = await D('POST', '/api/student/attendance', { ...web, ticket: ticket3, faceEmbedding: e1, liveness: { passed: true } }, W);
    ok(r.data.status === 'FLAGGED' && /Wi-Fi not verified/.test(r.data.reason), 'accepted check-in waits for faculty review');

    console.log('Wi-Fi check turned off');
    const e7 = randomEmbedding(7), e8 = randomEmbedding(8);
    const W7 = (await D('POST', '/api/auth/signup/student', { name: 'Seven', registerNo: '24CS0907', department: 'CSE', section: 'L', password: 'pass12', faceEmbeddings: [e7] })).data.token;
    const { fence: _f2, id: _id2, ...room3Now } = (await D('GET', '/api/faculty/classrooms', null, F3)).data.classrooms.find((c) => c.id === room3.id);
    r = await D('PUT', `/api/faculty/classrooms/${room3.id}`, { ...room3Now, wifiCheck: false }, F3);
    ok(r.data.classroom.wifiCheck === false && r.data.classroom.bssids.length === 1, 'faculty can turn the Wi-Fi check off (Wi-Fi IDs are kept)');
    r = await D('POST', '/api/student/precheck', { ...web, deviceHash: 'web-7', qrToken: await qr3() }, W7);
    ok(r.data.status === 'OK' && r.data.checks.wifi === true, 'no Wi-Fi is fine when the check is off');
    r = await D('POST', '/api/student/attendance', { ...web, deviceHash: 'web-7', ticket: r.data.ticket, faceEmbedding: noisy(e7, 0.05, 71), liveness: { passed: true } }, W7);
    ok(r.data.status === 'PRESENT', 'web check-in is PRESENT straight away when the Wi-Fi check is off');
    r = await D('POST', '/api/faculty/classrooms', { name: 'Open hall', lat: 13, lng: 80, bssids: [] }, F3);
    ok(r.status === 200 && r.data.classroom.wifiCheck === false, 'a classroom needs no Wi-Fi IDs');
    const hall = r.data.classroom;
    r = await D('POST', '/api/faculty/sessions', { classroomId: hall.id, section: 'M' }, F3);
    ok(r.status === 200, 'a session starts without Wi-Fi IDs');
    r = await D('PUT', `/api/faculty/classrooms/${hall.id}`, { ...hall, fence: undefined, wifiCheck: true }, F3);
    ok(r.status === 400 && /Wi-Fi ID/.test(r.data.error), 'the Wi-Fi check needs at least one Wi-Fi ID');

    console.log('One face, one student');
    const W8 = (await D('POST', '/api/auth/signup/student', { name: 'Eight', registerNo: '24CS0908', department: 'CSE', section: 'L', password: 'pass12', faceEmbeddings: [e8] })).data.token;
    // A copy of a face from before duplicates were refused at signup
    const { DatabaseSync } = require('node:sqlite');
    const raw = new DatabaseSync(path.join(s3.dataDir, 'attendance.db'));
    raw.prepare("UPDATE users SET face_enc = (SELECT face_enc FROM users WHERE register_no = '24CS0907') WHERE register_no = '24CS0908'").run();
    raw.close();
    if (CLOUD) { // the same change in the Turso copy
      const rawRemote = new DatabaseSync(path.join(s3.dataDir, 'remote.db'));
      rawRemote.prepare("UPDATE users SET face_enc = (SELECT face_enc FROM users WHERE register_no = '24CS0907') WHERE register_no = '24CS0908'").run();
      rawRemote.close();
    }
    const list3 = (await D('GET', '/api/faculty/students?section=ALL', null, F3)).data.students;
    ok(list3.find((s) => s.registerNo === '24CS0908').sameFaceAs.includes('24CS0907') && list3.find((s) => s.registerNo === '24CS0900').sameFaceAs.length === 0, 'faculty see accounts that share one face');
    r = await D('POST', '/api/student/precheck', { ...web, deviceHash: 'web-8', qrToken: await qr3() }, W8);
    r = await D('POST', '/api/student/attendance', { ...web, deviceHash: 'web-8', ticket: r.data.ticket, faceEmbedding: noisy(e7, 0.05, 81), liveness: { passed: true } }, W8);
    ok(r.data.status === 'FLAGGED' && /Same face is also enrolled as 24CS0907/.test(r.data.reason), 'a check-in with a shared face goes to faculty review');

    console.log('One phone, two students');
    const eA = randomEmbedding(21), eB = randomEmbedding(22);
    await D('POST', '/api/auth/signup/student', { name: 'Phone Owner', registerNo: '24CS0921', department: 'CSE', section: 'L', password: 'pass12', faceEmbeddings: [eA], deviceHash: 'web-shared' });
    await D('POST', '/api/auth/signup/student', { name: 'Friend', registerNo: '24CS0922', department: 'CSE', section: 'L', password: 'pass12', faceEmbeddings: [eB], deviceHash: 'web-own' });
    r = await D('POST', '/api/auth/login', { role: 'student', loginId: '24CS0922', password: 'pass12', deviceHash: 'web-shared' }); // logs in on the owner's phone
    const WB = r.data.token;
    r = await D('POST', '/api/student/precheck', { ...web, deviceHash: 'web-shared', qrToken: await qr3() }, WB);
    r = await D('POST', '/api/student/attendance', { ...web, deviceHash: 'web-shared', ticket: r.data.ticket, faceEmbedding: noisy(eB, 0.05, 221), liveness: { passed: true } }, WB);
    ok(r.data.status === 'FLAGGED' && /This phone is also used by 24CS0921/.test(r.data.reason), 'a check-in on a phone another student logged in on goes to faculty review (owner never checked in)');
    const list4 = (await D('GET', '/api/faculty/students?section=ALL', null, F3)).data.students;
    ok(list4.find((s) => s.registerNo === '24CS0921').samePhoneAs.includes('24CS0922') && list4.find((s) => s.registerNo === '24CS0907').samePhoneAs.length === 0, 'faculty see accounts that share a phone');

    console.log('Faculty reset a password');
    const id907 = list4.find((s) => s.registerNo === '24CS0907').id;
    r = await D('POST', `/api/faculty/students/${id907}/reset-password`, null, F3);
    ok(r.status === 200 && /^[A-Z]{3}\d{4}$/.test(r.data.password), 'faculty get a new password for a student');
    const newPass = r.data.password;
    r = await D('GET', '/api/student/dashboard', null, W7);
    ok(r.status === 401, 'the old login of that student ends');
    r = await D('POST', '/api/auth/login', { role: 'student', loginId: '24CS0907', password: newPass });
    ok(r.status === 200, 'the student logs in with the new password');
    r = await D('POST', `/api/faculty/students/${(await D('GET', '/api/me', null, F3)).data.user.id}/reset-password`, null, F3);
    ok(r.status === 404 || r.status === 403, 'not for faculty accounts');

    console.log('On duty (OD)');
    const today3 = (await D('GET', '/api/health')).data.window.today;
    const next = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
    const newStudent = async (reg, seed) => (await D('POST', '/api/auth/signup/student', { name: 'S' + reg.slice(-2), registerNo: reg, department: 'CSE', section: 'L', password: 'pass12', faceEmbeddings: [randomEmbedding(seed)] })).data.token;
    const W9 = await newStudent('24CS0909', 9), W10 = await newStudent('24CS0910', 10), W11 = await newStudent('24CS0911', 11);
    r = await D('POST', '/api/student/od', { from: today3, to: today3, place: 'Anna University', purpose: 'Paper presentation' }, W9);
    ok(r.status === 200 && r.data.request.status === 'PENDING' && r.data.request.place === 'Anna University', 'a student can ask for OD');
    r = await D('POST', '/api/student/od', { from: today3, to: next(today3, 2), place: 'IIT Madras', purpose: 'Hackathon' }, W9);
    ok(r.status === 409 && /already have an OD/.test(r.data.error), 'two ODs cannot share a day');
    r = await D('POST', '/api/student/od', { from: today3, to: next(today3, 40), place: 'IIT Madras', purpose: 'Internship' }, W10);
    ok(r.status === 400 && /31 days/.test(r.data.error), 'one OD is at most 31 days');
    r = await D('GET', '/api/faculty/dashboard', null, F3);
    ok(r.data.counts.pendingOd === 1, 'faculty dashboard counts OD requests waiting');
    r = await D('GET', '/api/faculty/od', null, F3);
    const odReq = r.data.requests.find((o) => o.registerNo === '24CS0909');
    ok(odReq?.status === 'PENDING' && odReq.requestedBy === 'Student', 'faculty see the OD request');
    r = await D('POST', `/api/faculty/od/${odReq.id}`, { decision: 'approve' }, F3);
    ok(r.data.status === 'APPROVED', 'faculty approve the OD');
    r = await D('GET', '/api/student/dashboard', null, W9);
    ok(r.data.history[0]?.status === 'OD' && r.data.history[0].place === 'Anna University' && r.data.onDuty?.place === 'Anna University', 'the student sees "on duty" and where');
    ok(r.data.stats.od === 1 && r.data.stats.attended === 1 && r.data.stats.percent === 100, 'an OD day counts as attended');
    r = await D('DELETE', `/api/student/od/${odReq.id}`, null, W9);
    ok(r.status === 404, 'an approved OD cannot be cancelled by the student');
    r = await D('POST', '/api/faculty/od', { registerNos: '24CS0910, 24CS9999', from: today3, to: next(today3, 1), place: 'Sports ground', purpose: 'Zonal meet' }, F3);
    ok(r.status === 400 && /24CS9999/.test(r.data.error) && /Nothing was saved/.test(r.data.error), 'a wrong register number saves nothing');
    r = await D('POST', '/api/faculty/od', { registerNos: '24cs0910 24CS0909', from: today3, to: next(today3, 1), place: 'Sports ground', purpose: 'Zonal meet' }, F3);
    ok(r.status === 409 && /24CS0909/.test(r.data.error), 'giving OD on days a student already has OD is refused');
    r = await D('POST', '/api/faculty/od', { registerNos: '24cs0910', from: today3, to: next(today3, 1), place: 'Sports ground', purpose: 'Zonal meet' }, F3);
    ok(r.data.ok && r.data.count === 1, 'faculty give OD to students by register number');
    r = await D('GET', '/api/faculty/attendance?section=L', null, F3);
    ok(r.data.od.length === 2 && r.data.od.some((s) => s.registerNo === '24CS0910' && s.place === 'Sports ground') && !r.data.absent.some((s) => s.registerNo === '24CS0909'), 'records list students on duty, not absent');
    r = await D('GET', '/api/faculty/dashboard', null, F3);
    ok(r.data.counts.onDutyOnly === 2, 'students on OD are left out of the class percentage today');
    const live3 = r.data.sessions.find((x) => x.id === sess3.id);
    const allL = (await D('GET', '/api/faculty/students?section=L', null, F3)).data.students.length;
    ok(live3.onDuty === 2 && live3.totalStudents === allL - 2, 'a session counts students on OD out of its total');
    r = await D('POST', '/api/student/od', { from: next(today3, 5), to: next(today3, 5), place: 'Chennai', purpose: 'Workshop' }, W11);
    r = await D('DELETE', `/api/student/od/${r.data.request.id}`, null, W11);
    ok(r.data.ok, 'a student can cancel a request that is waiting');

    console.log('Marked by faculty');
    const list11 = (await D('GET', '/api/faculty/students?section=L', null, F3)).data.students;
    const id11 = list11.find((s) => s.registerNo === '24CS0911').id;
    r = await D('POST', '/api/faculty/attendance/manual', { studentId: id11, date: next(today3, -1) }, F3);
    ok(r.status === 409 && /No session/.test(r.data.error), 'no manual mark on a day without a session');
    r = await D('POST', '/api/faculty/attendance/manual', { studentId: id11, date: today3 }, F3);
    ok(r.data.ok, 'faculty can mark a student present by hand');
    r = await D('POST', '/api/faculty/attendance/manual', { studentId: id11, date: today3 }, F3);
    ok(r.status === 409 && /already present/.test(r.data.error), 'not twice');
    r = await D('GET', '/api/faculty/attendance?section=L', null, F3);
    const manual = r.data.present.find((s) => s.registerNo === '24CS0911');
    ok(manual?.manual === true && manual.markedBy === 'Dr Y', 'the record shows who marked it');
    r = await D('DELETE', `/api/faculty/attendance/${manual.attendanceId}`, null, F3);
    ok(r.data.ok, 'a mark made by hand can be undone');
    const seven = (await D('GET', '/api/faculty/attendance?section=L', null, F3)).data.present.find((s) => s.registerNo === '24CS0907');
    r = await D('DELETE', `/api/faculty/attendance/${seven.attendanceId}`, null, F3);
    ok(r.status === 409, "a student's own check-in cannot be deleted");
    r = await D('POST', '/api/faculty/attendance/manual', { studentId: id11, date: today3, note: 'Phone not working' }, F3);
    ok(r.data.ok, 'marked again with a note');

    console.log('Where the faculty started the session, and the Excel report');
    r = await D('POST', '/api/faculty/sessions', { classroomId: hall.id, section: 'L', facultyAt: { lat: 13.0002, lng: 80.0001, accuracy: 9 } }, F3);
    ok(r.status === 200 && r.data.session.startedBy === 'Dr Y', 'a session keeps who started it');
    r = await D('GET', '/api/faculty/export?section=L', null, F3);
    const xml = xlsxText(r.data);
    if (process.env.REPORT_OUT) fs.writeFileSync(process.env.REPORT_OUT, r.data); // REPORT_OUT=file.xlsx keeps this report to look at
    ok(['Summary', 'Day-wise', 'Check-ins', 'Sessions', 'On duty'].every((n) => xml.includes(`name="${n}"`)), 'the report has Summary, Day-wise, Check-ins, Sessions and On duty sheets');
    ok(xml.includes('Dr Y') && xml.includes('Room 9') && xml.includes('Open hall'), 'the report names the faculty and the classroom of each QR');
    ok(xml.includes('Anna University') && xml.includes('Academics') && xml.includes('OD approved by Dr Y'), 'the report says at academics or on duty, and where');
    ok(xml.includes('HYPERLINK(&quot;https://www.google.com/maps?q=13.000200,80.000100') && xml.includes('Inside the area'), "the report has the faculty member's location as a map link");
    ok(xml.includes('Marked by Dr Y') && xml.includes('Phone not working'), 'the report shows marks made by hand');

    console.log('Window CLOSED server');
    r = await C('POST', '/api/auth/signup/faculty', { name: 'Dr X', email: 'x@cit.edu', department: 'CSE', password: 'secret1', facultyCode: 'TEST-CODE' });
    const F2 = r.data.token;
    r = await C('POST', '/api/faculty/classrooms', { name: 'Lab', lat: 13, lng: 80, bssids: ['aa:bb:cc:dd:ee:ff'] }, F2);
    r = await C('POST', '/api/faculty/sessions', { classroomId: r.data.classroom.id, section: 'L' }, F2);
    ok(r.status === 409 && /only between/.test(r.data.error), 'cannot start session outside window');
    r = await C('POST', '/api/auth/signup/student', { name: 'Late', registerNo: '24CS0999', department: 'CSE', section: 'L', password: 'pass12', faceEmbeddings: [e1] });
    r = await C('POST', '/api/student/attendance', good, r.data.token);
    ok(r.data.status === 'REJECTED' && /only between/.test(r.data.reason), 'cannot mark attendance outside window');

    if (CLOUD) {
      console.log('Turso copy');
      const { DatabaseSync } = require('node:sqlite');
      const dump = (file) => {
        const d = new DatabaseSync(file, { readOnly: true });
        const names = d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((t) => t.name);
        const all = {};
        for (const n of names) all[n] = JSON.stringify(d.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all(), (k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString('base64') : v));
        all.__schema = JSON.stringify(d.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_autoindex%' ORDER BY name").all());
        d.close();
        return all;
      };
      const differences = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((n) => a[n] !== b[n]);
      for (const [i, s, port] of [[1, s1, 4101], [2, s2, 4102], [3, s3, 4103]]) {
        let waiting = -1;
        for (let t = 0; t < 100 && waiting !== 0; t++) {
          waiting = (await api(port)('GET', '/api/health')).data.cloudCopy?.waiting;
          if (waiting !== 0) await new Promise((r) => setTimeout(r, 100));
        }
        ok(waiting === 0, `server ${i}: every write reached Turso`);
        await new Promise((r) => setTimeout(r, 300)); // the last batch is written
        const local = dump(path.join(s.dataDir, 'attendance.db'));
        const diff = differences(local, dump(path.join(s.dataDir, 'remote.db')));
        ok(diff.length === 0, `server ${i}: the Turso copy equals the database${diff.length ? ' (differs: ' + diff.join(', ') + ')' : ''}`);
        // a restart on an empty disk rebuilds the same database from Turso
        const again = await startServer(4110 + i, s.env, fs.mkdtempSync(path.join(os.tmpdir(), 'att-')), s.dataDir);
        try {
          const rebuilt = differences(local, dump(path.join(again.dataDir, 'attendance.db')));
          ok(rebuilt.length === 0, `server ${i}: a restart rebuilds the same database from Turso${rebuilt.length ? ' (differs: ' + rebuilt.join(', ') + ')' : ''}`);
          if (i === 3) {
            const login = await api(4113)('POST', '/api/auth/login', { role: 'faculty', loginId: 'y@cit.edu', password: 'secret1' });
            const me = await api(4113)('GET', '/api/faculty/students?section=ALL', null, F3);
            ok(login.status === 200 && me.status === 200 && me.data.students.length > 5, 'after a restart people can log in, and old logins still work');
          }
        } finally { again.kill(); }
      }
    }

    console.log(`\nAll ${passed} checks passed. Sample export: ${out}`);
  } finally {
    s1.kill(); s2.kill(); if (s3) s3.kill();
  }
})().catch((e) => { console.error(e); process.exit(1); });
