// Tâches planifiées du serveur main : expiration des lines, purge des logs, bans expirés.
import { query, many } from '../db/pool.js';
import { redis, cacheDelPattern } from '../lib/redis.js';
import { killLineConnections } from './lineAuth.js';
import { sysLog } from '../lib/logger.js';
import fs from 'node:fs';
import path from 'node:path';
import { archivePath, archivingIds } from './streamManager.js';
import { archiveReady, archiveFree, storageMode } from '../lib/archiveRoot.js';
import { config } from '../config.js';
import { getSetting } from '../lib/settings.js';
import { sendExpiryReminders } from './mailer.js';

export function startCron() {
  const everyMinute = async () => {
    try {
      // Lines expirées encore connectées -> coupure
      const expired = await many(`SELECT id, username FROM lines WHERE exp_date IS NOT NULL AND exp_date < now() AND last_active_at > now() - interval '2 minutes'`);
      for (const l of expired) {
        const n = await killLineConnections(l.id);
        if (n) sysLog('security', `Line ${l.username} expirée : ${n} connexion(s) coupée(s)`);
      }
      await query(`DELETE FROM blocked_ips WHERE expires_at IS NOT NULL AND expires_at < now()`);
      // Anti-AFK : coupe les connexions ouvertes depuis plus de max_connection_hours (0 = désactivé)
      const maxH = Number(getSetting('max_connection_hours', 0)) || 0;
      if (maxH > 0) {
        const { allConnections, endConnection } = await import('./lineAuth.js'); const { redis } = await import('../lib/redis.js');
        const limit = Date.now() - maxH * 3600e3; let n = 0;
        const conns = (await allConnections()).filter((c) => c.started && Number(c.started) <= limit);
        const restreamers = conns.length ? new Set((await many('SELECT id FROM lines WHERE is_restreamer AND id = ANY($1)', [[...new Set(conns.map((c) => Number(c.line_id)).filter(Boolean))]])).map((l) => l.id)) : new Set();
        for (const c of conns) {
          if (restreamers.has(Number(c.line_id))) continue; // les restreamers ne sont jamais coupés par l'anti-AFK
          await redis.set(`kick:conn:${c.connId}`, '1', 'EX', 60); await endConnection(c.connId, c).catch(() => {}); n++;
        }
        if (n) sysLog('security', `Anti-AFK : ${n} connexion(s) de plus de ${maxH} h coupée(s)`);
      }
      // invalide le cache d'auth des lines (statut/expiration pris en compte sous 20s de toute façon)
    } catch (e) { console.error('[cron]', e.message); }
  };
  const daily = async () => {
    try {
      const days = (k, d) => `${Math.max(1, Number(getSetting(k, d)) || d)} days`;
      await query(`DELETE FROM line_activity WHERE started_at < now() - $1::interval`, [days('activity_retention_days', 30)]);
      await query(`DELETE FROM system_logs WHERE created_at < now() - $1::interval`, [days('log_retention_days', 14)]);
      await query(`DELETE FROM stream_restarts WHERE created_at < now() - $1::interval`, [days('restart_log_retention_days', 3)]);
      await query(`DELETE FROM audit_logs WHERE created_at < now() - $1::interval`, [days('audit_retention_days', 90)]);
      await query(`DELETE FROM vod_inbox WHERE status <> 'pending' AND created_at < now() - interval '30 days'`);
      await query(`UPDATE line_activity SET ended_at = started_at + interval '1 hour' WHERE ended_at IS NULL AND started_at < now() - interval '1 day'`);
      await cacheDelPattern('cat:*');
      await sendExpiryReminders().catch((e) => console.error('[expiry-mail]', e.message));
      sysLog('system', 'Maintenance quotidienne effectuée');
    } catch (e) { console.error('[cron daily]', e.message); }
  };
  // Watch folder VOD (toutes les watch_folder_minutes)
  let lastWatch = 0;
  setInterval(() => { const every = (Number(getSetting('watch_folder_minutes', 15)) || 15) * 60000; if (Date.now() - lastWatch >= every) { lastWatch = Date.now(); import('./vodImport.js').then((m) => m.runWatchFolder()).catch(() => {}); } }, 60_000).unref();
  // Pages web surveillées (films direct source) toutes les watch_urls_minutes
  let lastWatchUrl = 0;
  setInterval(() => { const every = (Number(getSetting('watch_urls_minutes', 30)) || 30) * 60000; if (Date.now() - lastWatchUrl >= every) { lastWatchUrl = Date.now(); import('./watchUrls.js').then((m) => m.scanAllWatchUrls()).catch(() => {}); } }, 60_000).unref();
  setInterval(everyMinute, 60_000).unref();
  setInterval(daily, 24 * 3600 * 1000).unref();
  // bases GeoIP intégrées : mise à jour mensuelle (npm) puis rechargement de tous les processus.
  // Vérification toutes les 6 h avec horodatage en Redis — JAMAIS un timer de 30 jours : au-delà de ~24,8 jours Node ramène
  // le délai à 1 ms (TimeoutOverflowWarning) et le job tournait en boucle (2.2.0 : des centaines de npm/s, panel à genoux).
  const geoipCheck = async () => {
    try {
      const { redis } = await import('../lib/redis.js');
      const last = Number(await redis.get('geoip:last_update')) || 0;
      if (!last) { await redis.set('geoip:last_update', String(Date.now())); return; } // bases fraîchement livrées par la mise à jour du panel
      if (Date.now() - last < 30 * 24 * 3600 * 1000) return;
      if (!(await redis.set('geoip:update:lock', '1', 'EX', 900, 'NX'))) return; // un seul processus, une fois
      await redis.set('geoip:last_update', String(Date.now())); // même en cas d'échec : on réessaie dans 30 jours, pas en boucle
      const { runHelper } = await import('./serverService.js');
      const r = await runHelper(null, ['geoip-update'], { timeoutMs: 180000 });
      if (r.code === 0) { await redis.publish('geoip:updated', '1'); sysLog('system', `GeoIP mis à jour : ${r.stdout.trim().split('\n').pop()}`); }
      else sysLog('system', `Mise à jour GeoIP échouée (code ${r.code}) : ${(r.stderr || r.stdout).trim().slice(-200)}`, { level: 'warn' });
    } catch {}
  };
  setTimeout(geoipCheck, 10 * 60_000).unref();
  setInterval(geoipCheck, 6 * 3600 * 1000).unref();
  setTimeout(() => sendExpiryReminders().catch(() => {}), 5 * 60_000).unref();
  setInterval(() => sendExpiryReminders().catch(() => {}), 6 * 3600 * 1000).unref();
  setTimeout(daily, 120_000);
}

  // Purge des archives catch-up (chaque serveur purge les siennes) — toutes les 10 min
