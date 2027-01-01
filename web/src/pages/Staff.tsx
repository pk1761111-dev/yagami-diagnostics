import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, dateOnly, money, todayIST } from '../api';
import { useSession } from '../session';
import { Empty, ErrorBox, Field, Icon, Loading, Modal, useLoad, useToast } from '../ui';
import { ChangePassword } from './Login';

const num = (v: any) => Number(v ?? 0);
const PAY = { cod: 'COD', cash: 'Cash', online: 'Online' } as const;
type Pay = keyof typeof PAY;

/** The whole app for a staff login: Sell, Stock and COD. No totals or reports. */
export function StaffShell() {
  const { user, logout } = useSession();
  const [tab, setTab] = useState<'sell' | 'stock' | 'cod' | 'password'>('sell');
  const { data, error, loading, reload } = useLoad(() => api.get('/inventory/staff/home'), []);
  useEffect(() => {
    const back = () => { if (!document.hidden) reload(); };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const due = (data?.cod ?? []).length;
  const tabs = [['sell', 'Sell', 'rupee'], ['stock', 'Stock', 'box'], ['cod', 'COD', 'swap']] as const;
  return (
    <div className="main">
      <header className="topbar">
        <div className="brand"><img src="/icons/autotech-192.png" alt="" /><div>YAGAMI <b>AUTOTECH</b><small>{user!.name}</small></div></div>
        <div className="spacer" />
        <button className="btn sm ghost" onClick={() => setTab('password')}>Password</button>
        <button className="icon-btn" onClick={logout} aria-label="Log out"><Icon name="logout" size={20} /></button>
      </header>
      {tab === 'password' ? <ChangePassword /> : (
        <div className="page" style={{ maxWidth: 640 }}>
          {error && <><ErrorBox msg={error} /><button className="btn block" onClick={reload}>Dobara try karo</button></>}
          {loading && !data ? <Loading /> : data && (
            tab === 'sell' ? <Sell items={data.items} today={data.today} days={data.days} onDone={reload} />
              : tab === 'stock' ? <Stock items={data.items} onDone={reload} />
              : <Cod list={data.cod} onDone={reload} />
          )}
        </div>
      )}
      <nav className="bottomnav" style={{ display: 'flex' }}>
        {tabs.map(([k, l, ic]) => (
          <button key={k} onClick={() => { setTab(k); window.scrollTo(0, 0); }} aria-current={tab === k}
            style={{ flex: 1, background: 'none', border: 0, fontWeight: 700, color: tab === k ? 'var(--yellow)' : 'var(--muted)', cursor: 'pointer' }}>
            <span className="ic"><Icon name={ic} size={24} /></span><div>{l}{k === 'cod' && due > 0 ? ` (${due})` : ''}</div>
          </button>
        ))}
      </nav>
    </div>
  );
}

// ---------------------------------------------------------------- sell
function Sell({ items, today, days, onDone }: { items: any[]; today: any[]; days: any[]; onDone: () => void }) {
  const toast = useToast();
  const blank = { product_id: '', qty: '1', price: '', party_name: '', party_mobile: '', city: '', awb: '', utr: '' };
  const [f, setF] = useState(blank);
  const [pay, setPay] = useState<Pay | ''>('');
  const [check, setCheck] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const p = items.find((x) => x.id === f.product_id);
  const total = num(f.qty) * num(f.price);
  const next = (e: FormEvent) => {
    e.preventDefault();
    if (!p) return toast('Item chuniye', 'err');
    if (!(num(f.qty) > 0)) return toast('Kitne pc, wo daaliye', 'err');
    if (num(f.qty) > num(p.stock_qty)) return toast(`Stock mein sirf ${num(p.stock_qty)} ${p.unit} hai`, 'err');
    if (!(num(f.price) > 0)) return toast('Ek pc kitne mein becha, wo daaliye', 'err');
    if (!pay) return toast('COD, Cash ya Online chuniye', 'err');
    setCheck(true);
  };
  const save = async () => {
    setBusy(true);
    try {
      const body: any = {
        party_name: f.party_name, party_mobile: f.party_mobile, city: f.city,
        items: [{ product_id: f.product_id, qty: f.qty, unit_price: f.price }],
        pay_mode: pay === 'cod' ? 'cod' : 'credit', channel: pay === 'cod' ? 'shiprocket' : 'other',
        ...(pay === 'cod' ? { awb: f.awb.trim() } : { paid_method: pay }),
        ...(pay === 'online' && { paid_utr: f.utr.trim() }),
      };
      await api.post('/inventory/sales', body);
      toast('Sell ho gaya, stock kam ho gaya');
      setF(blank); setPay(''); setCheck(false);
      onDone();
    } catch (e: any) { toast(e.message, 'err'); setCheck(false); } finally { setBusy(false); }
  };
  const t = days.find((d) => d.day === todayIST());
  return (
    <>
      <div className="card mb" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <div><div style={{ fontWeight: 700 }}>Aaj meri sell</div><div className="muted small">{num(t?.qty)} pc · {t?.orders ?? 0} order</div></div>
        <div style={{ fontFamily: 'var(--display)', fontSize: 34, fontWeight: 700, color: 'var(--yellow)' }}>{money(t?.amount)}</div>
      </div>
      <h1 className="mb">Sell daalo</h1>
      <form className="card mb" onSubmit={next}>
        <Field label="Kya becha" required>
          <select className="input" value={f.product_id} onChange={(e) => { const x = items.find((i) => i.id === e.target.value); setF({ ...f, product_id: e.target.value, price: x && num(x.sale_rate) ? String(num(x.sale_rate)) : '' }); }}>
            <option value="">Item chuniye</option>
            {items.map((x) => <option key={x.id} value={x.id} disabled={num(x.stock_qty) <= 0}>{x.name} ({num(x.stock_qty)} {x.unit} bacha)</option>)}
          </select>
        </Field>
        <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
          <Field label="Kitne pc" required><input className="input" inputMode="decimal" value={f.qty} onChange={set('qty')} /></Field>
          <Field label="1 pc kitne mein (₹)" required><input className="input" inputMode="decimal" value={f.price} onChange={set('price')} /></Field>
        </div>
        <Field label="Customer ka naam" required><input className="input" value={f.party_name} onChange={set('party_name')} required minLength={2} /></Field>
        <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
          <Field label="Mobile"><input className="input" inputMode="tel" maxLength={20} value={f.party_mobile} onChange={set('party_mobile')} /></Field>
          <Field label="Shehar"><input className="input" value={f.city} onChange={set('city')} /></Field>
        </div>
        <div className="field"><span>Payment <em>*</em></span>
          <div className="chips">{(Object.keys(PAY) as Pay[]).map((k) => <button type="button" key={k} className={`chip ${pay === k ? 'on' : ''}`} aria-pressed={pay === k} onClick={() => setPay(k)}>{PAY[k]}</button>)}</div>
        </div>
        {pay === 'cod' && <Field label="Poora AWB number" required><input className="input" value={f.awb} onChange={set('awb')} required minLength={4} autoComplete="off" /></Field>}
        {pay === 'online' && <Field label="UTR number" required><input className="input" value={f.utr} onChange={set('utr')} required minLength={4} autoComplete="off" /></Field>}
        <button className="btn primary block">Aage{total > 0 ? ` · ${money(total)}` : ''}</button>
      </form>
      <h3 className="mb">Aaj maine ye becha</h3>
      <div className="card" style={{ padding: '4px 14px' }}>
        {today.length === 0 ? <Empty>Aaj abhi koi sell nahi daali.</Empty> : today.map((s) => (
          <div className="row" key={s.id}>
            <div className="grow"><div className="title">{s.items}</div><div className="meta">{s.party_name}{s.city ? `, ${s.city}` : ''}</div></div>
            <div className="right"><div className="money">{money(s.total)}</div><span className="badge">{s.status === 'rto' ? 'RTO' : s.status === 'cancelled' ? 'Cancel' : s.pay_mode === 'cod' ? 'COD' : 'Paid'}</span></div>
          </div>
        ))}
      </div>
      <h3 className="mb mt">Roz ki meri sell</h3>
      <div className="card" style={{ padding: '4px 14px' }}>
        {days.length === 0 ? <Empty>Pehli sell daalte hi yahan dikhegi.</Empty> : (
          <table className="tbl"><thead><tr><th>Din</th><th className="num">Pc</th><th className="num">Sell</th></tr></thead>
            <tbody>{days.map((d) => <tr key={d.day}><td>{d.day === todayIST() ? 'Aaj' : dateOnly(d.day)}</td><td className="num">{num(d.qty)}</td><td className="num"><b>{money(d.amount)}</b></td></tr>)}</tbody>
          </table>
        )}
      </div>
      {check && p && (
        <Modal title="Ek baar dekh lo" onClose={() => setCheck(false)}>
          <dl className="kv">
            <dt>Item</dt><dd><b>{p.name}</b></dd>
            <dt>Kitne</dt><dd><b>{num(f.qty)} {p.unit}</b> × {money(f.price)}</dd>
            <dt>Total</dt><dd className="money yellow">{money(total)}</dd>
            <dt>Customer</dt><dd>{f.party_name}{f.party_mobile && `, ${f.party_mobile}`}{f.city && `, ${f.city}`}</dd>
            <dt>Payment</dt><dd>{PAY[pay as Pay]}{pay === 'cod' && ` · AWB ${f.awb}`}{pay === 'online' && ` · UTR ${f.utr}`}</dd>
          </dl>
          <div className="btn-row mt">
            <button className="btn" onClick={() => setCheck(false)}>Badlo</button>
            <button className="btn primary" style={{ flex: 1 }} disabled={busy} onClick={save}>{busy ? 'Save ho raha hai…' : 'Sahi hai, save karo'}</button>
          </div>
        </Modal>
      )}
    </>
  );
}

// ---------------------------------------------------------------- stock
function Stock({ items, onDone }: { items: any[]; onDone: () => void }) {
  const toast = useToast();
  const [add, setAdd] = useState<any>(null); // an item, or {} for a new one
  const [qty, setQty] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const fresh = add && !add.id;
  const open = (x: any) => { setQty(''); setName(''); setAdd(x); };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      if (fresh) await api.post('/inventory/staff/items', { name, qty });
      else await api.post(`/inventory/products/${add.id}/stock-in`, { qty });
      toast(`${qty} pc stock mein jud gaye`);
      setAdd(null);
      onDone();
    } catch (err: any) { toast(err.message, 'err'); } finally { setBusy(false); }
  };
  return (
    <>
      <div className="page-head"><h1>Stock</h1><button className="btn sm" onClick={() => open({})}><Icon name="plus" size={18} /> Naya item</button></div>
      <div className="card" style={{ padding: '4px 14px' }}>
        {items.length === 0 ? <Empty>Abhi koi item nahi. "Naya item" dabaiye.</Empty> : items.map((x) => (
          <div className="row" key={x.id}>
            <div className="grow"><div className="title">{x.name}</div>
              <div style={{ display: 'flex', gap: 18, marginTop: 4 }}>
                <Count label="Aaya" v={x.added} />
                <Count label="Bika" v={x.sold} color="var(--yellow)" />
                <Count label="Bacha" v={x.stock_qty} color={num(x.stock_qty) > 0 ? 'var(--green)' : 'var(--red)'} />
              </div>
            </div>
            <button className="btn sm" onClick={() => open(x)}>+ Maal aaya</button>
          </div>
        ))}
      </div>
      {add && (
        <Modal title={fresh ? 'Naya item' : `Maal aaya: ${add.name}`} onClose={() => setAdd(null)}>
          <form onSubmit={save}>
            {fresh && <Field label="Item ka naam" required><input className="input" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} autoFocus /></Field>}
            <Field label={`Kitne ${add.unit ?? 'pc'} aaye`} required><input className="input" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} required autoFocus={!fresh} /></Field>
            {!fresh && <div className="alert info">Pehle {num(add.stock_qty)}, ab ho jayega <b>{num(add.stock_qty) + num(qty)} {add.unit}</b></div>}
            <button className="btn primary block" disabled={busy}>{busy ? 'Save ho raha hai…' : 'Stock mein jodo'}</button>
          </form>
        </Modal>
      )}
    </>
  );
}

