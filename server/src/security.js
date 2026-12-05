// Passwords (scrypt), login tokens (HS256 JWT), dynamic QR tokens (HMAC-SHA256),
// face-template encryption (AES-256-GCM) and face matching (cosine similarity).
const crypto = require('node:crypto');
const config = require('./config');

// Compares two strings without leaking, through timing, how much of them matched
function safeEqual(a, b) {
  const h = (v) => crypto.createHash('sha256').update(String(v)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
}

// ---------- Passwords ----------
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
function verifyPassword(password, stored) {
  const [alg, saltHex, hashHex] = String(stored || '').split('$');
  if (alg !== 'scrypt') return false;
  const hash = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), 64);
  return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}

// ---------- Login tokens (JWT, HS256) ----------
const b64url = (buf) => Buffer.from(buf).toString('base64url');
function signToken(payload) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const body = b64url(JSON.stringify({ ...payload, iat: now, exp: now + config.tokenDays * 86400 }));
  const sig = crypto.createHmac('sha256', config.jwtSecret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}
function verifyToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const expected = crypto.createHmac('sha256', config.jwtSecret).update(`${parts[0]}.${parts[1]}`).digest();
  const given = Buffer.from(parts[2], 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

// ---------- Dynamic QR tokens ----------
// Token = ATT1.<sessionId>.<window>.<signature>; signature = HMAC(sessionId|classroomId|window)
function qrWindow(now = Date.now()) {
  return Math.floor(now / 1000 / config.qrWindowSeconds);
}
function qrSignature(sessionId, classroomId, w) {
  return crypto.createHmac('sha256', config.qrSecret).update(`${sessionId}|${classroomId}|${w}`).digest('base64url');
}
function makeQrToken(sessionId, classroomId, now = Date.now()) {
  const w = qrWindow(now);
  const secondsLeft = config.qrWindowSeconds - (Math.floor(now / 1000) % config.qrWindowSeconds);
  return { token: `ATT1.${sessionId}.${w}.${qrSignature(sessionId, classroomId, w)}`, secondsLeft };
}
function parseQrToken(token) {
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 4 || parts[0] !== 'ATT1') return null;
  const w = Number(parts[2]);
  if (!Number.isInteger(w)) return null;
  return { sessionId: parts[1], window: w, signature: parts[3] };
}
// Accept the current window and one previous window (grace period for scanning delay)
function checkQrToken(parsed, classroomId, now = Date.now()) {
  const cur = qrWindow(now);
  if (parsed.window !== cur && parsed.window !== cur - 1) return { ok: false, reason: 'QR code expired. Scan the live QR again.' };
  const expected = Buffer.from(qrSignature(parsed.sessionId, classroomId, parsed.window));
  const given = Buffer.from(parsed.signature);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return { ok: false, reason: 'Invalid QR code.' };
  return { ok: true };
}