export function startArchivePurge() {
  // 3.13.5 — la purge lisait TOUS les dossiers d'archive de façon bloquante. Sur un stockage SFTP partagé, chaque edge parcourait donc toute
  // l'archive de tous les serveurs à travers le réseau, boucle Node figée pendant ce temps (plusieurs secondes toutes les 10 min).
  // Maintenant : lectures non bloquantes, et un edge sur stockage partagé ne traite que les chaînes qu'il archive (passe complète une fois par jour).
  let run = 0;
  const purgeArchives = async () => {
    try {
      const own = storageMode() === 'sftp' && config.isEdge && ++run % 144 !== 0 ? new Set(archivingIds().map(String)) : null;
      const rows = (await many(`SELECT id, tv_archive_duration, tv_archive_hours, tv_archive_server_id FROM streams WHERE tv_archive_duration > 0 OR tv_archive_hours > 0`)).map((r) => ({ ...r, tv_archive_duration: (Number(r.tv_archive_hours) || Number(r.tv_archive_duration) * 24) / 24 }));
      const keep = new Set(rows.map((r) => String(r.id)));
      if (!archiveReady()) return; // stockage SFTP non monté : rien à purger ici
      const root = path.dirname(archivePath(0));
      let dirs = []; try { dirs = await fs.promises.readdir(root); } catch { return; }
      if (own) dirs = dirs.filter((d) => own.has(d));
      for (const d of dirs) {
        if (d === '.timeshift-cache') { try { fs.rmSync(path.join(root, d), { recursive: true, force: true }); } catch {} continue; } // ancien cache de remux, plus utilisé
        if (!/^\d+$/.test(d)) continue;
        const dir = path.join(root, d);
        const days = keep.has(d) ? rows.find((r) => String(r.id) === d).tv_archive_duration : 0;
        const limit = Date.now() - days * 86400e3;
        let files = []; try { files = await fs.promises.readdir(dir); } catch { continue; }
        // v1.1.2 : la purge ne touche QUE les fichiers minute (<epoch>.ts). Elle supprimait aussi archiver.pid (archiveurs orphelins
        // jamais retrouvés au redémarrage) et le marqueur de format (la lecture directe ne s'activait donc jamais).
        for (const f of files) { if (!/^\d+\.ts$/.test(f)) continue; const t = Number(f.slice(0, -3)) * 1000; if (t < limit) { try { await fs.promises.unlink(path.join(dir, f)); } catch {} } }
        if (!days) { try { for (const f of ['archiver.pid', 'format.json']) fs.rmSync(path.join(dir, f), { force: true }); fs.rmdirSync(dir); } catch {} }
      }
      // espace disque minimal : on supprime les segments les plus anciens (tous streams confondus) jusqu'à repasser au-dessus du seuil
      const minFree = (Number(getSetting('archive_min_free_gb', 5)) || 5) * 1024 ** 3;
      const free = () => archiveFree(root);
      if (!own && free() < minFree) {
        const all = [];
        for (const d of await fs.promises.readdir(root)) { const dir = path.join(root, d); try { for (const f of await fs.promises.readdir(dir)) { if (!/^\d+\.ts$/.test(f)) continue; const t = Number(f.slice(0, -3)); if (t) all.push({ p: path.join(dir, f), t }); } } catch {} }
        all.sort((a, b) => a.t - b.t);
        let n = 0; while (all.length && free() < minFree) { try { fs.unlinkSync(all.shift().p); n++; } catch {} }
        if (n) sysLog('system', `Catch-up : ${n} segment(s) d'archive supprimé(s) pour libérer de l'espace disque (seuil ${Math.round(minFree / 1024 ** 3)} Go)`, { level: 'warn' });
      }
    } catch (e) { console.error('[cron archive]', e.message); }
  };
  setInterval(purgeArchives, 10 * 60_000).unref();
  setTimeout(purgeArchives, 30_000);
}

