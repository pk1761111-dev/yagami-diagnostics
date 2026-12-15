// Integration test for subscription flow. Needs a throwaway Postgres in DATABASE_URL.
const assert = require('assert');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { Pool } = require('pg');
const PORT = 10991, B = 'http://127.0.0.1:' + PORT;
const env = { ...process.env, PORT, ADMIN_PASS: 'testpass', RAZORPAY_WEBHOOK_SECRET: 'hooksecret' };
const j = async (path, opts = {}) => { const r = await fetch(B + path, opts); let b = {}; try { b = await r.json(); } catch (e) {} return [r.status, b]; };
(async () => {
  const srv = spawn('node', ['index.js'], { env, stdio: 'inherit' });
  await new Promise(r => setTimeout(r, 2500));
  const db = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    let [c, me] = await j('/api/me');
    await db.query(`INSERT INTO settings (key,value) VALUES ('paywall','{"enabled":true}') ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`);
    [c, me] = await j('/api/auth/register', { method: 'POST', body: JSON.stringify({ name: 'Test', phone: '9876543210', password: 'secret12' }) });
    assert.strictEqual(c, 200); const tok = me.token; const H = { Authorization: 'Bearer ' + tok };
    assert.strictEqual(me.user.plan, 'trial'); assert.strictEqual(me.features.clear, true); assert.strictEqual(me.paywall.amount_paise, 9900);
    await db.query(`UPDATE users SET trial_until = now() - interval '1 hour'`);
    [c, me] = await j('/api/me', { headers: H });
    assert.strictEqual(me.user.plan, 'free'); assert.strictEqual(me.features.clear, false); assert.strictEqual(me.features.abs, false);
    assert.strictEqual(me.features.scan, true); assert.strictEqual(me.features.live, true); assert.strictEqual(me.features.ai, true); assert.strictEqual(me.features.products, true);
    [c] = await j('/api/pay/upi', { method: 'POST', headers: H, body: JSON.stringify({ utr: '12' }) }); assert.strictEqual(c, 400);
    [c] = await j('/api/pay/upi', { method: 'POST', headers: H, body: JSON.stringify({ utr: '412345678901' }) }); assert.strictEqual(c, 200);
    [c] = await j('/api/pay/upi', { method: 'POST', headers: H, body: JSON.stringify({ utr: '412345678901' }) }); assert.strictEqual(c, 409);
    [c, me] = await j('/api/me', { headers: H }); assert.strictEqual(me.paywall.upi_pending, true); assert.strictEqual(me.user.plan, 'free');
    [c] = await j('/api/pay/razorpay', { method: 'POST', headers: H }); assert.strictEqual(c, 400);
    // admin approves
    const auth = 'Basic ' + Buffer.from('yagami:testpass').toString('base64');
    const page = await (await fetch(B + '/admin', { headers: { Authorization: auth } })).text();
    assert.ok(page.includes('412345678901')); const csrf = page.match(/name="csrf" value="([0-9a-f]+)"/)[1];
    const pid = (await db.query(`SELECT id FROM payments`)).rows[0].id;
    const r = await fetch(B + '/admin/payment', { method: 'POST', redirect: 'manual', headers: { Authorization: auth, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `csrf=${csrf}&id=${pid}&act=approve` });
    assert.strictEqual(r.status, 303);
    [c, me] = await j('/api/me', { headers: H }); assert.strictEqual(me.user.plan, 'pro'); assert.strictEqual(me.features.clear, true);
    const until1 = new Date(me.user.pro_until); assert.ok(until1 - Date.now() > 29 * 86400e3);
    // webhook: second payment extends by 30 more days
    await db.query(`INSERT INTO payments (user_id,method,amount_paise,days,ref) VALUES ((SELECT id FROM users),'razorpay',9900,30,'plink_X')`);
    const ev = JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: 'plink_X' } } } });
    [c] = await j('/api/pay/webhook', { method: 'POST', headers: { 'x-razorpay-signature': 'bad' }, body: ev }); assert.strictEqual(c, 400);
    const sig = crypto.createHmac('sha256', 'hooksecret').update(ev).digest('hex');
    [c] = await j('/api/pay/webhook', { method: 'POST', headers: { 'x-razorpay-signature': sig }, body: ev }); assert.strictEqual(c, 200);
    [c] = await j('/api/pay/webhook', { method: 'POST', headers: { 'x-razorpay-signature': sig }, body: ev }); assert.strictEqual(c, 200);
    [c, me] = await j('/api/me', { headers: H });
    const days = (new Date(me.user.pro_until) - Date.now()) / 86400e3; assert.ok(days > 59 && days < 61, 'days ' + days);
    console.log('payment tests ok');
  } finally { await db.end(); srv.kill(); }
})().catch(e => { console.error(e); process.exit(1); });
