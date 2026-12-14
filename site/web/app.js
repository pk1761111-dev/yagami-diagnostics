// YAGAMI Diagnostics web version: same code database, languages and "Turant salah" rules as the app.
const API = 'https://yagami-diagnostics-api.onrender.com';
const LANGS = [["en","English"],["hi","हिंदी"],["hinglish","Hinglish"],["mr","मराठी"],["gu","ગુજરાતી"],["ta","தமிழ்"],["te","తెలుగు"],["kn","ಕನ್ನಡ"],["ml","മലയാളം"]];
let DB = {}, L = { code: 'hinglish', exact: {}, fb: {}, pat: [], fbPat: [] };
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---- translation (same algorithm as Lang.kt) ----
function compile(m) {
  return Object.entries(m).filter(([k]) => k.includes('{0}'))
    .sort((a, b) => b[0].replace(/\{\d\}/g, '').length - a[0].replace(/\{\d\}/g, '').length)
    .map(([k, v]) => ({ rx: new RegExp('^' + k.split(/\{\d\}/).map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('([\\s\\S]+?)') + '$'),
      order: [...k.matchAll(/\{(\d)\}/g)].map(x => +x[1]), v }));
}
function applyPat(s, list, d) {
  for (const p of list) {
    const m = s.match(p.rx); if (!m) continue;
    let out = p.v; p.order.forEach((idx, gi) => { out = out.replace('{' + idx + '}', tr(m[gi + 1], d + 1)); });
    if (out !== s) return out;
  }
  return null;
}
function tr(s, d = 0) {
  if (L.code === 'hinglish' || !s || !s.trim() || d > 3) return s;
  if (L.exact[s] != null) return L.exact[s];
  if (L.fb[s] != null) return L.fb[s];
  const t = s.trim(); if (t !== s) { const r = tr(t, d); if (r !== t) return s.replace(t, r); }
  if (s.includes('\n')) return s.split('\n').map(x => tr(x, d + 1)).join('\n');
  return applyPat(s, L.pat, d) ?? applyPat(s, L.fbPat, d) ?? s;
}
async function loadLang(code) {
  L.code = code; localStorage.setItem('lang', code);
  const get = c => fetch('/data/lang/' + c + '.json').then(r => r.ok ? r.json() : { strings: {} }).then(j => j.strings).catch(() => ({}));
  L.exact = code === 'hinglish' ? {} : await get(code);
  L.fb = (code === 'hinglish' || code === 'en') ? {} : await get('en');
  L.pat = compile(L.exact); L.fbPat = compile(L.fb);
  document.querySelectorAll('[data-t]').forEach(e => e.textContent = tr(e.dataset.t));
  renderCodes(); if (lastAdvice) showAdvice(); if (prods) renderProducts();
}

