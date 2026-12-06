// Keeps a full copy of the database in Turso (hosted libSQL / SQLite), for hosts whose disk is wiped on every
// restart, such as Render's free plan.
//
// The server keeps using its local SQLite file exactly as before (fast, synchronous). On top of that:
//  - attach(db): every write that succeeds locally is also sent to Turso, in the same order. A transaction is sent
//    as one all-or-nothing batch. Reads never touch the network.
//  - restore(file): at start-up, before the server opens the database, the local file is rebuilt from Turso.
//
// Turso is the copy that survives restarts. Writes that have not reached Turso yet are kept in memory and retried;
// on shutdown (SIGTERM) the server waits for them (see cloud.js). Both sides store values the same way (numbers as
// REAL or INTEGER by column affinity, text, blobs), and the code passes every time stamp and id it needs as a
// parameter, so replaying the same statements gives the same rows.
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

let client = null;
function remote() {
  if (!client) {
    const { createClient } = require('@libsql/client');
    client = createClient({ url: process.env.TURSO_DATABASE_URL, authToken: process.env.TURSO_AUTH_TOKEN || undefined });
  }
  return client;
}

// ---------- sending writes ----------
const queue = []; // each item: array of { sql, args } (one transaction) or [{ multi: sql }] (schema text)
let running = false;
let lastError = null;
let lastLogged = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isWrite(sql) {
  const s = sql.trim().toUpperCase();
  if (s.startsWith('SELECT') || s.startsWith('PRAGMA') || s.startsWith('EXPLAIN')) return false;
  if (s.startsWith('WITH')) return /\b(INSERT|UPDATE|DELETE|REPLACE)\b/.test(s);
  return true;
}
const onlyPragmas = (sql) => sql.split(';').map((p) => p.trim()).filter(Boolean).every((p) => /^PRAGMA\b/i.test(p));
const toArgs = (args) => args.map((v) => (v instanceof Uint8Array ? new Uint8Array(v) : typeof v === 'boolean' ? Number(v) : v));

function enqueue(item) {
  queue.push(item);
  pump();
}

async function send(items) {
  if (items.length === 1 && items[0].length === 1 && items[0][0].multi) return remote().executeMultiple(items[0][0].multi);
  return remote().batch(items.flat().map((s) => ({ sql: s.sql, args: s.args })), 'write');
}

async function pump() {
  if (running) return;
  running = true;
  try {
    let single = false; // after a failure, send one transaction at a time until it goes through
    while (queue.length) {
      // up to 50 waiting transactions go in one request (still in order, all or nothing)
      const items = [];
      for (const item of queue) {
        if (items.length && (single || item[0].multi || items[0][0].multi || items.length >= 50)) break;
        items.push(item);
      }
      try {
        await send(items);
        queue.splice(0, items.length);
        lastError = null;
        single = false;
      } catch (e) {
        lastError = e.message;
        if (items.length > 1) { single = true; continue; }
        const item = items[0];
        item.tries = (item.tries || 0) + 1;
        const sqlError = /^SQLITE_/.test(String(e.code || ''));
        if (sqlError && item.tries >= 3) {
          // the same statement worked locally, so this means the two copies differ: report it and go on
          console.error('Turso copy: a write failed 3 times and was skipped:', e.message, '|', (item[0].sql || item[0].multi).slice(0, 200));
          queue.shift();
          continue;
        }
        if (Date.now() - lastLogged > 60_000) { lastLogged = Date.now(); console.error(`Turso copy: cannot send writes yet (${queue.length} waiting), retrying: ${e.message}`); }
        await sleep(Math.min(30_000, 500 * 2 ** Math.min(item.tries, 6)));
      }
    }
  } finally {
    running = false;
  }
}

