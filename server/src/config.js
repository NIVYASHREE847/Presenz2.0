// Loads settings from .env (if present) and creates persistent secrets on first run.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');

try {
  if (fs.existsSync(path.join(ROOT, '.env'))) process.loadEnvFile(path.join(ROOT, '.env'));
} catch (e) {
  console.warn('Could not read .env:', e.message);
}

fs.mkdirSync(DATA_DIR, { recursive: true });

// Secrets: use values from .env, otherwise generate once and keep them in data/secrets.json
const secretsFile = path.join(DATA_DIR, 'secrets.json');
let saved = {};
if (fs.existsSync(secretsFile)) saved = JSON.parse(fs.readFileSync(secretsFile, 'utf8'));
function secret(name, bytes) {
  if (process.env[name]) return process.env[name];
  if (!saved[name]) {
    saved[name] = crypto.randomBytes(bytes).toString('hex');
    fs.writeFileSync(secretsFile, JSON.stringify(saved, null, 2));
  }
  return saved[name];
}

// Faculty signup code: the old published example code is never accepted. Without a private code in .env,
// a random one is generated once and kept in data/secrets.json.
const PUBLISHED_CODE = 'CIT-FACULTY-2026';
function facultySignupCode() {
  const code = String(process.env.FACULTY_SIGNUP_CODE || '').trim();
  if (code && code.toUpperCase() !== PUBLISHED_CODE) return { code, generated: false };
  if (code) console.warn(`FACULTY_SIGNUP_CODE is still the published example (${PUBLISHED_CODE}). It is ignored; set your own code in .env.`);
  if (!saved.FACULTY_SIGNUP_CODE) {
    saved.FACULTY_SIGNUP_CODE = crypto.randomBytes(6).toString('hex').toUpperCase();
    fs.writeFileSync(secretsFile, JSON.stringify(saved, null, 2));
  }
  return { code: saved.FACULTY_SIGNUP_CODE, generated: true };
}
const faculty = facultySignupCode();

function hhmmToSeconds(s, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return fallback;
  return Number(m[1]) * 3600 + Number(m[2]) * 60;
}

const config = {
  port: Number(process.env.PORT || 4000),
  dataDir: DATA_DIR,
  dbFile: path.join(DATA_DIR, 'attendance.db'),
  facultySignupCode: faculty.code,
  facultyCodeGenerated: faculty.generated,
  timeZone: process.env.TIME_ZONE || 'Asia/Kolkata',
  windowStartText: process.env.WINDOW_START || '07:20',
  windowEndText: process.env.WINDOW_END || '08:05',
  // true when a reverse proxy on this machine (Caddy, nginx, cloudflared) passes the visitor's address in X-Forwarded-For
  trustProxy: /^(1|true|yes|on)$/i.test(String(process.env.TRUST_PROXY || '').trim()),
  allowNoWifi: /^(1|true|yes|on)$/i.test(String(process.env.ALLOW_NO_WIFI || '').trim()),
  faceThreshold: Number(process.env.FACE_MATCH_THRESHOLD || 0.6),
  qrWindowSeconds: Number(process.env.QR_WINDOW_SECONDS || 15),
  jwtSecret: secret('JWT_SECRET', 32),
  qrSecret: secret('QR_SECRET', 32),
  faceKey: Buffer.from(secret('FACE_KEY', 32), 'hex').subarray(0, 32),
  tokenDays: 365,
  // "Continue with Google" through Firebase. The web settings below are public by design (not secrets).
  // GOOGLE_SIGNIN=off turns it off. Only accounts on googleDomain are accepted.
  google: /^(0|false|no|off)$/i.test(String(process.env.GOOGLE_SIGNIN || '').trim()) ? null : {
    projectId: process.env.FIREBASE_PROJECT_ID || 'smart-attendance-system-a42b9',
    apiKey: process.env.FIREBASE_API_KEY || 'AIzaSyCV5k1KPbfMYIROVXNxApaJwQph-Zxc-aY',
    appId: process.env.FIREBASE_APP_ID || '1:270426216136:web:1a4885a86c673f9c27b7fd',
    authDomain: process.env.FIREBASE_AUTH_DOMAIN || 'smart-attendance-system-a42b9.firebaseapp.com',
    domain: String(process.env.GOOGLE_EMAIL_DOMAIN || 'citchennai.net').trim().toLowerCase(),
  },
};
config.windowStart = hhmmToSeconds(config.windowStartText, 7 * 3600 + 20 * 60);
config.windowEnd = hhmmToSeconds(config.windowEndText, 8 * 3600 + 5 * 60);
if (config.faceKey.length !== 32) config.faceKey = crypto.createHash('sha256').update(String(process.env.FACE_KEY)).digest();

module.exports = config;
