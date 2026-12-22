// Alertes Discord (3.19.0) : un webhook dédié, distinct de celui du status des services. Processus principal du main uniquement.
// Un contrôle par minute : quelques lectures Redis et requêtes légères. Une alerte par problème, un rappel au plus toutes les
// alerts_remind_hours, un message « résolu » quand il disparaît (règles : lib/alertRules.js).
// État des problèmes : hash Redis alerts:state (survit au redémarrage). File d'envoi : liste Redis alerts:queue — une panne de
// Discord ou une limite 429 retarde l'envoi sans rien bloquer ni perdre.
import { getSetting } from '../lib/settings.js';
import { sysLog } from '../lib/logger.js';
import { config } from '../config.js';
import { redis } from '../lib/redis.js';
import { many, one } from '../db/pool.js';
import { validWebhook } from './discordStatus.js';
import { decideAlert, groupEvents, capacityState, diskLow } from '../lib/alertRules.js';
import { cmpVersions } from '../lib/versions.js';

const STATE = 'alerts:state', QUEUE = 'alerts:queue';
const num = (k, d) => { const n = Number(getSetting(k, d)); return Number.isFinite(n) && n >= 0 ? n : d; };
const on = (k) => getSetting(k, true) !== false;
const enabled = () => getSetting('alerts_enabled', false) === true && validWebhook(getSetting('alerts_webhook', ''));
const gb = (b) => `${(b / 1024 ** 3).toFixed(1)} Go`;
const safe = (s) => { try { return typeof s === 'string' ? JSON.parse(s) : s; } catch { return null; } };

