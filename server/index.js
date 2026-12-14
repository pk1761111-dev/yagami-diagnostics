// YAGAMI Diagnostics API (Render free web service + Neon Postgres)
//  POST /api/reports        scan report from the app
//  GET  /api/products       Google Sheet products as JSON (cached)
//  GET  /admin              dashboard (basic auth: ADMIN_USER / ADMIN_PASS)
//  GET  /admin/reports.csv  export
const http = require('http');
const { Pool } = require('pg');

const PORT = process.env.PORT || 10000;
const ADMIN_USER = process.env.ADMIN_USER || 'yagami';
const ADMIN_PASS = process.env.ADMIN_PASS || '';
const SHEET_URL = process.env.PRODUCTS_URL ||
  'https://docs.google.com/spreadsheets/d/1ueCaltQ9WVP4FaT219AL40yueLH_bFPijYBwsIhPL7w/export?format=csv';

const pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 3 }) : null;

async function initDb() {
  if (!pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS reports (
    id BIGSERIAL PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), device TEXT NOT NULL,
    brand TEXT, model TEXT, vin_tail TEXT, protocol TEXT, battery TEXT, app_version TEXT, lang TEXT,
    code_count INT NOT NULL DEFAULT 0, codes JSONB NOT NULL DEFAULT '[]'::jsonb)`);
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
function askAuth(res) { send(res, 401, 'Login required', 'text/plain', { 'WWW-Authenticate': 'Basic realm="YAGAMI Admin"' }); }

async function adminPage() {
  const q = s => pool.query(s).then(r => r.rows);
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
<div class="grid">${card('Total scans', tot.n, '#FFD60A')}${card('Phones', tot.devices, '#4DA3FF')}${card('Fault codes', tot.codes, '#FF453A')}${card('Last 24 h', tot.today, '#30D158')}</div>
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
  try {
    if (req.method === 'OPTIONS') return send(res, 204, '');
    if (url.pathname === '/' || url.pathname === '/health') return send(res, 200, { ok: true, service: 'yagami-diagnostics', db: !!pool });

    if (url.pathname === '/api/reports' && req.method === 'POST') {
      if (!pool) return send(res, 503, { ok: false, error: 'db not configured' });
      const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
      if (limited(ip)) return send(res, 429, { ok: false, error: 'too many' });
      let o; try { o = JSON.parse(await readBody(req)); } catch (e) { return send(res, 400, { ok: false, error: 'bad json' }); }
      const r = cleanReport(o);
      const { rows } = await pool.query(
        `INSERT INTO reports (device,brand,model,vin_tail,protocol,battery,app_version,lang,code_count,codes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [r.device, r.brand, r.model, r.vin_tail, r.protocol, r.battery, r.app_version, r.lang, r.codes.length, JSON.stringify(r.codes)]);
      return send(res, 200, { ok: true, id: rows[0].id });
    }

    if (url.pathname === '/api/products') return send(res, 200, { ok: true, items: await products() }, 'application/json', { 'Cache-Control': 'max-age=300' });

    if (url.pathname === '/admin' || url.pathname === '/admin/') {
      if (!authed(req)) return askAuth(res);
      if (!pool) return send(res, 503, 'Database not configured', 'text/plain');
      return send(res, 200, await adminPage(), 'text/html');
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
module.exports = { cleanReport, productsFromCsv, parseCsv };
