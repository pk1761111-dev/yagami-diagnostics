import { Router } from 'express';
import { z } from 'zod';
import type pg from 'pg';
import { one, q, tx } from '../lib/db.js';
import { requireAuth, type AuthUser } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { notify } from '../lib/notify.js';
import { bad, conflict, forbidden, fromPaise, notFound, toPaise } from '../lib/util.js';

/**
 * Inventory + "maal → payment" tracking.
 *
 *  - products.sale_rate is the master rate. Stock value = stock_qty × sale_rate.
 *  - A sale line keeps its own unit_price. Selling cheaper never touches the master
 *    rate or the value of the stock that is left.
 *  - Goods that leave stock stay ON HOLD (packed → shipped → delivered) until the
 *    money is credited to the bank with a UTR. RTO / cancel puts the goods back.
 */
export const inventoryRouter = Router();

/** Days after delivery before an un-credited sale is flagged as late. */
export const LATE_PAYMENT_DAYS = 10;

const money = z.union([z.string(), z.number()]).transform((v) => fromPaise(toPaise(v)));
const qty = z
  .union([z.string(), z.number()])
  .transform((v) => String(typeof v === 'number' ? v : v.trim()))
  .refine((s) => /^\d+(\.\d{1,3})?$/.test(s) && Number(s) > 0, 'Quantity must be more than zero (max 3 decimals)');
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const text = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v === undefined ? undefined : v || null));

// Owner, Staff 3 and the Stock Manager run inventory; only the Owner changes master rates.
const MANAGERS = ['owner', 'staff3', 'stock'] as const;
const isManager = (u: AuthUser) => (MANAGERS as readonly string[]).includes(u.role);

async function stockAlertTargets(c: pg.PoolClient) {
  return (await c.query(`SELECT id FROM users WHERE active AND role IN ('owner','staff3','stock')`)).rows.map((r) => r.id as string);
}

/**
 * Post one stock movement. Locks the product row, refuses to go below zero,
 * keeps products.stock_qty in step with the ledger and raises a low-stock alert
 * the moment stock crosses the minimum level.
 */