/** Sends every write of [db] to Turso as well. Call it right after opening the database. */
function attach(db) {
  const exec = db.exec.bind(db);
  const prepare = db.prepare.bind(db);
  let tx = null; // writes of the open transaction, sent at COMMIT
  const record = (stmt) => { if (tx) tx.push(stmt); else enqueue([stmt]); };

  db.exec = (sql) => {
    const s = String(sql).trim().replace(/;\s*$/, '').toUpperCase();
    if (/^BEGIN\b/.test(s)) { exec(sql); tx = []; return; }
    if (/^(COMMIT|END)\b/.test(s)) { exec(sql); const done = tx; tx = null; if (done && done.length) enqueue(done); return; }
    if (/^ROLLBACK\b/.test(s) && !/\bTO\b/.test(s)) { exec(sql); tx = null; return; }
    exec(sql);
    if (!onlyPragmas(sql)) record({ multi: String(sql) });
  };

  db.prepare = (sql) => {
    const stmt = prepare(sql);
    if (!isWrite(sql)) return stmt;
    const wrap = (method) => (...args) => {
      const result = stmt[method](...args); // throws on failure: nothing is sent then
      record({ sql, args: toArgs(args) });
      return result;
    };
    return new Proxy(stmt, {
      get(target, key) {
        if (key === 'run' || key === 'get' || key === 'all') return wrap(key);
        const v = target[key];
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
  };
  return db;
}

// ---------- start-up copy ----------
const quote = (name) => '"' + String(name).replace(/"/g, '""') + '"';
const fromRemote = (v) => (v instanceof ArrayBuffer ? Buffer.from(v) : v);

/** Rebuilds the local database [file] from Turso. Returns { tables, rows }. An empty Turso database gives an empty file. */
async function restore(file) {
  const c = remote();
  for (const f of [file, file + '-wal', file + '-shm', file + '-journal']) fs.rmSync(f, { force: true });
  const objects = (await c.execute("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'")).rows;
  const tables = objects.filter((o) => o.type === 'table');
  const local = new DatabaseSync(file);
  let rows = 0;
  try {
    local.exec('PRAGMA foreign_keys = OFF');
    local.exec('BEGIN');
    for (const t of tables) local.exec(t.sql);
    for (const t of tables) {
      let last = -Number.MAX_SAFE_INTEGER;
      let insert = null;
      for (;;) {
        const r = await c.execute({ sql: `SELECT rowid AS __rowid, * FROM ${quote(t.name)} WHERE rowid > ? ORDER BY rowid LIMIT 1000`, args: [last] });
        if (!r.rows.length) break;
        const columns = r.columns.filter((col) => col !== '__rowid');
        insert ??= local.prepare(`INSERT INTO ${quote(t.name)} (${columns.map(quote).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);
        for (const row of r.rows) {
          insert.run(...columns.map((col) => fromRemote(row[col])));
          last = Number(row.__rowid);
        }
        rows += r.rows.length;
        if (r.rows.length < 1000) break;
      }
    }
    // AUTOINCREMENT counters, so new ids match the ones Turso will give
    const seq = (await c.execute("SELECT name FROM sqlite_master WHERE name = 'sqlite_sequence'")).rows.length
      ? (await c.execute('SELECT name, seq FROM sqlite_sequence')).rows : [];
    if (seq.length) {
      local.exec('DELETE FROM sqlite_sequence');
      const put = local.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)');
      for (const s of seq) put.run(s.name, s.seq);
    }
    for (const o of objects) if (o.type !== 'table') local.exec(o.sql); // indexes, triggers, views
    local.exec('COMMIT');
  } catch (e) {
    try { local.exec('ROLLBACK'); } catch { /* not in a transaction */ }
    throw e;
  } finally {
    local.close();
  }
  return { tables: tables.length, rows };
}

/** Waits until every write has reached Turso, or [ms] pass. Returns the number still waiting. */
async function drain(ms = 20_000) {
  const until = Date.now() + ms;
  while ((queue.length || running) && Date.now() < until) await sleep(100);
  return queue.length;
}

const status = () => ({ pending: queue.length, lastError });

module.exports = { attach, restore, drain, status, enabled: () => !!process.env.TURSO_DATABASE_URL };
