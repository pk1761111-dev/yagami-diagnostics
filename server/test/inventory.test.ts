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
    const r = await s1.post('/api/inventory/sales', { party_name: 'Ravi Auto', city: 'Jaipur', pay_mode: 'cod', courier: 'Delhivery', awb: 'AWB1', items: [{ product_id: item.id, qty: 1, unit_price: 450 }] });
    expect(r.status).toBe(201);
    sale = r.body.sale;
    expect(sale.total).toBe('450.00');
    expect(sale.list_total).toBe('500.00');
    expect(sale.status).toBe('shipped'); // COD goes out with its AWB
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
    expect((await s1.post(`/api/inventory/sales/${sale.id}/status`, { status: 'delivered' })).status).toBe(200);
    // staff1 cannot mark money as received
    expect((await s1.post(`/api/inventory/sales/${sale.id}/credit`, { amount: 450, utr: 'UTR123456', credit_date: istToday() })).status).toBe(403);
    const before = await summary();
    const r = await s3.post(`/api/inventory/sales/${sale.id}/credit`, { amount: 450, utr: 'UTR123456', credit_date: istToday() });
    expect(r.status).toBe(200);
    expect(r.body.sale.status).toBe('delivered');
    expect(r.body.sale.credited_at).toBeTruthy();
    expect(r.body.sale.on_hold).toBe(false);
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

describe('payment rules: COD online only, cash needs no UTR, prepaid pays first', () => {
  let item: any;
  beforeAll(async () => {
    item = (await owner.post('/api/inventory/products', { name: 'Rule Harness', sale_rate: 300, opening_qty: 50 })).body.product;
  });
  const sell = async (pay_mode: string) => (await s1.post('/api/inventory/sales', { party_name: 'Rule Party', pay_mode, ...(pay_mode === 'cod' && { awb: `AWB-${Math.random().toString(36).slice(2, 8)}` }), items: [{ product_id: item.id, qty: 1 }] })).body.sale;

  it('COD stays on hold until an online UTR is entered; cash is refused for COD', async () => {
    const s = await sell('cod');
    await s1.post(`/api/inventory/sales/${s.id}/status`, { status: 'delivered' });
    expect((await owner.get(`/api/inventory/sales/${s.id}`)).body.sale.on_hold).toBe(true);
    expect((await owner.post(`/api/inventory/sales/${s.id}/credit`, { amount: 300, method: 'cash', credit_date: istToday() })).status).toBe(409);
    expect((await owner.post(`/api/inventory/sales/${s.id}/credit`, { amount: 300, method: 'online', credit_date: istToday() })).status).toBe(400);
    expect((await owner.post(`/api/inventory/sales/${s.id}/credit`, { amount: 300, method: 'online', utr: 'CODUTR77', credit_date: istToday() })).status).toBe(200);
    expect((await owner.get(`/api/inventory/sales/${s.id}`)).body.sale.on_hold).toBe(false);
  });

  it('cash payment needs no UTR', async () => {
    const s = await sell('credit');
    await s1.post(`/api/inventory/sales/${s.id}/status`, { status: 'delivered' });
    const r = await owner.post(`/api/inventory/sales/${s.id}/credit`, { amount: 300, method: 'cash', credit_date: istToday() });
    expect(r.status).toBe(200);
    expect(r.body.sale.credit_method).toBe('cash');
    expect(r.body.sale.credit_utr).toBeNull();
  });

  it('prepaid cannot be shipped or delivered until the payment is in', async () => {
    const s = await sell('prepaid');
    expect((await s1.post(`/api/inventory/sales/${s.id}/status`, { status: 'shipped' })).status).toBe(409);
    expect((await s1.post(`/api/inventory/sales/${s.id}/status`, { status: 'delivered' })).status).toBe(409);
    expect((await owner.post(`/api/inventory/sales/${s.id}/credit`, { amount: 300, method: 'online', utr: 'PREPAID01', credit_date: istToday() })).status).toBe(200);
    expect((await s1.post(`/api/inventory/sales/${s.id}/status`, { status: 'shipped', awb: 'AWBP1' })).status).toBe(200);
    expect((await s1.post(`/api/inventory/sales/${s.id}/status`, { status: 'delivered' })).status).toBe(200);
    expect((await owner.post(`/api/inventory/sales/${s.id}/status`, { status: 'cancelled' })).status).toBe(409);
  });
});

