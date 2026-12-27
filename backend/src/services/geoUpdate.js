// Bases pays / ASN de CE serveur (3.22.0) : chaque serveur, main ou edge, tient les siennes à jour et publie leur état.
// Avant, seul le main les mettait à jour : un edge gardait indéfiniment les bases de son installation.
import { execFile } from 'node:child_process';
import { config } from '../config.js';
import { redis } from '../lib/redis.js';
import { geoipStatus } from '../lib/geoip.js';
import { sysLog } from '../lib/logger.js';

const MONTH = 30 * 24 * 3600 * 1000;
const lastKey = () => `geoip:last_update:${config.serverId}`;
/** État des bases de ce serveur, lisible par le main (page Sécurité, diagnostic du serveur) */
export async function reportGeo() {
  await redis.set(`server:${config.serverId}:geo`, JSON.stringify({ ...geoipStatus(), server_id: config.serverId, version: config.version, at: Date.now() }), 'EX', 40 * 24 * 3600).catch(() => {});
}
const helper = () => new Promise((resolve) => execFile('sudo', ['-n', '/usr/local/sbin/iptv-panel-helper', 'geoip-update'], { timeout: 180000, maxBuffer: 1024 * 1024 },
  (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') })));
/** Met à jour les bases de ce serveur (un seul à la fois), puis les fait recharger par tous ses processus */
export async function updateGeoHere() {
  if (!(await redis.set(`geoip:update:lock:${config.serverId}`, '1', 'EX', 900, 'NX'))) return { ok: false, output: 'Une mise à jour des bases est déjà en cours sur ce serveur' };
  try {
    await redis.set(lastKey(), String(Date.now())); // même en cas d'échec : nouvel essai dans 30 jours, jamais en boucle
    const r = await helper();
    if (r.code === 0) await redis.publish('geoip:updated', '1').catch(() => {});
    else sysLog('system', `Mise à jour des bases pays / ASN échouée sur le serveur ${config.serverId} (code ${r.code}) : ${(r.stderr || r.stdout).trim().slice(-200)}`, { level: 'warn', meta: { server_id: config.serverId } });
    return { ok: r.code === 0, output: (r.stdout + '\n' + r.stderr).trim() };
  } finally { await redis.del(`geoip:update:lock:${config.serverId}`).catch(() => {}); }
}
/** Vérification toutes les 6 h avec horodatage en Redis — JAMAIS un timer de 30 jours (au-delà de ~24,8 jours Node ramène le délai à 1 ms : 2.2.0) */
export function startGeoAutoUpdate() {
  const check = async () => {
    try {
      await reportGeo();
      const last = Number(await redis.get(lastKey())) || 0;
      if (!last) { await redis.set(lastKey(), String(Date.now())); return; } // bases fraîchement livrées par l'installation ou la mise à jour du panel
      if (Date.now() - last < MONTH) return;
      const r = await updateGeoHere();
      if (r.ok) sysLog('system', `Bases pays / ASN mises à jour sur le serveur ${config.serverId} : ${r.output.split('\n').pop()}`, { meta: { server_id: config.serverId } });
    } catch { /* Redis indisponible : prochain passage */ }
  };
  setTimeout(check, 10 * 60_000).unref();
  setInterval(check, 6 * 3600 * 1000).unref();
  setInterval(() => reportGeo().catch(() => {}), 5 * 60_000).unref(); // 3.23.0 — l'état (dont l'empreinte de la base ip2asn) suit un changement de base en quelques minutes
}