// ---- Turant salah (same rules as Advisor.kt) ----
function family(code) {
  const c = code.toUpperCase(), sys = c[0], d1 = c[1], d2 = c[2];
  if (d1 !== '0' && sys === 'P') return ["Company-specific engine code", ["Ye code har company (Bajaj/TVS/Hero/Honda…) ka alag hota hai"], ["Bike ke service manual mein ye code dekho", "Company ke authorised service center ke tool se confirm karwao"]];
  if (sys === 'C') return ["Chassis / ABS fault", ["Wheel speed sensor ya uski wiring", "ABS unit / fuse"], ["ABS fuse aur wheel sensors check karo", "Brakes test karke hi bike chalao"]];
  if (sys === 'B') return ["Body electrical fault", ["Lights/switch/meter ki wiring"], ["Related fuse aur connector check karo"]];
  if (sys === 'U') return ["Module communication fault", ["Module ka connector dhila", "CAN wiring", "Battery voltage kam"], ["Battery check karo", "Modules ke connector check karo"]];
  return ({
    '0': ["Fuel / air sensor fault", ["Sensor ya uski wiring", "Connector dhila ya corroded"], ["Related sensor ka connector check karo", "Live Data mein us sensor ki value dekho"]],
    '2': ["Fuel injector / fuel system fault", ["Injector ya uski wiring", "Fuel pump / pressure"], ["Injector connector aur resistance check karo", "Fuel pump ki awaaz aur pressure check karo"]],
    '3': ["Ignition / misfire fault", ["Spark plug, coil ya pickup", "Wiring"], ["Spark plug aur coil check karo", "Pickup coil wiring check karo"]],
    '4': ["Emission control fault", ["Exhaust / catalyst / O2 sensor"], ["Exhaust leak aur O2 sensor check karo"]],
    '5': ["Speed / idle / voltage fault", ["Speed sensor, idle valve ya charging system"], ["Live Data mein speed aur idle RPM dekho", "Battery aur charging voltage check karo"]],
    '6': ["ECU / output circuit fault", ["ECU ka ground ya supply", "Koi output (relay, pump) ki wiring"], ["Battery, fuse aur ECU ground check karo"]]
  })[d2 === '1' ? '0' : d2] || ["Transmission / other fault", ["Service manual mein dekhein"], ["Service center se confirm karwao"]];
}
function advise(codes, battery) {
  const list = codes.map(code => { const e = DB[code]; if (e && e.c && e.c.length) return { code, name: e.n, causes: e.c, checks: e.s, db: true };
    const f = family(code); return { code, name: (e && e.n) || f[0], causes: f[1], checks: f[2], db: false }; });
  const safety = [], first = []; const v = parseFloat(String(battery).replace(/[^0-9.]/g, ''));
  if (!isNaN(v) && v < 12) { safety.push(`Battery kamzor hai (${v.toFixed(1)}V). Kam voltage se ECU galat sensor codes bhi daal deta hai.`);
    first.push('Battery charge/check karo (engine band par 12.4V+ hona chahiye, chalu par 13.5–14.5V). Phir codes clear karke dobara scan karo.'); }
  else if (!isNaN(v) && v < 12.4) first.push(`Battery thodi kam hai (${v.toFixed(1)}V) — charge kar lo.`);
  const all = list.map(x => x.code);
  if (all.some(c => c[0] === 'C')) safety.push('ABS / brakes ka code hai — brakes test kiye bina bike mat chalao.');
  if (all.some(c => c === 'P0217' || c === 'P0118')) safety.push('Engine overheat ka code hai — engine garam ho to bike mat chalao.');
  if (all.some(c => c.startsWith('P030'))) safety.push('Misfire code hai — lambi/tez ride mat karo, engine aur exhaust ko nuksaan ho sakta hai.');
  const sensors = list.filter(x => x.code.startsWith('P0') && '015'.includes(x.code[2])).length;
  if (sensors >= 2) first.push(`Ek saath ${sensors} sensor codes hain — common ground, main connector ya battery ki problem ho sakti hai. Pehle ye check karo.`);
  list.forEach(a => a.checks[0] && first.push(`${a.code}: ${a.checks[0]}`));
  first.push('Theek karne ke baad codes clear karo, ek test ride lo aur dobara scan karo. Code wapas aaye tabhi part badlo.');
  return { safety, first: [...new Set(first)], list };
}
let lastAdvice = null;
function showAdvice() {
  const a = lastAdvice, el = $('#advice');
  if (!a.list.length) { el.innerHTML = `<div class="card">${esc(tr('Koi fault code nahi hai.'))}</div>`; return; }
  el.innerHTML = a.safety.map(s => `<div class="banner"><span class="tag">${esc(tr('SAFETY'))}</span><div>${esc(tr(s))}</div></div>`).join('') +
    `<div class="card"><div class="lbl">${esc(tr('Sabse pehle ye karo'))}</div><ol>${a.first.map(s => `<li>${esc(tr(s))}</li>`).join('')}</ol></div>` +
    a.list.map(c => codeCard(c)).join('');
}
function codeCard(c, kind) {
  return `<div class="card edge" style="--c:var(--r)">${kind ? `<div class="kind">${esc(tr(kind))}</div>` : ''}
  <div><span class="code">${esc(c.code)}</span> — <b>${esc(tr(c.name))}</b></div>
  <div class="lbl">${esc(tr('Sambhavit kaaran'))}</div><ul>${c.causes.map(x => `<li>${esc(tr(x))}</li>`).join('')}</ul>
  <div class="lbl">${esc(tr('Jaanch'))}</div><ol>${c.checks.map(x => `<li>${esc(tr(x))}</li>`).join('')}</ol>
  ${c.db ? '' : `<div class="muted" style="font-size:12px">${esc(tr('Is code ki khaas jaankari database mein nahi hai; ye code ke group ke hisaab se aam salah hai.'))}</div>`}</div>`;
}

// ---- code list ----
function renderCodes() {
  const q = ($('#q').value || '').trim().toLowerCase();
  const rows = Object.entries(DB).filter(([k, v]) => !q || k.toLowerCase().includes(q) || v.n.toLowerCase().includes(q) || tr(v.n).toLowerCase().includes(q)).slice(0, 40);
  $('#list').innerHTML = rows.map(([k, v]) => codeCard({ code: k, name: v.n, causes: v.c, checks: v.s, db: true })).join('');
}

// ---- products ----
let prods = null;
function renderProducts() {
  if (!prods.length) { $('#pmsg').textContent = tr('Abhi koi product nahi'); return; }
  $('#pmsg').textContent = '';
  $('#plist').innerHTML = prods.map(p => `<div class="card prod">${p.image ? `<img loading="lazy" src="${esc(directImg(p.image))}" alt="">` : '<img alt="">'}
    <div><div class="muted" style="font-size:11px">${esc(p.category)}</div><b>${esc(p.name)}</b>
    <div class="price">${esc(p.price || tr('Price ke liye poochhein'))}</div></div></div>`).join('');
}
function directImg(u) { const m = u.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?.*id=)([A-Za-z0-9_-]{10,})/); return m ? 'https://drive.google.com/uc?export=view&id=' + m[1] : u; }
async function loadProducts() {
  $('#pmsg').textContent = '…';
  try { const j = await (await fetch(API + '/api/products')).json(); prods = j.items || []; } catch (e) { prods = []; }
  renderProducts();
}

// ---- boot ----
document.querySelectorAll('nav button').forEach(b => b.onclick = () => {
  document.querySelectorAll('nav button').forEach(x => x.classList.toggle('on', x === b));
  document.querySelectorAll('main section').forEach(s => s.classList.toggle('hide', s.id !== 'tab-' + b.dataset.tab));
  if (b.dataset.tab === 'products' && !prods) loadProducts();
});
$('#go').onclick = () => {
  const codes = [...new Set(($('#codes').value.toUpperCase().match(/[PCBU][0-9A-F]{4}/g) || []))];
  lastAdvice = advise(codes, $('#batt').value); showAdvice();
};
$('#q').oninput = renderCodes;
const sel = $('#lang'); sel.innerHTML = LANGS.map(([c, n]) => `<option value="${c}">${n}</option>`).join('');
sel.onchange = () => loadLang(sel.value);
fetch('/data/dtc_codes.json').then(r => r.json()).then(j => { DB = j.codes; const c = localStorage.getItem('lang') || 'hinglish'; sel.value = c; loadLang(c); });
