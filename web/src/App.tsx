import { useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useSession, type Role } from './session';
import { Icon, Loading, useToast } from './ui';
import { newerVersion } from './update';
import { Login, ChangePassword } from './pages/Login';
import { Notifications } from './pages/Notifications';
import { Team } from './pages/Team';
import { Audit } from './pages/Audit';
import { Panel } from './pages/Panel';
import { StaffShell } from './pages/Staff';
import { Inventory } from './pages/Inventory';

// The app is now Stock & Payment only. The CRM screens (customers, leads, follow-ups) are
// switched off here; their code and data stay in the project and can be switched back on.
type NavItem = { to: string; tab: string; label: string; icon: string; adminOnly?: boolean; ownerOnly?: boolean };
const NAV: NavItem[] = [
  { to: '/panel', tab: '', label: 'Panel', icon: 'home', ownerOnly: true },
  { to: '/inventory', tab: 'stock', label: 'Stock', icon: 'box' },
  { to: '/inventory?tab=orders&status=hold', tab: 'orders', label: 'Payment', icon: 'rupee' },
  { to: '/inventory?tab=sales', tab: 'sales', label: 'Bikri', icon: 'chart' },
  { to: '/notifications', tab: '', label: 'Alerts', icon: 'bell' },
  { to: '/inventory?tab=parties', tab: 'parties', label: 'Grahak', icon: 'users' },
  { to: '/inventory?tab=check', tab: 'check', label: 'Ginti', icon: 'flag' },
  { to: '/team', tab: '', label: 'Team', icon: 'team', adminOnly: true },
  { to: '/audit', tab: '', label: 'Audit log', icon: 'shield', adminOnly: true },
];

export function App() {
  const { user, ready, demoMode } = useSession();
  if (!ready) return <Loading />;
  if (!user) return <Login />;
  if (user.must_change_password) return <ChangePassword forced />;
  if (user.realRole === 'seller') return <StaffShell />;
  return (
    <>
      {demoMode && <div className="demo-banner"><div>DEMO MODE – sample data only, not real customers or payments</div></div>}
      <Shell />
    </>
  );
}