/** Liste des problèmes présents maintenant : { key, type, title, detail, delayMin, name? } */
export async function collectProblems(now = Date.now()) {
  const P = []; const min = num('alerts_min_minutes', 2);
  const servers = await many('SELECT id, name, max_clients, max_bandwidth_mbps, https_enabled, ssl_info FROM servers WHERE enabled ORDER BY id');
  const pipe = redis.pipeline(); for (const s of servers) { pipe.hgetall(`server:${s.id}:stats`); pipe.hgetall(`server:${s.id}:archive_storage`); }
  const res = servers.length ? await pipe.exec() : [];
  servers.forEach((s, i) => {
    const st = res[i * 2]?.[1] || {}; const arch = res[i * 2 + 1]?.[1] || {};
    const online = s.id === config.serverId || (st.ts && now - Number(st.ts) < 90000);
    if (!online) { if (on('alerts_on_offline')) P.push({ key: `offline:${s.id}`, type: 'offline', title: `Serveur ${s.name} hors ligne`, detail: 'Plus aucune statistique reçue de ce serveur depuis plus de 90 secondes.', delayMin: num('alerts_offline_minutes', 3) }); return; }
    if (on('alerts_on_limit')) {
      const pct = num('alerts_limit_pct', 85); const cap = capacityState(s, { clients: st.clients, net_out_bps: st.net_out_bps }, pct);
      if (cap.state === 'near' || cap.state === 'full') P.push({ key: `limit:${s.id}`, type: 'limit', title: `Serveur ${s.name} ${cap.state === 'full' ? 'saturé' : 'proche de sa limite'}`,
        detail: `${Number(st.clients) || 0} clients${s.max_clients ? ` sur ${s.max_clients}` : ''}, ${Math.round((Number(st.net_out_bps) || 0) / 1e6)} Mbps${s.max_bandwidth_mbps ? ` sur ${s.max_bandwidth_mbps}` : ''} — ${Math.round(cap.ratio * 100)} % de la limite (seuil ${pct} %).`, delayMin: min });
      const cpuPct = num('alerts_cpu_pct', 90);
      if (cpuPct > 0 && Number(st.cpu) >= cpuPct) P.push({ key: `cpu:${s.id}`, type: 'limit', title: `Serveur ${s.name} : CPU élevé`, detail: `CPU à ${Math.round(Number(st.cpu))} % (seuil ${cpuPct} %).`, delayMin: num('alerts_cpu_minutes', 5) });
    }
    if (on('alerts_on_disk')) {
      const g = num('alerts_disk_gb', 10), p = num('alerts_disk_pct', 10); const d = safe(st.disk);
      if (d && diskLow(Number(d.free), Number(d.total), g, p)) P.push({ key: `disk:${s.id}`, type: 'disk', title: `Serveur ${s.name} : disque système presque plein`, detail: `${gb(Number(d.free))} libres sur ${gb(Number(d.total))}.`, delayMin: min });
      if (arch.mounted === '1' && arch.total && diskLow(Number(arch.free), Number(arch.total), g, p)) P.push({ key: `archive:${s.id}`, type: 'disk', title: `Serveur ${s.name} : disque d'archive presque plein`, detail: `${gb(Number(arch.free))} libres sur ${gb(Number(arch.total))}.`, delayMin: min });
    }
  });
  if (on('alerts_on_ssl')) {
    const days = num('alerts_ssl_days', 14); const soon = (info) => { const e = info?.expires ? new Date(info.expires).getTime() : 0; return e && e - now < days * 86400e3 ? Math.floor((e - now) / 86400e3) : null; };
    for (const s of servers) { const left = s.https_enabled ? soon(safe(s.ssl_info)) : null; if (left != null) P.push({ key: `ssl:s${s.id}`, type: 'ssl', title: `Certificat SSL du serveur ${s.name} : ${left < 0 ? 'expiré' : `expire dans ${left} jour(s)`}`, detail: 'Le renouvellement automatique n\'a pas abouti. Page Serveurs → Domaines & SSL.', delayMin: 0 }); }
    const doms = await many(`SELECT id, name, ssl_status, ssl_error, ssl_info FROM domains WHERE ssl_enabled AND status = 'approved'`);
    for (const d of doms) {
      const left = soon(safe(d.ssl_info));
      if (left != null) P.push({ key: `ssl:d${d.id}`, type: 'ssl', title: `Certificat SSL de ${d.name} : ${left < 0 ? 'expiré' : `expire dans ${left} jour(s)`}`, detail: 'Le renouvellement automatique n\'a pas abouti. Page Domaines.', delayMin: 0 });
      else if (d.ssl_status === 'error') P.push({ key: `sslerr:d${d.id}`, type: 'ssl', title: `Certificat SSL de ${d.name} : demande ou renouvellement échoué`, detail: String(d.ssl_error || '').slice(0, 300) || 'Voir la page Domaines.', delayMin: 30 });
    }
  }
  if (on('alerts_on_stream')) {
    // chaîne permanente (activée, pas à la demande) qui ne tourne pas : en erreur, sources épuisées, ou en redémarrage depuis trop longtemps
    const rows = await many(`SELECT id, name, status, last_error FROM streams WHERE enabled AND NOT on_demand AND status IN ('error','no_source','starting') ORDER BY id LIMIT 500`);
    const why = { error: 'en erreur', no_source: 'toutes les sources épuisées', starting: 'en redémarrages répétés' };
    for (const r of rows) P.push({ key: `stream:${r.id}`, type: 'stream', name: r.name, title: `Flux « ${r.name} » en panne`, detail: `${why[r.status]}${r.last_error ? ` — ${String(r.last_error).slice(0, 200)}` : ''}`, delayMin: num('alerts_stream_minutes', 5) });
  }
  if (on('alerts_on_backup')) {
    const last = await one('SELECT status, message, created_at FROM backups ORDER BY id DESC LIMIT 1');
    if (last?.status === 'error') P.push({ key: 'backup:failed', type: 'backup', title: 'Sauvegarde de la base échouée', detail: String(last.message || '').slice(0, 300), delayMin: 0 });
    const days = num('alerts_backup_days', 2); const ok = await one(`SELECT max(created_at) AS at FROM backups WHERE status <> 'error'`);
    if (days > 0 && getSetting('backup_enabled', false) && ok?.at && now - new Date(ok.at).getTime() > days * 86400e3) P.push({ key: 'backup:stale', type: 'backup', title: `Aucune sauvegarde réussie depuis ${Math.floor((now - new Date(ok.at).getTime()) / 86400e3)} jour(s)`, detail: 'Les sauvegardes automatiques sont activées mais n\'aboutissent plus. Page Sauvegardes.', delayMin: 0 });
  }
  if (on('alerts_on_update')) {
    const { updateStatus } = await import('./updater.js'); const u = (await updateStatus().catch(() => null))?.update;
    // tant que la mise à jour a échoué ET que le panel n'est pas dans la version visée
    if (u?.status === 'failed' && cmpVersions(u.version, config.version) > 0) P.push({ key: `update:${u.version}`, type: 'update', title: `Mise à jour vers la version ${u.version} échouée`, detail: `${String(u.error || '').slice(0, 300)} Le panel est toujours en ${config.version}. Page Versions.`, delayMin: 0 });
  }
  return P;
}

const ICON = { alert: '🔴', remind: '🟠', resolved: '🟢', info: '🔵' }; const COLOR = { alert: 0xe5484d, remind: 0xf5a524, resolved: 0x30a46c, info: 0x3b82f6 };
const LABEL = { alert: '', remind: 'Rappel — ', resolved: 'Résolu — ', info: '' };
async function enqueue(m) { await redis.rpush(QUEUE, JSON.stringify({ ...m, at: Date.now() })); await redis.ltrim(QUEUE, -100, -1); }

/** Message libre sur le webhook d'alertes (journal du mode événement, etc.) : sans effet si les alertes sont désactivées */
export async function notifyAlert(title, detail = '', action = 'info') { if (!enabled()) return false; await enqueue({ action, title, detail }).catch(() => {}); drain().catch(() => {}); return true; }

const embed = (m) => ({ embeds: [{ title: `${ICON[m.action] || ''} ${LABEL[m.action] || ''}${m.title}`.slice(0, 250), description: String(m.detail || '').slice(0, 3500), color: COLOR[m.action] ?? COLOR.info, footer: { text: getSetting('panel_name', 'Panel') }, timestamp: new Date(m.at || Date.now()).toISOString() }], allowed_mentions: { parse: [] } });
const post = (url, m) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(embed(m)), signal: AbortSignal.timeout(8000) });

