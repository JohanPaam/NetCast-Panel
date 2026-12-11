// Notifications Web Push (PWA iPhone / Android / bureau) : clés VAPID générées une fois, abonnements par utilisateur, envoi ciblé.
import { many, query } from '../db/pool.js';
import { getSetting, setSetting } from '../lib/settings.js';
import { config } from '../config.js';

let ready = false, webpush = null;
async function loadWebPush() { if (!webpush) { try { webpush = (await import('web-push')).default; } catch (e) { throw new Error(`web-push indisponible (npm install) : ${e.message}`); } } return webpush; }
export async function ensureVapid() {
  const webpush = await loadWebPush();
  let pub = getSetting('push_vapid_public', ''), priv = getSetting('push_vapid_private', '');
  if (!pub || !priv) { const k = webpush.generateVAPIDKeys(); pub = k.publicKey; priv = k.privateKey; await setSetting('push_vapid_public', pub); await setSetting('push_vapid_private', priv); }
  const subject = `mailto:${getSetting('smtp_from', '') || getSetting('ssl_email', '') || 'admin@localhost'}`;
  webpush.setVapidDetails(subject, pub, priv); ready = true;
  return pub;
}
export const vapidPublicKey = () => getSetting('push_vapid_public', '');

export async function subscribe(userId, sub, ua) {
  if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) throw new Error('Abonnement invalide');
  await query(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent) VALUES ($1,$2,$3,$4,$5)
               ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, user_agent = EXCLUDED.user_agent`, [userId, sub.endpoint, sub.keys.p256dh, sub.keys.auth, String(ua || '').slice(0, 255)]);
}
export async function unsubscribe(endpoint) { await query('DELETE FROM push_subscriptions WHERE endpoint=$1', [endpoint]); }

/** Envoie une notification à une liste d'utilisateurs (ids) ou à des rôles ({ roles: ['admin','superadmin'] }) */
export async function notify(target, payload) {
  if (config.isEdge || getSetting('notify_push_enabled', true) === false) return 0;
  if (!ready) { try { await ensureVapid(); } catch { return 0; } }
  if (!webpush) return 0;
  const params = []; let where = '';
  if (Array.isArray(target)) { params.push(target.map(Number)); where = 's.user_id = ANY($1)'; }
  else if (target?.roles) { params.push(target.roles); where = 'u.role = ANY($1)'; }
  else return 0;
  const subs = await many(`SELECT s.id, s.endpoint, s.p256dh, s.auth FROM push_subscriptions s JOIN users u ON u.id = s.user_id WHERE ${where}`, params);
  const body = JSON.stringify({ title: payload.title, body: payload.body, url: payload.url || '/', tag: payload.tag || 'panel', icon: '/icons/icon-192.png', badge: '/icons/badge-96.png' });
  let sent = 0;
  await Promise.all(subs.map(async (s) => {
    try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, { TTL: 3600 }); sent++; await query('UPDATE push_subscriptions SET last_used_at = now() WHERE id=$1', [s.id]); }
    catch (e) { if (e.statusCode === 404 || e.statusCode === 410) await query('DELETE FROM push_subscriptions WHERE id=$1', [s.id]); }
  }));
  return sent;
}