function Shell() {
  const { user, unread, logout, soundOn, setSoundOn } = useSession();
  const nav = useNavigate();
  // Manager works as Owner, but Team and Audit log stay with the real Owner.
  const admin = user!.realRole !== 'stock';
  const owner = user!.role === 'owner';
  const items = NAV.filter((n) => (!n.adminOnly || (owner && admin)) && (!n.ownerOnly || owner));
  const mobileItems = items.slice(0, 5);
  const loc = useLocation();
  const curTab = loc.pathname === '/inventory' ? (new URLSearchParams(loc.search).get('tab') || 'stock') : '';
  const isOn = (n: NavItem) => (n.tab ? curTab === n.tab : loc.pathname === n.to);
  const brand = (
    <div className="brand">
      <img src="/icons/autotech-192.png" alt="" />
      <div>YAGAMI <b>AUTOTECH</b><small>Stock &amp; Payment</small></div>
    </div>
  );
  return (
    <div className="shell">
      <aside className="side">
        {brand}
        {items.map((n) => (
          <NavLink key={n.to} to={n.to} className={() => (isOn(n) ? 'active' : '')}>
            <span className="ic"><Icon name={n.icon} size={19} /></span>{n.label}
            {n.to === '/notifications' && unread > 0 && <span className="badge red" style={{ marginLeft: 'auto' }}>{unread}</span>}
          </NavLink>
        ))}
        <div className="who">
          <div style={{ fontWeight: 700 }}>{user!.name}</div>
          <div className="muted small">{user!.roleLabel}</div>
          <div className="btn-row mt">
            <button className="btn sm ghost" onClick={() => nav('/password')}>Password</button>
            <button className="btn sm ghost" onClick={logout}><Icon name="logout" size={16} /> Log out</button>
          </div>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          {brand}
          <div className="spacer" />
          <button className="icon-btn" onClick={() => setSoundOn(!soundOn)} aria-label={soundOn ? 'Mute alert sound' : 'Turn on alert sound'} title={soundOn ? 'Sound on' : 'Sound off'}>
            <Icon name={soundOn ? 'sound' : 'mute'} size={20} />
          </button>
          <button className="icon-btn" onClick={() => nav('/notifications')} aria-label={`Notifications (${unread} unread)`}>
            <Icon name="bell" size={20} />
            {unread > 0 && <span className="dot">{unread > 99 ? '99+' : unread}</span>}
          </button>
          <MoreMenu owner={owner} admin={admin} />
        </header>
        <Routes>
          {owner && <Route path="/panel" element={<Panel />} />}
          <Route path="/inventory" element={<Inventory />} />
          <Route path="/notifications" element={<Notifications />} />
          <Route path="/password" element={<ChangePassword />} />
          {owner && admin && <Route path="/team" element={<Team />} />}
          {owner && admin && <Route path="/audit" element={<Audit />} />}
          <Route path="*" element={<Navigate to={owner ? '/panel' : '/inventory'} replace />} />
        </Routes>
      </div>
      <nav className="bottomnav">
        {mobileItems.map((n) => (
          <NavLink key={n.to} to={n.to} className={() => (isOn(n) ? 'active' : '')} style={{ position: 'relative' }}>
            <span className="ic"><Icon name={n.icon} size={22} /></span>
            {n.label}
            {n.to === '/notifications' && unread > 0 && <span className="dot" style={{ position: 'absolute', top: 4, marginLeft: 18 }}>{unread > 99 ? '99+' : unread}</span>}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

function MoreMenu({ owner, admin }: { owner: boolean; admin: boolean }) {
  const [open, setOpen] = useState(false);
  const { logout, user } = useSession();
  const nav = useNavigate();
  const go = (p: string) => { setOpen(false); nav(p); };
  const toast = useToast();
  const update = async () => {
    setOpen(false);
    try { if (await newerVersion()) location.reload(); else toast('Aapki app sabse nayi hai'); } catch { toast('Internet dekhkar dobara dabaiye', 'err'); }
  };
  return (
    <div style={{ position: 'relative' }} className="more-menu">
      <button className="icon-btn" onClick={() => setOpen(!open)} aria-label="Menu"><Icon name="more" size={20} /></button>
      {open && (
        <div className="card" style={{ position: 'absolute', right: 0, top: 52, width: 230, padding: 8, zIndex: 40, boxShadow: '0 12px 40px rgba(0,0,0,.5)' }} onMouseLeave={() => setOpen(false)}>
          <div style={{ padding: '8px 10px 10px' }}><b>{user!.name}</b><div className="muted small">{user!.roleLabel}</div></div>
          {owner && admin && <button className="btn ghost block sm" style={{ justifyContent: 'flex-start', marginTop: 4 }} onClick={() => go('/team')}><Icon name="team" size={18} /> Team</button>}
          {owner && admin && <button className="btn ghost block sm" style={{ justifyContent: 'flex-start', marginTop: 4 }} onClick={() => go('/audit')}><Icon name="shield" size={18} /> Audit log</button>}
          {(owner || user!.role === 'staff3') && <a className="btn ghost block sm" style={{ justifyContent: 'flex-start', marginTop: 4 }} href="/api/inventory/export/stock.csv" onClick={() => setOpen(false)}><Icon name="download" size={18} /> Stock list (Excel)</a>}
          {(owner || user!.role === 'staff3') && <a className="btn ghost block sm" style={{ justifyContent: 'flex-start', marginTop: 4 }} href="/api/inventory/export/sales.csv" onClick={() => setOpen(false)}><Icon name="download" size={18} /> Saari bikri (Excel)</a>}
          {owner && admin && <a className="btn ghost block sm" style={{ justifyContent: 'flex-start', marginTop: 4 }} href="/api/backup/export" onClick={() => setOpen(false)}><Icon name="download" size={18} /> Poora backup</a>}
          <button className="btn ghost block sm" style={{ justifyContent: 'flex-start', marginTop: 4 }} onClick={() => go('/password')}><Icon name="shield" size={18} /> Change password</button>
          <button className="btn ghost block sm" style={{ justifyContent: 'flex-start', marginTop: 4 }} onClick={update}><Icon name="download" size={18} /> Update check karo</button>
          {(window as any).YG && <button className="btn ghost block sm" style={{ justifyContent: 'flex-start', marginTop: 4 }} onClick={() => confirm('Server link badalna hai?') && (window as any).YG.changeServer()}><Icon name="swap" size={18} /> Server link badlein</button>}
          <button className="btn ghost block sm" style={{ justifyContent: 'flex-start', marginTop: 4 }} onClick={logout}><Icon name="logout" size={18} /> Log out</button>
        </div>
      )}
    </div>
  );
}
