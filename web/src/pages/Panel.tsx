import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, money } from '../api';
import { ErrorBox, Loading, Stat, useLoad, useToast } from '../ui';

const num = (v: any) => Number(v ?? 0);

/** Owner panel: how much was sold, how much money is in, what is still in COD, and what is left. */
export function Panel() {
  const { data: d, error, loading, reload } = useLoad(() => api.get('/inventory/panel'), []);
  useEffect(() => {
    const h = () => { if (!document.hidden) reload(); };
    window.addEventListener('yg:notification', h);
    document.addEventListener('visibilitychange', h);
    return () => { window.removeEventListener('yg:notification', h); document.removeEventListener('visibilitychange', h); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (loading && !d) return <Loading />;
  if (error && !d) return <div className="page"><ErrorBox msg={error} /><button className="btn block" onClick={reload}>Dobara try karo</button></div>;
  if (!d) return null;
  const noCost = d.profit.missing > 0;
  return (
    <div className="page">
      <h1 className="mb">Mera panel</h1>
      <PushCard />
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
        <Stat label="Ab tak kul sell" value={money(d.sell.total_amount)} sub={`${num(d.sell.total_qty)} pc · ${d.sell.total_orders} order`} tone="blue" />
        <Stat label="Bacha hua stock" value={`${num(d.stock.qty)} pc`} sub={`${money(d.stock.value)} ka maal`} tone="blue" to="/inventory" />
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
      <div className="card mb">
        <div className="card-head"><h3>Profit</h3></div>
        {d.profit.counted > 0 && <><div className="money green" style={{ fontSize: 32 }}>{money(d.profit.amount)}</div><div className="muted small">Is mahine {money(d.profit.month)} · sirf jinka paisa aa chuka hai</div></>}
        {noCost && <div className="alert warn small mt" style={{ marginBottom: 0 }}>{d.profit.missing} order ka profit nahi jud paya, kyunki item ki laagat nahi likhi. Neeche item dabakar "Badlein" mein laagat daaliye.</div>}
        {!d.profit.counted && !noCost && <div className="muted">Pehla paisa aate hi yahan dikhega.</div>}
      </div>
      <div className="card">
        <div className="card-head"><h3>Kitna bika, kitna bacha</h3></div>
        <table className="tbl">
          <thead><tr><th>Item</th><th className="num">Bika</th><th className="num">Bacha</th><th className="num">Maal ₹</th></tr></thead>
          <tbody>{d.items.map((x: any) => (
            <tr key={x.id}><td><Link to={`/inventory?item=${x.id}`} style={{ fontWeight: 700, textDecoration: 'underline' }}>{x.name}</Link>{x.cost_rate == null && <div className="small" style={{ color: 'var(--orange)' }}>laagat nahi</div>}{!num(x.sale_rate) && <div className="small" style={{ color: 'var(--orange)' }}>rate nahi</div>}</td>
              <td className="num">{num(x.sold)}</td><td className="num" style={{ color: num(x.stock_qty) ? undefined : 'var(--red)' }}>{num(x.stock_qty)}</td><td className="num">{money(x.value)}</td></tr>
          ))}</tbody>
        </table>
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
