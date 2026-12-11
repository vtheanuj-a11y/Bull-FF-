'use strict';
/* Headshot Lab server. Zero dependencies: run `node server.js`.
   Env: PORT, ADMIN_PASSWORD (required in production), SECRET, DATA_DIR, AUTO_UNLOCK (default true), UPI_ID */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'change-me';
const SECRET = process.env.SECRET || crypto.createHash('sha256').update('hl:' + ADMIN_PASSWORD).digest('hex');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const AUTO_UNLOCK = process.env.AUTO_UNLOCK !== 'false';
const PUBLIC_DIR = path.join(__dirname, 'public');
const DB_FILE = path.join(DATA_DIR, 'db.json');

if (ADMIN_PASSWORD === 'change-me') console.warn('WARNING: ADMIN_PASSWORD is not set. Using the default "change-me". Set it before going live.');

/* ---------- Storage: one JSON file, written atomically ---------- */
fs.mkdirSync(DATA_DIR, { recursive: true });
let db;
try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
catch (e) {
  db = { packs: JSON.parse(fs.readFileSync(path.join(__dirname, 'seed-packs.json'), 'utf8')), orders: [], settings: { upi: process.env.UPI_ID || 'yourname@upi' } };
  persistNow();
}
let timer = null;
function persistNow() {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}
function persist() { clearTimeout(timer); timer = setTimeout(persistNow, 150); }
process.on('SIGTERM', () => { persistNow(); process.exit(0); });
process.on('SIGINT', () => { persistNow(); process.exit(0); });

/* ---------- Helpers ---------- */
const BRANDS = ['Realme', 'Redmi/Poco', 'Samsung', 'Vivo', 'Oppo', 'iPhone', 'OnePlus'];
const RAMS = ['2GB', '3GB', '4GB', '6GB', '8GB+'];
const FIELDS = ['general', 'redDot', 'scope2x', 'scope4x', 'sniper', 'freeLook', 'fireButton', 'dpi'];
const STATUSES = ['pending', 'approved', 'rejected'];

const send = (res, code, body, headers) => {
  const data = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, Object.assign({ 'content-type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', 'cache-control': 'no-store' }, headers));
  res.end(data);
};
const fail = (res, code, msg) => send(res, code, { error: msg });
const clean = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const rid = (n) => crypto.randomBytes(n).toString('base64url');
const eq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