async function moveStock(
  c: pg.PoolClient,
  u: AuthUser,
  productId: string,
  delta: string, // signed numeric string
  kind: 'stock_in' | 'sale' | 'return' | 'adjust',
  extra: { rate?: string | null; saleId?: string | null; supplier?: string | null; billNo?: string | null; note?: string | null } = {},
) {
  const p = (await c.query(`SELECT * FROM products WHERE id=$1 FOR UPDATE`, [productId])).rows[0];
  if (!p) throw notFound('Item not found');
  const after = (await c.query(`SELECT ($1::numeric + $2::numeric) AS v`, [p.stock_qty, delta])).rows[0].v as string;
  if (Number(after) < 0) throw conflict(`${p.name}: stock mein sirf ${Number(p.stock_qty)} ${p.unit} hai`, { product_id: p.id, available: p.stock_qty });
  const upd = (await c.query(`UPDATE products SET stock_qty=$1, updated_at=now() WHERE id=$2 RETURNING *`, [after, p.id])).rows[0];
  await c.query(
    `INSERT INTO stock_movements(product_id, kind, qty, balance, rate, sale_id, supplier, bill_no, note, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [p.id, kind, delta, after, extra.rate ?? null, extra.saleId ?? null, extra.supplier ?? null, extra.billNo ?? null, extra.note ?? null, u.id],
  );
  const min = Number(p.min_stock);
  if (min > 0 && Number(p.stock_qty) > min && Number(after) <= min) {
    await notify(c, await stockAlertTargets(c), {
      kind: 'low_stock',
      title: `Low stock: ${p.name} – ${Number(after)} ${p.unit} bacha`,
      body: `Minimum level ${min} ${p.unit}. Naya maal mangwa lijiye.`,
      priority: 'high',
      link: '/inventory',
    });
  }
  return upd;
}

// ---------------------------------------------------------------- summary
inventoryRouter.get('/summary', requireAuth(), async (_req, res) => {
  const stock = (await q(
    `SELECT count(*)::int AS items,
            COALESCE(SUM(stock_qty * sale_rate),0)::numeric(14,2) AS stock_value,
            COALESCE(SUM(stock_qty * cost_rate) FILTER (WHERE cost_rate IS NOT NULL),0)::numeric(14,2) AS cost_value,
            count(*) FILTER (WHERE min_stock > 0 AND stock_qty <= min_stock)::int AS low_items,
            count(*) FILTER (WHERE stock_qty = 0)::int AS out_of_stock
       FROM products WHERE active`,
  )).rows[0];
  const hold = (await q(
    `SELECT count(*)::int AS count,
            COALESCE(SUM(total),0)::numeric(14,2) AS amount,
            COALESCE(SUM(total) FILTER (WHERE status='packed'),0)::numeric(14,2) AS packed,
            COALESCE(SUM(total) FILTER (WHERE status='shipped'),0)::numeric(14,2) AS shipped,
            COALESCE(SUM(total) FILTER (WHERE status='delivered'),0)::numeric(14,2) AS delivered,
            count(*) FILTER (WHERE status='delivered' AND delivered_at < now() - make_interval(days => $1))::int AS late_count,
            COALESCE(SUM(total) FILTER (WHERE status='delivered' AND delivered_at < now() - make_interval(days => $1)),0)::numeric(14,2) AS late_amount,
            COALESCE(SUM(total) FILTER (WHERE pay_mode='cod'),0)::numeric(14,2) AS cod
       FROM sales WHERE sale_on_hold(status)`,
    [LATE_PAYMENT_DAYS],
  )).rows[0];
  const month = (await q(
    `SELECT COALESCE(SUM(credit_amount) FILTER (WHERE status='credited' AND ist_date(credited_at) >= date_trunc('month', ist_today())),0)::numeric(14,2) AS credited,
            count(*) FILTER (WHERE status='credited' AND ist_date(credited_at) >= date_trunc('month', ist_today()))::int AS credited_count,
            COALESCE(SUM(list_total - total) FILTER (WHERE status NOT IN ('cancelled','rto') AND ist_date(created_at) >= date_trunc('month', ist_today())),0)::numeric(14,2) AS discount,
            COALESCE(SUM(total - credit_amount) FILTER (WHERE status='credited' AND credit_amount < total),0)::numeric(14,2) AS short_credit
       FROM sales`,
  )).rows[0];
  res.json({ stock, hold, month, lateDays: LATE_PAYMENT_DAYS });
});

// ---------------------------------------------------------------- products
inventoryRouter.get('/products', requireAuth(), async (req, res) => {
  const f = z.object({ kind: z.enum(['finished', 'raw']).optional(), low: z.string().optional(), q: z.string().trim().max(80).optional() }).parse(req.query);
  const p: unknown[] = [];
  const w = ['active'];
  if (f.kind) { p.push(f.kind); w.push(`kind=$${p.length}`); }
  if (f.low === '1') w.push(`min_stock > 0 AND stock_qty <= min_stock`);
  if (f.q) { p.push(`%${f.q.toLowerCase()}%`); w.push(`(lower(name) LIKE $${p.length} OR lower(sku) LIKE $${p.length} OR lower(COALESCE(vehicle_model,'')) LIKE $${p.length})`); }
  const r = await q(
    `SELECT p.*, (stock_qty * sale_rate)::numeric(14,2) AS stock_value,
            (min_stock > 0 AND stock_qty <= min_stock) AS is_low,
            COALESCE((SELECT SUM(si.qty) FROM sale_items si JOIN sales s ON s.id=si.sale_id
                       WHERE si.product_id=p.id AND sale_on_hold(s.status)),0)::numeric(14,3) AS on_hold_qty
       FROM products p WHERE ${w.join(' AND ')}
      ORDER BY (min_stock > 0 AND stock_qty <= min_stock) DESC, kind, lower(name) LIMIT 500`,
    p,
  );
  res.json({ products: r.rows });
});

const minStock = z.union([z.string(), z.number()]).transform((v) => String(v)).refine((s) => /^\d+(\.\d{1,3})?$/.test(s), 'Invalid minimum stock');
// No defaults here: PATCH must never reset a field the user did not send.
const productFields = z.object({
  name: z.string().trim().min(2).max(120),
  kind: z.enum(['finished', 'raw']),
  unit: z.string().trim().min(1).max(12),
  vehicle_model: text(120),
  location: text(60),
  sale_rate: money,
  cost_rate: money.optional().nullable(),
  mrp: money.optional().nullable(),
  min_stock: minStock,
  notes: text(500),
});
const productCreate = productFields.extend({
  kind: productFields.shape.kind.default('finished'),
  unit: productFields.shape.unit.default('pc'),
  min_stock: minStock.default('0'),
  opening_qty: qty.optional(),
});

inventoryRouter.post('/products', requireAuth(...MANAGERS), async (req, res) => {
  const u = req.user!;
  const b = productCreate.parse(req.body);
  const product = await tx(async (c) => {
    const r = await c.query(
      `INSERT INTO products(name, kind, unit, vehicle_model, location, sale_rate, cost_rate, mrp, min_stock, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [b.name, b.kind, b.unit, b.vehicle_model, b.location, b.sale_rate, b.cost_rate ?? null, b.mrp ?? null, b.min_stock, b.notes, u.id],
    );
    let p = r.rows[0];
    await audit(c, { actor: u.id, action: 'product.create', entity: 'product', id: p.id, after: p, ip: req.ip });
    if (b.opening_qty) p = await moveStock(c, u, p.id, b.opening_qty, 'stock_in', { rate: b.cost_rate ?? null, note: 'Opening stock' });
    return p;
  });
  res.status(201).json({ product });
});

