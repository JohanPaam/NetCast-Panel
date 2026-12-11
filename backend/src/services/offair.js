// Vidéos "off-air" : flux système diffusés à la place d'une chaîne (stream down, line bannie/expirée,
// 2e IP connectée) et vidéo "expiration proche" insérée au début de la lecture .ts.
// Chaque vidéo est un stream système (streams.system_key) piloté par le StreamManager (boucle sur le fichier / l'URL).
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { config } from '../config.js';
import { one, query } from '../db/pool.js';
import { getSetting } from '../lib/settings.js';
import { cacheDelPattern } from '../lib/redis.js';
import { sysLog } from '../lib/logger.js';

export const OFFAIR_KEYS = ['down', 'banned', 'expired', 'expiring', '2ndip'];
const ids = new Map(); // key -> stream id

/** Crée / met à jour / désactive les streams système selon les paramètres. */
export async function syncOffairStreams() {
  for (const key of OFFAIR_KEYS) {
    const enabled = !!getSetting(`offair_${key}_enabled`, false);
    const url = String(getSetting(`offair_${key}_url`, '') || '').trim();
    const sk = `offair_${key}`;
    if (!enabled || !url) { await query(`UPDATE streams SET enabled=false WHERE system_key=$1`, [sk]); ids.delete(key); continue; }
    const row = await one(
      `INSERT INTO streams (name, sources, system_key, on_demand, enabled, read_native, source_type)
       VALUES ($1, $2, $3, true, true, true, 'auto')
       ON CONFLICT (system_key) DO UPDATE SET sources=EXCLUDED.sources, enabled=true RETURNING id`,
      [`[Système] Vidéo ${key}`, [url], sk]);
    ids.set(key, row.id);
  }
  await cacheDelPattern('cat:*');
  if (getSetting('offair_expiring_enabled', false) && getSetting('offair_expiring_url', '')) prepareExpiringTs().catch(() => {});
}

/** Edges : charge simplement la correspondance depuis la base (le main crée les streams) */
export async function loadOffairIds() {
  const { many } = await import('../db/pool.js');
  ids.clear();
  for (const r of await many(`SELECT id, system_key FROM streams WHERE system_key IS NOT NULL AND enabled = true`)) ids.set(r.system_key.replace('offair_', ''), r.id);
}
export const offairStreamId = (key) => ids.get(key) || null;
export const isOffairStream = (id) => [...ids.values()].includes(Number(id));

/** Fichier TS local de la vidéo "expiration proche" (max 60 s), inséré avant le flux en .ts */
export const expiringTsPath = () => path.join(config.dataDir, 'offair', 'expiring.ts');
let preparing = false;
async function prepareExpiringTs() {
  if (preparing) return; preparing = true;
  try {
    fs.mkdirSync(path.dirname(expiringTsPath()), { recursive: true });
    const src = getSetting('offair_expiring_url', '');
    const tmp = expiringTsPath() + '.tmp';
    await new Promise((res, rej) => execFile(config.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', src, '-t', '60', '-c', 'copy', '-map', '0:v:0?', '-map', '0:a:0?', '-sn', '-dn', '-f', 'mpegts', '-mpegts_flags', '+resend_headers', tmp], { timeout: 120000 }, (e, so, se) => (e ? rej(new Error(se || e.message)) : res())));
    fs.renameSync(tmp, expiringTsPath());
    sysLog('system', 'Vidéo "expiration proche" préparée (offair/expiring.ts)');
  } catch (e) { sysLog('system', `Vidéo "expiration proche" : ${e.message}`, { level: 'warn' }); }
  finally { preparing = false; }
}

/** La line expire-t-elle dans les N jours configurés ? */
export function isExpiringSoon(line) {
  if (!line.exp_date) return false;
  const days = Number(getSetting('offair_expiring_days', 3)) || 3;
  const left = (new Date(line.exp_date).getTime() - Date.now()) / 86400e3;
  return left > 0 && left <= days;
}