function publicPack(p) {
  return { id: p.id, title: p.title, tag: p.tag, brands: p.brands, ram: p.ram, price: p.price, rating: p.rating, reviews: p.reviews, desc: p.desc };
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 50 * 1024) { reject(Object.assign(new Error('Body too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); } });
    req.on('error', reject);
  });
}

/* Sliding-window rate limit per IP and bucket */
const hits = new Map();
function limited(ip, bucket, max, windowMs) {
  const k = bucket + ':' + ip, now = Date.now();
  const arr = (hits.get(k) || []).filter((t) => now - t < windowMs);
  arr.push(now); hits.set(k, arr);
  return arr.length > max;
}
setInterval(() => { const now = Date.now(); for (const [k, arr] of hits) if (!arr.some((t) => now - t < 3600e3)) hits.delete(k); }, 600e3).unref();
const ipOf = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

/* Admin tokens: signed, expire in 12 hours */
function signAdmin() {
  const body = Buffer.from(JSON.stringify({ exp: Date.now() + 12 * 3600e3 })).toString('base64url');
  return body + '.' + crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
}
function isAdmin(req) {
  const h = req.headers.authorization || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : '';
  const [body, sig] = t.split('.');
  if (!body || !sig) return false;
  const good = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  if (!eq(sig, good)) return false;
  try { return JSON.parse(Buffer.from(body, 'base64url').toString()).exp > Date.now(); } catch (e) { return false; }
}

function validatePack(b) {
  const title = clean(b.title, 80);
  if (title.length < 3) return 'Add a pack title.';
  const brands = Array.isArray(b.brands) ? b.brands.filter((x) => BRANDS.includes(x)) : [];
  if (!brands.length) return 'Pick at least one phone brand.';
  const ram = Array.isArray(b.ram) ? b.ram.filter((x) => RAMS.includes(x)) : [];
  if (!ram.length) return 'Pick at least one RAM size.';
  const price = Number(b.price);
  if (!(price >= 1 && price <= 9999)) return 'Enter a price in rupees between 1 and 9999.';
  const vals = {};
  for (const f of FIELDS) { vals[f] = clean(b.vals && b.vals[f], 24); if (!vals[f]) return 'Fill in all eight sensitivity values.'; }
  return {
    id: 'c' + Date.now().toString(36) + rid(3).replace(/[^A-Za-z0-9]/g, ''), title, tag: clean(b.tag, 20) || 'New', brands: brands, ram: ram,
    price: Math.round(price), rating: 4.5, reviews: 0, desc: clean(b.desc, 240) || ('Custom pack for ' + brands.join(', ') + '.'), vals
  };
}

/* ---------- API ---------- */
async function api(req, res, url) {
  const ip = ipOf(req);
  const p = url.pathname;
  const m = req.method;

  if (p === '/api/packs' && m === 'GET') return send(res, 200, { packs: db.packs.map(publicPack), upi: db.settings.upi });

  if (p === '/api/orders' && m === 'POST') {
    if (limited(ip, 'order', 12, 3600e3)) return fail(res, 429, 'Too many orders from this network. Try again in an hour.');
    const b = await readBody(req);
    const pack = db.packs.find((x) => x.id === b.packId);
    if (!pack) return fail(res, 404, 'That pack no longer exists.');
    const name = clean(b.name, 80), contact = clean(b.contact, 120), model = clean(b.model, 80), utr = clean(b.utr, 12);
    const ph = contact.replace(/[\s-]/g, '');
    if (name.length < 2) return fail(res, 400, 'Enter your name.');
    if (!(/^(\+?91)?[6-9]\d{9}$/.test(ph) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact))) return fail(res, 400, 'Enter a 10-digit WhatsApp number or an email.');
    if (model.length < 2) return fail(res, 400, 'Enter your exact phone model.');
    if (!/^\d{12}$/.test(utr)) return fail(res, 400, 'The UTR is exactly 12 digits.');
    if (db.orders.some((o) => o.utr === utr && o.status !== 'rejected')) return fail(res, 409, 'This UTR was already used for another order.');
    const order = { id: 'FF' + rid(5).replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 7), token: rid(18), packId: pack.id, name, contact, model, utr, status: 'pending', at: new Date().toISOString() };
    db.orders.unshift(order); persist();
    return send(res, 201, { id: order.id, token: order.token, status: order.status, vals: AUTO_UNLOCK ? pack.vals : null });
  }

  let mm = p.match(/^\/api\/orders\/([A-Za-z0-9]+)$/);
  if (mm && m === 'GET') {
    const o = db.orders.find((x) => x.id === mm[1]);
    if (!o || !eq(o.token, req.headers['x-order-token'] || '')) return fail(res, 404, 'Order not found.');
    const pack = db.packs.find((x) => x.id === o.packId);
    const open = o.status === 'approved' || (AUTO_UNLOCK && o.status === 'pending');
    return send(res, 200, { id: o.id, packId: o.packId, status: o.status, vals: open && pack ? pack.vals : null });
  }

  if (p === '/api/admin/login' && m === 'POST') {
    if (limited(ip, 'login', 8, 600e3)) return fail(res, 429, 'Too many attempts. Wait 10 minutes.');
    const b = await readBody(req);
    if (!eq(clean(b.password, 200), ADMIN_PASSWORD)) return fail(res, 401, 'Wrong password.');
    return send(res, 200, { token: signAdmin() });
  }

  if (p.startsWith('/api/admin/')) {
    if (!isAdmin(req)) return fail(res, 401, 'Admin login required.');
    if (p === '/api/admin/orders' && m === 'GET') return send(res, 200, { orders: db.orders.map((o) => ({ id: o.id, packId: o.packId, name: o.name, contact: o.contact, model: o.model, utr: o.utr, status: o.status, at: o.at })) });
    mm = p.match(/^\/api\/admin\/orders\/([A-Za-z0-9]+)$/);
    if (mm && m === 'PATCH') {
      const b = await readBody(req); const o = db.orders.find((x) => x.id === mm[1]);
      if (!o) return fail(res, 404, 'Order not found.');
      if (!STATUSES.includes(b.status)) return fail(res, 400, 'Invalid status.');
      o.status = b.status; persist(); return send(res, 200, { ok: true });
    }
    if (p === '/api/admin/packs' && m === 'POST') {
      const v = validatePack(await readBody(req));
      if (typeof v === 'string') return fail(res, 400, v);
      db.packs.push(v); persist(); return send(res, 201, publicPack(v));
    }
    mm = p.match(/^\/api\/admin\/packs\/([A-Za-z0-9_-]+)$/);
    if (mm && m === 'DELETE') {
      const i = db.packs.findIndex((x) => x.id === mm[1]);
      if (i < 0) return fail(res, 404, 'Pack not found.');
      db.packs.splice(i, 1); persist(); return send(res, 200, { ok: true });
    }
    if (p === '/api/admin/settings' && m === 'PUT') {
      const b = await readBody(req); const upi = clean(b.upi, 80);
      if (!/^[\w.\-]{2,}@[\w.\-]{2,}$/.test(upi)) return fail(res, 400, 'Enter a valid UPI ID like name@bank.');
      db.settings.upi = upi; persist(); return send(res, 200, { ok: true });
    }
  }
  return fail(res, 404, 'Not found.');
}

/* ---------- Static files ---------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return fail(res, 403, 'Forbidden.');
  fs.readFile(file, (err, buf) => {
    if (err) return fail(res, 404, 'Not found.');
    const ext = path.extname(file);
    res.writeHead(200, { 'content-type': TYPES[ext] || 'application/octet-stream', 'cache-control': ext === '.html' || file.endsWith('sw.js') ? 'no-cache' : 'public, max-age=86400', 'x-content-type-options': 'nosniff' });
    res.end(buf);
  });
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'Method not allowed.');
    return serveStatic(req, res, url);
  } catch (e) {
    if (e && e.status) return fail(res, e.status, e.message);
    console.error(e); return fail(res, 500, 'Server error.');
  }
}).listen(PORT, () => console.log('Headshot Lab running on http://localhost:' + PORT));