inventoryRouter.patch('/products/:id', requireAuth(...MANAGERS), async (req, res) => {
  const u = req.user!;
  const b = productFields.partial().extend({ active: z.boolean().optional(), reason: text(300) }).parse(req.body);
  const out = await tx(async (c) => {
    const before = (await c.query(`SELECT * FROM products WHERE id=$1 FOR UPDATE`, [req.params.id])).rows[0];
    if (!before) throw notFound('Item not found');
    const rateChange = (b.sale_rate !== undefined && b.sale_rate !== before.sale_rate) || (b.cost_rate !== undefined && (b.cost_rate ?? null) !== before.cost_rate);
    if (rateChange && u.role !== 'owner') throw forbidden('Master rate sirf Owner badal sakta hai');
    if (b.active === false && u.role !== 'owner') throw forbidden('Item band sirf Owner kar sakta hai');
    const m = { ...before, ...Object.fromEntries(Object.entries(b).filter(([k, v]) => v !== undefined && k !== 'reason')) };
    const r = await c.query(
      `UPDATE products SET name=$1, kind=$2, unit=$3, vehicle_model=$4, location=$5, sale_rate=$6, cost_rate=$7, mrp=$8, min_stock=$9, notes=$10, active=$11, updated_at=now()
        WHERE id=$12 RETURNING *`,
      [m.name, m.kind, m.unit, m.vehicle_model, m.location, m.sale_rate, m.cost_rate, m.mrp, m.min_stock, m.notes, m.active, before.id],
    );
    const after = r.rows[0];
    await audit(c, { actor: u.id, action: 'product.update', entity: 'product', id: after.id, before, after, reason: b.reason, ip: req.ip });
    return after;
  });
  res.json({ product: out });
});

inventoryRouter.get('/products/:id', requireAuth(), async (req, res) => {
  const p = await one(`SELECT p.*, (stock_qty * sale_rate)::numeric(14,2) AS stock_value FROM products p WHERE id=$1`, [req.params.id]);
  if (!p) throw notFound('Item not found');
  const moves = await q(
    `SELECT m.*, u.name AS by_name, s.sale_no, s.party_name
       FROM stock_movements m JOIN users u ON u.id=m.created_by LEFT JOIN sales s ON s.id=m.sale_id
      WHERE m.product_id=$1 ORDER BY m.id DESC LIMIT 200`,
    [p.id],
  );
  res.json({ product: p, movements: moves.rows });
});

