// YAGAMI Diagnostics API (Render free web service + Neon Postgres)
//  POST /api/reports        scan report from the app
//  GET  /api/products       Google Sheet products as JSON (cached)
//  GET  /admin              dashboard (basic auth: ADMIN_USER / ADMIN_PASS)
//  GET  /admin/reports.csv  export
const http = require('http');
const { Pool } = require('pg');
const crypto = require('crypto');

const PORT = process.env.PORT || 10000;
const ADMIN_USER = process.env.ADMIN_USER || 'yagami';
const ADMIN_PASS = process.env.ADMIN_PASS || '';
const SHEET_URL = process.env.PRODUCTS_URL ||
  'https://docs.google.com/spreadsheets/d/1ueCaltQ9WVP4FaT219AL40yueLH_bFPijYBwsIhPL7w/export?format=csv';

const DB_URL = process.env.DATABASE_URL || '';
const pool = DB_URL ? new Pool({ connectionString: DB_URL, ssl: /sslmode=require/.test(DB_URL) ? { rejectUnauthorized: false } : false,
  max: parseInt(process.env.PG_POOL_MAX || '3', 10) }) : null;

async function initDb() {
  if (!pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS reports (
    id BIGSERIAL PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), device TEXT NOT NULL,
    brand TEXT, model TEXT, vin_tail TEXT, protocol TEXT, battery TEXT, app_version TEXT, lang TEXT,
    code_count INT NOT NULL DEFAULT 0, codes JSONB NOT NULL DEFAULT '[]'::jsonb)`);
  await pool.query(`ALTER TABLE reports ADD COLUMN IF NOT EXISTS user_id BIGINT`);
  await pool.query(`CREATE TABLE IF NOT EXISTS users (
    id BIGSERIAL PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE,
    pass_hash TEXT NOT NULL, plan TEXT NOT NULL DEFAULT 'free', pro_until TIMESTAMPTZ, blocked BOOLEAN NOT NULL DEFAULT false,
    last_seen TIMESTAMPTZ)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ NOT NULL, device TEXT)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value JSONB NOT NULL)`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_until TIMESTAMPTZ`);
  await pool.query(`CREATE TABLE IF NOT EXISTS payments (
    id BIGSERIAL PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    method TEXT NOT NULL, amount_paise INT NOT NULL, days INT NOT NULL DEFAULT 30, ref TEXT NOT NULL, link_url TEXT,
    status TEXT NOT NULL DEFAULT 'pending', decided_at TIMESTAMPTZ)`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS payments_ref ON payments (method, ref)`);
}

// ---------- accounts ----------
const FEATURES = ['scan', 'live', 'clear', 'freeze', 'ecu_info', 'actuator', 'abs', 'ai', 'products', 'report'];
const FEATURE_NAMES = { scan: 'Read DTC / All ECU Scan', live: 'Live Data', clear: 'Clear DTC', freeze: 'Freeze Frame', ecu_info: 'ECU Info',
  actuator: 'Actuator Test', abs: 'ABS', ai: 'AI salah', products: 'Products', report: 'Report share' };
// Subscription (off until the owner ticks "Paywall chalu" in /admin): Read DTC, Live data, AI salah, Products stay free; the rest is Pro. ₹99 / 30 days, 3-day trial for new users.
const DEFAULT_PAYWALL = { enabled: false, pro_features: ['clear', 'freeze', 'ecu_info', 'actuator', 'abs', 'report'],
  price_text: '₹99 / mahina', amount_paise: 9900, days: 30, trial_days: 3, upi_id: '', upi_name: 'YAGAMI WIRE HARNESS', upgrade_whatsapp: '' };
const RZP_ID = process.env.RAZORPAY_KEY_ID || '', RZP_SECRET = process.env.RAZORPAY_KEY_SECRET || '', RZP_HOOK = process.env.RAZORPAY_WEBHOOK_SECRET || '';
const razorpayOn = () => !!(RZP_ID && RZP_SECRET);

function hashPass(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pw, salt, 32, { N: 16384, r: 8, p: 1 });
  return 'scrypt$' + salt.toString('hex') + '$' + h.toString('hex');
}
function checkPass(pw, stored) {
  const [, salt, h] = String(stored).split('$');
  if (!salt || !h) return false;
  const got = crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 32, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(got, Buffer.from(h, 'hex'));
}
const sha = t => crypto.createHash('sha256').update(t).digest('hex');
function normPhone(p) {
  let d = String(p || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}
async function paywall() {
  const { rows } = await pool.query(`SELECT value FROM settings WHERE key='paywall'`);
  return { ...DEFAULT_PAYWALL, ...(rows[0]?.value || {}) };
}
async function userFromReq(req) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return null;
  const { rows } = await pool.query(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash=$1 AND s.expires_at > now()`, [sha(h.slice(7).trim())]);
  return rows[0] || null;
}
async function newSession(userId, device) {
  const token = crypto.randomBytes(32).toString('hex');
  await pool.query(`INSERT INTO sessions (token_hash,user_id,expires_at,device) VALUES ($1,$2,now()+interval '365 days',$3)`,
    [sha(token), userId, String(device || '').slice(0, 64)]);
  return token;
}
function isPro(u) { return u.plan === 'pro' && (!u.pro_until || new Date(u.pro_until) > new Date()); }
function inTrial(u) { return !!u.trial_until && new Date(u.trial_until) > new Date(); }
async function mePayload(u) {
  const pw = await paywall();
  const pro = isPro(u), trial = !pro && inTrial(u);
  const features = Object.fromEntries(FEATURES.map(f => [f, !pw.enabled || pro || trial || !pw.pro_features.includes(f)]));
  const { rows: pend } = await pool.query(`SELECT method, created_at FROM payments WHERE user_id=$1 AND status='pending' AND method='upi' ORDER BY id DESC LIMIT 1`, [u.id]);
  return { ok: true, user: { id: u.id, name: u.name, phone: u.phone, plan: pro ? 'pro' : trial ? 'trial' : 'free', pro_until: u.pro_until, trial_until: u.trial_until },
    features, paywall: { enabled: pw.enabled, price_text: pw.price_text, amount_paise: pw.amount_paise, days: pw.days, upgrade_whatsapp: pw.upgrade_whatsapp,
      pro_features: pw.pro_features, razorpay: razorpayOn(), upi_id: pw.upi_id, upi_name: pw.upi_name, upi_pending: pend.length > 0 } };
}
// Give `days` of Pro, added on top of any time left.
async function grantPro(userId, days) {
  await pool.query(`UPDATE users SET plan='pro', pro_until = (CASE WHEN plan='pro' AND pro_until IS NULL THEN NULL
    ELSE GREATEST(coalesce(pro_until, now()), now()) + ($2::int || ' days')::interval END) WHERE id=$1`, [userId, days]);
}
async function markPaid(paymentId) {
  const { rows } = await pool.query(`UPDATE payments SET status='paid', decided_at=now() WHERE id=$1 AND status='pending' RETURNING user_id, days`, [paymentId]);
  if (rows[0]) await grantPro(rows[0].user_id, rows[0].days);
  return !!rows[0];
}
// ---------- Razorpay (payment links; no SDK needed in the app) ----------
async function rzp(path, body) {
  const r = await fetch('https://api.razorpay.com/v1' + path, { method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Basic ' + Buffer.from(RZP_ID + ':' + RZP_SECRET).toString('base64'), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.description || ('razorpay ' + r.status));
  return j;
}
// Check this user's open Razorpay links; credit any that were paid.
async function syncRazorpay(userId) {
  if (!razorpayOn()) return;
  const { rows } = await pool.query(`SELECT id, ref FROM payments WHERE user_id=$1 AND method='razorpay' AND status='pending' AND created_at > now() - interval '3 days'`, [userId]);
  for (const p of rows) {
    try { const l = await rzp('/payment_links/' + encodeURIComponent(p.ref)); if (l.status === 'paid') await markPaid(p.id); } catch (e) { /* try later */ }
  }
}
// login attempts: 10 per 15 min per IP+phone
const tries = new Map();
function tooManyTries(key) {
  const now = Date.now(), t = (tries.get(key) || []).filter(x => now - x < 15 * 60e3);
  t.push(now); tries.set(key, t); return t.length > 10;
}

// ---------- helpers ----------
function send(res, code, body, type = 'application/json', extra = {}) {
  const data = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': type + '; charset=utf-8', 'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', ...extra });
  res.end(data);
}
function readBody(req, limit = 20000) {
  return new Promise((ok, bad) => {
    let size = 0; const parts = [];
    req.on('data', c => { size += c.length; if (size > limit) { bad(new Error('too large')); req.destroy(); } else parts.push(c); });
    req.on('end', () => ok(Buffer.concat(parts).toString('utf8')));
    req.on('error', bad);
  });
}
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

// simple per-IP limit: 30 reports / hour
const hits = new Map();
function limited(ip) {
  const now = Date.now(), h = (hits.get(ip) || []).filter(t => now - t < 3600e3);
  h.push(now); hits.set(ip, h); return h.length > 30;
}

// ---------- reports ----------
function cleanReport(o) {
  const codes = Array.isArray(o.codes) ? o.codes.slice(0, 60).map(c => ({
    code: str(c.code, 8).toUpperCase(), kind: str(c.kind, 12), ecu: str(c.ecu, 40)
  })).filter(c => /^[PCBU][0-9A-F]{4}$/.test(c.code)) : [];
  const vin = str(o.vin, 20).replace(/[^A-Za-z0-9]/g, '');
  return {
    device: str(o.device, 64) || 'unknown', brand: str(o.brand, 40), model: str(o.model, 60),
    vin_tail: vin ? vin.slice(-6) : '', protocol: str(o.protocol, 60), battery: str(o.battery, 12),
    app_version: str(o.app_version, 16), lang: str(o.lang, 10), codes
  };
}

// ---------- products (Google Sheet CSV → JSON) ----------
function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  const t = text.replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}
function productsFromCsv(text) {
  const rows = parseCsv(text); if (!rows.length) return [];
  const head = rows[0].map(h => h.trim().toLowerCase());
  const idx = (...n) => head.findIndex(h => n.some(x => h === x || h.startsWith(x)));
  const I = { name: idx('name', 'naam', 'product'), price: idx('price', 'daam', 'rate'), category: idx('category', 'type'),
    bikes: idx('bikes', 'bike', 'model'), image: idx('image', 'photo'), description: idx('description', 'details', 'info'), link: idx('link', 'url') };
  if (I.name < 0) return [];
  return rows.slice(1).map(r => Object.fromEntries(Object.entries(I).map(([k, i]) => [k, i >= 0 ? (r[i] || '').trim() : ''])))
    .filter(p => p.name && !/^example/i.test(p.name));
}
let prodCache = { at: 0, items: [] };
async function products() {
  if (Date.now() - prodCache.at < 10 * 60e3) return prodCache.items;
  try {
    const r = await fetch(SHEET_URL, { redirect: 'follow' });
    const t = await r.text();
    if (r.ok && !t.trimStart().startsWith('<')) prodCache = { at: Date.now(), items: productsFromCsv(t) };
  } catch (e) { /* keep old cache */ }
  return prodCache.items;
}

// ---------- admin ----------
function authed(req) {
  if (!ADMIN_PASS) return false;
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const [u, p] = Buffer.from(h.slice(6), 'base64').toString().split(':');
  return u === ADMIN_USER && p === ADMIN_PASS;
}
function csrfToken() { return crypto.createHmac('sha256', ADMIN_PASS || 'x').update('yagami-admin-' + new Date().toISOString().slice(0, 10)).digest('hex').slice(0, 32); }
function askAuth(res) { send(res, 401, 'Login required', 'text/plain', { 'WWW-Authenticate': 'Basic realm="YAGAMI Admin"' }); }

async function adminPage() {
  const q = s => pool.query(s).then(r => r.rows);
  const pw = await paywall();
  const users = await q(`SELECT id, created_at, name, phone, plan, pro_until, trial_until, blocked, last_seen,
     (SELECT count(*)::int FROM reports r WHERE r.user_id = u.id) scans FROM users u ORDER BY id DESC LIMIT 300`);
  const [[ucount]] = await Promise.all([q(`SELECT count(*)::int n, count(*) FILTER (WHERE plan='pro' AND (pro_until IS NULL OR pro_until > now()))::int pro FROM users`)]);
  const pays = await q(`SELECT p.*, u.name, u.phone FROM payments p JOIN users u ON u.id=p.user_id ORDER BY (p.status='pending') DESC, p.id DESC LIMIT 100`);
  const [[earn]] = await Promise.all([q(`SELECT coalesce(sum(amount_paise),0)::int paise, count(*)::int n FROM payments WHERE status='paid' AND decided_at > date_trunc('month', now())`)]);
  const csrf = csrfToken();
  const [[tot], top, bikes, recent] = await Promise.all([
    q(`SELECT count(*)::int n, count(DISTINCT device)::int devices, coalesce(sum(code_count),0)::int codes,
         count(*) FILTER (WHERE created_at > now() - interval '24 hours')::int today FROM reports`),
    q(`SELECT c->>'code' code, count(*)::int n FROM reports, jsonb_array_elements(codes) c GROUP BY 1 ORDER BY 2 DESC LIMIT 10`),
    q(`SELECT coalesce(nullif(brand,''),'—') brand, coalesce(nullif(model,''),'—') model, count(*)::int n FROM reports GROUP BY 1,2 ORDER BY 3 DESC LIMIT 10`),
    q(`SELECT id, created_at, brand, model, vin_tail, battery, code_count, codes, app_version, lang FROM reports ORDER BY id DESC LIMIT 100`)
  ]);
  const card = (l, v, c) => `<div class="stat" style="--c:${c}"><div class="l">${l}</div><div class="v">${v}</div></div>`;
  const time = d => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>YAGAMI Diagnostics · Admin</title><style>
:root{--bg:#0A0A0B;--s1:#121214;--s2:#1A1A1D;--line:#2A2A2F;--t:#F4F3EE;--m:#8E8D95;--y:#FFD60A}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--t);font:15px system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
header{display:flex;align-items:center;gap:12px;padding:14px 18px;border-bottom:1px solid #FFD60A22;position:sticky;top:0;background:var(--bg)}
.b{color:var(--y);font-weight:800;letter-spacing:.2em}.s{color:var(--m);font-size:10px;letter-spacing:.25em;font-weight:700}
main{padding:16px;max-width:1100px;margin:auto}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.stat{background:var(--s1);border:1px solid color-mix(in srgb,var(--c) 40%,transparent);border-radius:16px;padding:14px;border-bottom:3px solid var(--c)}
.stat .l{color:var(--m);font-size:12px;font-weight:700}.stat .v{color:var(--c);font-size:30px;font-weight:800;margin-top:10px}
h2{font-size:17px;margin:22px 0 10px}.card{background:var(--s1);border:1px solid var(--line);border-radius:16px;padding:6px 14px;overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:13.5px}td,th{padding:9px 6px;border-bottom:1px solid var(--line);text-align:left;white-space:nowrap}
th{color:var(--m);font-size:11px;letter-spacing:.08em;text-transform:uppercase}.code{font-family:ui-monospace,monospace;color:#FF453A;font-weight:700}
.pill{display:inline-block;padding:2px 8px;border-radius:999px;background:#FF453A22;border:1px solid #FF453A66;color:#FF453A;font-size:12px;margin:1px}
.two{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px}a{color:var(--y)}
</style></head><body><header><div><div class="b">YAGAMI</div><div class="s">DIAGNOSTICS ADMIN</div></div>
<div style="margin-left:auto"><a href="/admin/reports.csv">⇩ CSV</a></div></header><main>
<div class="grid">${card('Total scans', tot.n, '#FFD60A')}${card('Phones', tot.devices, '#4DA3FF')}${card('Fault codes', tot.codes, '#FF453A')}${card('Last 24 h', tot.today, '#30D158')}${card('Users', ucount.n, '#BF5AF2')}${card('Pro users', ucount.pro, '#FF9F0A')}${card('Is mahine kamai', '₹' + Math.round(earn.paise / 100), '#30D158')}</div>
<h2>Payments ${pays.some(p => p.status === 'pending') ? '<span class="pill">naye UPI check karein</span>' : ''}</h2><div class="card"><table><tr><th>Time</th><th>User</th><th>Tarika</th><th>Amount</th><th>UTR / Ref</th><th>Status</th><th></th></tr>
${pays.map(p => { const b = (act, label) => `<form method="post" action="/admin/payment" style="display:inline"><input type="hidden" name="csrf" value="${csrf}"><input type="hidden" name="id" value="${p.id}"><input type="hidden" name="act" value="${act}"><button style="margin:2px;padding:4px 8px;border-radius:8px;border:1px solid var(--line);background:var(--s2);color:var(--t)">${label}</button></form>`;
  return `<tr><td>${time(p.created_at)}</td><td>${esc(p.name)} · ${esc(p.phone)}</td><td>${p.method === 'upi' ? 'UPI (khud check)' : 'Razorpay'}</td><td>₹${Math.round(p.amount_paise / 100)}</td>
  <td style="font-family:ui-monospace,monospace">${esc(p.ref)}</td><td>${p.status === 'paid' ? '<b style="color:#30D158">Paid</b>' : p.status === 'rejected' ? '<span style="color:#FF453A">Rejected</span>' : '<b style="color:#FF9F0A">Pending</b>'}</td>
  <td>${p.status === 'pending' && p.method === 'upi' ? b('approve', '✓ Paisa aaya, Pro do') + b('reject', '✗ Nahi aaya') : ''}</td></tr>`; }).join('') || '<tr><td colspan=7>Abhi koi payment nahi.</td></tr>'}</table>
<div style="color:var(--m);font-size:12px;padding:8px 0">UPI wale payment: apne bank/UPI app mein UTR milao, phir ✓ dabao. Razorpay wale apne-aap Paid ho jaate hain. Razorpay: ${razorpayOn() ? '<b style="color:#30D158">chalu</b>' : '<b style="color:#FF9F0A">keys nahi daali</b>'}</div></div>
<h2>Paid plan (paywall)</h2><div class="card" style="padding:14px"><form method="post" action="/admin/paywall">
<input type="hidden" name="csrf" value="${csrf}">
<label style="display:block;margin-bottom:10px"><input type="checkbox" name="enabled" ${pw.enabled ? 'checked' : ''}> <b>Paywall chalu</b> <span style="color:var(--m)">(band = sab kuch sabke liye free)</span></label>
<div style="color:var(--m);font-size:13px;margin-bottom:6px">Ye features sirf Pro users ke liye:</div>
${FEATURES.map(f => `<label style="display:inline-block;margin:4px 12px 4px 0"><input type="checkbox" name="f_${f}" ${pw.pro_features.includes(f) ? 'checked' : ''}> ${FEATURE_NAMES[f]}</label>`).join('')}
<div style="margin-top:10px"><input name="price_text" value="${esc(pw.price_text)}" placeholder="Price text, jaise: Pro ₹99/mahina" style="width:100%;padding:10px;border-radius:10px;border:1px solid var(--line);background:var(--s2);color:var(--t)"></div>
<div style="margin-top:8px"><input name="upgrade_whatsapp" value="${esc(pw.upgrade_whatsapp)}" placeholder="Madad ke liye WhatsApp number" style="width:100%;padding:10px;border-radius:10px;border:1px solid var(--line);background:var(--s2);color:var(--t)"></div>
<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px;margin-top:8px">
<label style="color:var(--m);font-size:12px">Daam (₹)<input name="amount_rs" type="number" value="${Math.round(pw.amount_paise / 100)}" style="width:100%;padding:10px;border-radius:10px;border:1px solid var(--line);background:var(--s2);color:var(--t)"></label>
<label style="color:var(--m);font-size:12px">Kitne din ka<input name="days" type="number" value="${pw.days}" style="width:100%;padding:10px;border-radius:10px;border:1px solid var(--line);background:var(--s2);color:var(--t)"></label>
<label style="color:var(--m);font-size:12px">Free trial (din)<input name="trial_days" type="number" value="${pw.trial_days}" style="width:100%;padding:10px;border-radius:10px;border:1px solid var(--line);background:var(--s2);color:var(--t)"></label></div>
<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px;margin-top:8px">
<label style="color:var(--m);font-size:12px">Aapki UPI ID (jaise naam@okaxis)<input name="upi_id" value="${esc(pw.upi_id)}" style="width:100%;padding:10px;border-radius:10px;border:1px solid var(--line);background:var(--s2);color:var(--t)"></label>
<label style="color:var(--m);font-size:12px">UPI par naam<input name="upi_name" value="${esc(pw.upi_name)}" style="width:100%;padding:10px;border-radius:10px;border:1px solid var(--line);background:var(--s2);color:var(--t)"></label></div>
<button style="margin-top:12px;padding:10px 18px;border:0;border-radius:10px;background:var(--y);font-weight:800">Save</button></form></div>
<h2>Users</h2><div class="card"><table><tr><th>Naam</th><th>Mobile</th><th>Plan</th><th>Scans</th><th>Last seen</th><th></th></tr>
${users.map(u => { const btn = (act, label, extra = '') => `<form method="post" action="/admin/user" style="display:inline"><input type="hidden" name="csrf" value="${csrf}"><input type="hidden" name="id" value="${u.id}"><input type="hidden" name="act" value="${act}">${extra}<button style="margin:2px;padding:4px 8px;border-radius:8px;border:1px solid var(--line);background:var(--s2);color:var(--t)">${label}</button></form>`;
  return `<tr style="${u.blocked ? 'opacity:.5' : ''}"><td>${esc(u.name)}</td><td>${esc(u.phone)}</td><td>${isPro(u) ? `<b style="color:#FF9F0A">PRO</b>${u.pro_until ? ' till ' + time(u.pro_until) : ' hamesha'}` : inTrial(u) ? `<span style="color:#4DA3FF">Trial</span> till ${time(u.trial_until)}` : 'Free'}</td>
  <td>${u.scans}</td><td>${u.last_seen ? time(u.last_seen) : '—'}</td><td>${u.plan === 'pro' ? btn('free', 'Free karo') : btn('pro', 'Pro 30 din', '<input type="hidden" name="days" value="30">') + btn('pro', 'Pro hamesha')}
  ${u.blocked ? btn('unblock', 'Unblock') : btn('block', 'Block')}</td></tr>`; }).join('') || '<tr><td colspan=6>Abhi koi user nahi.</td></tr>'}</table></div>
<div class="two"><div><h2>Top fault codes</h2><div class="card"><table><tr><th>Code</th><th>Count</th></tr>
${top.map(r => `<tr><td class="code">${esc(r.code)}</td><td>${r.n}</td></tr>`).join('') || '<tr><td colspan=2>—</td></tr>'}</table></div></div>
<div><h2>Bikes</h2><div class="card"><table><tr><th>Bike</th><th>Scans</th></tr>
${bikes.map(r => `<tr><td>${esc(r.brand)} ${esc(r.model)}</td><td>${r.n}</td></tr>`).join('') || '<tr><td colspan=2>—</td></tr>'}</table></div></div></div>
<h2>Latest scans</h2><div class="card"><table><tr><th>Time</th><th>Bike</th><th>VIN</th><th>Battery</th><th>Codes</th><th>App</th></tr>
${recent.map(r => `<tr><td>${time(r.created_at)}</td><td>${esc(r.brand)} ${esc(r.model)}</td><td>${r.vin_tail ? '…' + esc(r.vin_tail) : '—'}</td>
<td>${esc(r.battery) || '—'}</td><td>${(r.codes || []).map(c => `<span class="pill">${esc(c.code)}</span>`).join('') || '<span style="color:#30D158">clear</span>'}</td>
<td>${esc(r.app_version)} ${esc(r.lang)}</td></tr>`).join('') || '<tr><td colspan=6>Abhi koi scan nahi aaya.</td></tr>'}</table></div>
</main></body></html>`;
}

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  try {
    if (req.method === 'OPTIONS') return send(res, 204, '');
    if (url.pathname === '/' || url.pathname === '/health') return send(res, 200, { ok: true, service: 'yagami-diagnostics', db: !!pool });

    if (url.pathname === '/api/reports' && req.method === 'POST') {
      if (!pool) return send(res, 503, { ok: false, error: 'db not configured' });
      const user = await userFromReq(req);
      if (!user || user.blocked) return send(res, 401, { ok: false, error: 'login required' });
      if (limited(ip)) return send(res, 429, { ok: false, error: 'too many' });
      let o; try { o = JSON.parse(await readBody(req)); } catch (e) { return send(res, 400, { ok: false, error: 'bad json' }); }
      const r = cleanReport(o);
      const { rows } = await pool.query(
        `INSERT INTO reports (device,brand,model,vin_tail,protocol,battery,app_version,lang,code_count,codes,user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [r.device, r.brand, r.model, r.vin_tail, r.protocol, r.battery, r.app_version, r.lang, r.codes.length, JSON.stringify(r.codes), user.id]);
      return send(res, 200, { ok: true, id: rows[0].id });
    }


    if (url.pathname === '/api/auth/register' && req.method === 'POST') {
      if (!pool) return send(res, 503, { ok: false, error: 'db not configured' });
      if (limited('reg:' + ip)) return send(res, 429, { ok: false, error: 'Bahut zyada koshish. Thodi der baad try karein.' });
      let o; try { o = JSON.parse(await readBody(req, 4000)); } catch (e) { return send(res, 400, { ok: false, error: 'bad json' }); }
      const name = str(o.name, 60), phone = normPhone(o.phone), pw = typeof o.password === 'string' ? o.password : '';
      if (name.length < 2) return send(res, 400, { ok: false, error: 'Apna naam likhein.' });
      if (!phone) return send(res, 400, { ok: false, error: 'Sahi 10 digit mobile number likhein.' });
      if (pw.length < 6 || pw.length > 100) return send(res, 400, { ok: false, error: 'Password kam se kam 6 akshar ka ho.' });
      try {
        const pwl = await paywall();
        const { rows } = await pool.query(`INSERT INTO users (name,phone,pass_hash,last_seen,trial_until) VALUES ($1,$2,$3,now(),
          CASE WHEN $4::int > 0 THEN now() + ($4::int || ' days')::interval ELSE NULL END) RETURNING *`, [name, phone, hashPass(pw), pwl.trial_days || 0]);
        const token = await newSession(rows[0].id, o.device);
        return send(res, 200, { ...(await mePayload(rows[0])), token });
      } catch (e) {
        if (e.code === '23505') return send(res, 409, { ok: false, error: 'Is number se account pehle se hai. Login karein.' });
        throw e;
      }
    }
    if (url.pathname === '/api/auth/login' && req.method === 'POST') {
      if (!pool) return send(res, 503, { ok: false, error: 'db not configured' });
      let o; try { o = JSON.parse(await readBody(req, 4000)); } catch (e) { return send(res, 400, { ok: false, error: 'bad json' }); }
      const phone = normPhone(o.phone), pw = typeof o.password === 'string' ? o.password : '';
      if (tooManyTries(ip + ':' + phone)) return send(res, 429, { ok: false, error: 'Bahut zyada galat koshish. 15 minute baad try karein.' });
      const { rows } = phone ? await pool.query(`SELECT * FROM users WHERE phone=$1`, [phone]) : { rows: [] };
      const u = rows[0];
      if (!u || !checkPass(pw, u.pass_hash)) return send(res, 401, { ok: false, error: 'Mobile number ya password galat hai.' });
      if (u.blocked) return send(res, 403, { ok: false, error: 'Ye account band hai. YAGAMI se sampark karein.' });
      await pool.query(`UPDATE users SET last_seen=now() WHERE id=$1`, [u.id]);
      const token = await newSession(u.id, o.device);
      return send(res, 200, { ...(await mePayload(u)), token });
    }
    if (url.pathname === '/api/me') {
      if (!pool) return send(res, 503, { ok: false, error: 'db not configured' });
      const u = await userFromReq(req);
      if (!u) return send(res, 401, { ok: false, error: 'login required' });
      if (u.blocked) return send(res, 403, { ok: false, error: 'Ye account band hai. YAGAMI se sampark karein.' });
      await pool.query(`UPDATE users SET last_seen=now() WHERE id=$1`, [u.id]);
      await syncRazorpay(u.id);
      const { rows: fresh } = await pool.query(`SELECT * FROM users WHERE id=$1`, [u.id]);
      return send(res, 200, await mePayload(fresh[0]));
    }
    // ---- subscription payments ----
    if (url.pathname === '/api/pay/razorpay' && req.method === 'POST') {
      if (!pool) return send(res, 503, { ok: false, error: 'db not configured' });
      const u = await userFromReq(req);
      if (!u || u.blocked) return send(res, 401, { ok: false, error: 'login required' });
      if (!razorpayOn()) return send(res, 400, { ok: false, error: 'Online payment abhi chalu nahi hai. UPI se pay karein.' });
      if (limited('pay:' + u.id)) return send(res, 429, { ok: false, error: 'Bahut zyada koshish. Thodi der baad try karein.' });
      const pw = await paywall();
      const ref = 'yd_' + u.id + '_' + Date.now();
      const link = await rzp('/payment_links', { amount: pw.amount_paise, currency: 'INR', accept_partial: false, reference_id: ref,
        description: `YAGAMI Diagnostics Pro – ${pw.days} din`, customer: { name: u.name, contact: '+91' + u.phone },
        notify: { sms: false, email: false }, reminder_enable: false, notes: { user_id: String(u.id) },
        expire_by: Math.floor(Date.now() / 1000) + 2 * 24 * 3600 });
      await pool.query(`INSERT INTO payments (user_id,method,amount_paise,days,ref,link_url) VALUES ($1,'razorpay',$2,$3,$4,$5)`,
        [u.id, pw.amount_paise, pw.days, link.id, link.short_url]);
      return send(res, 200, { ok: true, url: link.short_url });
    }
    if (url.pathname === '/api/pay/upi' && req.method === 'POST') {
      if (!pool) return send(res, 503, { ok: false, error: 'db not configured' });
      const u = await userFromReq(req);
      if (!u || u.blocked) return send(res, 401, { ok: false, error: 'login required' });
      if (limited('upi:' + u.id)) return send(res, 429, { ok: false, error: 'Bahut zyada koshish. Thodi der baad try karein.' });
      let o; try { o = JSON.parse(await readBody(req, 2000)); } catch (e) { return send(res, 400, { ok: false, error: 'bad json' }); }
      const utr = String(o.utr || '').replace(/\s/g, '').toUpperCase();
      if (!/^[A-Z0-9]{10,22}$/.test(utr)) return send(res, 400, { ok: false, error: 'Sahi UTR / Transaction ID likhein (12 ank ka hota hai).' });
      const pw = await paywall();
      try {
        await pool.query(`INSERT INTO payments (user_id,method,amount_paise,days,ref) VALUES ($1,'upi',$2,$3,$4)`, [u.id, pw.amount_paise, pw.days, utr]);
      } catch (e) {
        if (e.code === '23505') return send(res, 409, { ok: false, error: 'Ye UTR pehle hi bheja ja chuka hai.' });
        throw e;
      }
      return send(res, 200, { ok: true, message: 'UTR mil gaya. YAGAMI check karke Pro chalu karega (aam taur par kuch ghanton mein).' });
    }
    if (url.pathname === '/api/pay/webhook' && req.method === 'POST') {
      const raw = await readBody(req, 100000);
      if (!RZP_HOOK || !pool) return send(res, 200, { ok: true });
      const sig = crypto.createHmac('sha256', RZP_HOOK).update(raw).digest('hex');
      const got = String(req.headers['x-razorpay-signature'] || '');
      if (got.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(sig))) return send(res, 400, { ok: false });
      let ev; try { ev = JSON.parse(raw); } catch (e) { return send(res, 400, { ok: false }); }
      if (ev.event === 'payment_link.paid') {
        const id = ev.payload?.payment_link?.entity?.id;
        const { rows } = await pool.query(`SELECT id FROM payments WHERE method='razorpay' AND ref=$1`, [id]);
        if (rows[0]) await markPaid(rows[0].id);
      }
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
      const h = req.headers.authorization || '';
      if (pool && h.startsWith('Bearer ')) await pool.query(`DELETE FROM sessions WHERE token_hash=$1`, [sha(h.slice(7).trim())]);
      return send(res, 200, { ok: true });
    }

    if (url.pathname === '/api/products') return send(res, 200, { ok: true, items: await products() }, 'application/json', { 'Cache-Control': 'max-age=300' });

    if (url.pathname === '/admin' || url.pathname === '/admin/') {
      if (!authed(req)) return askAuth(res);
      if (!pool) return send(res, 503, 'Database not configured', 'text/plain');
      return send(res, 200, await adminPage(), 'text/html');
    }
    if (url.pathname.startsWith('/admin/') && req.method === 'POST') {
      if (!authed(req)) return askAuth(res);
      const form = new URLSearchParams(await readBody(req, 4000));
      if (form.get('csrf') !== csrfToken()) return send(res, 403, 'Bad form token, page reload karein.', 'text/plain');
      if (url.pathname === '/admin/user') {
        const id = parseInt(form.get('id'), 10), act = form.get('act');
        if (act === 'pro') await pool.query(`UPDATE users SET plan='pro', pro_until=CASE WHEN $2::int > 0 THEN now() + ($2::int || ' days')::interval ELSE NULL END WHERE id=$1`, [id, parseInt(form.get('days') || '0', 10) || 0]);
        if (act === 'free') await pool.query(`UPDATE users SET plan='free', pro_until=NULL WHERE id=$1`, [id]);
        if (act === 'block') { await pool.query(`UPDATE users SET blocked=true WHERE id=$1`, [id]); await pool.query(`DELETE FROM sessions WHERE user_id=$1`, [id]); }
        if (act === 'unblock') await pool.query(`UPDATE users SET blocked=false WHERE id=$1`, [id]);
      }
      if (url.pathname === '/admin/payment') {
        const id = parseInt(form.get('id'), 10), act = form.get('act');
        if (act === 'approve') await markPaid(id);
        if (act === 'reject') await pool.query(`UPDATE payments SET status='rejected', decided_at=now() WHERE id=$1 AND status='pending'`, [id]);
      }
      if (url.pathname === '/admin/paywall') {
        const num = (k, lo, hi, d) => { const n = parseInt(form.get(k), 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
        const v = { enabled: form.get('enabled') === 'on', pro_features: FEATURES.filter(f => form.get('f_' + f) === 'on'),
          price_text: str(form.get('price_text'), 120), upgrade_whatsapp: (form.get('upgrade_whatsapp') || '').replace(/\D/g, '').slice(0, 13),
          amount_paise: num('amount_rs', 1, 100000, 99) * 100, days: num('days', 1, 3650, 30), trial_days: num('trial_days', 0, 60, 3),
          upi_id: str(form.get('upi_id'), 60).replace(/\s/g, ''), upi_name: str(form.get('upi_name'), 60) };
        await pool.query(`INSERT INTO settings (key,value) VALUES ('paywall',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [JSON.stringify(v)]);
      }
      res.writeHead(303, { Location: '/admin' }); return res.end();
    }
    if (url.pathname === '/admin/reports.csv') {
      if (!authed(req)) return askAuth(res);
      const { rows } = await pool.query(`SELECT created_at,brand,model,vin_tail,protocol,battery,app_version,lang,codes FROM reports ORDER BY id DESC LIMIT 5000`);
      const line = a => a.map(v => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(',');
      const csv = [line(['time', 'brand', 'model', 'vin_last6', 'protocol', 'battery', 'app', 'lang', 'codes'])]
        .concat(rows.map(r => line([new Date(r.created_at).toISOString(), r.brand, r.model, r.vin_tail, r.protocol, r.battery, r.app_version, r.lang,
          (r.codes || []).map(c => c.code + ':' + c.kind).join(' ')]))).join('\n');
      return send(res, 200, csv, 'text/csv', { 'Content-Disposition': 'attachment; filename="yagami-scans.csv"' });
    }
    send(res, 404, { ok: false, error: 'not found' });
  } catch (e) {
    console.error(e);
    send(res, 500, { ok: false, error: 'server error' });
  }
});

if (require.main === module) {
  initDb().catch(e => console.error('db init', e.message)).finally(() => server.listen(PORT, () => console.log('listening on', PORT)));
}
module.exports = { cleanReport, productsFromCsv, parseCsv, normPhone, hashPass, checkPass };