let draining = false, pauseUntil = 0, lastErr = '';
export const _test_hold = () => { pauseUntil = Infinity; }; // tests : rien n'est envoyé à Discord, la file se lit dans Redis
/** Vide la file dans l'ordre. 429 : on attend le délai demandé par Discord. Autre échec : nouvel essai au prochain passage. */
export async function drain() {
  if (draining || Date.now() < pauseUntil) return; draining = true;
  try {
    const url = String(getSetting('alerts_webhook', '') || '').trim(); if (!validWebhook(url)) return;
    for (let i = 0; i < 20; i++) {
      const raw = await redis.lindex(QUEUE, 0); if (!raw) return;
      const m = safe(raw);
      if (!m || Date.now() - (m.at || 0) > 6 * 3600e3) { await redis.lpop(QUEUE); continue; } // illisible, ou trop vieux pour être utile
      const r = await post(url, m);
      if (r.status === 429) { const j = await r.json().catch(() => ({})); pauseUntil = Date.now() + Math.min(120000, Math.ceil((Number(j.retry_after) || 5) * 1000)); return; }
      if (!r.ok) throw new Error(`Discord a répondu HTTP ${r.status}`);
      await redis.lpop(QUEUE); lastErr = '';
    }
  } catch (e) {
    if (lastErr !== e.message) { lastErr = e.message; sysLog('panel', `Alertes Discord : envoi impossible, nouvel essai plus tard (${e.message})`, { level: 'warn' }); }
    pauseUntil = Date.now() + 30000;
  } finally { draining = false; }
}

/** Un passage : compare les problèmes présents à l'état gardé, met les messages en file */
export async function alertsTick(now = Date.now(), given = null) { // given : problèmes fournis (tests)
  if (!enabled()) { await redis.del(STATE).catch(() => {}); return { skipped: true }; } // désactivé : pas de « résolu » fantôme à la réactivation
  const problems = given || await collectProblems(now); const cur = new Map(problems.map((p) => [p.key, p]));
  const prev = Object.fromEntries(Object.entries(await redis.hgetall(STATE)).map(([k, v]) => [k, safe(v)]));
  const remindMs = num('alerts_remind_hours', 6) * 3600e3; const events = []; const pipe = redis.pipeline();
  const typeOn = { limit: on('alerts_on_limit'), offline: on('alerts_on_offline'), stream: on('alerts_on_stream'), disk: on('alerts_on_disk'), ssl: on('alerts_on_ssl'), backup: on('alerts_on_backup'), update: on('alerts_on_update') };
  for (const key of new Set([...cur.keys(), ...Object.keys(prev)])) {
    const p = cur.get(key); const old = prev[key];
    if (!p && old && typeOn[old.type] === false) { pipe.hdel(STATE, key); continue; } // type décoché : oublié sans message
    const d = decideAlert(old, !!p, now, { delayMs: (p?.delayMin || 0) * 60e3, remindMs });
    if (d.state) pipe.hset(STATE, key, JSON.stringify({ ...d.state, type: p.type, title: p.title, name: p.name || '' })); else if (old) pipe.hdel(STATE, key);
    if (d.action !== 'none') events.push({ action: d.action, type: (p || old).type, title: (p || old).title, name: (p || old).name, detail: p ? `${p.detail}${d.action === 'remind' ? `\nProblème présent depuis ${Math.round((now - d.state.since) / 60e3)} min.` : ''}` : `Problème terminé après ${Math.round((now - (old.since || now)) / 60e3)} min.` });
  }
  await pipe.exec();
  for (const m of groupEvents(events)) { await enqueue(m); if (m.action !== 'remind') sysLog('system', `Alerte ${m.action === 'resolved' ? 'résolue' : 'envoyée'} : ${m.title}`, { level: m.action === 'resolved' ? 'info' : 'warn' }); }
  await drain();
  return { problems: problems.length, events: events.length };
}

/** Bouton « Envoyer une alerte de test » : envoi direct, l'erreur éventuelle est renvoyée à l'écran (sans le lien du webhook) */
export async function sendTestAlert() {
  const url = String(getSetting('alerts_webhook', '') || '').trim();
  if (!validWebhook(url)) throw new Error('Lien de webhook Discord invalide (attendu : https://discord.com/api/webhooks/…)');
  let r; try { r = await post(url, { action: 'info', title: 'Alerte de test', detail: 'Le webhook des alertes fonctionne. Les vraies alertes arriveront dans ce salon.' }); } catch (e) { throw new Error(`Discord injoignable : ${e.name === 'TimeoutError' ? 'délai dépassé' : 'erreur réseau'}`); }
  if (!r.ok) throw new Error(`Discord a répondu HTTP ${r.status}`);
  return { ok: true };
}

export function startAlerts() {
  if (config.isEdge) return;
  setInterval(() => alertsTick().catch((e) => console.warn('[alertes]', e.message)), 60_000).unref();
}