/** Naya maal aaya: stock badhao. */
inventoryRouter.post('/products/:id/stock-in', requireAuth(), async (req, res) => {
  const u = req.user!;
  const b = z.object({ qty, rate: money.optional().nullable(), supplier: text(120), bill_no: text(60), note: text(300) }).parse(req.body);
  const product = await tx(async (c) => {
    const p = await moveStock(c, u, req.params.id as string, b.qty, 'stock_in', { rate: b.rate ?? null, supplier: b.supplier, billNo: b.bill_no, note: b.note });
    await audit(c, { actor: u.id, action: 'stock.in', entity: 'product', id: p.id, after: { qty: b.qty, rate: b.rate, supplier: b.supplier, bill_no: b.bill_no, balance: p.stock_qty }, ip: req.ip });
    return p;
  });
  res.json({ product });
});

/** Stock count correction (damage, counting mistake). Owner only, reason required. */
inventoryRouter.post('/products/:id/adjust', requireAuth('owner'), async (req, res) => {
  const u = req.user!;
  const b = z
    .object({ qty: z.union([z.string(), z.number()]).transform(String).refine((s) => /^-?\d+(\.\d{1,3})?$/.test(s) && Number(s) !== 0, 'Enter + or − quantity'), reason: z.string().trim().min(3).max(300) })
    .parse(req.body);
  const product = await tx(async (c) => {
    const p = await moveStock(c, u, req.params.id as string, b.qty, 'adjust', { note: b.reason });
    await audit(c, { actor: u.id, action: 'stock.adjust', entity: 'product', id: p.id, after: { qty: b.qty, balance: p.stock_qty }, reason: b.reason, ip: req.ip });
    return p;
  });
  res.json({ product });
});

// ---------------------------------------------------------------- sales / dispatch
const SALE_SELECT = `SELECT s.*, u.name AS created_by_name, cu.name AS credited_by_name,
  (SELECT json_agg(json_build_object('product_id', si.product_id, 'name', p.name, 'sku', p.sku, 'unit', p.unit,
          'qty', si.qty::text, 'unit_price', si.unit_price::text, 'list_price', si.list_price::text, 'line_total', si.line_total::text) ORDER BY si.id)
     FROM sale_items si JOIN products p ON p.id=si.product_id WHERE si.sale_id=s.id) AS items,
  (s.status='delivered' AND s.delivered_at < now() - make_interval(days => ${LATE_PAYMENT_DAYS})) AS is_late
  FROM sales s JOIN users u ON u.id=s.created_by LEFT JOIN users cu ON cu.id=s.credited_by`;

inventoryRouter.get('/sales', requireAuth(), async (req, res) => {
  const f = z
    .object({ status: z.enum(['packed', 'shipped', 'delivered', 'rto', 'credited', 'cancelled', 'hold', 'late']).optional(), q: z.string().trim().max(80).optional() })
    .parse(req.query);
  const p: unknown[] = [];
  const w: string[] = [];
  if (f.status === 'hold') w.push('sale_on_hold(s.status)');
  else if (f.status === 'late') w.push(`s.status='delivered' AND s.delivered_at < now() - make_interval(days => ${LATE_PAYMENT_DAYS})`);
  else if (f.status) { p.push(f.status); w.push(`s.status=$${p.length}`); }
  if (f.q) { p.push(`%${f.q.toLowerCase()}%`); w.push(`(lower(s.party_name) LIKE $${p.length} OR lower(s.sale_no) LIKE $${p.length} OR lower(COALESCE(s.awb,'')) LIKE $${p.length} OR COALESCE(s.party_mobile,'') LIKE $${p.length})`); }
  const r = await q(`${SALE_SELECT} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY s.created_at DESC LIMIT 300`, p);
  res.json({ sales: r.rows });
});

inventoryRouter.get('/sales/:id', requireAuth(), async (req, res) => {
  const s = await one(`${SALE_SELECT} WHERE s.id=$1`, [req.params.id]);
  if (!s) throw notFound('Order not found');
  res.json({ sale: s });
});

