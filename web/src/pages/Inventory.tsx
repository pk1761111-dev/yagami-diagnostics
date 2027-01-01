import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, dateOnly, dateTime, money, todayIST } from '../api';
import { useSession } from '../session';
import { Empty, ErrorBox, Field, Icon, Loading, Modal, Stat, useLoad, useToast } from '../ui';

// ---------------------------------------------------------------- labels
export const SALE_STATUS: Record<string, string> = {
  packed: 'Packed', shipped: 'Shipped', delivered: 'Delivered', rto: 'RTO wapas', cancelled: 'Cancelled',
};
const STATUS_TONE: Record<string, string> = { packed: 'blue', shipped: 'orange', delivered: 'blue', rto: '', cancelled: '' };
/** Payment badge: separate from where the goods are. */
const payBadge = (s: any) => s.credited_at
  ? <span className="badge green">✅ Paisa aaya · {s.credit_method === 'cash' ? 'Cash' : 'Online'}</span>
  : s.on_hold ? <span className={`badge ${s.is_late ? 'red' : 'orange'}`}>{s.is_late ? '🔴 Late · paisa nahi aaya' : '⏳ Paisa baaki'}</span> : null;
const PAY_MODE: Record<string, string> = { cod: 'COD', prepaid: 'Prepaid', credit: 'Udhaar / Dealer' };
const CHANNEL: Record<string, string> = { shiprocket: 'Shiprocket', dealer: 'Dealer', counter: 'Counter', other: 'Other' };
const MOVE: Record<string, string> = { stock_in: 'Stock In', sale: 'Sale', return: 'Wapas', adjust: 'Correction' };
const num = (v: any) => Number(v ?? 0);
const qtyFmt = (v: any) => String(Number(v ?? 0));

