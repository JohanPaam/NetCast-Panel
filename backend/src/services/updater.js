// Page Versions : vérification de la dernière release publiée et mise à jour du main depuis le panel.
// Le dépôt interrogé est une constante de l'édition (lib/edition.js). Le téléchargement, les vérifications et l'installation
// sont faits en root par l'assistant (iptv-panel-helper panel-update vX.Y.Z) : ce service ne lui transmet qu'un numéro de version.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { config } from '../config.js';
import { redis } from '../lib/redis.js';
import { encrypt, decrypt } from '../lib/crypto.js';
import { getSetting, setSetting } from '../lib/settings.js';
import { sysLog } from '../lib/logger.js';
import { UPDATE_PRIVATE } from '../lib/edition.js';
import { cmpVersions, isTag, fetchLatest, mergeRun } from '../lib/versions.js';
import { createDump } from './backup.js';

const TOKEN_FILE = path.join(config.dataDir, 'update-token'); // jeton chiffré, hors des réglages : aucune route ne peut le renvoyer
const STATE_FILE = '/var/lib/iptv-panel-update/state.json';   // écrits par l'assistant root, relus après le redémarrage du service
const LOG_FILE = '/var/lib/iptv-panel-update/update.log';
const RUN_KEY = 'update:run', LOCK_KEY = 'update:lock', CTL_KEY = 'update:ctl'; // CTL : 'cancel' ou 'skip', demandé pendant la sauvegarde
const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });

// ---- Jeton GitHub (dépôt privé) ----
export const tokenSet = () => fs.existsSync(TOKEN_FILE);
const readToken = () => { try { return decrypt(fs.readFileSync(TOKEN_FILE, 'utf8').trim()) || ''; } catch { return ''; } };
export function saveToken(tok) {
  tok = String(tok || '').trim();
  if (!tok) { fs.rmSync(TOKEN_FILE, { force: true }); return; }
  if (!/^[A-Za-z0-9_]{20,255}$/.test(tok)) throw fail(400, 'Jeton GitHub invalide (lettres, chiffres et _ uniquement)');
  fs.writeFileSync(TOKEN_FILE, encrypt(tok), { mode: 0o600 });
}

// ---- Vérification de la dernière version publiée ----
/** Interroge GitHub et enregistre le résultat dans le réglage update_check. Ne lève jamais : l'erreur est dans le résultat. */
export async function checkNow() {
  const out = { ...(getSetting('update_check', {}) || {}), checked_at: new Date().toISOString(), error: null };
  try {
    const token = UPDATE_PRIVATE ? readToken() : '';
    if (UPDATE_PRIVATE && !token) throw new Error('Jeton GitHub non défini : saisissez-le sur cette page');
    Object.assign(out, await fetchLatest({ token }));
  } catch (e) { out.error = e.message; }
  await setSetting('update_check', out);
  return out;
}
/** Vérification automatique toutes les 24 h (appelée par le processus principal du main uniquement). */
export function startUpdateCheck() {
  const tick = () => { const at = Date.parse((getSetting('update_check', {}) || {}).checked_at || '') || 0; if (Date.now() - at > 24 * 3600e3) checkNow().catch(() => {}); };
  setTimeout(tick, 90_000).unref(); setInterval(tick, 3600e3).unref();
}
/** Version plus récente connue (bandeau) : lit le dernier résultat, n'appelle jamais GitHub. */
export function newerVersion() { const c = getSetting('update_check', {}) || {}; return c.latest && cmpVersions(c.latest, config.version) > 0 ? c.latest : null; }