/** Maal nikla: stock se ghatao, har line apne price par, aur order Hold mein. */
inventoryRouter.post('/sales', requireAuth(), async (req, res) => {
  const u = req.user!;
  const b = z
    .object({
      customer_id: z.string().uuid().optional().nullable(),
      party_name: z.string().trim().min(2).max(120),
      party_mobile: text(20),
      city: text(80),
      channel: z.enum(['shiprocket', 'dealer', 'counter', 'other']).default('shiprocket'),
      pay_mode: z.enum(['cod', 'prepaid', 'credit']).default('cod'),
      courier: text(60),
      awb: text(60),
      note: text(500),
      items: z.array(z.object({ product_id: z.string().uuid(), qty, unit_price: money.optional().nullable() })).min(1).max(50),
    })
    .parse(req.body);
  const ids = b.items.map((i) => i.product_id);
  if (new Set(ids).size !== ids.length) throw bad('Ek item ek order mein ek hi baar daaliye (quantity badha dijiye)');
  const sale = await tx(async (c) => {
    if (b.customer_id && !(await c.query(`SELECT 1 FROM customers WHERE id=$1`, [b.customer_id])).rowCount) throw notFound('Customer not found');
    const shipped = !!b.awb;
    const s = (await c.query(
      `INSERT INTO sales(customer_id, party_name, party_mobile, city, channel, pay_mode, courier, awb, note, status, shipped_at, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, CASE WHEN $10::sale_status='shipped' THEN now() END, $11) RETURNING *`,
      [b.customer_id ?? null, b.party_name, b.party_mobile, b.city, b.channel, b.pay_mode, b.courier, b.awb, b.note, shipped ? 'shipped' : 'packed', u.id],
    )).rows[0];
    // Lock products in a stable order so two simultaneous orders cannot deadlock.
    for (const it of [...b.items].sort((a, z2) => a.product_id.localeCompare(z2.product_id))) {
      const p = (await c.query(`SELECT * FROM products WHERE id=$1 AND active`, [it.product_id])).rows[0];
      if (!p) throw notFound('Item not found');
      const price = it.unit_price ?? p.sale_rate; // price for THIS sale only
      await c.query(
        `INSERT INTO sale_items(sale_id, product_id, qty, unit_price, list_price, line_total)
         VALUES ($1,$2,$3,$4,$5, round($3::numeric * $4::numeric, 2))`,
        [s.id, p.id, it.qty, price, p.sale_rate],
      );
      await moveStock(c, u, p.id, `-${it.qty}`, 'sale', { rate: price, saleId: s.id, note: `${s.sale_no} · ${b.party_name}` });
    }
    const t = (await c.query(
      `UPDATE sales SET total=x.total, list_total=x.list_total FROM
         (SELECT COALESCE(SUM(line_total),0) AS total, COALESCE(SUM(round(qty*list_price,2)),0) AS list_total FROM sale_items WHERE sale_id=$1) x
        WHERE id=$1 RETURNING sales.*`,
      [s.id],
    )).rows[0];
    await audit(c, { actor: u.id, action: 'sale.create', entity: 'sale', id: t.id, after: { ...t, items: b.items }, ip: req.ip });
    return t;
  });
  res.status(201).json({ sale: await one(`${SALE_SELECT} WHERE s.id=$1`, [sale.id]) });
});

const NEXT: Record<string, string[]> = {
  packed: ['shipped', 'delivered', 'cancelled'],
  shipped: ['delivered', 'rto'],
  delivered: ['rto'],
  rto: [],
  credited: [],
  cancelled: [],
};

