import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { agentFor, makeUser, resetDb } from './helpers.js';
import { pool } from '../src/lib/db.js';
import { istToday } from '../src/lib/util.js';

let owner: any, s1: any, s3: any;
const ids: Record<string, string> = {};

beforeAll(async () => {
  await resetDb();
  ids.owner = await makeUser('Owner', 'owner', 'owner');
  ids.s1 = await makeUser('Asha', 'staff1', 'staff1');
  ids.s3 = await makeUser('Charan', 'staff3', 'staff3');
  owner = await agentFor('owner');
  s1 = await agentFor('staff1');
  s3 = await agentFor('staff3');
});
afterAll(async () => {
  await pool.end();
});

const product = async (id: string) => (await owner.get(`/api/inventory/products/${id}`)).body.product;
const summary = async () => (await owner.get('/api/inventory/summary')).body;
const notes = async (userId: string, kind: string) => (await pool.query(`SELECT * FROM notifications WHERE user_id=$1 AND kind=$2`, [userId, kind])).rows;

describe('stock value and selling below the master rate', () => {
  let item: any;
  let sale: any;

  it('10 pc at ₹500 = ₹5,000 stock value', async () => {
    const r = await owner.post('/api/inventory/products', { name: 'Splendor Harness', sale_rate: 500, opening_qty: 10, min_stock: 3 });
    expect(r.status).toBe(201);
    item = r.body.product;
    expect(Number(item.stock_qty)).toBe(10);
    const p = await product(item.id);
    expect(p.stock_value).toBe('5000.00');
    expect((await summary()).stock.stock_value).toBe('5000.00');
  });

  it('selling 1 pc at ₹450 removes 1 pc and records ₹450 for that sale only', async () => {
    const r = await s1.post('/api/inventory/sales', { party_name: 'Ravi Auto', city: 'Jaipur', pay_mode: 'cod', items: [{ product_id: item.id, qty: 1, unit_price: 450 }] });
    expect(r.status).toBe(201);
    sale = r.body.sale;
    expect(sale.total).toBe('450.00');
    expect(sale.list_total).toBe('500.00');
    expect(sale.status).toBe('packed');
    expect(sale.items[0].unit_price).toBe('450.00');

    const p = await product(item.id);
    expect(Number(p.stock_qty)).toBe(9);
    expect(p.sale_rate).toBe('500.00'); // master rate untouched
    expect(p.stock_value).toBe('4500.00'); // 9 × 500

    const s = await summary();
    expect(s.hold.amount).toBe('450.00'); // money on hold until credited
    expect(s.month.discount).toBe('50.00');
  });

  it('without a price the master rate is used', async () => {
    const r = await s1.post('/api/inventory/sales', { party_name: 'Counter', channel: 'counter', pay_mode: 'prepaid', items: [{ product_id: item.id, qty: 2 }] });
    expect(r.status).toBe(201);
    expect(r.body.sale.total).toBe('1000.00');
    expect(Number((await product(item.id)).stock_qty)).toBe(7);
  });

  it('cannot sell more than is in stock', async () => {
    const r = await s1.post('/api/inventory/sales', { party_name: 'Big Dealer', items: [{ product_id: item.id, qty: 50 }] });
    expect(r.status).toBe(409);
    expect(Number((await product(item.id)).stock_qty)).toBe(7);
    expect((await pool.query(`SELECT count(*)::int AS n FROM sales WHERE party_name='Big Dealer'`)).rows[0].n).toBe(0);
  });

  it('alerts owner and staff3 once when stock drops to the minimum', async () => {
    await s1.post('/api/inventory/sales', { party_name: 'Dealer A', items: [{ product_id: item.id, qty: 4, unit_price: 480 }] });
    expect(Number((await product(item.id)).stock_qty)).toBe(3);
    expect((await notes(ids.owner, 'low_stock')).length).toBe(1);
    expect((await notes(ids.s3, 'low_stock')).length).toBe(1);
    expect((await notes(ids.s1, 'low_stock')).length).toBe(0);
    const low = (await s1.get('/api/inventory/products?low=1')).body.products;
    expect(low.map((x: any) => x.id)).toContain(item.id);
  });

  it('stock in (new goods) increases stock; any staff can do it', async () => {
    const r = await s1.post(`/api/inventory/products/${item.id}/stock-in`, { qty: 20, rate: 260, supplier: 'Wire Co', bill_no: 'B-77' });
    expect(r.status).toBe(200);
    const p = await product(item.id);
    expect(Number(p.stock_qty)).toBe(23);
    expect(p.sale_rate).toBe('500.00');
    const mv = (await owner.get(`/api/inventory/products/${item.id}`)).body.movements;
    expect(mv[0].kind).toBe('stock_in');
    expect(mv[0].supplier).toBe('Wire Co');
  });

  it('COD stays on hold until delivered and credited with a UTR', async () => {
    const early = await owner.post(`/api/inventory/sales/${sale.id}/credit`, { amount: 450, utr: 'UTR123456', credit_date: istToday() });
    expect(early.status).toBe(409);
    expect((await s1.post(`/api/inventory/sales/${sale.id}/status`, { status: 'shipped', courier: 'Delhivery', awb: 'AWB1' })).status).toBe(200);
    expect((await s1.post(`/api/inventory/sales/${sale.id}/status`, { status: 'delivered' })).status).toBe(200);
    // staff1 cannot mark money as received
    expect((await s1.post(`/api/inventory/sales/${sale.id}/credit`, { amount: 450, utr: 'UTR123456', credit_date: istToday() })).status).toBe(403);
    const before = await summary();
    const r = await s3.post(`/api/inventory/sales/${sale.id}/credit`, { amount: 450, utr: 'UTR123456', credit_date: istToday() });
    expect(r.status).toBe(200);
    expect(r.body.sale.status).toBe('credited');
    const after = await summary();
    expect(Number(after.hold.amount)).toBe(Number(before.hold.amount) - 450);
    expect(after.month.credited).toBe('450.00');
  });

  it('the same UTR cannot be used twice and short credits raise an alert', async () => {
    const r = await s1.post('/api/inventory/sales', { party_name: 'Dealer B', pay_mode: 'credit', channel: 'dealer', items: [{ product_id: item.id, qty: 1 }] });
    const id = r.body.sale.id;
    await s1.post(`/api/inventory/sales/${id}/status`, { status: 'delivered' });
    expect((await owner.post(`/api/inventory/sales/${id}/credit`, { amount: 500, utr: 'utr123456', credit_date: istToday() })).status).toBe(409);
    expect((await owner.post(`/api/inventory/sales/${id}/credit`, { amount: 400, utr: 'UTR999', credit_date: istToday() })).status).toBe(200);
    expect((await notes(ids.owner, 'short_credit')).length).toBe(1);
    expect((await summary()).month.short_credit).toBe('100.00');
  });

  it('RTO puts goods back in stock and removes the hold', async () => {
    const r = await s1.post('/api/inventory/sales', { party_name: 'Far Away', awb: 'AWB9', items: [{ product_id: item.id, qty: 2 }] });
    expect(r.body.sale.status).toBe('shipped');
    const stock = Number((await product(item.id)).stock_qty);
    expect((await s1.post(`/api/inventory/sales/${r.body.sale.id}/status`, { status: 'rto' })).status).toBe(200);
    expect(Number((await product(item.id)).stock_qty)).toBe(stock + 2);
    expect((await s1.post(`/api/inventory/sales/${r.body.sale.id}/status`, { status: 'delivered' })).status).toBe(409);
  });

  it('only the owner changes the master rate; editing keeps other fields', async () => {
    await owner.patch(`/api/inventory/products/${item.id}`, { vehicle_model: 'Hero Splendor+', location: 'Rack A2' });
    expect((await s3.patch(`/api/inventory/products/${item.id}`, { sale_rate: 520 })).status).toBe(403);
    expect((await s3.patch(`/api/inventory/products/${item.id}`, { min_stock: 5 })).status).toBe(200);
    expect((await owner.patch(`/api/inventory/products/${item.id}`, { sale_rate: 520, reason: 'New rate' })).status).toBe(200);
    const p = await product(item.id);
    expect(p.sale_rate).toBe('520.00');
    expect(p.vehicle_model).toBe('Hero Splendor+');
    expect(p.location).toBe('Rack A2');
    expect(p.kind).toBe('finished');
    // old sale lines keep their own prices
    const old = (await owner.get(`/api/inventory/sales/${sale.id}`)).body.sale;
    expect(old.items[0].unit_price).toBe('450.00');
  });

  it('stock ledger cannot be edited', async () => {
    await expect(pool.query(`UPDATE stock_movements SET qty=1`)).rejects.toThrow(/append-only/);
  });

  it('raw material in meters supports decimals', async () => {
    const r = await s3.post('/api/inventory/products', { name: '1.5mm Red Wire', kind: 'raw', unit: 'meter', sale_rate: 6.5, opening_qty: 100.5 });
    expect(r.status).toBe(201);
    expect(r.body.product.stock_qty).toBe('100.500');
    expect((await product(r.body.product.id)).stock_value).toBe('653.25');
  });
});

