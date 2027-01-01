import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, dateOnly, money, todayIST } from '../api';
import { Empty, ErrorBox, Loading, Stat, useLoad, useToast } from '../ui';

const num = (v: any) => Number(v ?? 0);

/** Owner panel: how much was sold, how much money is in, what is still in COD, and what is left. */
export function Panel() {
  const { data: d, error, loading, reload } = useLoad(() => api.get('/inventory/panel'), []);
  const [tick, setTick] = useState(0);
  const refresh = () => { reload(); setTick((t) => t + 1); };
  useEffect(() => {
    const h = () => { if (!document.hidden) refresh(); };
    window.addEventListener('yg:notification', h);
    document.addEventListener('visibilitychange', h);
    return () => { window.removeEventListener('yg:notification', h); document.removeEventListener('visibilitychange', h); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (loading && !d) return <Loading />;
  if (error && !d) return <div className="page"><ErrorBox msg={error} /><button className="btn block" onClick={reload}>Dobara try karo</button></div>;
  if (!d) return null;
  const missing = d.items.some((x: any) => x.cost_rate == null);
  return (
    <div className="page">
      <h1 className="mb">Mera panel</h1>
      <PushCard />
      <div className="grid stats mb">
        <Stat label="Profit mil gaya" value={money(d.profit.amount)} sub="Ab tak, jinka paisa aa gaya" tone="green" />
        <Stat label="Profit pending" value={money(d.pending.amount)} sub={`COD ka ${money(d.pending.cod)} · UTR aane par judega`} tone="orange" to="/inventory?tab=orders&status=hold" />
        <Stat label="Mera paisa laga hua" value={money(num(d.invested.stock) + num(d.invested.out))} sub={`Stock mein ${money(d.invested.stock)} · bheje maal mein ${money(d.invested.out)}`} tone="blue" />
        <Stat label="Ab tak kul sell" value={money(d.sell.total_amount)} sub={`${num(d.sell.total_qty)} pc · ${d.sell.total_orders} order`} tone="yellow" to="/inventory?tab=sales" />
      </div>
      {(d.profit.missing + d.pending.missing) > 0 && <div className="alert warn small">{d.profit.missing + d.pending.missing} order ka profit abhi nahi juda, kyunki item ka purchase rate nahi likha.</div>}
      {missing && <Products items={d.items} onDone={refresh} />}
      <Daily tick={tick} />
      {!missing && <Products items={d.items} onDone={refresh} />}
      <div className="card mb" style={{ borderColor: 'var(--green)' }}>
        <div className="muted" style={{ fontWeight: 700 }}>Account mein aaya paisa</div>
        <div style={{ fontFamily: 'var(--display)', fontSize: 46, fontWeight: 700, lineHeight: 1.1, color: 'var(--green)' }}>{money(d.money.balance)}</div>
        <div className="muted small">Aaj {money(d.money.today)} · is mahine {money(d.money.month)}</div>
        <table className="tbl mt"><tbody>
          <tr><td>Cash</td><td className="num">{money(d.money.cash)}</td></tr>
          <tr><td>Online (UTR)</td><td className="num">{money(d.money.online)}</td></tr>
          <tr><td>COD (delivered aur UTR aa gaya)</td><td className="num">{money(d.money.cod)}</td></tr>
        </tbody></table>
        <div className="muted small mt">Ye app mein likhi entries ka jod hai. Bank se UTR milaan zaroor karein.</div>
      </div>
      <div className="grid stats mb">
        <Stat label="Aaj ki sell" value={money(d.sell.today_amount)} sub={`${num(d.sell.today_qty)} pc · ${d.sell.today_orders} order`} tone="yellow" to="/inventory?tab=sales" />
        <Stat label="Is mahine ki sell" value={money(d.sell.month_amount)} sub={`${num(d.sell.month_qty)} pc · ${d.sell.month_orders} order`} tone="yellow" to="/inventory?tab=sales" />
        <Stat label="Bacha hua stock" value={`${num(d.stock.qty)} pc`} sub={`bechne par ${money(d.stock.value)}`} tone="blue" to="/inventory" />
      </div>
      <div className="card mb" style={{ borderColor: 'var(--orange)' }}>
        <div className="card-head"><h3>Abhi paisa nahi aaya</h3></div>
        <table className="tbl"><tbody>
          <tr><td>COD raste mein<div className="muted small">{d.hold.way_n} parcel</div></td><td className="num">{money(d.hold.way)}</td></tr>
          <tr><td>COD delivered, UTR baaki<div className="muted small">{d.hold.due_n} parcel</div></td><td className="num">{money(d.hold.due)}</td></tr>
          {d.hold.other_n > 0 && <tr><td>Udhaar / baad mein<div className="muted small">{d.hold.other_n} order</div></td><td className="num">{money(d.hold.other)}</td></tr>}
        </tbody></table>
        <Link className="btn sm mt" to="/inventory?tab=orders&status=hold">List dekho</Link>
        <div className="muted small mt">Ye paisa upar ke account ya profit mein nahi juda hai.</div>
      </div>
    </div>
  );
}

const shift = (m: string, by: number) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo - 1 + by, 1)).toISOString().slice(0, 7); };