/** Shipped / Delivered / RTO / Cancel. RTO and cancel put the goods back in stock. */
inventoryRouter.post('/sales/:id/status', requireAuth(), async (req, res) => {
  const u = req.user!;
  const b = z.object({ status: z.enum(['shipped', 'delivered', 'rto', 'cancelled']), courier: text(60), awb: text(60), note: text(300) }).parse(req.body);
  if (b.status === 'cancelled' && !isManager(u)) throw forbidden('Order cancel sirf Owner / Staff 3 / Stock Manager kar sakte hain');
  const out = await tx(async (c) => {
    const before = (await c.query(`SELECT * FROM sales WHERE id=$1 FOR UPDATE`, [req.params.id])).rows[0];
    if (!before) throw notFound('Order not found');
    if (!NEXT[before.status].includes(b.status)) throw conflict(`"${before.status}" se "${b.status}" nahi ho sakta`);
    const col = { shipped: 'shipped_at', delivered: 'delivered_at', rto: 'returned_at', cancelled: 'cancelled_at' }[b.status];
    const after = (await c.query(
      `UPDATE sales SET status=$1, ${col}=now(), courier=COALESCE($2, courier), awb=COALESCE($3, awb),
              note=CASE WHEN $4::text IS NULL THEN note ELSE concat_ws(E'\\n', note, $4::text) END, updated_at=now()
        WHERE id=$5 RETURNING *`,
      [b.status, b.courier, b.awb, b.note, before.id],
    )).rows[0];
    if (b.status === 'rto' || b.status === 'cancelled') {
      const items = (await c.query(`SELECT * FROM sale_items WHERE sale_id=$1 ORDER BY product_id`, [before.id])).rows;
      for (const it of items) await moveStock(c, u, it.product_id, String(it.qty), 'return', { saleId: before.id, note: `${before.sale_no} ${b.status === 'rto' ? 'RTO wapas' : 'cancelled'}` });
    }
    await audit(c, { actor: u.id, action: `sale.${b.status}`, entity: 'sale', id: before.id, before, after, reason: b.note, ip: req.ip });
    return after;
  });
  res.json({ sale: await one(`${SALE_SELECT} WHERE s.id=$1`, [out.id]) });
});

/** Paisa bank mein aa gaya – sirf yahi step Hold hatata hai. */
inventoryRouter.post('/sales/:id/credit', requireAuth(...MANAGERS), async (req, res) => {
  const u = req.user!;
  const b = z.object({ amount: money, utr: z.string().trim().min(4).max(60), credit_date: dateStr, note: text(300) }).parse(req.body);
  if (toPaise(b.amount) <= 0) throw bad('Amount must be more than zero');
  const out = await tx(async (c) => {
    const before = (await c.query(`SELECT * FROM sales WHERE id=$1 FOR UPDATE`, [req.params.id])).rows[0];
    if (!before) throw notFound('Order not found');
    if (!['packed', 'shipped', 'delivered'].includes(before.status)) throw conflict(`Order "${before.status}" hai – credit nahi ho sakta`);
    if (before.pay_mode === 'cod' && before.status !== 'delivered') throw conflict('COD ka paisa delivery ke baad hi aata hai – pehle Delivered mark kariye');
    const dup = (await c.query(`SELECT sale_no FROM sales WHERE lower(credit_utr)=lower($1)`, [b.utr])).rows[0];
    if (dup) throw conflict(`Ye UTR pehle hi ${dup.sale_no} mein laga hai`);
    const after = (await c.query(
      `UPDATE sales SET status='credited', credited_at=now(), credit_amount=$1, credit_utr=$2, credit_date=$3, credited_by=$4,
              delivered_at=COALESCE(delivered_at, now()),
              note=CASE WHEN $5::text IS NULL THEN note ELSE concat_ws(E'\\n', note, $5::text) END, updated_at=now()
        WHERE id=$6 RETURNING *`,
      [b.amount, b.utr, b.credit_date, u.id, b.note, before.id],
    )).rows[0];
    const short = toPaise(before.total) - toPaise(b.amount);
    if (short > 0) {
      await notify(c, await stockAlertTargets(c), {
        kind: 'short_credit',
        title: `Kam paisa aaya: ${before.sale_no} ${before.party_name}`,
        body: `Bill ₹${before.total}, credit ₹${b.amount} – ₹${fromPaise(short)} kam (UTR ${b.utr})`,
        priority: 'high',
        link: '/inventory?tab=orders',
      });
    }
    await audit(c, { actor: u.id, action: 'sale.credit', entity: 'sale', id: before.id, before, after, reason: b.note, ip: req.ip });
    return after;
  });
  res.json({ sale: await one(`${SALE_SELECT} WHERE s.id=$1`, [out.id]) });
});

/** Used by the morning reminder job. */
export async function latePaymentSummary(c: pg.PoolClient) {
  return (await c.query(
    `SELECT count(*)::int AS n, COALESCE(SUM(total),0)::numeric(14,2) AS amt FROM sales
      WHERE status='delivered' AND delivered_at < now() - make_interval(days => $1)`,
    [LATE_PAYMENT_DAYS],
  )).rows[0] as { n: number; amt: string };
}