export function Inventory() {
  const [params, setParams] = useSearchParams();
  const tab = ['orders', 'check', 'sales', 'parties'].includes(params.get('tab') ?? '') ? params.get('tab')! : 'stock';
  const { data: sum, reload: reloadSum } = useLoad(() => api.get('/inventory/summary'), []);
  const [tick, setTick] = useState(0);
  const { data: godownItems, reload: reloadItems } = useLoad(() => api.get('/inventory/products'), []);
  const refresh = () => { reloadSum(); reloadItems(); setTick((t) => t + 1); };
  const [newSale, setNewSale] = useState(false);
  const [addItem, setAddItem] = useState(false);
  const [openItem, setOpenItem] = useState<string | null>(params.get('item'));
  const { user } = useSession();
  const manager = user!.role === 'owner' || user!.role === 'staff3';
  useEffect(() => {
    const h = () => refresh();
    window.addEventListener('yg:notification', h);
    return () => window.removeEventListener('yg:notification', h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const setTab = (t: string, extra: Record<string, string> = {}) => setParams({ tab: t, ...extra });

  return (
    <div className="page">
      <div className="page-head">
        <h1>Inventory</h1>
        <div className="btn-row">
          {manager && <button className="btn" onClick={() => setAddItem(true)}><Icon name="plus" size={20} /> Naya item</button>}
          <button className="btn primary" onClick={() => setNewSale(true)}><Icon name="box" size={20} /> Stock Out</button>
        </div>
      </div>
      {sum && (
        <div className="card mb" style={{ borderLeft: '4px solid var(--yellow)' }}>
          <div className="muted small" style={{ fontWeight: 700, letterSpacing: '.04em', marginBottom: 8 }}>ABHI GODOWN MEIN STOCK</div>
          {(godownItems?.products ?? []).length === 0 ? (
            <div className="muted">Abhi koi item nahi.</div>
          ) : (
            <table className="tbl" style={{ width: '100%' }}>
              <thead><tr><th>Item</th><th className="num">Pc</th><th className="num">Rate</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {[...godownItems.products].sort((a: any, b: any) => a.name.localeCompare(b.name)).map((x: any) => (
                  <tr key={x.id} style={{ cursor: 'pointer' }} onClick={() => setOpenItem(x.id)}>
                    <td style={{ fontWeight: 600 }}>{x.name}{x.is_low && <span style={{ color: 'var(--red)' }}> ●</span>}</td>
                    <td className="num">{qtyFmt(x.stock_qty)}{x.unit !== 'pc' ? ` ${x.unit}` : ''}</td>
                    <td className="num">{num(x.sale_rate) ? money(x.sale_rate) : <span className="muted">—</span>}</td>
                    <td className="num">{money(x.stock_value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', borderTop: '2px solid var(--yellow)', marginTop: 10, paddingTop: 10, gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontWeight: 800, fontSize: 'var(--fs-md)' }}>TOTAL</div>
              <div className="muted small">{(sum.stock.units ?? []).length ? sum.stock.units.map((u: any) => `${qtyFmt(u.qty)} ${u.unit}`).join(' · ') : '0 pc'} · {sum.stock.items} items</div>
            </div>
            <div style={{ fontSize: 'var(--fs-lg)', fontWeight: 800, color: 'var(--yellow)' }}>{money(sum.stock.stock_value)}</div>
          </div>
          {manager && sum.stock.items === 0 && (
            <button className="btn primary block mt" onClick={() => setAddItem(true)}><Icon name="plus" size={20} /> Pehla item jodiye</button>
          )}
        </div>
      )}
      {sum?.watch?.missing_n > 0 && (
        <button className="alert err" style={{ display: 'block', width: '100%', textAlign: 'left', cursor: 'pointer' }} onClick={() => setTab('check')}>
          ⚠️ Missing maal: {sum.watch.missing_n} item · {money(sum.watch.missing_amt)} — dekhne ke liye dabaiye
        </button>
      )}
      {sum?.watch?.check_due && sum.watch.products > 0 && (
        <button className="alert warn" style={{ display: 'block', width: '100%', textAlign: 'left', cursor: 'pointer' }} onClick={() => setTab('check')}>
          📋 Weekly stock ginti baaki hai{sum.watch.last_check ? ` · pichhli ${dateOnly(sum.watch.last_check)}` : ''}
        </button>
      )}
      {sum && (
        <div className="grid stats mb">
          <Stat label="Hold mein (paisa nahi aaya)" value={money(sum.hold.amount)} sub={`${sum.hold.count} orders · COD ${money(sum.hold.cod)}`} tone="orange" to="/inventory?tab=orders&status=hold" />
          <Stat label={`Late payment (${sum.lateDays}+ din)`} value={money(sum.hold.late_amount)} sub={`${sum.hold.late_count} delivered, credit nahi`} tone={sum.hold.late_count ? 'red' : ''} to="/inventory?tab=orders&status=late" />
          <Stat label="Low stock" value={sum.stock.low_items} sub={`${sum.stock.out_of_stock} khatam`} tone={sum.stock.low_items ? 'red' : 'green'} to="/inventory?tab=stock&low=1" />
          <Stat label="Is mahine paisa aaya" value={money(sum.month.credited)} sub={`${sum.month.credited_count} orders`} tone="green" />
          <Stat label="Is mahine kam rate par becha" value={money(sum.month.discount)} sub={num(sum.month.short_credit) ? `${money(sum.month.short_credit)} kam credit hua` : 'rate se fark'} tone="blue" />
        </div>
      )}
      <div className="tabs" style={{ overflowX: 'auto', flexWrap: 'nowrap' }}>
        <button className={tab === 'stock' ? 'on' : ''} onClick={() => setTab('stock')}>Stock</button>
        <button className={tab === 'orders' ? 'on' : ''} onClick={() => setTab('orders', { status: 'hold' })}>Payment · Hold</button>
        <button className={tab === 'sales' ? 'on' : ''} onClick={() => setTab('sales')}>Bikri</button>
        <button className={tab === 'parties' ? 'on' : ''} onClick={() => setTab('parties')}>Grahak</button>
        <button className={tab === 'check' ? 'on' : ''} onClick={() => setTab('check')}>Ginti{sum?.watch?.missing_n ? ` · ⚠️${sum.watch.missing_n}` : ''}</button>
      </div>
      {tab === 'stock' ? <StockTab tick={tick} onChange={refresh} />
        : tab === 'orders' ? <OrdersTab tick={tick} onChange={refresh} />
        : tab === 'sales' ? <SalesTab tick={tick} onChange={refresh} />
        : tab === 'parties' ? <PartiesTab tick={tick} />
        : <CountTab tick={tick} onChange={refresh} />}
      {openItem && <ProductDetail id={openItem} onClose={() => setOpenItem(null)} onChange={refresh} />}
      {addItem && <ProductForm onClose={() => setAddItem(false)} onDone={() => { setAddItem(false); setTab('stock'); refresh(); }} />}
      {newSale && <SaleNew onClose={() => setNewSale(false)} onDone={() => { setNewSale(false); setTab('orders', { status: 'hold' }); refresh(); }} />}
    </div>
  );
}

// ---------------------------------------------------------------- stock tab
function StockTab({ tick, onChange }: { tick: number; onChange: () => void }) {
  const { user } = useSession();
  const manager = user!.role === 'owner' || user!.role === 'staff3';
  const [params, setParams] = useSearchParams();
  const low = params.get('low') === '1';
  const [kind, setKind] = useState('');
  const [search, setSearch] = useState('');
  const qs = new URLSearchParams({ ...(kind && { kind }), ...(low && { low: '1' }), ...(search.trim() && { q: search.trim() }) });
  const { data, error, loading, reload } = useLoad(() => api.get(`/inventory/products?${qs}`), [qs.toString(), tick]);
  const [add, setAdd] = useState(false);
  const [bulk, setBulk] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [stockIn, setStockIn] = useState<any>(null);
  const [stockOut, setStockOut] = useState<any>(null);
  const done = () => { reload(); onChange(); };
  const setLow = (v: boolean) => setParams(v ? { tab: 'stock', low: '1' } : { tab: 'stock' });

  return (
    <>
      <div className="searchbar">
        <span className="ic"><Icon name="search" size={18} /></span>
        <input className="input" placeholder="Item, SKU ya bike model khojein" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <div className="filters">
        <button className={`chip ${!kind && !low ? 'on' : ''}`} onClick={() => { setKind(''); setLow(false); }}>Sab</button>
        <button className={`chip ${kind === 'finished' ? 'on' : ''}`} onClick={() => setKind(kind === 'finished' ? '' : 'finished')}>Harness / Product</button>
        <button className={`chip ${kind === 'raw' ? 'on' : ''}`} onClick={() => setKind(kind === 'raw' ? '' : 'raw')}>Raw material</button>
        <button className={`chip ${low ? 'on' : ''}`} onClick={() => setLow(!low)}>🔴 Low stock</button>
        {manager && <button className="chip" onClick={() => setAdd(true)}><Icon name="plus" size={16} /> Naya item</button>}
        {manager && <button className="chip" onClick={() => setBulk(true)}>📋 Excel se jodo</button>}
      </div>
      {error && <ErrorBox msg={error} />}
      {data?.products?.length > 0 && (
        <div className="muted small mb">{data.products.length} items · kul stock value <b style={{ color: 'var(--yellow)' }}>{money(data.products.reduce((a: number, x: any) => a + num(x.stock_value), 0))}</b></div>
      )}
      <div className="card" style={{ padding: '4px 14px' }}>
        {loading && !data ? <Loading /> : data.products.length === 0 ? (
          <Empty>{manager ? 'Koi item nahi. "Naya item" ya "📋 Excel se jodo" se items jodiye.' : 'Koi item nahi.'}</Empty>
        ) : (
          <div className="list">
            {data.products.map((p: any) => (
              <div key={p.id} className="row" style={{ cursor: 'pointer' }} onClick={() => setOpen(p.id)}>
                <div className={`urgency ${p.is_low ? 'u4' : num(p.stock_qty) === 0 ? 'u3' : 'u1'}`} />
                <div className="grow">
                  <div className="title">{p.name}</div>
                  <div className="meta">{p.sku}{p.vehicle_model ? ` · ${p.vehicle_model}` : ''}{p.location ? ` · ${p.location}` : ''}</div>
                  <div className="badges">
                    <span className={`badge ${p.is_low ? 'red' : 'green'}`}>{qtyFmt(p.stock_qty)} {p.unit}</span>
                    <span className="badge">@ {money(p.sale_rate)}</span>
                    {num(p.on_hold_qty) > 0 && <span className="badge orange">{qtyFmt(p.on_hold_qty)} hold</span>}
                    {p.is_low && <span className="badge red">Low · min {qtyFmt(p.min_stock)}</span>}
                  </div>
                </div>
                <div className="right">
                  <div className="money">{money(p.stock_value)}</div>
                  <div style={{ display: 'flex', gap: 6, marginTop: 6, justifyContent: 'flex-end' }}>
                    <button className="btn sm" onClick={(e) => { e.stopPropagation(); setStockIn(p); }}>+ In</button>
                    <button className="btn sm" disabled={num(p.stock_qty) <= 0} onClick={(e) => { e.stopPropagation(); setStockOut(p); }}>− Out</button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      {add && <ProductForm onClose={() => setAdd(false)} onDone={() => { setAdd(false); done(); }} />}
      {bulk && <BulkAdd onClose={() => setBulk(false)} onDone={() => { setBulk(false); done(); }} />}
      {stockIn && <StockIn p={stockIn} onClose={() => setStockIn(null)} onDone={() => { setStockIn(null); done(); }} />}
      {stockOut && <SaleNew preset={stockOut} onClose={() => setStockOut(null)} onDone={() => { setStockOut(null); done(); }} />}
      {open && <ProductDetail id={open} onClose={() => setOpen(null)} onChange={done} />}
    </>
  );
}

function ProductForm({ p, onClose, onDone }: { p?: any; onClose: () => void; onDone: () => void }) {
  const { user } = useSession();
  const toast = useToast();
  const owner = user!.role === 'owner';
  const [f, setF] = useState({
    name: p?.name ?? '', kind: p?.kind ?? 'finished', unit: p?.unit ?? 'pc', vehicle_model: p?.vehicle_model ?? '', location: p?.location ?? '',
    sale_rate: p ? String(num(p.sale_rate)) : '', cost_rate: p?.cost_rate != null ? String(num(p.cost_rate)) : '', min_stock: p && num(p.min_stock) ? qtyFmt(p.min_stock) : '', opening_qty: '',
  });
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const rateLocked = !!p && !owner;
  const total = num(f.opening_qty) * num(f.sale_rate);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const body: any = { name: f.name, kind: ['meter', 'kg', 'roll'].includes(f.unit) ? 'raw' : f.kind, unit: f.unit, vehicle_model: f.vehicle_model, location: f.location, min_stock: f.min_stock || '0' };
      if (!rateLocked) body.sale_rate = f.sale_rate || '0';
      if (!rateLocked && (p || f.cost_rate)) body.cost_rate = f.cost_rate || null;
      if (p) await api.patch(`/inventory/products/${p.id}`, body);
      else await api.post('/inventory/products', { ...body, ...(num(f.opening_qty) > 0 && { opening_qty: f.opening_qty }) });
      toast(p ? 'Item update ho gaya' : 'Item jud gaya');
      onDone();
    } catch (err: any) { toast(err.message, 'err'); } finally { setBusy(false); }
  };
  return (
    <Modal title={p ? 'Item badlein' : 'Naya item'} onClose={onClose}>
      <form onSubmit={submit}>
        <Field label="Item ka naam" required><input className="input" value={f.name} onChange={set('name')} required minLength={2} placeholder="V519" autoFocus={!p} /></Field>
        <div className="form-grid" style={{ gridTemplateColumns: p ? '1fr' : '1fr 1fr' }}>
          {!p && <Field label={`Kitne ${f.unit}`}><input className="input" inputMode="decimal" value={f.opening_qty} onChange={set('opening_qty')} placeholder="10" /></Field>}
          <Field label={`Kitne ka (₹ / ${f.unit})`} required hint={rateLocked ? <span className="hint">Rate sirf Owner badal sakta hai</span> : undefined}>
            <input className="input" inputMode="decimal" value={f.sale_rate} onChange={set('sale_rate')} required disabled={rateLocked} placeholder="2500" />
          </Field>
        </div>
        {!rateLocked && <Field label={`Purchase rate (₹ / ${f.unit})`} hint={<span className="hint">Aapne kitne mein kharida. Profit isi se niklega. Staff ko nahi dikhta.</span>}><input className="input" inputMode="decimal" value={f.cost_rate} onChange={set('cost_rate')} /></Field>}
        {!p && <div className="alert info"><b>Total: {money(total)}</b> <span className="muted small">({f.opening_qty || 0} × {money(f.sale_rate || 0)})</span></div>}
        <button type="button" className="btn sm ghost mb" onClick={() => setMore(!more)}>{more ? '▲ Kam details' : '▼ Aur details (zaroori nahi)'}</button>
        {more && (
          <div className="form-grid">
            <Field label="Unit"><select className="input" value={f.unit} onChange={set('unit')}>{['pc', 'meter', 'kg', 'set', 'box', 'roll'].map((u) => <option key={u}>{u}</option>)}</select></Field>
            <Field label="Minimum stock (alert)"><input className="input" inputMode="decimal" value={f.min_stock} onChange={set('min_stock')} placeholder="3" /></Field>
            <Field label="Model"><input className="input" value={f.vehicle_model} onChange={set('vehicle_model')} /></Field>
            <Field label="Rack / jagah"><input className="input" value={f.location} onChange={set('location')} /></Field>
          </div>
        )}
        <button className="btn primary block" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
      </form>
    </Modal>
  );
}

function StockIn({ p, onClose, onDone }: { p: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { user } = useSession();
  const owner = user!.role === 'owner';
  const [qty, setQty] = useState('');
  const [rate, setRate] = useState(String(num(p.sale_rate) || ''));
  const [busy, setBusy] = useState(false);
  const newQty = num(p.stock_qty) + num(qty);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post(`/inventory/products/${p.id}/stock-in`, { qty, ...(owner && rate !== '' && { sale_rate: rate }) });
      toast(`${qty} ${p.unit} stock mein jud gaya`);
      onDone();
    } catch (err: any) { toast(err.message, 'err'); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Stock In · ${p.name}`} onClose={onClose}>
      <p className="muted small" style={{ marginTop: -8 }}>Abhi stock: <b>{qtyFmt(p.stock_qty)} {p.unit}</b></p>
      <form onSubmit={submit}>
        <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
          <Field label={`Kitne ${p.unit} aaye`} required><input className="input" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} required autoFocus /></Field>
          <Field label={`Kitne ka (₹ / ${p.unit})`}>
            <input className="input" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} disabled={!owner} />
          </Field>
        </div>
        <div className="alert info">
          Naya stock: <b>{newQty} {p.unit}</b> · Total <b>{money(newQty * num(owner ? rate : p.sale_rate))}</b>
        </div>
        <button className="btn primary block" disabled={busy}>{busy ? 'Saving…' : 'Stock badhao'}</button>
      </form>
    </Modal>
  );
}

function ProductDetail({ id, onClose, onChange }: { id: string; onClose: () => void; onChange: () => void }) {
  const { user } = useSession();
  const toast = useToast();
  const manager = user!.role === 'owner' || user!.role === 'staff3';
  const { data, error, loading, reload } = useLoad(() => api.get(`/inventory/products/${id}`), [id]);
  const [edit, setEdit] = useState(false);
  const [stockIn, setStockIn] = useState(false);
  const [stockOut, setStockOut] = useState(false);
  const done = () => { setEdit(false); setStockIn(false); setStockOut(false); reload(); onChange(); };
  const p = data?.product;
  const doAdjust = async () => {
    const qty = prompt('Kitna + ya − karna hai? (jaise -2 ya 5)');
    if (!qty) return;
    const reason = prompt('Kaaran (damage, ginti ki galti…)');
    if (!reason) return;
    try { await api.post(`/inventory/products/${id}/adjust`, { qty, reason }); toast('Stock sahi kar diya'); done(); } catch (e: any) { toast(e.message, 'err'); }
  };
  return (
    <Modal title={p?.name ?? 'Item'} onClose={onClose}>
      {loading && !data ? <Loading /> : error ? <ErrorBox msg={error} /> : (
        <>
          <dl className="kv">
            <dt>SKU</dt><dd>{p.sku}</dd>
            <dt>Stock</dt><dd><b>{qtyFmt(p.stock_qty)} {p.unit}</b>{num(p.min_stock) > 0 && <span className="muted"> · min {qtyFmt(p.min_stock)}</span>}</dd>
            <dt>Rate</dt><dd>{money(p.sale_rate)}{p.cost_rate && <span className="muted"> · purchase {money(p.cost_rate)}</span>}{p.mrp && <span className="muted"> · MRP {money(p.mrp)}</span>}</dd>
            <dt>Stock value</dt><dd className="money yellow">{money(p.stock_value)}</dd>
            {p.vehicle_model && <><dt>Model</dt><dd>{p.vehicle_model}</dd></>}
            {p.location && <><dt>Jagah</dt><dd>{p.location}</dd></>}
          </dl>
          <div className="btn-row mt">
            <button className="btn sm primary" onClick={() => setStockIn(true)}><Icon name="plus" size={16} /> Stock In</button>
            <button className="btn sm primary" disabled={num(p.stock_qty) <= 0} onClick={() => setStockOut(true)}>− Stock Out</button>
            {manager && <button className="btn sm" onClick={() => setEdit(true)}>Badlein</button>}
            {user!.role === 'owner' && <button className="btn sm ghost" onClick={doAdjust}>Stock correction</button>}
          </div>
          <h3 className="mt mb">History</h3>
          {data.movements.length === 0 ? <Empty>Abhi koi entry nahi</Empty> : (
            <div className="scroll-x">
              <table className="tbl">
                <thead><tr><th>Kab</th><th>Kya</th><th className="num">Qty</th><th className="num">Rate</th><th className="num">Bacha</th></tr></thead>
                <tbody>
                  {data.movements.map((m: any) => (
                    <tr key={m.id}>
                      <td className="small">{dateTime(m.created_at)}<div className="muted">{m.by_name}</div></td>
                      <td className="small">{MOVE[m.kind]}{m.sale_no && <div className="muted">{m.sale_no} · {m.party_name}</div>}{m.supplier && <div className="muted">{m.supplier}{m.bill_no ? ` · ${m.bill_no}` : ''}</div>}{m.kind === 'adjust' && m.note && <div className="muted">{m.note}</div>}</td>
                      <td className="num" style={{ color: num(m.qty) > 0 ? 'var(--green)' : 'var(--red)' }}>{num(m.qty) > 0 ? '+' : ''}{qtyFmt(m.qty)}</td>
                      <td className="num">{m.rate ? money(m.rate) : '—'}</td>
                      <td className="num">{qtyFmt(m.balance)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {edit && <ProductForm p={p} onClose={() => setEdit(false)} onDone={done} />}
          {stockIn && <StockIn p={p} onClose={() => setStockIn(false)} onDone={done} />}
          {stockOut && <SaleNew preset={p} onClose={() => setStockOut(false)} onDone={done} />}
        </>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- orders tab
const ORDER_FILTERS: [string, string][] = [
  ['hold', '⏳ Hold (paisa baaki)'], ['late', '🔴 Late payment'], ['packed', 'Packed'], ['shipped', 'Shipped'], ['delivered', 'Delivered'],
  ['credited', '✅ Paisa aaya'], ['rto', 'RTO'], ['cancelled', 'Cancelled'], ['', 'Sab'],
];

function OrdersTab({ tick, onChange }: { tick: number; onChange: () => void }) {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? 'hold';
  const [search, setSearch] = useState('');
  const qs = new URLSearchParams({ ...(status && { status }), ...(search.trim() && { q: search.trim() }) });
  const { data, error, loading, reload } = useLoad(() => api.get(`/inventory/sales?${qs}`), [qs.toString(), tick]);
  const [open, setOpen] = useState<string | null>(null);
  const total = useMemo(() => (data?.sales ?? []).reduce((a: number, s: any) => a + num(s.total), 0), [data]);
  return (
    <>
      <div className="searchbar">
        <span className="ic"><Icon name="search" size={18} /></span>
        <input className="input" placeholder="Naam, mobile, order no. ya AWB" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <div className="filters">
        {ORDER_FILTERS.map(([k, l]) => <button key={k} className={`chip ${status === k ? 'on' : ''}`} onClick={() => setParams({ tab: 'orders', status: k })}>{l}</button>)}
      </div>
      {error && <ErrorBox msg={error} />}
      {data && data.sales.length > 0 && <div className="muted small mb">{data.sales.length} orders · kul {money(total)}</div>}
      <div className="card" style={{ padding: '4px 14px' }}>
        {loading && !data ? <Loading /> : data.sales.length === 0 ? <Empty>Is list mein koi order nahi.</Empty> : (
          <div className="list">
            {data.sales.map((s: any) => (
              <div key={s.id} className="row" style={{ cursor: 'pointer' }} onClick={() => setOpen(s.id)}>
                <div className={`urgency ${s.is_late ? 'u4' : s.on_hold && s.status === 'delivered' ? 'u3' : s.on_hold ? 'u2' : 'u1'}`} />
                <div className="grow">
                  <div className="title">{s.party_name}</div>
                  <div className="meta">{s.sale_no} · {(s.items ?? []).map((i: any) => `${i.name} ×${qtyFmt(i.qty)}`).join(', ')}</div>
                  <div className="badges">
                    <span className={`badge ${STATUS_TONE[s.status]}`}>{SALE_STATUS[s.status]}</span>
                    {payBadge(s)}
                    <span className="badge">{PAY_MODE[s.pay_mode]}</span>
                    {s.city && <span className="badge">{s.city}</span>}
                  </div>
                </div>
                <div className="right">
                  <div className={`money ${s.credited_at ? 'green' : s.on_hold ? 'yellow' : ''}`}>{money(s.total)}</div>
                  <div className="muted small">{dateOnly(s.created_at)}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      {open && <SaleDetail id={open} onClose={() => setOpen(null)} onChange={() => { reload(); onChange(); }} />}
    </>
  );
}

type Line = { product_id: string; qty: string; unit_price: string };

function SaleNew({ onClose, onDone, preset }: { onClose: () => void; onDone: () => void; preset?: any }) {
  const toast = useToast();
  const { data } = useLoad(() => api.get('/inventory/products'), []);
  const products: any[] = data?.products ?? [];
  const byId = useMemo(() => Object.fromEntries(products.map((p) => [p.id, p])), [products]);
  const [f, setF] = useState({ party_name: '', party_mobile: '', city: '', courier: '', awb: '' });
  const [pay, setPay] = useState<'cod' | 'cash' | 'online'>('cash');
  const [utr, setUtr] = useState('');
  const [lines, setLines] = useState<Line[]>([{ product_id: preset?.id ?? '', qty: '1', unit_price: preset ? String(num(preset.sale_rate) || '') : '' }]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const setLine = (i: number, patch: Partial<Line>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const pick = (i: number, id: string) => setLine(i, { product_id: id, unit_price: id ? String(num(byId[id]?.sale_rate) || '') : '' });
  // Known customers: typing a saved number fills in name and area.
  const { data: partyData } = useLoad(() => api.get('/inventory/parties'), []);
  const parties: any[] = partyData?.parties ?? [];
  const areas = useMemo(() => [...new Set(parties.map((x) => x.area).filter(Boolean))].sort() as string[], [parties]);
  const known = useMemo(() => (f.party_mobile.replace(/\D/g, '').length >= 10 ? parties.find((x) => (x.mobile ?? '').replace(/\D/g, '').endsWith(f.party_mobile.replace(/\D/g, '').slice(-10))) : null), [f.party_mobile, parties]);
  const onMobile = (v: string) => {
    const digits = v.replace(/\D/g, '');
    const hit = digits.length >= 10 ? parties.find((x) => (x.mobile ?? '').replace(/\D/g, '').endsWith(digits.slice(-10))) : null;
    setF({ ...f, party_mobile: v, ...(hit && !f.party_name && { party_name: hit.name }), ...(hit && !f.city && hit.area && { city: hit.area }) });
  };
  const total = lines.reduce((a, l) => a + num(l.qty) * num(l.unit_price), 0);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const items = lines.filter((l) => l.product_id).map((l) => ({ product_id: l.product_id, qty: l.qty, unit_price: l.unit_price === '' ? null : l.unit_price }));
    if (!items.length) return toast('Item chuniye', 'err');
    if (pay === 'cod' && f.awb.trim().length < 4) return toast('COD ke liye AWB number daaliye', 'err');
    setBusy(true);
    try {
      const body: any = { ...f, items, pay_mode: pay === 'cod' ? 'cod' : 'credit', channel: pay === 'cod' ? 'shiprocket' : 'other' };
      if (pay === 'cash') body.paid_method = 'cash';
      if (pay === 'online' && utr.trim()) { body.paid_method = 'online'; body.paid_utr = utr.trim(); }
      const r = await api.post('/inventory/sales', body);
      toast(r.sale.credited_at ? `${r.sale.sale_no} · stock se kam · payment ho gaya` : `${r.sale.sale_no} · stock se kam · payment Hold mein`);
      onDone();
    } catch (err: any) { toast(err.message, 'err'); } finally { setBusy(false); }
  };
  return (
    <Modal title={preset ? `Stock Out · ${preset.name}` : 'Stock Out'} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
          <Field label="Kisko ja raha hai" required><input className="input" value={f.party_name} onChange={set('party_name')} required minLength={2} placeholder="Naam" autoFocus /></Field>
          <Field label="Mobile number"><input className="input" inputMode="tel" value={f.party_mobile} onChange={(e) => onMobile(e.target.value)} placeholder="98xxxxxxxx" /></Field>
        </div>
        <Field label="Area / shehar" hint={known ? <span className="hint">✓ Purana grahak: {known.orders} order, aakhri {dateOnly(known.last_order)}</span> : undefined}>
          <input className="input" value={f.city} onChange={set('city')} placeholder="Jaise Meerut, Karol Bagh" list="yg-areas" />
          <datalist id="yg-areas">{areas.map((a) => <option key={a} value={a} />)}</datalist>
        </Field>
        {lines.map((l, i) => {
          const p = byId[l.product_id];
          return (
            <div key={i} className="card" style={{ padding: 12, marginBottom: 10 }}>
              <select className="input" value={l.product_id} onChange={(e) => pick(i, e.target.value)} aria-label="Item">
                <option value="">— Item chuniye —</option>
                {products.map((x) => <option key={x.id} value={x.id} disabled={num(x.stock_qty) <= 0}>{x.name} · {qtyFmt(x.stock_qty)} {x.unit} bache</option>)}
              </select>
              <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr', marginTop: 10 }}>
                <Field label={`Kitne ${p?.unit ?? 'pc'}`}><input className="input" inputMode="decimal" value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value })} /></Field>
                <Field label={`Kitne ka (₹ / ${p?.unit ?? 'pc'})`}><input className="input" inputMode="decimal" value={l.unit_price} onChange={(e) => setLine(i, { unit_price: e.target.value })} /></Field>
              </div>
              {p && num(l.qty) > num(p.stock_qty) && <div className="hint err">Stock mein sirf {qtyFmt(p.stock_qty)} {p.unit} hai</div>}
              {p && num(l.qty) <= num(p.stock_qty) && <div className="hint">Bechne ke baad stock: {num(p.stock_qty) - num(l.qty)} {p.unit}</div>}
              {lines.length > 1 && <button type="button" className="btn sm ghost" style={{ marginTop: 6 }} onClick={() => setLines(lines.filter((_, j) => j !== i))}>Hatao</button>}
            </div>
          );
        })}
        <button type="button" className="btn sm mb" onClick={() => setLines([...lines, { product_id: '', qty: '1', unit_price: '' }])}><Icon name="plus" size={16} /> Aur item</button>
        <div className="mb" style={{ fontWeight: 700 }}>Payment</div>
        <div className="chips mb">
          <button type="button" className={`chip ${pay === 'cod' ? 'on' : ''}`} onClick={() => setPay('cod')}>📦 COD</button>
          <button type="button" className={`chip ${pay === 'cash' ? 'on' : ''}`} onClick={() => setPay('cash')}>💵 Cash</button>
          <button type="button" className={`chip ${pay === 'online' ? 'on' : ''}`} onClick={() => setPay('online')}>📲 Online</button>
        </div>
        {pay === 'cod' && (
          <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <Field label="AWB number" required><input className="input" value={f.awb} onChange={set('awb')} required minLength={4} placeholder="Tracking no." /></Field>
            <Field label="Courier"><input className="input" value={f.courier} onChange={set('courier')} placeholder="Delhivery" /></Field>
          </div>
        )}
        {pay === 'online' && <Field label="UTR ID" hint={<span className="hint">Abhi nahi hai to khaali chhodiye – payment Hold mein rahega</span>}><input className="input" value={utr} onChange={(e) => setUtr(e.target.value)} /></Field>}
        <div className={`alert ${pay === 'cash' || (pay === 'online' && utr.trim()) ? 'info' : 'warn'}`}>
          <b>Total: {money(total)}</b>
          <div className="small">
            {pay === 'cod' ? '⏳ COD: Delivered aur UTR dono hone tak payment Hold mein rahega.'
              : pay === 'cash' ? '✅ Cash mil gaya – payment poora.'
              : utr.trim() ? '✅ UTR ke saath payment poora.' : '⏳ UTR daalne tak payment Hold mein rahega.'}
          </div>
        </div>
        <button type="button" className="btn sm ghost mb" onClick={() => setMore(!more)}>{more ? '▲ Kam details' : '▼ Aur details (zaroori nahi)'}</button>
        {more && (
          <>
            <div className="form-grid">
              {pay !== 'cod' && <Field label="Courier"><input className="input" value={f.courier} onChange={set('courier')} /></Field>}
              {pay !== 'cod' && <Field label="AWB / tracking no."><input className="input" value={f.awb} onChange={set('awb')} /></Field>}
            </div>
          </>
        )}
        <button className="btn primary block" disabled={busy}>{busy ? 'Saving…' : 'Stock Out · stock se kam karo'}</button>
      </form>
    </Modal>
  );
}

function SaleDetail({ id, onClose, onChange }: { id: string; onClose: () => void; onChange: () => void }) {
  const { user } = useSession();
  const toast = useToast();
  const manager = user!.role === 'owner' || user!.role === 'staff3';
  const { data, error, loading, reload } = useLoad(() => api.get(`/inventory/sales/${id}`), [id]);
  const [credit, setCredit] = useState(false);
  const [ship, setShip] = useState(false);
  const s = data?.sale;
  const prepaidWaiting = s?.pay_mode === 'prepaid' && !s?.credited_at;
  const done = () => { reload(); onChange(); };
  const move = async (status: string, extra: any = {}) => {
    const ask = { rto: 'RTO mark karein? Maal wapas stock mein jud jayega.', cancelled: 'Order cancel karein? Maal wapas stock mein jud jayega.' }[status as 'rto'];
    if (ask && !confirm(ask)) return;
    try { await api.post(`/inventory/sales/${id}/status`, { status, ...extra }); toast(SALE_STATUS[status]); setShip(false); done(); } catch (e: any) { toast(e.message, 'err'); }
  };
  const steps: [string, string | null][] = s ? [
    ['Packed · stock se nikla', s.packed_at], ['Shipped', s.shipped_at], ['Delivered', s.delivered_at],
    ...(s.returned_at ? [['RTO · maal wapas aaya', s.returned_at] as [string, string]] : []),
    ...(s.cancelled_at ? [['Cancelled', s.cancelled_at] as [string, string]] : []),
    ['Paisa aaya', s.credited_at],
  ] : [];
  return (
    <Modal title={s ? `${s.sale_no} · ${s.party_name}` : 'Order'} onClose={onClose}>
      {loading && !data ? <Loading /> : error ? <ErrorBox msg={error} /> : (
        <>
          {s.is_late && <div className="alert err">Delivered hue kaafi din ho gaye, paisa abhi tak credit nahi hua.</div>}
          {s.on_hold && <div className="alert warn small">⏳ Hold: {money(s.total)} · {s.pay_mode === 'cod' ? 'COD – online UTR aane tak' : 'payment aane tak (online = UTR, cash = bina UTR)'}</div>}
          {s.pay_mode === 'prepaid' && !s.credited_at && ['packed'].includes(s.status) && <div className="alert info small">Prepaid: pehle payment daaliye, uske baad hi Shipped / Delivered hoga.</div>}
          <dl className="kv">
            <dt>Status</dt><dd><span className={`badge ${STATUS_TONE[s.status]}`}>{SALE_STATUS[s.status]}</span> {payBadge(s)}</dd>
            <dt>Payment</dt><dd>{PAY_MODE[s.pay_mode]} · {CHANNEL[s.channel]}</dd>
            {s.party_mobile && <><dt>Mobile</dt><dd><a href={`tel:${s.party_mobile}`}>{s.party_mobile}</a></dd></>}
            {s.city && <><dt>Kahan gaya</dt><dd>{s.city}</dd></>}
            {(s.courier || s.awb) && <><dt>Courier</dt><dd>{s.courier ?? '—'}{s.awb && <> · AWB <b>{s.awb}</b></>}</dd></>}
            <dt>Banaya</dt><dd>{s.created_by_name}</dd>
          </dl>
          <div className="scroll-x mt">
            <table className="tbl">
              <thead><tr><th>Item</th><th className="num">Qty</th><th className="num">Rate</th><th className="num">Total</th></tr></thead>
              <tbody>
                {(s.items ?? []).map((i: any) => (
                  <tr key={i.product_id}>
                    <td>{i.name}<div className="muted small">{i.sku}</div></td>
                    <td className="num">{qtyFmt(i.qty)} {i.unit}</td>
                    <td className="num">{money(i.unit_price)}{num(i.unit_price) < num(i.list_price) && <div className="small" style={{ color: 'var(--orange)' }}>rate {money(i.list_price)}</div>}</td>
                    <td className="num">{money(i.line_total)}</td>
                  </tr>
                ))}
                <tr><td colSpan={3}><b>Kul</b>{num(s.list_total) > num(s.total) && <div className="muted small">{money(num(s.list_total) - num(s.total))} kam rate par</div>}</td><td className="num"><b>{money(s.total)}</b></td></tr>
              </tbody>
            </table>
          </div>
          {s.credited_at && (
            <div className="alert info mt small">
              ✅ {money(s.credit_amount)} aaya · {s.credit_utr ? <>Online · UTR <b>{s.credit_utr}</b></> : <b>Cash</b>} · {dateOnly(s.credit_date)} · {s.credited_by_name}
              {num(s.credit_amount) < num(s.total) && <div style={{ color: 'var(--red)' }}>{money(num(s.total) - num(s.credit_amount))} kam aaya</div>}
            </div>
          )}
          <h3 className="mt mb">Kab kya hua</h3>
          <div className="timeline">
            {steps.map(([l, t]) => (
              <div key={l} className={`tl-item ${t ? (l.startsWith('Paisa') ? 'payment' : l.startsWith('RTO') || l === 'Cancelled' ? 'complaint' : 'transfer') : ''}`}>
                <div style={{ fontWeight: 600, color: t ? undefined : 'var(--dim)' }}>{l}</div>
                <div className="when">{t ? dateTime(t) : 'abhi nahi'}</div>
              </div>
            ))}
          </div>
          {s.note && <p className="muted small" style={{ whiteSpace: 'pre-wrap' }}>{s.note}</p>}

          <div className="btn-row mt">
            {s.status === 'packed' && !prepaidWaiting && <button className="btn sm primary" onClick={() => setShip(true)}>Shipped</button>}
            {['packed', 'shipped'].includes(s.status) && !prepaidWaiting && <button className="btn sm" onClick={() => move('delivered')}>Delivered</button>}
            {s.on_hold && manager && !(s.pay_mode === 'cod' && s.status !== 'delivered') && (
              <button className="btn sm primary" onClick={() => setCredit(true)}><Icon name="rupee" size={16} /> Payment aaya</button>
            )}
            {['shipped', 'delivered'].includes(s.status) && <button className="btn sm danger" onClick={() => move('rto')}>RTO</button>}
            {s.status === 'packed' && manager && !s.credited_at && <button className="btn sm danger" onClick={() => move('cancelled')}>Cancel</button>}
          </div>
          {ship && <ShipForm s={s} onClose={() => setShip(false)} onSave={(x) => move('shipped', x)} />}
          {credit && <CreditForm s={s} onClose={() => setCredit(false)} onDone={() => { setCredit(false); done(); }} />}
        </>
      )}
    </Modal>
  );
}

function ShipForm({ s, onClose, onSave }: { s: any; onClose: () => void; onSave: (x: any) => void }) {
  const [courier, setCourier] = useState(s.courier ?? '');
  const [awb, setAwb] = useState(s.awb ?? '');
  return (
    <Modal title="Shipped" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onSave({ courier, awb }); }}>
        <Field label="Courier"><input className="input" value={courier} onChange={(e) => setCourier(e.target.value)} /></Field>
        <Field label="AWB / tracking no."><input className="input" value={awb} onChange={(e) => setAwb(e.target.value)} /></Field>
        <button className="btn primary block">Save</button>
      </form>
    </Modal>
  );
}

function CreditForm({ s, onClose, onDone }: { s: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const cod = s.pay_mode === 'cod';
  const [f, setF] = useState({ amount: String(num(s.total)), method: cod ? 'online' : 'cash', utr: '', credit_date: todayIST() });
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const short = num(s.total) - num(f.amount);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      try { await api.post(`/inventory/sales/${s.id}/credit`, f); } catch (err: any) {
        if (!err.details?.same_utr) throw err;
        if (!confirm(`${err.message}. Courier ne dono ka paisa ek saath bheja hai?`)) return;
        await api.post(`/inventory/sales/${s.id}/credit`, { ...f, same_utr_ok: true });
      }
      toast('Payment aa gaya · Hold khatam'); onDone(); } catch (err: any) { toast(err.message, 'err'); } finally { setBusy(false); }
  };
  return (
    <Modal title="Payment aaya" onClose={onClose}>
      <form onSubmit={submit}>
        <div className="chips mb">
          {!cod && <button type="button" className={`chip ${f.method === 'cash' ? 'on' : ''}`} onClick={() => setF({ ...f, method: 'cash', utr: '' })}>💵 Cash</button>}
          <button type="button" className={`chip ${f.method === 'online' ? 'on' : ''}`} onClick={() => setF({ ...f, method: 'online' })}>📲 Online (UTR)</button>
        </div>
        {f.method === 'online' && <Field label="UTR ID" required><input className="input" value={f.utr} onChange={set('utr')} required minLength={4} autoFocus /></Field>}
        <Field label="Kitna aaya (₹)" required><input className="input" inputMode="decimal" value={f.amount} onChange={set('amount')} required /></Field>
        {short > 0 && <div className="hint warn mb">{money(short)} kam aaya – aapko alert jayega</div>}
        <button className="btn primary block" disabled={busy}>{busy ? 'Saving…' : 'Save · Hold hatao'}</button>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- weekly count tab
function CountTab({ tick, onChange }: { tick: number; onChange: () => void }) {
  const { user } = useSession();
  const toast = useToast();
  const owner = user!.role === 'owner';
  const manager = owner || user!.role === 'staff3';
  const [show, setShow] = useState<'open' | 'all'>('open');
  const { data, error, loading, reload } = useLoad(() => api.get(`/inventory/discrepancies?status=${show}`), [show, tick]);
  const { data: checks, reload: reloadChecks } = useLoad(() => api.get('/inventory/stock-checks'), [tick]);
  const [counting, setCounting] = useState(false);
  const done = () => { reload(); reloadChecks(); onChange(); };
  const resolve = async (d: any, action: 'found' | 'write_off') => {
    const note = prompt(action === 'found' ? 'Kahan mila / kya hua?' : `Write off ka kaaran (${Math.abs(num(d.diff))} ${d.unit} stock se ${num(d.diff) < 0 ? 'ghat' : 'badh'} jayega)`);
    if (!note || note.trim().length < 3) return;
    try { await api.post(`/inventory/discrepancies/${d.id}/resolve`, { action, note }); toast(action === 'found' ? 'Mil gaya mark' : 'Write off ho gaya'); done(); } catch (e: any) { toast(e.message, 'err'); }
  };
  const last = checks?.checks?.[0];
  const rows: any[] = data?.discrepancies ?? [];
  const missingValue = rows.filter((d) => d.status === 'open' && num(d.diff) < 0).reduce((a, d) => a + num(d.value), 0);
  return (
    <>
      <div className="card mb">
        <div className="card-head"><h3>Weekly stock ginti</h3></div>
        <p className="muted small" style={{ marginTop: 0 }}>
          Har hafte godown ka maal gin kar daaliye. Ginne wale ko app ki quantity nahi dikhti. Jo kam nikle, wo Missing list mein tab tak rahega jab tak "Mil gaya" ya Owner "Write off" na kare, aur uska alert roz aayega.
        </p>
        <div className="muted small mb">{last ? <>Pichhli ginti: <b>{last.check_no}</b> · {dateTime(last.created_at)} · {last.counted_by_name}{num(last.short_value) > 0 && <span style={{ color: 'var(--red)' }}> · {money(last.short_value)} kam</span>}</> : 'Abhi tak koi ginti nahi hui.'}</div>
        <button className="btn primary block" onClick={() => setCounting(true)}>📋 Nayi ginti shuru karo</button>
      </div>
      <div className="filters">
        <button className={`chip ${show === 'open' ? 'on' : ''}`} onClick={() => setShow('open')}>⚠️ Missing / fark (khula)</button>
        <button className={`chip ${show === 'all' ? 'on' : ''}`} onClick={() => setShow('all')}>Sab history</button>
      </div>
      {error && <ErrorBox msg={error} />}
      {show === 'open' && missingValue > 0 && <div className="alert err">Kul missing: {money(missingValue)}</div>}
      <div className="card" style={{ padding: '4px 14px' }}>
        {loading && !data ? <Loading /> : rows.length === 0 ? <Empty>{show === 'open' ? 'Koi missing maal nahi ✅' : 'Koi record nahi'}</Empty> : (
          <div className="list">
            {rows.map((d) => (
              <div key={d.id} className="row" style={{ alignItems: 'flex-start' }}>
                <div className={`urgency ${d.status !== 'open' ? 'u1' : num(d.diff) < 0 ? 'u4' : 'u2'}`} />
                <div className="grow">
                  <div className="title">{d.name}</div>
                  <div className="meta">{d.check_no} · {d.counted_by_name} · {dateOnly(d.created_at)}{d.status === 'open' && d.age_days > 0 ? ` · ${d.age_days} din se` : ''}</div>
                  <div className="badges">
                    <span className={`badge ${num(d.diff) < 0 ? 'red' : 'blue'}`}>{num(d.diff) < 0 ? `${Math.abs(num(d.diff))} ${d.unit} missing` : `${num(d.diff)} ${d.unit} zyada`}</span>
                    {d.status === 'found' && <span className="badge green">Mil gaya</span>}
                    {d.status === 'written_off' && <span className="badge">Write off</span>}
                  </div>
                  {d.resolution && <div className="muted small" style={{ marginTop: 4 }}>{d.resolved_by_name}: {d.resolution}</div>}
                  {d.status === 'open' && manager && (
                    <div className="btn-row" style={{ marginTop: 8 }}>
                      <button className="btn sm" onClick={() => resolve(d, 'found')}>{num(d.diff) < 0 ? 'Mil gaya' : 'Ginti galat thi'}</button>
                      {owner && <button className="btn sm danger" onClick={() => resolve(d, 'write_off')}>Write off</button>}
                    </div>
                  )}
                </div>
                <div className="right"><div className={`money ${d.status === 'open' && num(d.diff) < 0 ? 'red' : ''}`}>{money(d.value)}</div></div>
              </div>
            ))}
          </div>
        )}
      </div>
      {counting && <CountSheet onClose={() => setCounting(false)} onDone={() => { setCounting(false); done(); }} />}
    </>
  );
}

function CountSheet({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { data, loading } = useLoad(() => api.get('/inventory/stock-checks/sheet'), []);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  const products: any[] = data?.products ?? [];
  const filled = products.filter((p) => (counts[p.id] ?? '').trim() !== '').length;
  const submit = async () => {
    if (filled < products.length && !confirm(`${products.length - filled} item abhi gine nahi gaye. Sirf gine hue items bhejein?`)) return;
    if (!filled) return toast('Kam se kam ek item giniye', 'err');
    setBusy(true);
    try {
      const lines = products.filter((p) => (counts[p.id] ?? '').trim() !== '').map((p) => ({ product_id: p.id, counted_qty: counts[p.id].trim() }));
      setResult(await api.post('/inventory/stock-checks', { lines, note }));
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  if (result) {
    const short = result.differences.filter((d: any) => d.diff < 0);
    return (
      <Modal title={`Ginti ${result.check.check_no} ho gayi`} onClose={onDone}>
        {result.differences.length === 0 ? <div className="alert info">✅ Sab sahi – koi fark nahi.</div> : (
          <>
            {short.length > 0 && <div className="alert err">⚠️ {short.length} item missing · {money(result.check.short_value)}. Owner ko alert chala gaya.</div>}
            <div className="list">
              {result.differences.map((d: any) => (
                <div key={d.name} className="row"><div className="grow"><div className="title">{d.name}</div></div>
                  <span className={`badge ${d.diff < 0 ? 'red' : 'blue'}`}>{d.diff < 0 ? `${Math.abs(d.diff)} ${d.unit} missing` : `${d.diff} ${d.unit} zyada`}</span></div>
              ))}
            </div>
          </>
        )}
        {result.found.length > 0 && <div className="alert info small mt">Mil gaya: {result.found.join(', ')}</div>}
        <button className="btn primary block mt" onClick={onDone}>Theek hai</button>
      </Modal>
    );
  }
  return (
    <Modal title="Stock ginti" onClose={onClose}>
      <p className="muted small" style={{ marginTop: -8 }}>Godown mein jitna maal <b>sach mein</b> hai, wahi likhiye. Hold / bheja hua maal mat giniye.</p>
      {loading ? <Loading /> : products.length === 0 ? <Empty>Pehle items jodiye.</Empty> : (
        <>
          <div className="muted small mb">{filled} / {products.length} gine</div>
          {products.map((p) => (
            <div key={p.id} className="row" style={{ minHeight: 0, padding: '8px 0' }}>
              <div className="grow">
                <div className="title" style={{ fontSize: 'var(--fs-md)' }}>{p.name}</div>
                <div className="meta">{p.sku}{p.location ? ` · ${p.location}` : ''}</div>
              </div>
              <input className="input" style={{ width: 110, minHeight: 44 }} inputMode="decimal" placeholder={p.unit} aria-label={`${p.name} count`}
                value={counts[p.id] ?? ''} onChange={(e) => setCounts({ ...counts, [p.id]: e.target.value })} />
            </div>
          ))}
          <Field label="Note" className="mt"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <button className="btn primary block" disabled={busy} onClick={submit}>{busy ? 'Saving…' : 'Ginti jama karo'}</button>
        </>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- bulk add (paste from Excel)
type BulkRow = { name: string; opening_qty: string; sale_rate: string; unit: string; min_stock: string; vehicle_model: string; error?: string };
const UNITS = ['pc', 'meter', 'kg', 'set', 'box', 'roll'];
const cleanNum = (v: string) => (v ?? '').replace(/[₹,\s]/g, '').replace(/(pcs?|mtr|meter|m|kg)$/i, '');

/** Columns: Naam | Stock | Rate | Unit | Minimum | Model. Tab (Excel), comma or "–" separated. */
function parseRows(text: string): BulkRow[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((line) => {
    const cols = (line.includes('\t') ? line.split('\t') : line.includes(',') ? line.split(',') : line.split(/\s+[–-]\s+/)).map((c) => c.trim());
    const [name = '', qty = '', rate = '', unitRaw = '', min = '', model = ''] = cols;
    const unitGuess = unitRaw || (/\b(meter|mtr)\b/i.test(qty) ? 'meter' : /\bkg\b/i.test(qty) ? 'kg' : 'pc');
    const row: BulkRow = { name, opening_qty: cleanNum(qty), sale_rate: cleanNum(rate), unit: UNITS.includes(unitGuess.toLowerCase()) ? unitGuess.toLowerCase() : 'pc', min_stock: cleanNum(min), vehicle_model: model };
    if (name.length < 2) row.error = 'Naam chahiye';
    else if (!/^\d+(\.\d{1,3})?$/.test(row.opening_qty || '0')) row.error = 'Stock number nahi hai';
    else if (!/^\d+(\.\d{1,2})?$/.test(row.sale_rate)) row.error = 'Rate number nahi hai';
    else if (row.min_stock && !/^\d+(\.\d{1,3})?$/.test(row.min_stock)) row.error = 'Minimum number nahi hai';
    return row;
  }).filter((r, i) => !(i === 0 && r.error && /naam|name|item/i.test(r.name))); // drop a header row
}

function BulkAdd({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ created: string[]; skipped: string[] } | null>(null);
  const rows = useMemo(() => parseRows(text), [text]);
  const good = rows.filter((r) => !r.error);
  const bad = rows.filter((r) => r.error);
  const total = good.reduce((a, r) => a + num(r.opening_qty) * num(r.sale_rate), 0);
  const template = 'data:text/csv;charset=utf-8,' + encodeURIComponent('Naam,Stock,Rate,Unit,Minimum,Model\nSplendor Plus Harness,25,500,pc,5,Hero Splendor+\n1.5mm Red Wire,500,6.5,meter,100,\n');
  const submit = async () => {
    setBusy(true);
    try {
      const items = good.map((r) => ({ name: r.name, sale_rate: r.sale_rate, unit: r.unit, kind: ['meter', 'kg', 'roll'].includes(r.unit) ? 'raw' : 'finished', min_stock: r.min_stock || '0', vehicle_model: r.vehicle_model || null, ...(num(r.opening_qty) > 0 && { opening_qty: r.opening_qty }) }));
      setResult(await api.post('/inventory/products/bulk', { items }));
    } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  if (result) return (
    <Modal title="Items jud gaye" onClose={onDone}>
      <div className="alert info">✅ {result.created.length} naye items jud gaye.</div>
      {result.skipped.length > 0 && <div className="alert warn small">Ye pehle se the, inhe chhod diya (badle nahi): {result.skipped.join(', ')}</div>}
      <button className="btn primary block" onClick={onDone}>Theek hai</button>
    </Modal>
  );
  return (
    <Modal title="📋 Excel se items jodo" onClose={onClose}>
      <p className="muted small" style={{ marginTop: -8 }}>
        Excel / Google Sheet mein columns is kram mein rakhiye: <b>Naam · Stock · Rate</b> · Unit · Minimum · Model (aakhri 3 zaroori nahi). Rows select karke copy kariye aur neeche paste kariye. Phone par har line mein comma se likh bhi sakte hain.
      </p>
      <a className="btn sm ghost mb" href={template} download="YAGAMI-items-template.csv">⬇ Khaali Excel format download</a>
      <textarea className="input" rows={7} value={text} onChange={(e) => setText(e.target.value)} placeholder={'Splendor Plus Harness, 25, 500\nPulsar 150 Harness, 10, 850, pc, 3\n1.5mm Red Wire, 500, 6.5, meter, 100'} style={{ fontFamily: 'monospace', fontSize: 'var(--fs-sm)' }} />
      {rows.length > 0 && (
        <>
          <div className="muted small mt mb">{good.length} sahi{bad.length ? ` · ${bad.length} mein galti` : ''} · stock value {money(total)}</div>
          <div className="scroll-x" style={{ maxHeight: 260, overflowY: 'auto' }}>
            <table className="tbl">
              <thead><tr><th>Naam</th><th className="num">Stock</th><th className="num">Rate</th><th className="num">Min</th></tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} style={r.error ? { background: 'rgba(255,80,80,.12)' } : undefined}>
                    <td>{r.name || '—'}{r.error && <div className="small" style={{ color: 'var(--red)' }}>{r.error}</div>}</td>
                    <td className="num">{r.opening_qty || 0} {r.unit}</td>
                    <td className="num">{r.sale_rate ? money(r.sale_rate) : '—'}</td>
                    <td className="num">{r.min_stock || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <button className="btn primary block mt" disabled={busy || good.length === 0} onClick={submit}>{busy ? 'Jod raha hai…' : `${good.length} items jodo`}</button>
      {bad.length > 0 && good.length > 0 && <div className="hint mt">Laal wali lines chhod di jayengi.</div>}
    </Modal>
  );
}

// ---------------------------------------------------------------- sales register (Bikri)
const monthShift = (m: string, d: number) => { const [y, mo] = m.split('-').map(Number); const t = new Date(Date.UTC(y, mo - 1 + d, 1)); return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`; };
const monthName = (m: string) => new Date(m + '-01T00:00:00').toLocaleDateString('hi-IN', { month: 'long', year: 'numeric' });

function SalesTab({ tick, onChange }: { tick: number; onChange: () => void }) {
  const [month, setMonth] = useState(() => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 7));
  const [search, setSearch] = useState('');
  const { data, error, loading, reload } = useLoad(() => api.get(`/inventory/report?month=${month}`), [month, tick]);
  const [open, setOpen] = useState<string | null>(null);
  const sales: any[] = (data?.sales ?? []).filter((x: any) => {
    const t = search.trim().toLowerCase();
    return !t || x.party_name.toLowerCase().includes(t) || (x.party_mobile ?? '').includes(t) || (x.city ?? '').toLowerCase().includes(t) || (x.items ?? []).some((i: any) => i.name.toLowerCase().includes(t));
  });
  return (
    <>
      <div className="card mb" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: 10 }}>
        <button className="btn sm ghost" onClick={() => setMonth(monthShift(month, -1))}>◀</button>
        <b>{monthName(month)}</b>
        <button className="btn sm ghost" onClick={() => setMonth(monthShift(month, 1))}>▶</button>
      </div>
      {error && <ErrorBox msg={error} />}
      {loading && !data ? <Loading /> : data && (
        <>
          <div className="card mb">
            <div className="muted small" style={{ fontWeight: 700, letterSpacing: '.04em', marginBottom: 8 }}>IS MAHINE KAUN SA ITEM KITNA BIKA</div>
            {data.items.length === 0 ? <div className="muted">Is mahine koi bikri nahi.</div> : (
              <table className="tbl" style={{ width: '100%' }}>
                <thead><tr><th>Item</th><th className="num">Pc</th><th className="num">Amount</th></tr></thead>
                <tbody>
                  {data.items.map((i: any) => (
                    <tr key={i.id}><td style={{ fontWeight: 600 }}>{i.name}</td><td className="num">{qtyFmt(i.qty)}{i.unit !== 'pc' ? ` ${i.unit}` : ''}</td><td className="num">{money(i.amount)}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', borderTop: '2px solid var(--yellow)', marginTop: 10, paddingTop: 10 }}>
              <div><b>TOTAL BIKRI</b><div className="muted small">{data.totals.orders} order · {data.totals.customers} grahak</div></div>
              <div style={{ fontSize: 'var(--fs-lg)', fontWeight: 800, color: 'var(--yellow)' }}>{money(data.totals.amount)}</div>
            </div>
            <div className="muted small mt">✅ Aaya {money(data.totals.received)} · ⏳ Hold {money(data.totals.on_hold)}</div>
            <a className="btn sm mt" href={`/api/inventory/export/sales.csv?month=${month}`}><Icon name="download" size={16} /> Is mahine ki Excel</a>
          </div>
          <div className="searchbar">
            <span className="ic"><Icon name="search" size={18} /></span>
            <input className="input" placeholder="Naam, number, area ya item" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div className="card" style={{ padding: '4px 14px' }}>
            {sales.length === 0 ? <Empty>Koi stock out nahi.</Empty> : (
              <div className="list">
                {sales.map((x: any) => (
                  <div key={x.id} className="row" style={{ cursor: 'pointer' }} onClick={() => setOpen(x.id)}>
                    <div className="grow">
                      <div className="title">{x.party_name}{x.party_mobile && <span className="muted small"> · {x.party_mobile}</span>}</div>
                      <div className="meta">{dateOnly(x.created_at)}{x.city ? ` · ${x.city}` : ''} · {(x.items ?? []).map((i: any) => `${i.name} ×${qtyFmt(i.qty)}`).join(', ')}</div>
                      <div className="badges">
                        {['rto', 'cancelled'].includes(x.status) ? <span className="badge">{SALE_STATUS[x.status]}</span> : payBadge(x)}
                        <span className="badge">{x.pay_mode === 'cod' ? 'COD' : x.credit_method === 'cash' ? 'Cash' : x.credit_method === 'online' ? 'Online' : 'Baad mein'}</span>
                      </div>
                    </div>
                    <div className="right"><div className={`money ${x.credited_at ? 'green' : 'yellow'}`}>{money(x.total)}</div><div className="muted small">{x.sale_no}</div></div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
      {open && <SaleDetail id={open} onClose={() => setOpen(null)} onChange={() => { reload(); onChange(); }} />}
    </>
  );
}

// ---------------------------------------------------------------- customers by area (Grahak)
function PartiesTab({ tick }: { tick: number }) {
  const [search, setSearch] = useState('');
  const [area, setArea] = useState('');
  const { data, error, loading } = useLoad(() => api.get(`/inventory/parties${search.trim() ? `?q=${encodeURIComponent(search.trim())}` : ''}`), [search, tick]);
  const all: any[] = data?.parties ?? [];
  const areas = useMemo(() => {
    const m = new Map<string, number>();
    all.forEach((x) => { const a = x.area || 'Area nahi likha'; m.set(a, (m.get(a) ?? 0) + 1); });
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [all]);
  const shown = area ? all.filter((x) => (x.area || 'Area nahi likha') === area) : all;
  const groups = useMemo(() => {
    const m = new Map<string, any[]>();
    shown.forEach((x) => { const a = x.area || 'Area nahi likha'; m.set(a, [...(m.get(a) ?? []), x]); });
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [shown]);
  const wa = (mobile: string) => `https://wa.me/${mobile.replace(/\D/g, '').length === 10 ? '91' : ''}${mobile.replace(/\D/g, '')}`;
  return (
    <>
      <div className="searchbar">
        <span className="ic"><Icon name="search" size={18} /></span>
        <input className="input" placeholder="Naam, number ya area" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <div className="filters">
        <button className={`chip ${!area ? 'on' : ''}`} onClick={() => setArea('')}>Sab ({all.length})</button>
        {areas.map(([a, n]) => <button key={a} className={`chip ${area === a ? 'on' : ''}`} onClick={() => setArea(area === a ? '' : a)}>{a} ({n})</button>)}
      </div>
      {error && <ErrorBox msg={error} />}
      {loading && !data ? <Loading /> : all.length === 0 ? <div className="card"><Empty>Stock Out karte hi grahak yahan apne aap judte jayenge.</Empty></div> : groups.map(([a, list]) => (
        <div key={a} className="card mb" style={{ padding: '10px 14px' }}>
          <h3 style={{ margin: '4px 0 6px' }}>📍 {a} <span className="muted small">· {list.length} grahak</span></h3>
          <div className="list">
            {list.map((x) => (
              <div key={x.k} className="row">
                <div className="grow">
                  <div className="title">{x.name}</div>
                  <div className="meta">{x.mobile ?? 'number nahi'} · {x.orders} order · {money(x.amount)}</div>
                  <div className="badges">
                    <span className={`badge ${x.days_since > 30 ? 'orange' : ''}`}>Aakhri order {x.days_since === 0 ? 'aaj' : `${x.days_since} din pehle`}</span>
                    {num(x.on_hold) > 0 && <span className="badge orange">⏳ {money(x.on_hold)} baaki</span>}
                  </div>
                </div>
                {x.mobile && (
                  <div className="right" style={{ display: 'flex', gap: 6 }}>
                    <a className="btn sm" href={`tel:${x.mobile}`} aria-label={`Call ${x.name}`}><Icon name="phone" size={16} /></a>
                    <a className="btn sm" href={wa(x.mobile)} target="_blank" rel="noreferrer" aria-label={`WhatsApp ${x.name}`}>WA</a>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}
