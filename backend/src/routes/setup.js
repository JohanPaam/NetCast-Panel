// /api/setup : assistant de première installation (superadmin)
//   GET  /status                    → { setup_done, must_change_password, panel_language, steps }
//   POST /password                  → nouveau mot de passe du compte connecté (must_change_password=false)
//   POST /source/inspect (multipart)→ enregistre le fichier dans backups/ et l'analyse (sauvegarde NetCast ou dump MySQL)
//   POST /source/test               → test de restauration (panel) / analyse du dump (mysql) / test de connexion MySQL directe
//   POST /source/restore            → restauration NetCast en tâche de fond (termine l'assistant à la fin)
//   GET  /source/restore/status
//   POST /source/import             → import XUI / XC_VM / Xtream (dump ou MySQL direct) → job migration_jobs
//   GET  /source/import/:jobId
//   POST /settings, /settings/test-smtp, /settings/test-tmdb
//   POST /finish                    → setup_done=true
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { request as undiciRequest } from 'undici';
import { one, query } from '../db/pool.js';
import { audit, sysLog } from '../lib/logger.js';
import { hashPassword } from '../lib/crypto.js';
import { getSetting, setSetting, loadSettings } from '../lib/settings.js';
import { redis } from '../lib/redis.js';
import { backupDir, safeName, inspectDump, testRestore, restoreBackup, getRestoreStatus, RESTORE_FLAG_KEY, RESTORE_TICKET_KEY } from '../services/backup.js';
import { runXuiImport, testMysql, inspectMysqlDump } from '../services/xuiImport.js';
import { testSmtp } from '../services/mailer.js';

const LANGS = ['fr', 'en', 'es', 'it', 'de', 'ar', 'nl'];
const STEPS = ['password', 'source', 'settings', 'smtp', 'finish'];
const SMTP_KEYS = { host: 'smtp_host', port: 'smtp_port', user: 'smtp_user', password: 'smtp_password', from: 'smtp_from', from_name: 'smtp_from_name', secure: 'smtp_secure' };