// ---- Mise à jour ----
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const logTail = (n = 80) => { try { return fs.readFileSync(LOG_FILE, 'utf8').replace(/\x1b\[[0-9;]*m/g, '').trimEnd().split('\n').slice(-n).join('\n'); } catch { return ''; } };
export async function updateStatus() {
  const run = JSON.parse((await redis.get(RUN_KEY).catch(() => null)) || 'null');
  const update = mergeRun(run, readJson(STATE_FILE));
  if (update && update.status !== 'running') await redis.del(LOCK_KEY).catch(() => {});
  if (update && run.step === 'helper') update.log = logTail();
  return { current: config.version, private: UPDATE_PRIVATE, token_set: UPDATE_PRIVATE ? tokenSet() : null, check: getSetting('update_check', null), newer: newerVersion(), update, backup_default: getSetting('update_backup', true) !== false };
}
/** Appelle l'assistant root : un seul argument, le numéro de version ; le jeton passe par l'entrée standard. */
const launchHelper = (tag) => new Promise((resolve, reject) => {
  if (!isTag(tag)) return reject(new Error('version invalide'));
  const p = spawn('sudo', ['-n', '/usr/local/sbin/iptv-panel-helper', 'panel-update', tag], { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = ''; p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
  p.on('error', (e) => reject(new Error(`assistant système injoignable : ${e.message}`)));
  p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`l'assistant système a refusé la mise à jour : ${out.trim().slice(-300) || `code ${code}`}`))));
  p.stdin.on('error', () => {}); p.stdin.end(`${UPDATE_PRIVATE ? readToken() : ''}\n`);
});
/** Lance la mise à jour vers la dernière release (relue sur GitHub à l'instant : la version ne vient jamais de la requête). */
/** Pendant la sauvegarde : 'cancel' arrête la mise à jour, 'skip' passe la sauvegarde. Lu par le processus qui sauvegarde (Redis). */
export async function controlUpdate(action) {
  const run = JSON.parse((await redis.get(RUN_KEY).catch(() => null)) || 'null');
  if (!run || run.status !== 'running' || run.step !== 'backup') throw fail(409, 'Possible seulement pendant la sauvegarde de la base');
  await redis.set(CTL_KEY, action === 'skip' ? 'skip' : 'cancel', 'EX', 600);
  return { ok: true };
}
export async function startUpdate(by, { backup = true } = {}) {
  if (config.isEdge) throw fail(400, 'La mise à jour se lance depuis le main');
  const check = await checkNow();
  if (check.error) throw fail(502, check.error);
  if (!check.latest || cmpVersions(check.latest, config.version) <= 0) throw fail(409, 'Aucune version plus récente n\'est publiée');
  if (!(await redis.set(LOCK_KEY, '1', 'EX', 3600, 'NX'))) throw fail(409, 'Une mise à jour est déjà en cours');
  await setSetting('update_backup', !!backup); await redis.del(CTL_KEY).catch(() => {}); // choix retenu pour la prochaine fois
  const run = { version: check.latest, from: config.version, started: Date.now(), step: backup ? 'backup' : 'launch', status: 'running', error: null, backup: null, backup_skipped: !backup, beat: Date.now(), by };
  const save = () => redis.set(RUN_KEY, JSON.stringify(run), 'EX', 7 * 86400);
  await save();
  (async () => {
    try {
      if (backup) { // sauvegarde de la base avant de toucher au code ; elle peut être annulée ou passée depuis la page (CTL_KEY)
        const ac = new AbortController(); let ctl = null;
        const watch = setInterval(async () => { ctl = ctl || (await redis.get(CTL_KEY).catch(() => null)); if (ctl) ac.abort(); }, 1000);
        try { run.backup = (await createDump({ signal: ac.signal, onProgress: (p) => { run.progress = p; run.beat = Date.now(); save().catch(() => {}); } })).name; }
        catch (e) { ctl = ctl || (await redis.get(CTL_KEY).catch(() => null)); if (!ctl) throw new Error(`Sauvegarde de la base impossible : ${e.message}. Rien n'a été installé. Réessayez, ou décochez la sauvegarde.`); }
        finally { clearInterval(watch); }
        ctl = ctl || (await redis.get(CTL_KEY).catch(() => null)); await redis.del(CTL_KEY).catch(() => {});
        if (ctl === 'cancel') {
          Object.assign(run, { status: 'cancelled', progress: null }); await save(); await redis.del(LOCK_KEY).catch(() => {});
          sysLog('system', `Mise à jour ${run.from} → ${run.version} annulée par l'utilisateur pendant la sauvegarde`, { level: 'warn' });
          return;
        }
        if (!run.backup) run.backup_skipped = true;
      }
      run.progress = null; run.step = 'launch'; await save();
      await launchHelper(`v${run.version}`);
      run.step = 'helper'; await save();
      sysLog('system', `Mise à jour ${run.from} → ${run.version} lancée par ${by} (${run.backup ? `sauvegarde ${run.backup}` : 'sans sauvegarde de la base'})`, { level: 'warn' });
    } catch (e) {
      Object.assign(run, { status: 'failed', error: e.message }); await save().catch(() => {}); await redis.del(LOCK_KEY).catch(() => {});
      sysLog('system', `Mise à jour ${run.from} → ${run.version} : ${e.message}`, { level: 'error' });
    }
  })();
  return { ok: true, version: run.version };
}
