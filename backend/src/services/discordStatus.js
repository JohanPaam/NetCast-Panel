// Status des services dans un salon Discord (3.12.2) : UN message, créé puis modifié en place par le webhook (pas un message par passage).
// Réglages : discord_status_enabled, discord_status_webhook, discord_status_interval (secondes, 10 au minimum), discord_status_message_id (interne).
import { getSetting, setSetting } from '../lib/settings.js';
import { sysLog } from '../lib/logger.js';
import { config } from '../config.js';
import { monitorsSummary } from './monitoring.js';

/** Seuls les liens de webhook Discord sont acceptés (le panel n'appelle aucune autre adresse) */
export const validWebhook = (u) => /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api(?:\/v\d+)?\/webhooks\/\d+\/[\w-]+$/.test(String(u || '').trim());

/** Contenu du message : un encart, une ligne par service (public ou non selon discord_status_all) */
export function statusEmbed(services, panel, now = Date.now()) {
  const down = services.filter((s) => s.ok === false).length; const unknown = services.filter((s) => s.ok == null).length;
  const line = (s) => `${s.ok === false ? '🔴' : s.ok == null ? '⚪' : '🟢'} **${String(s.name).slice(0, 60)}**${s.ok === false ? ' — en panne' : s.ok == null ? ' — en attente' : s.latency_ms != null ? ` — ${s.latency_ms} ms` : ''}${s.uptime_24h != null ? ` · ${s.uptime_24h} % sur 24 h` : ''}`;
  return {
    title: `${panel} — status des services`,
    description: (services.length ? services.slice(0, 40).map(line).join('\n') : 'Aucun service surveillé.').slice(0, 4000),
    color: down ? 0xe5484d : unknown === services.length && services.length ? 0x8b8d98 : 0x30a46c,
    footer: { text: down ? `${down} service(s) en panne sur ${services.length}` : `${services.length} service(s) — tout fonctionne` },
    timestamp: new Date(now).toISOString(),
  };
}

let busy = false; let pauseUntil = 0; let lastErr = '';
export async function pushDiscordStatus({ force = false } = {}) {
  const url = String(getSetting('discord_status_webhook', '') || '').trim();
  if (!force && getSetting('discord_status_enabled', false) !== true) return { skipped: 'désactivé' };
  if (!validWebhook(url)) { if (force) throw new Error('Lien de webhook Discord invalide (attendu : https://discord.com/api/webhooks/…)'); return { skipped: 'lien invalide' }; }
  if (busy || Date.now() < pauseUntil) return { skipped: 'occupé' };
  busy = true;
  try {
    const services = await monitorsSummary({ publicOnly: getSetting('discord_status_all', false) !== true, points: 1 });
    const body = JSON.stringify({ embeds: [statusEmbed(services, getSetting('panel_name', 'Panel'))], allowed_mentions: { parse: [] } });
    const send = (method, u) => fetch(u, { method, headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(8000) });
    let id = String(getSetting('discord_status_message_id', '') || '');
    let r = id ? await send('PATCH', `${url}/messages/${id}`) : null;
    if (!r || r.status === 404) { r = await send('POST', `${url}?wait=true`); if (r.ok) { id = (await r.json()).id; await setSetting('discord_status_message_id', id); } } // premier envoi, ou message supprimé dans Discord
    if (r.status === 429) { const j = await r.json().catch(() => ({})); pauseUntil = Date.now() + Math.min(60000, Math.ceil((Number(j.retry_after) || 5) * 1000)); return { skipped: 'limite Discord' }; }
    if (!r.ok) throw new Error(`Discord a répondu HTTP ${r.status}`);
    lastErr = ''; return { ok: true, message_id: id, services: services.length };
  } catch (e) {
    if (force) throw e;
    if (lastErr !== e.message) { lastErr = e.message; sysLog('panel', `Status Discord : envoi impossible (${e.message})`, { level: 'warn' }); }
    pauseUntil = Date.now() + 30000; return { error: e.message };
  } finally { busy = false; }
}

/** Principal du main : passage toutes les 5 s, envoi quand l'intervalle réglé est écoulé (pris en compte sans redémarrage) */
export function startDiscordStatus() {
  if (config.isEdge) return;
  let last = 0;
  setInterval(() => { const every = Math.max(10, Number(getSetting('discord_status_interval', 10)) || 10) * 1000; if (Date.now() - last < every - 500) return; last = Date.now(); pushDiscordStatus().catch(() => {}); }, 5000).unref();
}
