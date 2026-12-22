// Serves the student web app (public/app). Only files that exist at startup can be requested.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const config = require('./config');

const ROOT = path.join(__dirname, '..', 'public', 'app');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2',
};
const files = new Map(); // '/app/style.css' -> { file, type }
function scan(dir, url) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) scan(file, `${url}${e.name}/`);
    else files.set(url + e.name, { file, type: TYPES[path.extname(e.name)] || 'application/octet-stream' });
  }
}
if (fs.existsSync(ROOT)) scan(ROOT, '/app/');

// Loaded on first use, then kept in memory (compressed, so phones download less)
async function load(entry) {
  const { mtimeMs } = await fs.promises.stat(entry.file);
  if (entry.mtimeMs !== mtimeMs) { entry.ready = null; entry.mtimeMs = mtimeMs; } // the file was updated
  entry.ready ??= (async () => {
    const data = await fs.promises.readFile(entry.file);
    const gzip = entry.type === 'image/png' || entry.type === 'font/woff2' ? null : await new Promise((ok, fail) => zlib.gzip(data, (e, z) => (e ? fail(e) : ok(z))));
    return { data, gzip, etag: `"${crypto.createHash('sha256').update(data).digest('base64url').slice(0, 22)}"` };
  })();
  return entry.ready;
}

const HEADERS = {
  // Google sign-in (Firebase) loads its script from gstatic, talks to Google's auth APIs and uses a hidden frame on the auth domain
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://www.gstatic.com https://apis.google.com; img-src 'self' data: https://tile.openstreetmap.org; media-src 'self' blob:; "
    + "connect-src 'self' blob: https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com; worker-src 'self' blob:; "
    + `frame-src https://${config.google?.authDomain || 'none.invalid'} https://accounts.google.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(self), geolocation=(self)',
};

/** Answers a web app request. Returns false if the path is not part of the web app. */
async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET') return false;
  const browser = pathname === '/' && /text\/html/.test(req.headers.accept || ''); // a person opened the plain address
  if (pathname === '/app' || browser) { res.writeHead(302, { Location: '/app/' }); res.end(); return true; }
  const entry = files.get(pathname === '/app/' ? '/app/index.html' : pathname);
  if (!entry) return false;
  const { data, gzip, etag } = await load(entry);
  const headers = { ...HEADERS, 'Content-Type': entry.type, ETag: etag, Vary: 'Accept-Encoding', 'Cache-Control': pathname.startsWith('/app/vendor/') ? 'public, max-age=604800' : 'no-cache' };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return true; }
  const useGzip = gzip && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  const body = useGzip ? gzip : data;
  if (useGzip) headers['Content-Encoding'] = 'gzip';
  res.writeHead(200, { ...headers, 'Content-Length': body.length });
  res.end(body);
  return true;
}

module.exports = { serveStatic };