/** Sell, profit received and profit still pending, one line per day. */
function Daily({ tick }: { tick: number }) {
  const now = todayIST().slice(0, 7);
  const [month, setMonth] = useState(now);
  const { data, error, loading } = useLoad(() => api.get(`/inventory/panel/days?month=${month}`), [month, tick]);
  const name = new Date(`${month}-15T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const t = data?.total;
  const pend = (v: any) => (num(v) ? <span style={{ color: 'var(--orange)' }}>{money(v)}</span> : <span className="muted">₹0</span>);
  return (
    <div className="card mb">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <h3 style={{ flex: 1 }}>Roz ka hisaab</h3>
        <button className="btn sm ghost" onClick={() => setMonth(shift(month, -1))} aria-label="Pichhla mahina">◀</button>
        <b className="small">{name}</b>
        <button className="btn sm ghost" disabled={month >= now} onClick={() => setMonth(shift(month, 1))} aria-label="Agla mahina">▶</button>
      </div>
      {error && <ErrorBox msg={error} />}
      {loading && !data ? <Loading /> : data && (data.days.length === 0 ? <Empty>Is mahine abhi koi sell nahi.</Empty> : (
        <table className="tbl" style={{ fontSize: 14 }}>
          <thead><tr><th>Din</th><th className="num">Sell</th><th className="num">Profit</th><th className="num">Pending</th></tr></thead>
          <tbody>
            {data.days.map((x: any) => (
              <tr key={x.day}>
                <td style={{ whiteSpace: 'nowrap' }}><b>{x.day === todayIST() ? 'Aaj' : dateOnly(x.day).slice(0, 6)}</b><div className="muted small">{num(x.qty)} pc</div></td>
                <td className="num">{money(x.amount)}</td>
                <td className="num">{x.missing === x.orders ? <span className="small" style={{ color: 'var(--orange)' }}>laagat?</span> : <b style={{ color: num(x.profit) < 0 ? 'var(--red)' : 'var(--green)' }}>{money(x.profit)}{x.missing > 0 && '*'}</b>}</td>
                <td className="num">{x.missing === x.orders ? '—' : pend(x.pending)}</td>
              </tr>
            ))}
            <tr><td><b>Total</b></td><td className="num"><b>{money(t.amount)}</b></td><td className="num"><b style={{ color: 'var(--green)' }}>{money(t.profit)}</b></td><td className="num"><b>{pend(t.pending)}</b></td></tr>
          </tbody>
        </table>
      ))}
      <div className="muted small mt">Profit us din likha hai jis din sell hui. COD ka profit Pending mein rehta hai, UTR aate hi Profit mein aa jata hai.{t?.missing > 0 && ' * ya "purchase?" matlab item ka purchase rate nahi likha.'}</div>
    </div>
  );
}

/** One block per product: purchase rate to fill in, money in it, pieces sold and left, sell and profit. */
function Products({ items, onDone }: { items: any[]; onDone: () => void }) {
  return (
    <div className="card mb" style={{ paddingBottom: 4 }}>
      <div className="card-head" style={{ marginBottom: 4 }}><h3>Product ka hisaab</h3></div>
      <div className="muted small">Har product ke saamne likhiye ki 1 pc kitne mein kharida. Staff ko ye nahi dikhta.</div>
      {items.length === 0 ? <Empty>Abhi koi product nahi.</Empty> : items.map((x) => <Product key={x.id} x={x} onDone={onDone} />)}
    </div>
  );
}

function Product({ x, onDone }: { x: any; onDone: () => void }) {
  const toast = useToast();
  const saved = x.cost_rate == null ? '' : String(num(x.cost_rate));
  const [v, setV] = useState(saved);
  const [busy, setBusy] = useState(false);
  useEffect(() => setV(saved), [saved]);
  const dirty = v.trim() !== saved && v.trim() !== '';
  const none = x.cost_rate == null;
  const save = async () => {
    setBusy(true);
    try { await api.patch(`/inventory/products/${x.id}`, { cost_rate: v.trim() }); toast(`${x.name}: purchase rate ₹${v.trim()} save ho gaya`); onDone(); } catch (e: any) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  const cell = (label: string, val: string, color?: string) => <div><div className="muted small">{label}</div><div style={{ fontWeight: 700, color }}>{val}</div></div>;
  const ask = '—';
  return (
    <div data-dirty={dirty} style={{ borderTop: '1px solid var(--line)', padding: '14px 0' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Link to={`/inventory?item=${x.id}`} style={{ flex: 1, fontWeight: 700, fontSize: 18, minWidth: 0 }}>{x.name}</Link>
        <label htmlFor={`cost-${x.id}`} className="small" style={{ color: none ? 'var(--orange)' : 'var(--muted)', fontWeight: 600 }}>Purchase ₹</label>
        <input id={`cost-${x.id}`} className="input" inputMode="decimal" value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && dirty && !busy) save(); }}
          style={{ width: 92, minHeight: 44, padding: '8px 10px', borderColor: none ? 'var(--orange)' : undefined }} />
        {dirty && <button className="btn sm primary" disabled={busy} onClick={save}>Save</button>}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: '10px 8px', marginTop: 10 }}>
        {cell('Bacha', `${num(x.stock_qty)} ${x.unit}`, num(x.stock_qty) ? undefined : 'var(--red)')}
        {cell('Bika', `${num(x.sold)} ${x.unit}`)}
        {cell('Paisa laga', none ? ask : money(x.invested), 'var(--blue)')}
        {cell('Sell', money(x.amount), 'var(--yellow)')}
        {cell('Profit', none ? ask : money(x.profit), num(x.profit) < 0 ? 'var(--red)' : 'var(--green)')}
        {cell('Pending', none ? ask : money(x.pending), 'var(--orange)')}
      </div>
    </div>
  );
}

const keyBytes = (s: string) => Uint8Array.from(atob((s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/** Turns on alerts that arrive even when the app is closed. */
function PushCard() {
  const toast = useToast();
  const can = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!can) { setOn(false); return; }
    navigator.serviceWorker.getRegistration()
      .then((r) => r?.pushManager.getSubscription())
      .then(async (s) => {
        // Re-link this phone to the current login, otherwise alerts stop after logging in again.
        if (s && Notification.permission === 'granted') { await api.post('/notifications/push/subscribe', s.toJSON()); setOn(true); } else setOn(false);
      }).catch(() => setOn(false));
  }, [can]);
  const start = async () => {
    setBusy(true);
    try {
      if ((await Notification.requestPermission()) !== 'granted') { toast('Phone ki setting mein is site ki notification Allow kijiye', 'err'); return; }
      const reg = await navigator.serviceWorker.ready;
      const { key } = await api.get('/notifications/push/key');
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }));
      await api.post('/notifications/push/subscribe', sub.toJSON());
      setOn(true);
      const r = await api.post('/notifications/push/test');
      toast(r.sent ? 'Chalu ho gaya. Test notification bheji hai' : 'Chalu hua, par test nahi pahunchi. Thodi der baad dobara dabaiye', r.sent ? 'ok' : 'err');
    } catch (e: any) { toast(e.message || 'Chalu nahi hua', 'err'); } finally { setBusy(false); }
  };
  if (on === null || on) return null;
  return can ? (
    <button className="btn primary block mb" disabled={busy} onClick={start}>{busy ? 'Chalu ho raha hai…' : 'Phone par notification chalu karo'}</button>
  ) : (
    <div className="alert warn small">App band hone par bhi notification chahiye to phone ke Chrome mein yagami-crm.onrender.com kholiye aur "Add to Home screen" kijiye.</div>
  );
}