const Count = ({ label, v, color }: { label: string; v: any; color?: string }) => (
  <div><div className="muted small">{label}</div><div style={{ fontFamily: 'var(--display)', fontWeight: 700, fontSize: 24, lineHeight: 1.1, color }}>{num(v)}</div></div>
);

// ---------------------------------------------------------------- COD
function Cod({ list, onDone }: { list: any[]; onDone: () => void }) {
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [act, setAct] = useState<{ s: any; kind: 'delivered' | 'rto' | 'utr' } | null>(null);
  const [v, setV] = useState('');
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const open = (s: any, kind: 'delivered' | 'rto' | 'utr') => { setV(''); setAmount(String(num(s.total))); setAct({ s, kind }); };
  const shown = useMemo(() => {
    const t = search.trim().toLowerCase();
    return t ? list.filter((s) => `${s.party_name} ${s.party_mobile ?? ''} ${s.sale_no} ${s.items} ${s.awb_hint ?? ''}`.toLowerCase().includes(t)) : list;
  }, [list, search]);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const { s, kind } = act!;
    setBusy(true);
    try {
      if (kind === 'utr') {
        const body = { amount, utr: v.trim(), method: 'online', credit_date: todayIST() };
        try { await api.post(`/inventory/sales/${s.id}/credit`, body); } catch (err: any) {
          if (!err.details?.same_utr) throw err;
          if (!confirm(`${err.message}. Courier ne dono ka paisa ek saath bheja hai?`)) return;
          await api.post(`/inventory/sales/${s.id}/credit`, { ...body, same_utr_ok: true });
        }
        toast('UTR lag gaya, paisa Owner ke account mein jud gaya');
      } else {
        await api.post(`/inventory/sales/${s.id}/status`, { status: kind, awb_last4: v.trim() });
        toast(kind === 'rto' ? 'RTO ho gaya, maal stock mein wapas' : 'Delivered ho gaya. Paisa aaye to UTR daalna');
      }
      setAct(null);
      onDone();
    } catch (err: any) { toast(err.message, 'err'); } finally { setBusy(false); }
  };
  const group = (title: string, rows: any[], empty: string, delivered: boolean) => (
    <>
      <h3 className="mb mt">{title} ({rows.length})</h3>
      <div className="card" style={{ padding: '4px 14px' }}>
        {rows.length === 0 ? <Empty>{empty}</Empty> : rows.map((s) => (
          <div className="row" key={s.id} style={{ flexWrap: 'wrap' }}>
            <div className="grow" style={{ flexBasis: '60%' }}>
              <div className="title">{s.party_name}</div>
              <div className="meta" style={{ whiteSpace: 'normal' }}>{s.items}<br />AWB {s.awb_hint ?? 'nahi hai'} · {dateOnly(s.created_at)}</div>
            </div>
            <div className="money">{money(s.total)}</div>
            <div className="btn-row" style={{ width: '100%' }}>
              {delivered ? <button className="btn sm primary" onClick={() => open(s, 'utr')}>Paisa aaya, UTR daalo</button>
                : <button className="btn sm primary" onClick={() => open(s, 'delivered')}>Delivered</button>}
              <button className="btn sm danger" onClick={() => open(s, 'rto')}>RTO wapas</button>
            </div>
          </div>
        ))}
      </div>
    </>
  );
  return (
    <>
      <h1 className="mb">COD</h1>
      <input className="input" placeholder="Naam, mobile ya order no." aria-label="COD khojo" value={search} onChange={(e) => setSearch(e.target.value)} />
      {group('Raste mein', shown.filter((s) => s.status !== 'delivered'), 'Raste mein koi parcel nahi.', false)}
      {group('Delivered, UTR baaki', shown.filter((s) => s.status === 'delivered'), 'Kisi ka UTR baaki nahi.', true)}
      {act && (
        <Modal title={act.kind === 'utr' ? 'Paisa aaya' : act.kind === 'rto' ? 'RTO wapas aaya' : 'Delivered'} onClose={() => setAct(null)}>
          <p style={{ marginTop: 0 }}><b>{act.s.party_name}</b> · {act.s.items} · {money(act.s.total)}</p>
          <form onSubmit={save}>
            {act.kind === 'utr' ? (
              <>
                <Field label="UTR number" required><input className="input" value={v} onChange={(e) => setV(e.target.value)} required minLength={4} maxLength={60} autoFocus autoComplete="off" /></Field>
                <Field label="Is order ka kitna paisa aaya (₹)" required><input className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required /></Field>
              </>
            ) : (
              <Field label="AWB ke aakhri 4 number" required hint={<span className="hint">AWB {act.s.awb_hint}</span>}>
                <input className="input" value={v} onChange={(e) => setV(e.target.value)} required minLength={4} maxLength={4} autoFocus autoComplete="off" style={{ fontSize: 26, letterSpacing: 8, textAlign: 'center' }} />
              </Field>
            )}
            <button className="btn primary block" disabled={busy}>{busy ? 'Save ho raha hai…' : act.kind === 'utr' ? 'Save karo' : act.kind === 'rto' ? 'RTO karo, maal stock mein jodo' : 'Delivered karo'}</button>
          </form>
        </Modal>
      )}
    </>
  );
}