export default async function setupRoutes(app) {
  const sa = app.requireRole('superadmin');
  const fail = (reply, e, code = 400) => reply.code(code).send({ ok: false, error: e.message || String(e) });
  const mysqlSrc = (m) => { if (!m || typeof m !== 'object' || !m.host || !m.database) throw new Error('Connexion MySQL incomplète (hôte et base requis)'); return { host: String(m.host), port: Number(m.port) || 3306, user: String(m.user || 'root'), password: String(m.password || ''), database: String(m.database) }; };
  const setDone = async (v) => { await setSetting('setup_done', !!v); await loadSettings(true); };

  app.get('/status', { preHandler: sa }, async (req) => {
    const u = await one('SELECT must_change_password FROM users WHERE id=$1', [req.user.id]);
    return { restore_ticket: (await redis.get(RESTORE_FLAG_KEY)) ? await redis.get(RESTORE_TICKET_KEY) : null, setup_done: getSetting('setup_done', true) !== false, must_change_password: !!u?.must_change_password, panel_language: getSetting('panel_language', 'fr'), steps: STEPS,
      panel_name: getSetting('panel_name', 'NetCast'), timezone: getSetting('timezone', 'Europe/Paris'), panel_theme: getSetting('panel_theme', 'clair'), tmdb_api_key: getSetting('tmdb_api_key', ''),
      smtp: Object.fromEntries(Object.entries(SMTP_KEYS).filter(([k]) => k !== 'password').map(([k, key]) => [k, getSetting(key, k === 'port' ? 587 : k === 'secure' ? false : '')])), smtp_password_set: !!getSetting('smtp_password', '') };
  });

  // ---- 1. mot de passe ----
  app.post('/password', { preHandler: sa }, async (req, reply) => {
    const pw = String(req.body?.new_password || '');
    if (pw.length < 8) return reply.code(400).send({ error: 'Mot de passe trop court (8 caractères minimum)' });
    if (req.body?.confirm !== undefined && String(req.body.confirm) !== pw) return reply.code(400).send({ error: 'Les deux mots de passe ne correspondent pas' });
    await query('UPDATE users SET password_hash=$2, must_change_password=false WHERE id=$1', [req.user.id, await hashPassword(pw)]);
    await audit(req, 'setup.password', 'user', req.user.id);
    sysLog('security', `Assistant d'installation : mot de passe de ${req.user.username} défini`, { level: 'info' });
    return { ok: true };
  });

  // ---- 2. source des données ----
  /** Upload d'un fichier .sql / .sql.gz → enregistré sous backups/upload-<date>-<nom>, puis analysé */
  app.post('/source/inspect', { preHandler: sa }, async (req, reply) => {
    const part = await req.file();
    if (!part) return reply.code(400).send({ error: 'Fichier requis' });
    const orig = path.basename(part.filename || 'dump.sql').replace(/[^A-Za-z0-9._-]/g, '_');
    if (!/\.sql(\.gz)?$/.test(orig)) { part.file.resume(); return reply.code(400).send({ error: 'Fichier .sql ou .sql.gz attendu' }); }
    fs.mkdirSync(backupDir(), { recursive: true });
    const name = `upload-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-${orig}`;
    const dest = path.join(backupDir(), name);
    await new Promise((res, rej) => { const w = fs.createWriteStream(dest); part.file.pipe(w).on('finish', res).on('error', rej); part.file.on('error', rej); });
    if (part.file.truncated) { try { fs.unlinkSync(dest); } catch {} return reply.code(400).send({ error: 'Fichier trop volumineux (200 Mo max)' }); }
    await audit(req, 'setup.upload', 'backups', null, { name, size: fs.statSync(dest).size });
    try { const insp = await inspectDump(dest); return { ok: true, name, ...insp }; } catch (e) { return { ok: true, name, kind: 'unknown', error: e.message }; }
  });

  /** { name, kind } → test de restauration / analyse ; { mysql: {…} } → test de connexion */
  app.post('/source/test', { preHandler: sa }, async (req, reply) => {
    const b = req.body || {};
    try {
      if (b.mysql) { const counts = await testMysql(mysqlSrc(b.mysql)); return { ok: true, kind: 'mysql', mode: 'direct', counts }; }
      const name = safeName(b.name); const file = path.join(backupDir(), name);
      if (!fs.existsSync(file)) return reply.code(404).send({ ok: false, error: 'Fichier introuvable' });
      const kind = b.kind || (await inspectDump(file)).kind;
      if (kind === 'panel') { await audit(req, 'setup.test_restore', 'backups', null, { name }); return { kind, ...(await testRestore(file)) }; }
      if (kind === 'mysql') { const counts = await inspectMysqlDump(file); const ok = (counts.streams || 0) + (counts.users || 0) + (counts.lines || 0) > 0; return { ok, kind, mode: 'dump', counts, errors: ok ? [] : ['Aucune table XUI / XC_VM reconnue dans ce dump (streams, users, lines…)'] }; }
      return { ok: false, kind, errors: ['Fichier non reconnu : ni sauvegarde NetCast, ni dump MySQL'] };
    } catch (e) { return fail(reply, e); }
  });

  /** Restauration d'une sauvegarde NetCast : à la fin, l'assistant est terminé (setup_done=true, must_change_password=false) */
  app.post('/source/restore', { preHandler: sa }, async (req, reply) => {
    try {
      const name = safeName(req.body?.name);
      await audit(req, 'setup.restore', 'backups', null, { name });
      const r = await restoreBackup(name, { userId: req.user.id });
      if (!r.ok) return reply.code(409).send(r.running ? { ...r, ticket: await redis.get(RESTORE_TICKET_KEY) } : r); // déjà en cours : le ticket permet à l'assistant de s'y raccrocher
      // dès que la restauration se termine : la base restaurée contient ses propres comptes/paramètres → l'assistant n'a plus lieu d'être
      (async () => {
        for (let i = 0; i < 1800; i++) {
          await new Promise((r2) => setTimeout(r2, 2000));
          const st = await getRestoreStatus();
          if (!st || st.state === 'running') continue;
          if (st.state === 'done') {
            await loadSettings(true).catch(() => {});
            await setSetting('setup_done', true);
            await query('UPDATE users SET must_change_password=false WHERE role=$1', ['superadmin']).catch(() => {});
            await redis.publish('settings:changed', 'setup_done').catch(() => {});
            sysLog('system', 'Assistant d\'installation : sauvegarde restaurée, assistant terminé', { level: 'info' });
          }
          break;
        }
      })().catch(() => {});
      return r;
    } catch (e) { return fail(reply, e); }
  });
  /** Suivi d'une restauration SANS session (3.14.1). Sans ticket valable : seulement « en cours ou non » (page de connexion). Avec : étape et journal. */
  app.get('/restore-progress', async (req) => {
    const running = !!(await redis.get(RESTORE_FLAG_KEY));
    const given = String(req.query?.ticket || ''); const real = String((await redis.get(RESTORE_TICKET_KEY)) || '');
    if (!given || given.length !== real.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(real))) return { running };
    const st = (await getRestoreStatus()) || { state: 'idle' };
    return { running, state: st.state, step: st.step, file: st.file, log: st.log || [], error: st.error || null, setup_done: getSetting('setup_done', true) !== false };
  });
  app.get('/source/restore/status', { preHandler: sa }, async () => { const st = (await getRestoreStatus()) || { state: 'idle' }; return { ...st, setup_done: getSetting('setup_done', true) !== false }; });

  /** Import XUI / XC_VM / Xtream : { name } (dump uploadé) ou { mysql: {…} }, + options */
  app.post('/source/import', { preHandler: sa }, async (req, reply) => {
    const b = req.body || {}; const options = b.options && typeof b.options === 'object' ? b.options : {};
    try {
      let source; let label;
      if (b.mysql) { source = { type: 'mysql', ...mysqlSrc(b.mysql) }; label = 'xui_mysql'; }
      else { const name = safeName(b.name); const file = path.join(backupDir(), name); if (!fs.existsSync(file)) return reply.code(404).send({ error: 'Fichier introuvable' }); source = { dump: file }; label = 'xui_sql'; }
      const job = await one('INSERT INTO migration_jobs (source, created_by) VALUES ($1,$2) RETURNING *', [label, req.user.id]);
      await audit(req, 'setup.import', 'migration_jobs', job.id, { source: label, name: b.name, host: b.mysql?.host });
      runXuiImport(job.id, source, options);
      return { ok: true, job_id: job.id, job };
    } catch (e) { return fail(reply, e); }
  });
  app.get('/source/import/:jobId', { preHandler: sa }, async (req, reply) => {
    const j = await one('SELECT * FROM migration_jobs WHERE id=$1', [Number(req.params.jobId) || 0]);
    if (!j) return reply.code(404).send({ error: 'Import introuvable' });
    return j;
  });

  // ---- 3/4. paramètres ----
  /** Écrit les settings existants (clés réelles : panel_name, timezone, tmdb_api_key, panel_theme, panel_language, smtp_*) */
  const applySettings = async (b) => {
    const keys = [];
    const put = async (k, v) => { await setSetting(k, v); keys.push(k); };
    if (b.panel_name !== undefined && String(b.panel_name).trim()) await put('panel_name', String(b.panel_name).trim().slice(0, 64));
    if (b.timezone !== undefined && String(b.timezone).trim()) await put('timezone', String(b.timezone).trim().slice(0, 64));
    if (b.tmdb_api_key !== undefined) await put('tmdb_api_key', String(b.tmdb_api_key).trim().slice(0, 128));
    if (b.panel_theme !== undefined && String(b.panel_theme).trim()) await put('panel_theme', String(b.panel_theme).trim().slice(0, 32));
    if (b.panel_language !== undefined) { const l = String(b.panel_language).toLowerCase().slice(0, 2); if (LANGS.includes(l)) await put('panel_language', l); }
    if (b.smtp && typeof b.smtp === 'object') {
      const s = b.smtp;
      if (s.host !== undefined) await put('smtp_host', String(s.host).trim());
      if (s.port !== undefined) await put('smtp_port', Number(s.port) || 587);
      if (s.user !== undefined) await put('smtp_user', String(s.user).trim());
      if (s.password !== undefined && s.password !== '') await put('smtp_password', String(s.password));
      if (s.from !== undefined) await put('smtp_from', String(s.from).trim());
      if (s.from_name !== undefined) await put('smtp_from_name', String(s.from_name).trim());
      if (s.secure !== undefined) await put('smtp_secure', !!s.secure);
    }
    await loadSettings(true);
    await redis.publish('settings:changed', '*');
    return keys;
  };
  app.post('/settings', { preHandler: sa }, async (req) => {
    const keys = await applySettings(req.body || {});
    await audit(req, 'setup.settings', 'settings', null, { keys });
    return { ok: true, keys };
  });
  /** Envoie un e-mail de test (les valeurs passées sont d'abord enregistrées si fournies) */
  app.post('/settings/test-smtp', { preHandler: sa }, async (req, reply) => {
    const b = req.body || {};
    const to = String(b.to || req.user.email || '').trim();
    if (!to) return reply.code(400).send({ error: 'Adresse de destination requise' });
    try {
      if (b.smtp && typeof b.smtp === 'object') await applySettings({ smtp: b.smtp });
      const r = await testSmtp(to); await audit(req, 'setup.test_smtp', 'settings', null, { to }); return r;
    } catch (e) { return fail(reply, e, 500); }
  });
  /** Vérifie une clé TMDB (GET /3/configuration) */
  app.post('/settings/test-tmdb', { preHandler: sa }, async (req, reply) => {
    const key = String(req.body?.tmdb_api_key ?? getSetting('tmdb_api_key', '') ?? '').trim();
    if (!key) return reply.code(400).send({ ok: false, error: 'Clé TMDB vide' });
    try {
      const res = await undiciRequest(`https://api.themoviedb.org/3/configuration?api_key=${encodeURIComponent(key)}`, { headers: { accept: 'application/json' }, headersTimeout: 15000, bodyTimeout: 15000 });
      const body = await res.body.json().catch(() => ({}));
      if (res.statusCode >= 400) return reply.code(400).send({ ok: false, error: body.status_message || `TMDB HTTP ${res.statusCode}` });
      return { ok: true, image_base: body.images?.secure_base_url || null };
    } catch (e) { return fail(reply, e, 500); }
  });

  // ---- 5. fin ----
  app.post('/finish', { preHandler: sa }, async (req) => {
    await setDone(true);
    await audit(req, 'setup.finish', 'settings', null);
    sysLog('system', `Assistant de première installation terminé par ${req.user.username}`, { level: 'info' });
    return { ok: true, setup_done: true };
  });
}
