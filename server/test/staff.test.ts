import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app, agentFor, makeUser, resetDb } from './helpers.js';
import { pool } from '../src/lib/db.js';
import { istToday } from '../src/lib/util.js';
import { validEndpoint } from '../src/lib/webpush.js';

let owner: any, st: any, ownerId: string, item: any;
const panel = async () => (await owner.get('/api/inventory/panel')).body;
const sell = (b: object) => st.post('/api/inventory/sales', { party_name: 'Ramesh', items: [{ product_id: item.id, qty: 1, unit_price: 500 }], ...b });
const pay = (id: string, b: object = {}) => st.post(`/api/inventory/sales/${id}/credit`, { amount: 500, utr: 'UTRAAA1', credit_date: istToday(), ...b });
const lastNote = async () => (await pool.query(`SELECT * FROM notifications WHERE user_id=$1 ORDER BY id DESC LIMIT 1`, [ownerId])).rows[0];

beforeAll(async () => {
  await resetDb();
  ownerId = await makeUser('Owner', 'owner', 'owner');
  await makeUser('Pooja', 'pooja', 'seller');
  owner = await agentFor('owner');
  st = await agentFor('pooja');
  item = (await owner.post('/api/inventory/products', { name: 'ELM', sale_rate: 500, cost_rate: 300, opening_qty: 10 })).body.product;
});
afterAll(async () => { await pool.end(); });