describe('weekly stock count and missing goods', () => {
  let a: any, b: any;
  const open = async () => (await owner.get('/api/inventory/discrepancies')).body.discrepancies;
  beforeAll(async () => {
    a = (await owner.post('/api/inventory/products', { name: 'Count A', sale_rate: 200, opening_qty: 10 })).body.product;
    b = (await owner.post('/api/inventory/products', { name: 'Count B', sale_rate: 50, opening_qty: 4 })).body.product;
  });

  it('the count sheet never shows the app quantity', async () => {
    const sheet = (await s1.get('/api/inventory/stock-checks/sheet')).body.products;
    expect(sheet.length).toBeGreaterThan(0);
    expect(sheet[0].stock_qty).toBeUndefined();
  });

  it('missing goods raise a high alert and stay open', async () => {
    const r = await s1.post('/api/inventory/stock-checks', { lines: [{ product_id: a.id, counted_qty: 8 }, { product_id: b.id, counted_qty: 4 }] });
    expect(r.status).toBe(201);
    expect(r.body.differences).toHaveLength(1);
    expect(r.body.check.short_value).toBe('400.00');
    const o = (await open()).filter((d: any) => d.product_id === a.id);
    expect(o).toHaveLength(1);
    expect(o[0].value).toBe('400.00');
    expect((await notes(ids.owner, 'stock_missing')).length).toBeGreaterThan(0);
    const sum = (await owner.get('/api/inventory/summary')).body.watch;
    expect(sum.missing_n).toBeGreaterThan(0);
    expect(sum.check_due).toBe(false);
  });

  it('counting the same shortage again does not report it twice', async () => {
    const r = await s1.post('/api/inventory/stock-checks', { lines: [{ product_id: a.id, counted_qty: 8 }] });
    expect(r.body.differences).toHaveLength(0);
    expect((await open()).filter((d: any) => d.product_id === a.id)).toHaveLength(1);
  });

  it('counting it all back closes the open difference automatically', async () => {
    const r = await s1.post('/api/inventory/stock-checks', { lines: [{ product_id: a.id, counted_qty: 10 }] });
    expect(r.body.found).toContain('Count A');
    expect((await open()).filter((d: any) => d.product_id === a.id)).toHaveLength(0);
  });

  it('only the Owner can write off; write off corrects the stock', async () => {
    await s1.post('/api/inventory/stock-checks', { lines: [{ product_id: b.id, counted_qty: 1 }] });
    const d = (await open()).find((x: any) => x.product_id === b.id);
    expect((await s1.post(`/api/inventory/discrepancies/${d.id}/resolve`, { action: 'write_off', note: 'chori' })).status).toBe(403);
    expect((await s3.post(`/api/inventory/discrepancies/${d.id}/resolve`, { action: 'write_off', note: 'chori' })).status).toBe(403);
    expect((await owner.post(`/api/inventory/discrepancies/${d.id}/resolve`, { action: 'write_off', note: 'Nahi mila, loss' })).status).toBe(200);
    expect(Number((await product(b.id)).stock_qty)).toBe(1);
    expect((await owner.post(`/api/inventory/discrepancies/${d.id}/resolve`, { action: 'found', note: 'again' })).status).toBe(409);
  });

  it('staff3 can mark found (stock unchanged) and the Owner is told', async () => {
    await s1.post('/api/inventory/stock-checks', { lines: [{ product_id: a.id, counted_qty: 9 }] });
    const d = (await open()).find((x: any) => x.product_id === a.id);
    const before = (await pool.query(`SELECT count(*)::int AS n FROM notifications WHERE user_id=$1 AND kind='owner_watch'`, [ids.owner])).rows[0].n;
    expect((await s3.post(`/api/inventory/discrepancies/${d.id}/resolve`, { action: 'found', note: 'Rack B mein pada tha' })).status).toBe(200);
    expect(Number((await product(a.id)).stock_qty)).toBe(10);
    const after = (await pool.query(`SELECT count(*)::int AS n FROM notifications WHERE user_id=$1 AND kind='owner_watch'`, [ids.owner])).rows[0].n;
    expect(after).toBe(before + 1);
  });
});