// ---------- Check-in ticket (issued by precheck, valid 120 s, bound to one student + session) ----------
const TICKET_SECONDS = 120;
function ticketSig(uid, sessionId, issued) {
  return crypto.createHmac('sha256', config.qrSecret).update(`ticket|${uid}|${sessionId}|${issued}`).digest('base64url');
}
function makeTicket(uid, sessionId, now = Date.now()) {
  return `${sessionId}.${now}.${ticketSig(uid, sessionId, now)}`;
}
function checkTicket(ticket, uid, now = Date.now()) {
  const parts = String(ticket || '').split('.');
  if (parts.length !== 3) return { ok: false, reason: 'Scan the QR code first.' };
  const [sessionId, issuedStr, sig] = parts;
  const issued = Number(issuedStr);
  const expected = Buffer.from(ticketSig(uid, sessionId, issued));
  const given = Buffer.from(sig);
  if (!Number.isFinite(issued) || expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return { ok: false, reason: 'Invalid check-in. Scan the QR code again.' };
  if (now - issued > TICKET_SECONDS * 1000 || issued - now > 5000) return { ok: false, reason: 'Check-in took too long. Scan the QR code again.' };
  return { ok: true, sessionId };
}

// ---------- Face templates ----------
function validEmbedding(v) {
  return Array.isArray(v) && v.length >= 64 && v.length <= 1024 && v.every((x) => typeof x === 'number' && Number.isFinite(x))
    && v.some((x) => Math.abs(x) > 1e-6); // an all-zero face is not a face
}
function normalize(v) {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
}
function averageEmbeddings(list) {
  const len = list[0].length;
  const sum = new Array(len).fill(0);
  for (const v of list) {
    const nv = normalize(v);
    for (let i = 0; i < len; i++) sum[i] += nv[i];
  }
  return normalize(sum);
}
function cosine(a, b) {
  if (a.length !== b.length) return -1;
  const na = normalize(a), nb = normalize(b);
  let s = 0;
  for (let i = 0; i < na.length; i++) s += na[i] * nb[i];
  return s;
}
function encryptEmbedding(vec) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', config.faceKey, iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(vec), 'utf8'), cipher.final()]);
  return `${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${enc.toString('base64')}`;
}
function decryptEmbedding(text) {
  const [iv, tag, data] = String(text).split('.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', config.faceKey, Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8'));
}

// ---------- Geo ----------
function distanceMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// Metres east and north of (lat0, lng0). Exact enough for a campus, and for the message when someone is far away.
function toMetres(lat, lng, lat0, lng0) {
  const k = Math.PI / 180;
  return [(lng - lng0) * k * 6371000 * Math.cos(lat0 * k), (lat - lat0) * k * 6371000];
}

// How far a point is outside a drawn area (polygon of [lat, lng] corners): 0 when inside.
function outsidePolygon(lat, lng, points) {
  const [lat0, lng0] = points[0];
  const [px, py] = toMetres(lat, lng, lat0, lng0);
  const corners = points.map(([a, b]) => toMetres(a, b, lat0, lng0));
  let inside = false, nearest = Infinity;
  for (let i = 0, j = corners.length - 1; i < corners.length; j = i++) {
    const [xi, yi] = corners[i], [xj, yj] = corners[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
    const dx = xj - xi, dy = yj - yi, len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((px - xi) * dx + (py - yi) * dy) / len)) : 0;
    nearest = Math.min(nearest, Math.hypot(px - (xi + t * dx), py - (yi + t * dy)));
  }
  return inside ? 0 : nearest;
}

// How far a point is outside a classroom's area: a drawn area if there is one, else the circle (centre + radius).
function outsideRoom(lat, lng, room) {
  const fence = room.fence ? JSON.parse(room.fence) : null;
  if (fence?.type === 'polygon') return outsidePolygon(lat, lng, fence.points);
  return Math.max(0, distanceMeters(lat, lng, room.lat, room.lng) - room.radius_m);
}

// A location from text: a Google Maps link, "13.0201, 80.1053", or 13°01'12.6"N 80°06'19.2"E. null if none is found.
function coordsFromText(text) {
  let s = String(text || '');
  try { s = decodeURIComponent(s); } catch { /* keep the text as it is */ }
  s = s.replace(/\+/g, ' ');
  const pair = (a, b) => (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 && !(a === 0 && b === 0) ? { lat: a, lng: b } : null);
  const N = '(-?\\d{1,3}(?:\\.\\d+)?)';
  let m = new RegExp(`!3d${N}!4d${N}`).exec(s); // the pin of a place
  if (m) return pair(Number(m[1]), Number(m[2]));
  m = new RegExp(`[?&](?:q|query|ll|destination|center)=${N}\\s*,\\s*${N}`).exec(s);
  if (m) return pair(Number(m[1]), Number(m[2]));
  m = new RegExp(`@${N},${N}`).exec(s); // the middle of the map
  if (m) return pair(Number(m[1]), Number(m[2]));
  m = /(\d{1,3})°\s*(\d{1,2})['′]\s*([\d.]+)["″]?\s*([NS])[\s,]+(\d{1,3})°\s*(\d{1,2})['′]\s*([\d.]+)["″]?\s*([EW])/i.exec(s);
  if (m) {
    const deg = (d, min, sec, side) => (Number(d) + Number(min) / 60 + Number(sec) / 3600) * (/[SW]/i.test(side) ? -1 : 1);
    return pair(deg(m[1], m[2], m[3], m[4]), deg(m[5], m[6], m[7], m[8]));
  }
  m = /(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/.exec(s);
  return m ? pair(Number(m[1]), Number(m[2])) : null;
}

function normalizeBssid(b) {
  return String(b || '').trim().toLowerCase();
}

module.exports = {
  safeEqual, hashPassword, verifyPassword, signToken, verifyToken,
  makeQrToken, parseQrToken, checkQrToken, makeTicket, checkTicket,
  validEmbedding, averageEmbeddings, cosine, encryptEmbedding, decryptEmbedding,
  distanceMeters, outsidePolygon, outsideRoom, coordsFromText, normalizeBssid,
};
