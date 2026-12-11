// Web Push côté panel : enregistrement du service worker, permission, abonnement envoyé au backend
import { t } from './i18n.js';
import { get, post } from './api.js';

export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export const isStandalone = () => window.matchMedia?.(t('(display-mode: standalone)')).matches || window.navigator.standalone === true;
export const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const b64ToU8 = (b64) => { const pad = '='.repeat((4 - (b64.length % 4)) % 4); const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...raw].map((c) => c.charCodeAt(0))); };

export async function registerSw() { if (!('serviceWorker' in navigator)) return null; try { return await navigator.serviceWorker.register('/sw.js', { scope: '/' }); } catch { return null; } }

/** Demande la permission et abonne cet appareil (à appeler depuis un clic utilisateur) */
export async function enablePush() {
  if (!pushSupported()) throw new Error('Notifications non supportées par ce navigateur');
  const reg = (await registerSw()) || (await navigator.serviceWorker.ready);
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Permission refusée');
  const { key } = await get('/push/vapid');
  if (!key) throw new Error('Clé push indisponible');
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToU8(key) });
  await post('/push/subscribe', { subscription: sub.toJSON() });
  try { localStorage.setItem('push_enabled', '1'); } catch {}
  return true;
}
export async function disablePush() {
  const reg = await navigator.serviceWorker?.getRegistration('/'); const sub = await reg?.pushManager.getSubscription();
  if (sub) { await post('/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
  try { localStorage.removeItem('push_enabled'); } catch {}
}
export async function pushState() {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const reg = await navigator.serviceWorker?.getRegistration('/'); const sub = await reg?.pushManager.getSubscription();
  return sub ? 'on' : 'off';
}