describe('bulk add from Excel', () => {
  it('adds many items with opening stock and skips names that already exist', async () => {
    const r = await owner.post('/api/inventory/products/bulk', { items: [
      { name: 'Bulk Harness A', sale_rate: 500, opening_qty: 25, min_stock: 5 },
      { name: 'Bulk Wire', kind: 'raw', unit: 'meter', sale_rate: 6.5, opening_qty: 500 },
      { name: 'bulk harness a', sale_rate: 1 },
      { name: 'Splendor Harness', sale_rate: 1 },
    ] });
    expect(r.status).toBe(201);
    expect(r.body.created).toEqual(['Bulk Harness A', 'Bulk Wire']);
    expect(r.body.skipped).toHaveLength(2);
    const a = (await pool.query(`SELECT stock_qty, min_stock FROM products WHERE name='Bulk Harness A'`)).rows[0];
    expect(Number(a.stock_qty)).toBe(25);
    expect((await s1.post('/api/inventory/products/bulk', { items: [{ name: 'Nope', sale_rate: 1 }] })).status).toBe(403);
  });
});

describe('simple screens', () => {
  it('stock in can set the rate (owner only) and a plain sale waits for cash or UTR', async () => {
    const p = (await owner.post('/api/inventory/products', { name: 'V519 Test', sale_rate: 0 })).body.product;
    expect((await s1.post(`/api/inventory/products/${p.id}/stock-in`, { qty: 5, sale_rate: 999 })).status).toBe(403);
    expect((await owner.post(`/api/inventory/products/${p.id}/stock-in`, { qty: 10, sale_rate: 2500 })).status).toBe(200);
    const pr = (await owner.get(`/api/inventory/products/${p.id}`)).body.product;
    expect(Number(pr.stock_qty)).toBe(10);
    expect(pr.stock_value).toBe('25000.00');
    const s = (await s1.post('/api/inventory/sales', { party_name: 'Ramesh', items: [{ product_id: p.id, qty: 1, unit_price: 2400 }] })).body.sale;
    expect(s.pay_mode).toBe('credit');
    expect(s.on_hold).toBe(true);
    expect(Number((await owner.get(`/api/inventory/products/${p.id}`)).body.product.stock_qty)).toBe(9);
    const c = await owner.post(`/api/inventory/sales/${s.id}/credit`, { amount: 2400, method: 'cash', credit_date: istToday() });
    expect(c.status).toBe(200);
    expect(c.body.sale.on_hold).toBe(false);
  });
});