describe('Manager login: full access, Owner is notified of every stock/payment change', () => {
  let mg: any;
  const watch = async () => (await pool.query(`SELECT title, body, priority FROM notifications WHERE user_id=$1 AND kind='owner_watch' ORDER BY id`, [ids.owner])).rows;
  beforeAll(async () => {
    const r = await owner.post('/api/users', { name: 'Vikas', username: 'vikas', role: 'stock' });
    expect(r.status).toBe(201);
    ids.mg = (await pool.query(`SELECT id FROM users WHERE username='vikas'`)).rows[0].id;
    const tmp = await agentFor('vikas', r.body.temporaryPassword);
    await tmp.post('/api/auth/change-password', { currentPassword: r.body.temporaryPassword, newPassword: 'Manager12345' });
    mg = await agentFor('vikas', 'Manager12345');
  });

  it('has owner-level access to CRM and inventory, including master rates', async () => {
    expect((await mg.get('/api/customers')).status).toBe(200);
    expect((await mg.get('/api/payments')).status).toBe(200);
    expect((await mg.get('/api/dashboard')).body.role).toBe('owner');
    expect((await mg.get('/api/reports')).status).toBe(200);
    const me = (await mg.get('/api/auth/me')).body.user;
    expect(me.role).toBe('stock');
    expect(me.roleLabel).toMatch(/Manager/);
  });

  it('cannot manage the team or read the audit log', async () => {
    expect((await mg.post('/api/users', { name: 'Hacker', username: 'hx', role: 'owner' })).status).toBe(403);
    expect((await mg.patch(`/api/users/${ids.owner}`, { active: false })).status).toBe(403);
    expect((await mg.get('/api/audit')).status).toBe(403);
  });

  it('every stock and payment change by the Manager reaches the Owner', async () => {
    const start = (await watch()).length;
    const p = (await mg.post('/api/inventory/products', { name: 'Activa Harness', sale_rate: 700, opening_qty: 5, min_stock: 1 })).body.product;
    await mg.post(`/api/inventory/products/${p.id}/stock-in`, { qty: 5, supplier: 'Wire Co' });
    expect((await mg.patch(`/api/inventory/products/${p.id}`, { sale_rate: 650 })).status).toBe(200);
    const s = (await mg.post('/api/inventory/sales', { party_name: 'Shop One', pay_mode: 'prepaid', items: [{ product_id: p.id, qty: 1, unit_price: 600 }] })).body.sale;
    expect((await mg.post(`/api/inventory/sales/${s.id}/credit`, { amount: 600, utr: 'MGUTR001', credit_date: istToday() })).status).toBe(200);
    expect((await mg.post(`/api/inventory/products/${p.id}/adjust`, { qty: -1, reason: 'Damaged piece' })).status).toBe(200);

    const w = (await watch()).slice(start);
    const titles = w.map((x) => x.title).join(' | ');
    expect(titles).toMatch(/Naya item: Activa Harness/);
    expect(titles).toMatch(/Stock In: Activa Harness \+5/);
    expect(titles).toMatch(/Item badla: Activa Harness/);
    expect(titles).toMatch(/Maal nikla: YS-\d+ Shop One/);
    expect(titles).toMatch(/Paisa credit mark/);
    expect(titles).toMatch(/Stock correction/);
    expect(w.find((x) => x.title.startsWith('Item badla')).body).toMatch(/rate ₹700 → ₹650/);
    expect(w.find((x) => x.title.startsWith('Maal nikla')).body).toMatch(/Vikas.*@ ₹600 \(rate ₹650\)/);
    expect(w.every((x) => x.body.startsWith('Vikas'))).toBe(true);
  });

  it("the Owner's own changes do not notify the Owner", async () => {
    const start = (await watch()).length;
    const p = (await owner.post('/api/inventory/products', { name: 'Owner Item', sale_rate: 100, opening_qty: 2 })).body.product;
    await owner.post(`/api/inventory/products/${p.id}/stock-in`, { qty: 1 });
    expect((await watch()).length).toBe(start);
  });

  it('staff changes also reach the Owner', async () => {
    const start = (await watch()).length;
    const p = (await pool.query(`SELECT id FROM products WHERE name='Owner Item'`)).rows[0];
    await s1.post(`/api/inventory/products/${p.id}/stock-in`, { qty: 3 });
    const w = (await watch()).slice(start);
    expect(w.length).toBe(1);
    expect(w[0].body).toMatch(/^Asha/);
  });

  it('Manager gets low-stock alerts', async () => {
    const p = (await owner.post('/api/inventory/products', { name: 'Low Test', sale_rate: 10, opening_qty: 3, min_stock: 2 })).body.product;
    await owner.post('/api/inventory/sales', { party_name: 'Test Party', items: [{ product_id: p.id, qty: 1 }] });
    expect((await notes(ids.mg, 'low_stock')).length).toBeGreaterThan(0);
  });
});
