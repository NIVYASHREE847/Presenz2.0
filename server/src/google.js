// Checks a Firebase ID token from "Continue with Google" (zero dependencies: node:crypto only).
// The token is a JWT signed with RS256 by Google; the public keys are fetched from Google and cached.
const crypto = require('node:crypto');

const KEYS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
let cache = { keys: null, until: 0 };

// Tests only: GOOGLE_TEST_JWKS holds a key set to trust instead of Google's. Never set it on a real server.
const testKeys = process.env.GOOGLE_TEST_JWKS ? JSON.parse(process.env.GOOGLE_TEST_JWKS).keys : null;
if (testKeys) console.warn('WARNING: GOOGLE_TEST_JWKS is set. Google sign-in trusts test keys. Never use this on a real server.');

async function googleKeys() {
  if (testKeys) return testKeys;
  if (cache.keys && Date.now() < cache.until) return cache.keys;
  const res = await fetch(KEYS_URL, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error('Google keys unavailable');
  const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get('cache-control') || '')?.[1] || 3600);
  cache = { keys: (await res.json()).keys, until: Date.now() + Math.min(maxAge, 6 * 3600) * 1000 };
  return cache.keys;
}

const part = (s) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

/**
 * Returns { email, sub } for a valid token from a Google account on [settings.domain], else throws an Error
 * whose message can be shown to the person.
 */
async function verifyGoogleToken(token, settings, now = Date.now()) {
  const pieces = String(token || '').split('.');
  if (pieces.length !== 3) throw new Error('Google sign-in did not finish. Try again.');
  let header, claims;
  try { header = part(pieces[0]); claims = part(pieces[1]); } catch { throw new Error('Google sign-in did not finish. Try again.'); }
  if (header.alg !== 'RS256' || !header.kid) throw new Error('Google sign-in did not finish. Try again.');
  let keys;
  try { keys = await googleKeys(); } catch { throw new Error('Could not reach Google. Check the internet and try again.'); }
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('Google sign-in did not finish. Try again.');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${pieces[0]}.${pieces[1]}`), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(pieces[2], 'base64url'));
  if (!ok) throw new Error('Google sign-in did not finish. Try again.');
  const t = Math.floor(now / 1000);
  if (claims.iss !== `https://securetoken.google.com/${settings.projectId}` || claims.aud !== settings.projectId
    || !(claims.exp > t) || !(claims.iat <= t + 300) || !claims.sub) throw new Error('Google sign-in expired. Try again.');
  if (claims.firebase?.sign_in_provider !== 'google.com') throw new Error('Use a Google account.');
  const email = String(claims.email || '').toLowerCase();
  if (!claims.email_verified || !email) throw new Error('This Google account has no verified email.');
  if (!email.endsWith('@' + settings.domain)) throw new Error(`Use your college Google account (@${settings.domain}).`);
  return { email, sub: claims.sub };
}

module.exports = { verifyGoogleToken };
