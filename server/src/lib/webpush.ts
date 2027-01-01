import * as webpush from 'web-push';
import { one, q } from './db.js';

// Browser push services only: the server must never be made to call an arbitrary address.
const HOSTS = [/^fcm\.googleapis\.com$/, /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*push\.apple\.com$/, /^([a-z0-9-]+\.)*notify\.windows\.com$/];
export function validEndpoint(s: string) {
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && !u.port && HOSTS.some((h) => h.test(u.hostname));
  } catch { return false; }
}

let keys: Promise<{ publicKey: string; privateKey: string }> | null = null;
/** Keys are made once and kept in the database (never in the code). */
export function vapid() {
  keys ??= (async () => {
    await q(`INSERT INTO app_settings(key, value) VALUES ('vapid', $1) ON CONFLICT (key) DO NOTHING`, [JSON.stringify(webpush.generateVAPIDKeys())]);
    return (await one(`SELECT value FROM app_settings WHERE key='vapid'`))!.value;
  })().catch((e) => { keys = null; throw e; });
  return keys;
}

export async function sendPush(userId: string, n: { id: unknown; title: string; body?: string | null; link?: string | null }) {
  // Only devices whose login is still active: logging out or disabling staff stops the alerts.
  const subs = (await q(
    `SELECT p.* FROM push_subscriptions p JOIN sessions s ON s.id=p.session_id JOIN users u ON u.id=p.user_id
      WHERE p.user_id=$1 AND u.active AND s.revoked_at IS NULL AND s.expires_at > now()`, [userId])).rows;
  if (!subs.length) return 0;
  const k = await vapid();
  const opts = { vapidDetails: { subject: 'https://yagami-crm.onrender.com', ...k }, TTL: 86400, urgency: 'high' as const, timeout: 10_000 };
  const payload = JSON.stringify({ id: String(n.id), title: n.title, body: n.body ?? '', link: n.link ?? '/' });
  const r = await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, opts);
      return 1;
    } catch (e: any) {
      if (e?.statusCode === 404 || e?.statusCode === 410) await q(`DELETE FROM push_subscriptions WHERE endpoint=$1`, [s.endpoint]);
      else console.error('[push]', e?.statusCode ?? e?.message);
      return 0;
    }
  }));
  return r.reduce((a: number, b) => a + b, 0);
}