describe('staff panel', () => {
  it('cannot open any owner figure or owner action', async () => {
    for (const u of ['/inventory/panel', '/inventory/summary', '/inventory/products', `/inventory/products/${item.id}`, '/inventory/sales', '/inventory/report', '/inventory/parties',
      '/inventory/export/sales.csv', '/inventory/export/stock.csv', '/dashboard', '/users', '/audit', '/backup/export', '/notifications', '/notifications/push/key', '/reports', '/customers', '/INVENTORY/panel', '/inventory/panel/'])
      expect([u, (await st.get('/api' + u)).status]).toEqual([u, 403]);
    expect((await st.patch(`/api/inventory/products/${item.id}`, { sale_rate: 1 })).status).toBe(403);
    expect((await st.post(`/api/inventory/products/${item.id}/stock-in`, { qty: 1, sale_rate: 1 })).status).toBe(403);
  });
  it('sees pieces but never cost or totals', async () => {
    const r = await st.get('/api/inventory/staff/home');
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toMatch(/cost|value|balance/);
  });
  it('stock in adds pieces, a new item can be added, and the owner is told', async () => {
    const r = await st.post(`/api/inventory/products/${item.id}/stock-in`, { qty: 5 });
    expect(r.body.product).toEqual({ id: item.id, name: 'ELM', unit: 'pc', stock_qty: '15.000' });
    expect((await lastNote()).title).toContain('ELM +5');
    expect((await st.post('/api/inventory/staff/items', { name: 'Naya', qty: 3 })).status).toBe(201);
    expect((await st.post('/api/inventory/staff/items', { name: 'naya', qty: 3 })).status).toBe(409);
  });
  it('a cash sell takes 1 pc, adds to balance and profit, and notifies the owner', async () => {
    expect((await sell({ pay_mode: 'credit' })).status).toBe(400); // payment type is compulsory
    expect((await sell({ pay_mode: 'credit', paid_method: 'cash' })).status).toBe(201);
    const p = await panel();
    expect(p.items.find((x: any) => x.id === item.id)).toMatchObject({ stock_qty: '14.000', sold: '1.000' });
    expect(p.money).toMatchObject({ balance: '500.00', cash: '500.00', cod: '0.00' });
    expect(p.profit).toMatchObject({ amount: '200.00', counted: 1, missing: 0 });
    const titles = (await pool.query(`SELECT title, body FROM notifications WHERE user_id=$1`, [ownerId])).rows.map((x) => x.title + x.body).join('|');
    expect(titles).toContain('14 pc bacha');
  });
  it('COD joins balance and profit only after delivery (last 4 of AWB) and UTR', async () => {
    const a = (await sell({ pay_mode: 'cod', awb: 'SR12345678' })).body.sale;
    expect((await sell({ pay_mode: 'cod', awb: 'sr12345678' })).status).toBe(409);
    expect((await lastNote()).body).toContain('COD, paisa baaki');
    let p = await panel();
    expect([p.money.balance, p.profit.amount, p.hold.way, p.hold.way_n]).toEqual(['500.00', '200.00', '500.00', 1]);
    expect(JSON.stringify((await st.get('/api/inventory/staff/home')).body.cod)).not.toContain('5678');
    expect((await pay(a.id)).status).toBe(409); // not delivered yet
    for (const x of [{}, { awb_last4: '1111' }, { awb_last4: '5678', awb: 'ZZZZ9999' }]) expect((await st.post(`/api/inventory/sales/${a.id}/status`, { status: 'delivered', ...x })).status).toBeGreaterThanOrEqual(400);
    expect((await st.post(`/api/inventory/sales/${a.id}/status`, { status: 'delivered', awb_last4: '5678' })).status).toBe(200);
    p = await panel();
    expect([p.money.balance, p.profit.amount, p.hold.way, p.hold.due]).toEqual(['500.00', '200.00', '0.00', '500.00']);
    expect((await pay(a.id, { method: 'cash' })).status).toBe(409);
    expect((await pay(a.id, { amount: 5000 })).status).toBe(400);
    expect((await pay(a.id)).status).toBe(200);
    p = await panel();
    expect([p.money.balance, p.money.cod, p.profit.amount, p.hold.due]).toEqual(['1000.00', '500.00', '400.00', '0.00']);
    expect((await st.post(`/api/inventory/sales/${a.id}/status`, { status: 'rto', awb_last4: '5678' })).status).toBe(403);
  });
  it('one courier UTR can cover several COD parcels, but only after confirming', async () => {
    const b = (await sell({ pay_mode: 'cod', awb: 'SR00002222' })).body.sale;
    await st.post(`/api/inventory/sales/${b.id}/status`, { status: 'delivered', awb_last4: '2222' });
    const r = await pay(b.id);
    expect([r.status, r.body.details.same_utr]).toEqual([409, true]);
    expect((await pay(b.id, { same_utr_ok: true })).status).toBe(200);
    expect((await sell({ pay_mode: 'credit', paid_method: 'online', paid_utr: 'utraaa1' })).status).toBe(409);
  });
  it('RTO returns the piece and never counts as a sell', async () => {
    const before = await panel();
    const c = (await sell({ pay_mode: 'cod', awb: 'SR00003333' })).body.sale;
    expect((await st.post(`/api/inventory/sales/${c.id}/status`, { status: 'rto', awb_last4: '3333' })).status).toBe(200);
    const after = await panel();
    expect([after.sell.total_amount, after.stock.qty, after.hold.way_n]).toEqual([before.sell.total_amount, before.stock.qty, 0]);
  });
  it('a later cost change does not change past profit; a missing cost is reported, not guessed', async () => {
    const before = (await panel()).profit.amount;
    await owner.patch(`/api/inventory/products/${item.id}`, { cost_rate: 450 });
    expect((await panel()).profit.amount).toBe(before);
    const x = (await owner.post('/api/inventory/products', { name: 'NoCost', sale_rate: 900, opening_qty: 1 })).body.product;
    await st.post('/api/inventory/sales', { party_name: 'Sita', pay_mode: 'credit', paid_method: 'cash', items: [{ product_id: x.id, qty: 1, unit_price: 900 }] });
    expect((await panel()).profit).toMatchObject({ amount: before, missing: 1 });
  });
  it('daily lines: COD profit waits in pending and moves to profit on the UTR', async () => {
    const day = async () => (await owner.get('/api/inventory/panel/days')).body;
    const a0 = await day();
    const s = (await sell({ pay_mode: 'cod', awb: 'SR00004444' })).body.sale; // cost is 450 now, sold at 500
    const a1 = await day();
    expect(a1.days[0].day).toBe(istToday());
    expect(Number(a1.total.amount) - Number(a0.total.amount)).toBe(500);
    expect([a1.total.pending, a1.total.profit]).toEqual(['50.00', a0.total.profit]);
    expect((await panel()).pending).toMatchObject({ amount: '50.00', cod: '50.00' });
    await st.post(`/api/inventory/sales/${s.id}/status`, { status: 'delivered', awb_last4: '4444' });
    expect((await day()).total.pending).toBe('50.00'); // delivered alone is not money
    expect((await pay(s.id, { utr: 'UTRDAY1' })).status).toBe(200);
    const a2 = await day();
    expect([a2.total.pending, Number(a2.total.profit) - Number(a0.total.profit)]).toEqual(['0.00', 50]);
    expect((await owner.get('/api/inventory/panel/days?month=2020-01')).body.days).toEqual([]);
  });
  it('staff see their own daily sell only, never profit', async () => {
    await owner.post('/api/inventory/sales', { party_name: 'Owner sale', pay_mode: 'credit', paid_method: 'cash', items: [{ product_id: item.id, qty: 1, unit_price: 7777 }] });
    const r = (await st.get('/api/inventory/staff/home')).body;
    const mine = (await pool.query(`SELECT SUM(total)::text t FROM sales s JOIN users u ON u.id=s.created_by WHERE u.username='pooja' AND s.status NOT IN ('rto','cancelled')`)).rows[0].t;
    expect(r.days[0]).toMatchObject({ day: istToday(), amount: mine });
    expect(JSON.stringify(r)).not.toMatch(/profit|pending|cost|7777/);
    expect((await st.get('/api/inventory/panel/days')).status).toBe(403);
  });
  it('product lines: added, sold, left for staff; money in goods and profit for the owner', async () => {
    const n = (await st.post('/api/inventory/staff/items', { name: 'V900', qty: 10 })).body.product;
    expect((await lastNote())).toMatchObject({ link: '/panel' });
    const one = (b: object) => st.post('/api/inventory/sales', { party_name: 'Ravi', items: [{ product_id: n.id, qty: 2, unit_price: 100 }], ...b });
    await one({ pay_mode: 'credit', paid_method: 'cash' });
    const cod = (await one({ pay_mode: 'cod', awb: 'SR00005555' })).body.sale;
    const mine = (await st.get('/api/inventory/staff/home')).body.items.find((x: any) => x.id === n.id);
    expect(mine).toMatchObject({ added: '10.000', sold: '4.000', stock_qty: '6.000' });
    const row = async () => (await panel()).items.find((x: any) => x.id === n.id);
    expect(await row()).toMatchObject({ cost_rate: null, invested: null });
    await owner.patch(`/api/inventory/products/${n.id}`, { cost_rate: 60 });
    expect(await row()).toMatchObject({ invested: '360.00', sold: '4.000', amount: '400.00', profit: '80.00', pending: '80.00' });
    await owner.patch(`/api/inventory/products/${n.id}`, { cost_rate: 90 }); // dearer next lot: old sells keep their cost
    expect(await row()).toMatchObject({ invested: '540.00', profit: '80.00', pending: '80.00' });
    expect(Number((await panel()).invested.out)).toBe(120);
    await st.post(`/api/inventory/sales/${cod.id}/status`, { status: 'rto', awb_last4: '5555' });
    expect(await row()).toMatchObject({ sold: '2.000', stock_qty: '8.000', pending: '0.00' });
  });
  it('only real browser push services are accepted', () => {
    expect(validEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    for (const u of ['http://fcm.googleapis.com/x', 'https://evil.com/x', 'https://fcm.googleapis.com.evil.com/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com:8443/x']) expect(validEndpoint(u)).toBe(false);
  });
});

it('the Android app link file is public JSON', async () => {
  const r = await request(app).get('/.well-known/assetlinks.json');
  expect(r.headers['content-type']).toContain('application/json');
  expect(r.body[0].target.package_name).toBe('in.yagami.stock');
});
