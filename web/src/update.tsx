import { useEffect, useState } from 'react';
import { api } from './api';
import { useToast } from './ui';

const CHECK_EVERY = 3 * 60_000;
const DONE = 'yg_updated';
const TRIED = 'yg_update_tried';
const mine = () => document.querySelector<HTMLScriptElement>('script[src*="/assets/index-"]')?.getAttribute('src') ?? null;

const store = {
  get: (k: string) => { try { return sessionStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { sessionStorage.setItem(k, v); } catch { /* ignore */ } },
  del: (k: string) => { try { sessionStorage.removeItem(k); } catch { /* ignore */ } },
};

/** The server's current version if it is newer than this page, else null. */
export async function newerVersion(): Promise<string | null> {
  const here = mine();
  const r = await api.get('/health');
  return here && r.web && r.web !== here ? r.web : null;
}

/** Someone is in the middle of an entry: never reload under them. */
function working() {
  if (document.querySelector('.backdrop, [data-dirty="true"]')) return true;
  return [...document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('form input, form select, form textarea')]
    .some((e) => e.value.trim() !== '' && e.value !== '1');
}

function reload(v: string) {
  store.set(TRIED, v);
  store.set(DONE, '1');
  location.reload();
}

/** Keeps an open app on the newest version: reloads by itself when idle, otherwise shows a button. */
export function AutoUpdate() {
  const toast = useToast();
  const [next, setNext] = useState<string | null>(null);
  useEffect(() => {
    if (store.get(DONE)) {
      store.del(DONE);
      newerVersion().then((v) => { if (!v) toast('App update ho gaya'); }).catch(() => {});
    }
    const check = () => { if (!document.hidden) newerVersion().then(setNext).catch(() => {}); };
    check();
    const t = setInterval(check, CHECK_EVERY);
    document.addEventListener('visibilitychange', check);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', check); };
  }, [toast]);
  useEffect(() => {
    // One automatic try per version, so a phone with bad network can never get stuck reloading.
    if (!next || store.get(TRIED) === next) return;
    const t = setInterval(() => { if (!working()) reload(next); }, 2000);
    return () => clearInterval(t);
  }, [next]);
  if (!next) return null;
  return (
    <div role="status" style={{ position: 'sticky', top: 0, zIndex: 45, background: 'var(--yellow)', color: 'var(--yellow-ink)', padding: 'calc(8px + env(safe-area-inset-top)) 16px 8px', display: 'flex', alignItems: 'center', gap: 12, fontWeight: 700 }}>
      <span style={{ flex: 1 }}>Naya update aaya hai</span>
      <button className="btn sm" style={{ color: 'var(--text)' }} onClick={() => { if (!working() || confirm('Aadhi likhi entry mit jayegi. Abhi update karein?')) reload(next); }}>Update karo</button>
    </div>
  );
}