describe('stock out with payment type', () => {
  let p: any;
  beforeAll(async () => {
    p = (await owner.post('/api/inventory/products', { name: 'Out Test', sale_rate: 1000, opening_qty: 10 })).body.product;
  });
  const out = (body: any) => s1.post('/api/inventory/sales', { party_name: 'Suresh', party_mobile: '9876543210', items: [{ product_id: p.id, qty: 1 }], ...body });

  it('cash is paid at once and stock drops', async () => {
    const r = await out({ paid_method: 'cash' });
    expect(r.status).toBe(201);
    expect(r.body.sale.on_hold).toBe(false);
    expect(r.body.sale.credit_method).toBe('cash');
    expect(Number((await owner.get(`/api/inventory/products/${p.id}`)).body.product.stock_qty)).toBe(9);
  });

  it('online needs a UTR; with it the sale is paid', async () => {
    expect((await out({ paid_method: 'online' })).status).toBe(400);
    const r = await out({ paid_method: 'online', paid_utr: 'OUTUTR01' });
    expect(r.body.sale.on_hold).toBe(false);
    expect(r.body.sale.credit_utr).toBe('OUTUTR01');
  });

  it('COD stays on hold until delivered and UTR', async () => {
    expect((await out({ pay_mode: 'cod', paid_method: 'cash' })).status).toBe(400);
    expect((await out({ pay_mode: 'cod' })).status).toBe(400); // AWB required
    const r = await out({ pay_mode: 'cod', awb: 'AWBCOD123' });
    expect(r.body.sale.status).toBe('shipped');
    expect(r.body.sale.awb).toBe('AWBCOD123');
    expect(r.body.sale.on_hold).toBe(true);
    expect(r.body.sale.party_mobile).toBe('9876543210');
    expect((await owner.post(`/api/inventory/sales/${r.body.sale.id}/credit`, { amount: 1000, method: 'online', utr: 'CODOUT1', credit_date: istToday() })).status).toBe(409);
    await s1.post(`/api/inventory/sales/${r.body.sale.id}/status`, { status: 'delivered' });
    expect((await owner.get(`/api/inventory/sales/${r.body.sale.id}`)).body.sale.on_hold).toBe(true);
    expect((await owner.post(`/api/inventory/sales/${r.body.sale.id}/credit`, { amount: 1000, method: 'online', utr: 'CODOUT1', credit_date: istToday() })).status).toBe(200);
    expect((await owner.get(`/api/inventory/sales/${r.body.sale.id}`)).body.sale.on_hold).toBe(false);
  });

  it('a duplicate UTR rolls the whole stock out back', async () => {
    const before = Number((await owner.get(`/api/inventory/products/${p.id}`)).body.product.stock_qty);
    expect((await out({ paid_method: 'online', paid_utr: 'OUTUTR01' })).status).toBe(409);
    expect(Number((await owner.get(`/api/inventory/products/${p.id}`)).body.product.stock_qty)).toBe(before);
  });
});

describe('sales register and customers by area', () => {
  it('month report and customer list', async () => {
    const p = (await owner.post('/api/inventory/products', { name: 'Report Item', sale_rate: 100, opening_qty: 20 })).body.product;
    await s1.post('/api/inventory/sales', { party_name: 'Mohan', party_mobile: '9000000001', city: 'Meerut', paid_method: 'cash', items: [{ product_id: p.id, qty: 2 }] });
    await s1.post('/api/inventory/sales', { party_name: 'Mohan Auto', party_mobile: '9000000001', city: 'Meerut', items: [{ product_id: p.id, qty: 1, unit_price: 90 }] });
    await s1.post('/api/inventory/sales', { party_name: 'Sohan', party_mobile: '9000000002', city: 'Agra', items: [{ product_id: p.id, qty: 3 }] });
    const r = (await s1.get('/api/inventory/report')).body;
    const it = r.items.find((x: any) => x.name === 'Report Item');
    expect(Number(it.qty)).toBe(6);
    expect(it.amount).toBe('590.00');
    expect(r.sales.some((x: any) => x.party_mobile === '9000000002')).toBe(true);
    const parties = (await s1.get('/api/inventory/parties')).body.parties;
    const mohan = parties.find((x: any) => x.mobile === '9000000001');
    expect(mohan.orders).toBe(2);
    expect(mohan.name).toBe('Mohan Auto');
    expect(mohan.area).toBe('Meerut');
    expect((await s1.get('/api/inventory/parties?area=agra')).body.parties.map((x: any) => x.name)).toEqual(['Sohan']);
    expect((await s1.get('/api/inventory/parties?q=9000000002')).body.parties).toHaveLength(1);
  });
});

describe('Excel downloads and backup', () => {
  it('stock and sales CSV, full backup includes inventory', async () => {
    const st = await owner.get('/api/inventory/export/stock.csv');
    expect(st.status).toBe(200);
    expect(st.text).toContain('TOTAL');
    const sa = await owner.get('/api/inventory/export/sales.csv');
    expect(sa.text.split('\n')[0]).toContain('Naam');
    expect(sa.text).toContain('Suresh');
    expect((await s1.get('/api/inventory/export/stock.csv')).status).toBe(403);
    const b = await owner.get('/api/backup/export').buffer(true).parse((res: any, cb: any) => { const c: any[] = []; res.on('data', (d: any) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
    const data = JSON.parse((await import('node:zlib')).gunzipSync(b.body).toString());
    expect(Array.isArray(data.products)).toBe(true);
    expect(data.sales.length).toBeGreaterThan(0);
  });
});
