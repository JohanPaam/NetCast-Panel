// Notifications sur l'appareil du client (rappel d'expiration) : même mécanisme Web Push que le panel, abonnement rattaché à la line.
import { get, post } from './api.js';

const SW = `${import.meta.env.BASE_URL}sw.js`;
export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const b64 = (s) => { const pad = '='.repeat((4 - (s.length % 4)) % 4); return Uint8Array.from(atob((s + pad).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)); };
const registration = () => navigator.serviceWorker.getRegistration(SW);

/** 'unsupported' | 'denied' | 'on' | 'off' */
export async function pushState() {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const sub = await (await registration())?.pushManager.getSubscription();
  return sub ? 'on' : 'off';
}
export async function pushEnable() {
  if ((await Notification.requestPermission()) !== 'granted') return 'denied';
  const reg = await navigator.serviceWorker.register(SW);
  // on attend que CE service worker soit actif (la page peut être hors de sa portée : navigator.serviceWorker.ready n'arriverait jamais)
  if (!reg.active) await new Promise((res) => { const w = reg.installing || reg.waiting; if (!w) return res(); w.addEventListener('statechange', () => { if (w.state === 'activated') res(); }); });
  const { key } = await get('/push/key');
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(key) });
  await post('/push/subscribe', { subscription: sub.toJSON() });
  return 'on';
}
export async function pushDisable() {
  const sub = await (await registration())?.pushManager.getSubscription();
  if (sub) { await post('/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
  return 'off';
}
