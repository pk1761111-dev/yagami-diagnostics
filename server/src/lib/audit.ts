import type { Db } from './db.js';
import { pool } from './db.js';
import { notify } from './notify.js';

export async function audit(
  db: Db | null | undefined,
  a: { actor: string | null; action: string; entity: string; id?: string | null; before?: unknown; after?: unknown; reason?: string | null; ip?: string | null },
) {
  const d = db ?? pool;
  await d.query(
    `INSERT INTO audit_log(actor_id, action, entity_type, entity_id, before, after, reason, ip)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [a.actor, a.action, a.entity, a.id ?? null, a.before ? JSON.stringify(a.before) : null, a.after ? JSON.stringify(a.after) : null, a.reason ?? null, a.ip ?? null],
  );
  await tellOwner(d, a);
}

export async function activity(db: Db, customerId: string, userId: string | null, kind: string, message: string, meta?: unknown) {
  await db.query(`INSERT INTO activities(customer_id, user_id, kind, message, meta) VALUES ($1,$2,$3,$4,$5)`, [
    customerId,
    userId,
    kind,
    message,
    meta ? JSON.stringify(meta) : null,
  ]);
}

// ---------------------------------------------------------------------------
// Owner watch: every stock or payment change made by anyone other than the real
// Owner (Manager or staff) is reported to the Owner. Actions that already send the
// Owner their own alert are skipped so nothing arrives twice.
// ---------------------------------------------------------------------------
const ALREADY_NOTIFIED = new Set(['payment.record', 'payment.verified', 'payment.deleted']);
const WATCHED = /^(stock|sale|product|payment|missing)\.|^order\.update$/;

const rs = (v: unknown) => `₹${Number(v ?? 0).toLocaleString('en-IN')}`;
const n = (v: unknown) => String(Number(v ?? 0));

async function tellOwner(d: Db, a: { actor: string | null; action: string; entity: string; id?: string | null; before?: any; after?: any; reason?: string | null }) {
  if (!a.actor || !WATCHED.test(a.action) || ALREADY_NOTIFIED.has(a.action)) return;
  const actor = (await d.query(`SELECT name, role FROM users WHERE id=$1`, [a.actor])).rows[0];
  if (!actor || actor.role === 'owner') return;
  const owners = (await d.query(`SELECT id FROM users WHERE role='owner' AND active`)).rows.map((r) => r.id as string);
  if (!owners.length) return;

  const b: any = a.before ?? {};
  const x: any = a.after ?? {};
  let title = '';
  let body = '';
  let high = false;
  let link = '/inventory';

  if (a.entity === 'product') {
    const p = (await d.query(`SELECT name, unit, stock_qty, sale_rate FROM products WHERE id=$1`, [a.id])).rows[0] ?? {};
    if (a.action === 'stock.in') {
      title = `Stock In: ${p.name} +${n(x.qty)} ${p.unit}`;
      body = `Ab ${n(p.stock_qty)} ${p.unit}${x.supplier ? ` · ${x.supplier}` : ''}${x.bill_no ? ` · bill ${x.bill_no}` : ''}`;
    } else if (a.action === 'stock.adjust') {
      title = `Stock correction: ${p.name} ${Number(x.qty) > 0 ? '+' : ''}${n(x.qty)} ${p.unit}`;
      body = `Ab ${n(p.stock_qty)} ${p.unit} · ${a.reason ?? ''}`;
      high = true;
    } else if (a.action === 'product.create') {
      title = `Naya item: ${x.name}${Number(x.sale_rate) ? ` @ ${rs(x.sale_rate)}` : ''}`;
      if (!Number(x.sale_rate)) { body = `${n(p.stock_qty)} ${p.unit} · purchase rate aap daaliye`; high = true; link = '/panel'; }
    } else {
      const parts: string[] = [];
      if (b.sale_rate !== x.sale_rate) parts.push(`rate ${rs(b.sale_rate)} → ${rs(x.sale_rate)}`);
      if ((b.cost_rate ?? null) !== (x.cost_rate ?? null)) parts.push(`laagat ${rs(b.cost_rate)} → ${rs(x.cost_rate)}`);
      if (b.min_stock !== x.min_stock) parts.push(`min stock ${n(b.min_stock)} → ${n(x.min_stock)}`);
      if (b.active !== x.active) parts.push(x.active ? 'chalu kiya' : 'band kiya');
      if (b.name !== x.name) parts.push(`naam "${b.name}" → "${x.name}"`);
      if (!parts.length) return; // only cosmetic fields changed
      title = `Item badla: ${x.name}`;
      body = parts.join(', ');
      high = b.sale_rate !== x.sale_rate || b.active !== x.active;
    }
  } else if (a.entity === 'sale') {
    const s = (await d.query(`SELECT sale_no, party_name, total, city FROM sales WHERE id=$1`, [a.id])).rows[0] ?? {};
    link = '/inventory?tab=orders&status=';
    const label: Record<string, string> = {
      'sale.create': 'Maal nikla', 'sale.shipped': 'Shipped', 'sale.delivered': 'Delivered',
      'sale.rto': 'RTO – maal wapas', 'sale.cancelled': 'Order cancel', 'sale.credit': 'Paisa credit mark',
    };
    title = `${label[a.action] ?? a.action}: ${s.sale_no} ${s.party_name} ${rs(s.total)}`;
    if (a.action === 'sale.create') {
      const items = (await d.query(`SELECT p.name, p.unit, p.stock_qty, si.qty, si.unit_price, si.list_price FROM sale_items si JOIN products p ON p.id=si.product_id WHERE si.sale_id=$1`, [a.id])).rows;
      body = items.map((i) => `${i.name} ×${n(i.qty)} @ ${rs(i.unit_price)}${Number(i.unit_price) < Number(i.list_price) ? ` (rate ${rs(i.list_price)})` : ''}, ${n(i.stock_qty)} ${i.unit} bacha`).join(', ');
      if (x.pay_mode === 'cod') body += ' · COD, paisa baaki';
      high = items.some((i) => Number(i.unit_price) < Number(i.list_price));
    } else if (a.action === 'sale.credit') {
      body = `${rs(x.credit_amount)} · ${x.credit_utr ? `online UTR ${x.credit_utr}` : 'CASH'}`;
      high = true;
    } else {
      body = s.city ?? '';
      high = a.action === 'sale.rto' || a.action === 'sale.cancelled';
    }
  } else if (a.entity === 'missing') {
    const p = (await d.query(`SELECT p.name, p.unit FROM stock_discrepancies sd JOIN products p ON p.id=sd.product_id WHERE sd.id=$1`, [a.id])).rows[0] ?? {};
    title = `${a.action === 'missing.found' ? 'Missing maal "mil gaya" mark' : 'Missing maal write off'}: ${p.name} ${n(b.diff)} ${p.unit}`;
    body = a.reason ?? '';
    high = true;
    link = '/inventory?tab=check';
  } else if (a.entity === 'payment') {
    const p = (await d.query(`SELECT p.amount, c.name FROM payments p JOIN customers c ON c.id=p.customer_id WHERE p.id=$1`, [a.id])).rows[0] ?? {};
    title = `Payment ${a.action.replace('payment.', '').replace('_', ' ')}: ${rs(p.amount)} – ${p.name}`;
    body = a.reason ?? '';
    high = /disputed|reversed/.test(a.action);
    link = '/payments';
  } else if (a.entity === 'order') {
    const parts: string[] = [];
    if (b.amount !== x.amount) parts.push(`amount ${rs(b.amount)} → ${rs(x.amount)}`);
    if (b.status !== x.status) parts.push(`status ${b.status} → ${x.status}`);
    if (!parts.length) return;
    title = `Order badla: ${x.order_no}`;
    body = parts.join(', ');
    high = b.amount !== x.amount || x.status === 'cancelled';
    link = `/customers/${x.customer_id}`;
  } else {
    return;
  }

  await notify(d, owners, { kind: 'owner_watch', title, body: `${actor.name}${body ? ' · ' + body : ''}`, priority: high ? 'high' : 'normal', link });
}
