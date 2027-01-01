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
 *    money is received (online = UTR, cash = no UTR). RTO / cancel puts the goods back.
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

// Owner (incl. Manager, who works as owner) and Staff 3 run inventory.
const MANAGERS = ['owner', 'staff3', 'stock'] as const;
/** Staff who only sell and add stock. */
const isSeller = (u: AuthUser) => u.realRole === 'seller';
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
            count(*) FILTER (WHERE status='delivered' AND credited_at IS NULL AND delivered_at < now() - make_interval(days => $1))::int AS late_count,
            COALESCE(SUM(total) FILTER (WHERE status='delivered' AND credited_at IS NULL AND delivered_at < now() - make_interval(days => $1)),0)::numeric(14,2) AS late_amount,
            COALESCE(SUM(total) FILTER (WHERE pay_mode='cod'),0)::numeric(14,2) AS cod
       FROM sales WHERE sale_held(status, credited_at)`,
    [LATE_PAYMENT_DAYS],
  )).rows[0];
  const month = (await q(
    `SELECT COALESCE(SUM(credit_amount) FILTER (WHERE credited_at IS NOT NULL AND ist_date(credited_at) >= date_trunc('month', ist_today())),0)::numeric(14,2) AS credited,
            count(*) FILTER (WHERE credited_at IS NOT NULL AND ist_date(credited_at) >= date_trunc('month', ist_today()))::int AS credited_count,
            COALESCE(SUM(list_total - total) FILTER (WHERE status NOT IN ('cancelled','rto') AND ist_date(created_at) >= date_trunc('month', ist_today())),0)::numeric(14,2) AS discount,
            COALESCE(SUM(total - credit_amount) FILTER (WHERE credited_at IS NOT NULL AND credit_amount < total),0)::numeric(14,2) AS short_credit
       FROM sales`,
  )).rows[0];
  const units = (await q(
    `SELECT unit, SUM(stock_qty)::numeric(14,3) AS qty, count(*)::int AS items FROM products WHERE active GROUP BY unit ORDER BY SUM(stock_qty) DESC`,
  )).rows;
  const watch = await tx((c) => stockWatchSummary(c));
  res.json({ stock: { ...stock, units }, hold, month, lateDays: LATE_PAYMENT_DAYS, watch: { ...watch, checkDays: STOCK_CHECK_DAYS } });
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
                       WHERE si.product_id=p.id AND sale_held(s.status, s.credited_at)),0)::numeric(14,3) AS on_hold_qty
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

/** Bulk add from a pasted Excel sheet. Items whose name already exists are skipped, never overwritten. */
inventoryRouter.post('/products/bulk', requireAuth(...MANAGERS), async (req, res) => {
  const u = req.user!;
  const b = z.object({ items: z.array(productCreate).min(1).max(500) }).parse(req.body);
  const out = await tx(async (c) => {
    const created: string[] = [];
    const skipped: string[] = [];
    const seen = new Set<string>();
    for (const it of b.items) {
      const key = it.name.toLowerCase();
      if (seen.has(key) || (await c.query(`SELECT 1 FROM products WHERE active AND lower(name)=$1`, [key])).rowCount) { skipped.push(it.name); continue; }
      seen.add(key);
      const p = (await c.query(
        `INSERT INTO products(name, kind, unit, vehicle_model, location, sale_rate, cost_rate, mrp, min_stock, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
        [it.name, it.kind, it.unit, it.vehicle_model, it.location, it.sale_rate, it.cost_rate ?? null, it.mrp ?? null, it.min_stock, it.notes, u.id],
      )).rows[0];
      if (it.opening_qty) await moveStock(c, u, p.id, it.opening_qty, 'stock_in', { rate: it.cost_rate ?? null, note: 'Opening stock (bulk)' });
      created.push(it.name);
    }
    await audit(c, { actor: u.id, action: 'product.bulk_create', entity: 'product_bulk', after: { created, skipped }, ip: req.ip });
    return { created, skipped };
  });
  res.status(201).json(out);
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
    // Sells made before any purchase rate was written take the first one, once. Later changes touch only new sells.
    if (after.cost_rate != null) await c.query(`UPDATE sale_items SET cost_price=$1 WHERE product_id=$2 AND cost_price IS NULL`, [before.cost_rate ?? after.cost_rate, before.id]);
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
  const b = z.object({ qty, rate: money.optional().nullable(), sale_rate: money.optional().nullable(), supplier: text(120), bill_no: text(60), note: text(300) }).parse(req.body);
  const product = await tx(async (c) => {
    // The simple Stock In screen also carries "kitne ka" (the item's rate). Only the Owner may change it.
    if (isSeller(u) && (b.rate != null || b.sale_rate != null)) throw forbidden('Rate sirf Owner badal sakta hai');
    if (b.sale_rate != null) {
      const cur = (await c.query(`SELECT * FROM products WHERE id=$1 FOR UPDATE`, [req.params.id])).rows[0];
      if (!cur) throw notFound('Item not found');
      if (cur.sale_rate !== b.sale_rate) {
        if (u.role !== 'owner') throw forbidden('Rate sirf Owner badal sakta hai');
        const after = (await c.query(`UPDATE products SET sale_rate=$1, updated_at=now() WHERE id=$2 RETURNING *`, [b.sale_rate, cur.id])).rows[0];
        await audit(c, { actor: u.id, action: 'product.update', entity: 'product', id: cur.id, before: cur, after, reason: 'Stock In par rate', ip: req.ip });
      }
    }
    const p = await moveStock(c, u, req.params.id as string, b.qty, 'stock_in', { rate: b.rate ?? null, supplier: b.supplier, billNo: b.bill_no, note: b.note });
    await audit(c, { actor: u.id, action: 'stock.in', entity: 'product', id: p.id, after: { qty: b.qty, rate: b.rate, supplier: b.supplier, bill_no: b.bill_no, balance: p.stock_qty }, ip: req.ip });
    return p;
  });
  res.json({ product: isSeller(u) ? { id: product.id, name: product.name, unit: product.unit, stock_qty: product.stock_qty } : product });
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
  (s.status='delivered' AND s.credited_at IS NULL AND s.delivered_at < now() - make_interval(days => ${LATE_PAYMENT_DAYS})) AS is_late,
  sale_held(s.status, s.credited_at) AS on_hold
  FROM sales s JOIN users u ON u.id=s.created_by LEFT JOIN users cu ON cu.id=s.credited_by`;

inventoryRouter.get('/sales', requireAuth(), async (req, res) => {
  const f = z
    .object({ status: z.enum(['packed', 'shipped', 'delivered', 'rto', 'credited', 'cancelled', 'hold', 'late']).optional(), q: z.string().trim().max(80).optional() })
    .parse(req.query);
  const p: unknown[] = [];
  const w: string[] = [];
  if (f.status === 'hold') w.push('sale_held(s.status, s.credited_at)');
  else if (f.status === 'credited') w.push('s.credited_at IS NOT NULL');
  else if (f.status === 'late') w.push(`s.status='delivered' AND s.credited_at IS NULL AND s.delivered_at < now() - make_interval(days => ${LATE_PAYMENT_DAYS})`);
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
      pay_mode: z.enum(['cod', 'prepaid', 'credit']).default('credit'),
      courier: text(60),
      awb: text(60),
      note: text(500),
      items: z.array(z.object({ product_id: z.string().uuid(), qty, unit_price: money.optional().nullable() })).min(1).max(50),
      // Paid on the spot (Stock Out screen): cash, or online with its UTR. COD is never paid on the spot.
      paid_method: z.enum(['cash', 'online']).optional().nullable(),
      paid_utr: text(60),
    })
    .parse(req.body);
  if (b.paid_method && b.pay_mode === 'cod') throw bad('COD ka paisa delivery ke baad UTR se aata hai');
  if (b.pay_mode === 'cod' && (!b.awb || b.awb.length < 4)) throw bad('COD ke liye AWB number daaliye');
  if (b.paid_method === 'online' && (!b.paid_utr || b.paid_utr.length < 4)) throw bad('Online payment ka UTR ID daaliye');
  if (isSeller(u)) {
    if (b.pay_mode !== 'cod' && !b.paid_method) throw bad('Payment chuniye: COD, Cash ya Online');
    if (b.items.some((i) => i.unit_price == null || toPaise(i.unit_price) <= 0)) throw bad('Kitne mein becha, wo daaliye');
  }
  if (b.pay_mode === 'cod') {
    const dup = await one(`SELECT sale_no FROM sales WHERE lower(awb)=lower($1) AND status NOT IN ('rto','cancelled')`, [b.awb]);
    if (dup) throw conflict(`Ye AWB pehle hi ${dup.sale_no} mein laga hai`);
  }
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
        `INSERT INTO sale_items(sale_id, product_id, qty, unit_price, list_price, line_total, cost_price)
         VALUES ($1,$2,$3,$4,$5, round($3::numeric * $4::numeric, 2), $6)`,
        [s.id, p.id, it.qty, price, p.sale_rate, p.cost_rate],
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
    if (b.paid_method) {
      const utr = b.paid_method === 'online' ? b.paid_utr! : null;
      if (utr) {
        const dup = (await c.query(`SELECT sale_no FROM sales WHERE lower(credit_utr)=lower($1)`, [utr])).rows[0];
        if (dup) throw conflict(`Ye UTR pehle hi ${dup.sale_no} mein laga hai`);
      }
      const paid = (await c.query(
        `UPDATE sales SET credited_at=now(), credit_amount=total, credit_method=$1, credit_utr=$2, credit_date=ist_today(), credited_by=$3, updated_at=now()
          WHERE id=$4 RETURNING *`,
        [b.paid_method, utr, u.id, t.id],
      )).rows[0];
      await audit(c, { actor: u.id, action: 'sale.credit', entity: 'sale', id: t.id, before: t, after: paid, ip: req.ip });
    }
    return t;
  });
  res.status(201).json({ sale: await one(`${SALE_SELECT} WHERE s.id=$1`, [sale.id]) });
});

const NEXT: Record<string, string[]> = {
  packed: ['shipped', 'delivered', 'cancelled'],
  shipped: ['delivered', 'rto'],
  delivered: ['rto'],
  rto: [],
  cancelled: [],
};

/** Shipped / Delivered / RTO / Cancel. RTO and cancel put the goods back in stock. */
inventoryRouter.post('/sales/:id/status', requireAuth(), async (req, res) => {
  const u = req.user!;
  const b = z.object({ status: z.enum(['shipped', 'delivered', 'rto', 'cancelled']), courier: text(60), awb: text(60), note: text(300), awb_last4: text(10) }).parse(req.body);
  if (b.status === 'cancelled' && !isManager(u)) throw forbidden('Order cancel sirf Owner / Manager / Staff 3 kar sakte hain');
  const out = await tx(async (c) => {
    const before = (await c.query(`SELECT * FROM sales WHERE id=$1 FOR UPDATE`, [req.params.id])).rows[0];
    if (!before) throw notFound('Order not found');
    if (isSeller(u)) {
      if (before.pay_mode !== 'cod' || !['delivered', 'rto'].includes(b.status)) throw forbidden('Staff sirf COD ko Delivered ya RTO kar sakta hai');
      if (b.awb || b.courier) throw forbidden('AWB sirf Owner badal sakta hai');
      if (b.status === 'rto' && before.credited_at) throw forbidden('Paisa aa chuka hai, RTO sirf Owner kar sakta hai');
      const last4 = String(before.awb ?? '').trim().slice(-4).toLowerCase();
      if (last4.length < 4 || b.awb_last4?.toLowerCase() !== last4) throw bad('AWB ke aakhri 4 number match nahi hue');
    }
    if (!NEXT[before.status]?.includes(b.status)) throw conflict(`"${before.status}" se "${b.status}" nahi ho sakta`);
    // Prepaid: money first, goods after. No shipping or delivery until the payment is recorded.
    if (before.pay_mode === 'prepaid' && !before.credited_at && (b.status === 'shipped' || b.status === 'delivered')) {
      throw conflict('Prepaid order: pehle payment daaliye (online ho to UTR), phir maal bhejiye');
    }
    if (b.status === 'cancelled' && before.credited_at) throw conflict('Is order ka paisa aa chuka hai – cancel nahi ho sakta');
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

/**
 * Payment received – the only step that lifts the hold.
 * Online money needs a UTR. Cash needs none. COD always arrives online (courier remittance).
 */
inventoryRouter.post('/sales/:id/credit', requireAuth(...MANAGERS, 'seller'), async (req, res) => {
  const u = req.user!;
  const b = z
    .object({ amount: money, method: z.enum(['online', 'cash']).default('online'), utr: text(60), credit_date: dateStr, note: text(300), same_utr_ok: z.boolean().optional() })
    .parse(req.body);
  if (toPaise(b.amount) <= 0) throw bad('Amount must be more than zero');
  if (b.method === 'online' && (!b.utr || b.utr.length < 4)) throw bad('Online payment ka UTR / transaction no. zaroori hai');
  const utr = b.method === 'online' ? b.utr! : null;
  const out = await tx(async (c) => {
    const before = (await c.query(`SELECT * FROM sales WHERE id=$1 FOR UPDATE`, [req.params.id])).rows[0];
    if (!before) throw notFound('Order not found');
    if (isSeller(u) && toPaise(b.amount) > toPaise(before.total)) throw bad(`Order ₹${before.total} ka hai, usse zyada nahi daal sakte`);
    if (before.credited_at) throw conflict('Is order ka paisa pehle hi daala ja chuka hai');
    if (!['packed', 'shipped', 'delivered'].includes(before.status)) throw conflict(`Order "${before.status}" hai – payment nahi daal sakte`);
    if (before.pay_mode === 'cod') {
      if (before.status !== 'delivered') throw conflict('COD ka paisa delivery ke baad hi aata hai – pehle Delivered mark kariye');
      if (b.method !== 'online') throw conflict('COD ka paisa courier se online aata hai – UTR daaliye');
    }
    if (utr) {
      const dup = (await c.query(`SELECT sale_no, pay_mode FROM sales WHERE lower(credit_utr)=lower($1) ORDER BY (pay_mode='cod') LIMIT 1`, [utr])).rows[0];
      // One courier transfer can pay several COD parcels; the person must confirm it each time.
      const shared = dup && before.pay_mode === 'cod' && dup.pay_mode === 'cod';
      if (dup && !(shared && b.same_utr_ok)) throw conflict(`Ye UTR pehle hi ${dup.sale_no} mein laga hai`, { same_utr: !!shared });
    }
    const after = (await c.query(
      `UPDATE sales SET credited_at=now(), credit_amount=$1, credit_method=$2, credit_utr=$3, credit_date=$4, credited_by=$5,
              note=CASE WHEN $6::text IS NULL THEN note ELSE concat_ws(E'\\n', note, $6::text) END, updated_at=now()
        WHERE id=$7 RETURNING *`,
      [b.amount, b.method, utr, b.credit_date, u.id, b.note, before.id],
    )).rows[0];
    const short = toPaise(before.total) - toPaise(b.amount);
    if (short > 0) {
      await notify(c, await stockAlertTargets(c), {
        kind: 'short_credit',
        title: `Kam paisa aaya: ${before.sale_no} ${before.party_name}`,
        body: `Bill ₹${before.total}, aaya ₹${b.amount} – ₹${fromPaise(short)} kam (${utr ? `UTR ${utr}` : 'cash'})`,
        priority: 'high',
        link: '/inventory?tab=orders',
      });
    }
    await audit(c, { actor: u.id, action: 'sale.credit', entity: 'sale', id: before.id, before, after, reason: b.note, ip: req.ip });
    return after;
  });
  res.json({ sale: await one(`${SALE_SELECT} WHERE s.id=$1`, [out.id]) });
});

// ---------------------------------------------------------------- staff screen & owner panel
/** Staff screen: pieces in stock, COD parcels still open, and the person's own sells today. No totals. */
inventoryRouter.get('/staff/home', requireAuth('owner', 'seller'), async (req, res) => {
  const items = (await q(`SELECT p.id, p.name, p.unit, p.stock_qty, p.sale_rate,
      COALESCE((SELECT SUM(qty) FROM stock_movements m WHERE m.product_id=p.id AND m.kind IN ('stock_in','adjust')),0)::numeric(14,3) AS added,
      COALESCE((SELECT SUM(si.qty) FROM sale_items si JOIN sales s ON s.id=si.sale_id WHERE si.product_id=p.id AND s.status NOT IN ('rto','cancelled')),0)::numeric(14,3) AS sold
    FROM products p WHERE p.active ORDER BY lower(p.name)`)).rows;
  const cols = `s.id, s.sale_no, s.party_name, s.party_mobile, s.city, s.pay_mode, s.status, s.total, s.created_at, s.delivered_at, s.credited_at, s.awb,
    (SELECT string_agg(p.name || ' ×' || trim_scale(si.qty)::text, ', ' ORDER BY si.id) FROM sale_items si JOIN products p ON p.id=si.product_id WHERE si.sale_id=s.id) AS items`;
  // The full AWB is not sent: the last 4 digits must be read from the parcel or courier app.
  const cod = (await q(`SELECT ${cols} FROM sales s WHERE s.pay_mode='cod' AND sale_held(s.status, s.credited_at) ORDER BY (s.status='delivered') DESC, s.created_at LIMIT 500`)).rows
    .map(({ awb, ...x }: any) => ({ ...x, awb_hint: awb ? `${String(awb).slice(0, -4)}••••` : null }));
  const today = (await q(`SELECT ${cols} FROM sales s WHERE s.created_by=$1 AND ist_date(s.created_at)=ist_today() ORDER BY s.created_at DESC`, [req.user!.id])).rows;
  // Only this person's own sells, day by day. No profit, no other staff, no money received.
  const days = (await q(
    `SELECT to_char(ist_date(s.created_at),'YYYY-MM-DD') AS day, count(*)::int AS orders, SUM(s.total)::numeric(14,2) AS amount,
            SUM((SELECT SUM(qty) FROM sale_items WHERE sale_id=s.id))::numeric(14,3) AS qty
       FROM sales s WHERE s.created_by=$1 AND s.status NOT IN ('rto','cancelled') AND ist_date(s.created_at) > ist_today() - 31
      GROUP BY 1 ORDER BY 1 DESC`, [req.user!.id])).rows;
  res.json({ items, cod, today, days });
});

/** Staff can add a new item with its pieces. The rate stays 0 until the Owner sets it. */
inventoryRouter.post('/staff/items', requireAuth('owner', 'seller'), async (req, res) => {
  const u = req.user!;
  const b = z.object({ name: z.string().trim().min(2).max(120), qty }).parse(req.body);
  const p = await tx(async (c) => {
    if ((await c.query(`SELECT 1 FROM products WHERE active AND lower(name)=lower($1)`, [b.name])).rowCount) throw conflict(`${b.name} pehle se hai, usme "Maal aaya" dabaiye`);
    const row = (await c.query(`INSERT INTO products(name, created_by) VALUES ($1,$2) RETURNING *`, [b.name, u.id])).rows[0];
    const after = await moveStock(c, u, row.id, b.qty, 'stock_in', { note: 'Staff ne naya item joda' });
    await audit(c, { actor: u.id, action: 'product.create', entity: 'product', id: row.id, after, ip: req.ip });
    return after;
  });
  res.status(201).json({ product: { id: p.id, name: p.name, unit: p.unit, stock_qty: p.stock_qty } });
});

/** Cost of one sale, and how many of its lines have no cost written yet. */
const COST_JOIN = `JOIN LATERAL (SELECT SUM(si.qty) AS qty, SUM(si.qty * COALESCE(si.cost_price, p.cost_rate)) AS cost, count(*) FILTER (WHERE COALESCE(si.cost_price, p.cost_rate) IS NULL) AS missing
      FROM sale_items si JOIN products p ON p.id=si.product_id WHERE si.sale_id=s.id) x ON true`;

/**
 * Day by day for one month, by the day of the sell. A sell's profit sits in "pending" until its money
 * is in (COD: delivered + UTR) and then moves to "profit" on the same day's line.
 */
inventoryRouter.get('/panel/days', requireAuth('owner'), async (req, res) => {
  const { month } = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() }).parse(req.query);
  const m = month ?? (await one(`SELECT to_char(ist_today(), 'YYYY-MM') AS m`))!.m;
  const cols = `count(*)::int AS orders, COALESCE(SUM(x.qty),0)::numeric(14,3) AS qty, COALESCE(SUM(s.total),0)::numeric(14,2) AS amount,
      COALESCE(SUM(s.credit_amount - x.cost) FILTER (WHERE s.credited_at IS NOT NULL AND x.missing=0),0)::numeric(14,2) AS profit,
      COALESCE(SUM(s.total - x.cost) FILTER (WHERE s.credited_at IS NULL AND x.missing=0),0)::numeric(14,2) AS pending,
      count(*) FILTER (WHERE x.missing>0)::int AS missing`;
  const from = `FROM sales s ${COST_JOIN} WHERE s.status NOT IN ('rto','cancelled')
      AND ist_date(s.created_at) >= to_date($1,'YYYY-MM') AND ist_date(s.created_at) < (to_date($1,'YYYY-MM') + interval '1 month')`;
  const days = (await q(`SELECT to_char(ist_date(s.created_at),'YYYY-MM-DD') AS day, ${cols} ${from} GROUP BY 1 ORDER BY 1 DESC`, [m])).rows;
  res.json({ month: m, days, total: await one(`SELECT ${cols} ${from}`, [m]) });
});

/**
 * Owner panel. Money counts as received only when credited_at is set (cash, or an online / COD UTR),
 * so COD stays out of both the balance and the profit until it is delivered and its UTR is in.
 */
inventoryRouter.get('/panel', requireAuth('owner'), async (_req, res) => {
  const A = `s.status NOT IN ('rto','cancelled')`;
  const span = (d: string, w: string) => `count(*) FILTER (WHERE ${w})::int AS ${d}_orders, COALESCE(SUM(s.total) FILTER (WHERE ${w}),0)::numeric(14,2) AS ${d}_amount, COALESCE(SUM(x.qty) FILTER (WHERE ${w}),0)::numeric(14,3) AS ${d}_qty`;
  const day = `ist_date(s.created_at)=ist_today()`;
  const mon = `ist_date(s.created_at) >= date_trunc('month', ist_today())`;
  const sell = await one(`SELECT ${span('today', day)}, ${span('month', mon)}, ${span('total', 'true')}
    FROM sales s JOIN LATERAL (SELECT SUM(qty) AS qty FROM sale_items WHERE sale_id=s.id) x ON true WHERE ${A}`);
  const sum = (w: string) => `COALESCE(SUM(s.credit_amount) FILTER (WHERE ${w}),0)::numeric(14,2)`;
  const money = await one(`SELECT ${sum('true')} AS balance,
      ${sum(`ist_date(s.credited_at)=ist_today()`)} AS today, ${sum(`ist_date(s.credited_at) >= date_trunc('month', ist_today())`)} AS month,
      ${sum(`s.pay_mode='cod'`)} AS cod, ${sum(`s.pay_mode<>'cod' AND s.credit_method='cash'`)} AS cash, ${sum(`s.pay_mode<>'cod' AND s.credit_method='online'`)} AS online
    FROM sales s WHERE ${A} AND s.credited_at IS NOT NULL`);
  const held = (w: string) => `count(*) FILTER (WHERE ${w})::int`;
  const heldSum = (w: string) => `COALESCE(SUM(s.total) FILTER (WHERE ${w}),0)::numeric(14,2)`;
  const way = `s.pay_mode='cod' AND s.status<>'delivered'`, due = `s.pay_mode='cod' AND s.status='delivered'`, oth = `s.pay_mode<>'cod'`;
  const hold = await one(`SELECT ${held(way)} AS way_n, ${heldSum(way)} AS way, ${held(due)} AS due_n, ${heldSum(due)} AS due, ${held(oth)} AS other_n, ${heldSum(oth)} AS other
    FROM sales s WHERE sale_held(s.status, s.credited_at)`);
  const pending = await one(`SELECT COALESCE(SUM(s.total - x.cost) FILTER (WHERE x.missing=0),0)::numeric(14,2) AS amount,
      COALESCE(SUM(s.total - x.cost) FILTER (WHERE x.missing=0 AND s.pay_mode='cod'),0)::numeric(14,2) AS cod,
      count(*)::int AS orders, count(*) FILTER (WHERE x.missing>0)::int AS missing
    FROM sales s ${COST_JOIN} WHERE sale_held(s.status, s.credited_at)`);
  const profit = await one(`SELECT COALESCE(SUM(s.credit_amount - x.cost) FILTER (WHERE x.missing=0),0)::numeric(14,2) AS amount,
      COALESCE(SUM(s.credit_amount - x.cost) FILTER (WHERE x.missing=0 AND ist_date(s.credited_at) >= date_trunc('month', ist_today())),0)::numeric(14,2) AS month,
      count(*) FILTER (WHERE x.missing=0)::int AS counted, count(*) FILTER (WHERE x.missing>0)::int AS missing
    FROM sales s ${COST_JOIN}
    WHERE ${A} AND s.credited_at IS NOT NULL`);
  // Per product. A short payment is shared over the lines of its order.
  const items = (await q(`SELECT p.id, p.name, p.unit, p.stock_qty, p.sale_rate, p.cost_rate, (p.stock_qty*p.sale_rate)::numeric(14,2) AS value,
      (p.stock_qty*p.cost_rate)::numeric(14,2) AS invested, COALESCE(l.sold,0)::numeric(14,3) AS sold, COALESCE(l.amount,0)::numeric(14,2) AS amount,
      COALESCE(l.profit,0)::numeric(14,2) AS profit, COALESCE(l.pending,0)::numeric(14,2) AS pending
    FROM products p LEFT JOIN (
      SELECT si.product_id, SUM(si.qty) AS sold, SUM(si.line_total) AS amount,
             SUM(si.line_total * COALESCE(s.credit_amount / NULLIF(s.total,0), 1) - si.qty*COALESCE(si.cost_price, c.cost_rate)) FILTER (WHERE s.credited_at IS NOT NULL) AS profit,
             SUM(si.line_total - si.qty*COALESCE(si.cost_price, c.cost_rate)) FILTER (WHERE s.credited_at IS NULL) AS pending
        FROM sale_items si JOIN sales s ON s.id=si.sale_id JOIN products c ON c.id=si.product_id WHERE ${A} GROUP BY 1) l ON l.product_id=p.id
    WHERE p.active ORDER BY (p.cost_rate IS NULL) DESC, lower(p.name)`)).rows;
  // The Owner's own money in goods: what is in the godown, and what has gone out but is not paid for yet.
  const invested = await one(`SELECT COALESCE((SELECT SUM(stock_qty*cost_rate) FROM products WHERE active),0)::numeric(14,2) AS stock,
      COALESCE((SELECT SUM(si.qty*COALESCE(si.cost_price,p.cost_rate)) FROM sale_items si JOIN sales s ON s.id=si.sale_id JOIN products p ON p.id=si.product_id WHERE sale_held(s.status, s.credited_at)),0)::numeric(14,2) AS out`);
  const stock = await one(`SELECT COALESCE(SUM(stock_qty),0)::numeric(14,3) AS qty, COALESCE(SUM(stock_qty*sale_rate),0)::numeric(14,2) AS value FROM products WHERE active`);
  res.json({ sell, money, hold, profit, pending, items, stock, invested });
});

// ---------------------------------------------------------------- sales register & customers
const ACTIVE_SALE = `s.status NOT IN ('rto','cancelled')`;

/** Month report: item-wise pc and amount sold, plus every stock out of that month. */
inventoryRouter.get('/report', requireAuth(), async (req, res) => {
  const { month } = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional() }).parse(req.query);
  const m = month ?? (await one(`SELECT to_char(ist_today(), 'YYYY-MM') AS m`))!.m;
  const range = `ist_date(s.created_at) >= to_date($1,'YYYY-MM') AND ist_date(s.created_at) < (to_date($1,'YYYY-MM') + interval '1 month')`;
  const items = (await q(
    `SELECT p.id, p.name, p.unit, SUM(si.qty)::numeric(14,3) AS qty, SUM(si.line_total)::numeric(14,2) AS amount, count(DISTINCT s.id)::int AS orders
       FROM sale_items si JOIN sales s ON s.id=si.sale_id JOIN products p ON p.id=si.product_id
      WHERE ${ACTIVE_SALE} AND ${range}
      GROUP BY p.id, p.name, p.unit ORDER BY SUM(si.line_total) DESC`,
    [m],
  )).rows;
  const totals = (await q(
    `SELECT count(*)::int AS orders, COALESCE(SUM(total),0)::numeric(14,2) AS amount,
            COALESCE(SUM(credit_amount) FILTER (WHERE credited_at IS NOT NULL),0)::numeric(14,2) AS received,
            COALESCE(SUM(total) FILTER (WHERE credited_at IS NULL),0)::numeric(14,2) AS on_hold,
            count(DISTINCT COALESCE(NULLIF(party_mobile,''), lower(party_name)))::int AS customers
       FROM sales s WHERE ${ACTIVE_SALE} AND ${range}`,
    [m],
  )).rows[0];
  const sales = (await q(`${SALE_SELECT} WHERE ${range} ORDER BY s.created_at DESC LIMIT 1000`, [m])).rows;
  res.json({ month: m, items, totals, sales });
});

/** Customers from stock outs, one per mobile number (or name if no number), with their latest area. */
inventoryRouter.get('/parties', requireAuth(), async (req, res) => {
  const f = z.object({ q: z.string().trim().max(80).optional(), area: z.string().trim().max(80).optional() }).parse(req.query);
  const p: unknown[] = [];
  const w: string[] = [ACTIVE_SALE];
  if (f.q) { p.push(`%${f.q.toLowerCase()}%`); w.push(`(lower(s.party_name) LIKE $${p.length} OR COALESCE(s.party_mobile,'') LIKE $${p.length} OR lower(COALESCE(s.city,'')) LIKE $${p.length})`); }
  const r = await q(
    `WITH g AS (
       SELECT COALESCE(NULLIF(s.party_mobile,''), lower(s.party_name)) AS k, s.*
         FROM sales s WHERE ${w.join(' AND ')}
     )
     SELECT k,
            (array_agg(party_name ORDER BY created_at DESC))[1] AS name,
            (array_agg(party_mobile ORDER BY created_at DESC))[1] AS mobile,
            (array_agg(city ORDER BY created_at DESC) FILTER (WHERE city IS NOT NULL AND city <> ''))[1] AS area,
            count(*)::int AS orders, SUM(total)::numeric(14,2) AS amount,
            COALESCE(SUM(total) FILTER (WHERE credited_at IS NULL),0)::numeric(14,2) AS on_hold,
            max(created_at) AS last_order,
            (ist_today() - ist_date(max(created_at)))::int AS days_since
       FROM g GROUP BY k ORDER BY max(created_at) DESC LIMIT 1000`,
    p,
  );
  let parties = r.rows;
  if (f.area) parties = parties.filter((x) => (x.area ?? '').toLowerCase() === f.area!.toLowerCase());
  res.json({ parties });
});

// ---------------------------------------------------------------- Excel (CSV) downloads
const csvCell = (v: unknown) => {
  const t = v == null ? '' : v instanceof Date ? v.toISOString() : String(v);
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
function sendCsv(res: import('express').Response, name: string, header: string[], rows: unknown[][]) {
  // BOM so Excel shows ₹ and Hindi correctly.
  const body = '\uFEFF' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.send(body);
}

inventoryRouter.get('/export/stock.csv', requireAuth(...MANAGERS), async (_req, res) => {
  const r = await q(`SELECT sku, name, unit, stock_qty, sale_rate, (stock_qty*sale_rate)::numeric(14,2) AS amount, min_stock, location, vehicle_model
                       FROM products WHERE active ORDER BY lower(name)`);
  const rows = r.rows.map((x) => [x.sku, x.name, x.unit, Number(x.stock_qty), Number(x.sale_rate), Number(x.amount), Number(x.min_stock), x.location, x.vehicle_model]);
  const total = r.rows.reduce((a, x) => a + Number(x.amount), 0);
  rows.push(['', 'TOTAL', '', r.rows.reduce((a, x) => a + Number(x.stock_qty), 0), '', Number(total.toFixed(2)), '', '', '']);
  sendCsv(res, `YAGAMI-stock-${(await one(`SELECT ist_today()::text AS d`))!.d}.csv`, ['Code', 'Item', 'Unit', 'Pc', 'Rate', 'Amount', 'Minimum', 'Rack', 'Model'], rows);
});

inventoryRouter.get('/export/sales.csv', requireAuth(...MANAGERS), async (req, res) => {
  const { month } = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional() }).parse(req.query);
  const p: unknown[] = [];
  let where = '';
  if (month) { p.push(month); where = `WHERE ist_date(s.created_at) >= to_date($1,'YYYY-MM') AND ist_date(s.created_at) < (to_date($1,'YYYY-MM') + interval '1 month')`; }
  const r = await q(
    `SELECT s.sale_no, to_char(ist_date(s.created_at),'DD-MM-YYYY') AS date, s.party_name, s.party_mobile, s.city,
            p.name AS item, si.qty, si.unit_price, si.line_total, s.pay_mode, s.status,
            CASE WHEN s.credited_at IS NOT NULL THEN 'Aaya' WHEN s.status IN ('rto','cancelled') THEN '-' ELSE 'Hold' END AS payment,
            s.credit_method, s.credit_utr, to_char(s.credit_date,'DD-MM-YYYY') AS paid_on
       FROM sales s JOIN sale_items si ON si.sale_id=s.id JOIN products p ON p.id=si.product_id
       ${where} ORDER BY s.created_at, si.id`,
    p,
  );
  const rows = r.rows.map((x) => [x.sale_no, x.date, x.party_name, x.party_mobile, x.city, x.item, Number(x.qty), Number(x.unit_price), Number(x.line_total),
    x.pay_mode === 'cod' ? 'COD' : x.credit_method === 'cash' ? 'Cash' : x.credit_method === 'online' ? 'Online' : '', x.status, x.payment, x.credit_utr, x.paid_on]);
  sendCsv(res, `YAGAMI-bikri-${month ?? 'sab'}.csv`, ['Order', 'Date', 'Naam', 'Mobile', 'Area', 'Item', 'Pc', 'Rate', 'Amount', 'Payment type', 'Status', 'Payment', 'UTR', 'Paisa kab aaya'], rows);
});

// ---------------------------------------------------------------- weekly stock count
/** A physical count is due if none was submitted in this many days. */
export const STOCK_CHECK_DAYS = 7;

/** Blind count sheet: item names only, never the app's quantity. */
inventoryRouter.get('/stock-checks/sheet', requireAuth(), async (_req, res) => {
  const r = await q(`SELECT id, sku, name, unit, kind, vehicle_model, location FROM products WHERE active ORDER BY location NULLS LAST, kind, lower(name)`);
  res.json({ products: r.rows });
});

inventoryRouter.get('/stock-checks', requireAuth(), async (_req, res) => {
  const r = await q(`SELECT sc.*, u.name AS counted_by_name,
       (SELECT count(*)::int FROM stock_discrepancies d WHERE d.check_id=sc.id AND d.status='open') AS open_count
     FROM stock_checks sc JOIN users u ON u.id=sc.counted_by ORDER BY sc.created_at DESC LIMIT 30`);
  res.json({ checks: r.rows, dueDays: STOCK_CHECK_DAYS });
});

/**
 * Submit a count. Compared against app stock minus differences already open, so the same
 * missing piece is not reported twice. Items counted back to the app's number close their
 * open differences automatically.
 */
inventoryRouter.post('/stock-checks', requireAuth(), async (req, res) => {
  const u = req.user!;
  const b = z
    .object({
      note: text(300),
      lines: z.array(z.object({
        product_id: z.string().uuid(),
        counted_qty: z.union([z.string(), z.number()]).transform((v) => String(v).trim()).refine((x) => /^\d+(\.\d{1,3})?$/.test(x), 'Ginti 0 ya usse zyada honi chahiye'),
      })).min(1).max(1000),
    })
    .parse(req.body);
  const ids = b.lines.map((l) => l.product_id);
  if (new Set(ids).size !== ids.length) throw bad('Ek item do baar gina gaya hai');
  const result = await tx(async (c) => {
    const sc = (await c.query(`INSERT INTO stock_checks(counted_by, note, items) VALUES ($1,$2,$3) RETURNING *`, [u.id, b.note, b.lines.length])).rows[0];
    const found: any[] = [];
    const newDiffs: any[] = [];
    for (const l of [...b.lines].sort((a, z2) => a.product_id.localeCompare(z2.product_id))) {
      const p = (await c.query(`SELECT * FROM products WHERE id=$1 AND active FOR UPDATE`, [l.product_id])).rows[0];
      if (!p) throw notFound('Item not found');
      const known = (await c.query(`SELECT COALESCE(SUM(diff),0) AS d FROM stock_discrepancies WHERE product_id=$1 AND status='open'`, [p.id])).rows[0].d;
      const calc = (await c.query(
        `SELECT ($1::numeric - $2::numeric) AS raw, ($1::numeric - ($2::numeric + $3::numeric)) AS fresh`,
        [l.counted_qty, p.stock_qty, known],
      )).rows[0];
      await c.query(`INSERT INTO stock_check_lines(check_id, product_id, system_qty, counted_qty, diff) VALUES ($1,$2,$3,$4,$5)`, [sc.id, p.id, p.stock_qty, l.counted_qty, calc.raw]);
      if (Number(calc.raw) === 0 && Number(known) !== 0) {
        await c.query(
          `UPDATE stock_discrepancies SET status='found', resolved_by=$1, resolved_at=now(), resolution=$2 WHERE product_id=$3 AND status='open'`,
          [u.id, `${sc.check_no} ginti mein poora mila`, p.id],
        );
        found.push(p.name);
      } else if (Number(calc.fresh) !== 0) {
        await c.query(`INSERT INTO stock_discrepancies(check_id, product_id, diff, rate) VALUES ($1,$2,$3,$4)`, [sc.id, p.id, calc.fresh, p.sale_rate]);
        newDiffs.push({ name: p.name, unit: p.unit, diff: Number(calc.fresh), value: Math.abs(Number(calc.fresh)) * Number(p.sale_rate) });
      }
    }
    const short = newDiffs.filter((d) => d.diff < 0);
    const shortValue = short.reduce((a, d) => a + d.value, 0);
    await c.query(`UPDATE stock_checks SET short_value=$1 WHERE id=$2`, [shortValue.toFixed(2), sc.id]);
    const targets = (await c.query(`SELECT id FROM users WHERE active AND role IN ('owner','stock','staff3')`)).rows.map((r) => r.id);
    if (newDiffs.length) {
      await notify(c, targets, {
        kind: 'stock_missing',
        title: short.length ? `⚠️ Stock ginti ${sc.check_no}: ${short.length} item missing (₹${shortValue.toLocaleString('en-IN')})` : `Stock ginti ${sc.check_no}: ${newDiffs.length} item mein fark`,
        body: `${u.name} · ` + newDiffs.map((d) => `${d.name} ${d.diff > 0 ? '+' : ''}${d.diff} ${d.unit}`).join(', '),
        priority: 'high',
        link: '/inventory?tab=check',
      });
    } else {
      await notify(c, targets.filter((t) => t !== u.id), {
        kind: 'stock_check_ok',
        title: `Stock ginti ${sc.check_no}: sab sahi ✅`,
        body: `${u.name} · ${b.lines.length} item gine${found.length ? ` · mil gaya: ${found.join(', ')}` : ''}`,
        link: '/inventory?tab=check',
      });
    }
    await audit(c, { actor: u.id, action: 'stockcheck.submit', entity: 'stock_check', id: sc.id, after: { items: b.lines.length, differences: newDiffs, found }, ip: req.ip });
    return { check: { ...sc, short_value: shortValue.toFixed(2) }, differences: newDiffs, found };
  });
  res.status(201).json(result);
});

inventoryRouter.get('/discrepancies', requireAuth(), async (req, res) => {
  const f = z.object({ status: z.enum(['open', 'found', 'written_off', 'all']).default('open') }).parse(req.query);
  const r = await q(
    `SELECT d.*, p.name, p.sku, p.unit, p.stock_qty, sc.check_no, cu.name AS counted_by_name, ru.name AS resolved_by_name,
            abs(d.diff * d.rate)::numeric(14,2) AS value,
            (ist_today() - ist_date(d.created_at))::int AS age_days
       FROM stock_discrepancies d JOIN products p ON p.id=d.product_id JOIN stock_checks sc ON sc.id=d.check_id
       JOIN users cu ON cu.id=sc.counted_by LEFT JOIN users ru ON ru.id=d.resolved_by
      ${f.status === 'all' ? '' : 'WHERE d.status=$1'} ORDER BY d.created_at DESC LIMIT 300`,
    f.status === 'all' ? [] : [f.status],
  );
  res.json({ discrepancies: r.rows });
});

/** found = maal mil gaya / ginti galat thi (stock unchanged). write_off = Owner accepts the loss (or extra) and stock is corrected. */
inventoryRouter.post('/discrepancies/:id/resolve', requireAuth(...MANAGERS), async (req, res) => {
  const u = req.user!;
  const b = z.object({ action: z.enum(['found', 'write_off']), note: z.string().trim().min(3).max(300) }).parse(req.body);
  if (b.action === 'write_off' && u.role !== 'owner') throw forbidden('Write off sirf Owner kar sakta hai');
  const out = await tx(async (c) => {
    const d = (await c.query(`SELECT d.*, p.name FROM stock_discrepancies d JOIN products p ON p.id=d.product_id WHERE d.id=$1 FOR UPDATE OF d`, [req.params.id])).rows[0];
    if (!d) throw notFound();
    if (d.status !== 'open') throw conflict('Ye pehle hi band ho chuka hai');
    if (b.action === 'write_off') await moveStock(c, u, d.product_id, String(d.diff), 'adjust', { note: `Stock ginti fark write off: ${b.note}` });
    const after = (await c.query(
      `UPDATE stock_discrepancies SET status=$1, resolved_by=$2, resolved_at=now(), resolution=$3 WHERE id=$4 RETURNING *`,
      [b.action === 'found' ? 'found' : 'written_off', u.id, b.note, d.id],
    )).rows[0];
    await audit(c, { actor: u.id, action: `missing.${b.action}`, entity: 'missing', id: String(d.id), before: d, after, reason: b.note, ip: req.ip });
    return after;
  });
  res.json({ discrepancy: out });
});

/** Used by the morning reminder job. */
export async function stockWatchSummary(c: pg.PoolClient) {
  return (await c.query(
    `SELECT (SELECT count(*)::int FROM stock_discrepancies WHERE status='open' AND diff < 0) AS missing_n,
            (SELECT COALESCE(SUM(abs(diff*rate)),0)::numeric(14,2) FROM stock_discrepancies WHERE status='open' AND diff < 0) AS missing_amt,
            (SELECT max(created_at) FROM stock_checks) AS last_check,
            (SELECT count(*)::int FROM products WHERE active) AS products,
            COALESCE((SELECT max(created_at) FROM stock_checks) < now() - make_interval(days => $1), true) AS check_due`,
    [STOCK_CHECK_DAYS],
  )).rows[0] as { missing_n: number; missing_amt: string; last_check: string | null; products: number; check_due: boolean };
}

/** Used by the morning reminder job. */
export async function latePaymentSummary(c: pg.PoolClient) {
  return (await c.query(
    `SELECT count(*)::int AS n, COALESCE(SUM(total),0)::numeric(14,2) AS amt FROM sales
      WHERE status='delivered' AND credited_at IS NULL AND delivered_at < now() - make_interval(days => $1)`,
    [LATE_PAYMENT_DAYS],
  )).rows[0] as { n: number; amt: string };
}
