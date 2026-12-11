// /api/backup, /api/migration (import XUI), /api/logs (unifié)
import fs from 'node:fs';
import path from 'node:path';
import { one, many, query } from '../db/pool.js';
import { config } from '../config.js';
import { audit } from '../lib/logger.js';
import { runBackup, listBackups, localFiles, backupDir, createDump, safeName, inspectDump, testRestore, restoreBackup, getRestoreStatus, listRemoteBackups, fetchRemoteBackup, listRemotes, saveRemote, deleteRemote, testRemote } from '../services/backup.js';
import { runXuiImport, testMysql, scanDumpEmails } from '../services/xuiImport.js';
import { repairText } from '../lib/remoteUrl.js';
import { cacheDelPattern } from '../lib/redis.js';

export async function backupRoutes(app) {
  const sa = app.requireRole('superadmin');
  app.get('/', { preHandler: sa }, async () => ({ history: await listBackups(), files: localFiles(), dir: backupDir() }));
  app.post('/run', { preHandler: sa }, async (req) => { await audit(req, 'backup.run', 'backups', null); return runBackup({ manual: true }); });
  /** Téléchargement instantané (dump généré à la volée) */
  app.get('/download', { preHandler: sa }, async (req, reply) => {
    await audit(req, 'backup.download', 'backups', null);
    const { file, name } = await createDump();
    reply.header('Content-Type', 'application/gzip').header('Content-Disposition', `attachment; filename="${name}"`);
    return reply.send(fs.createReadStream(file));
  });
  /** Téléchargement d'une sauvegarde existante */
  app.get('/file/:name', { preHandler: sa }, async (req, reply) => {
    const name = path.basename(req.params.name);
    const f = path.join(backupDir(), name);
    if (!name.endsWith('.sql.gz') || !fs.existsSync(f)) return reply.code(404).send({ error: 'Introuvable' });
    reply.header('Content-Type', 'application/gzip').header('Content-Disposition', `attachment; filename="${name}"`);
    return reply.send(fs.createReadStream(f));
  });
  // ---- Export au format XUI ONE / Xtream UI (3.6) : fichier MySQL de données, généré dans <data>/exports ----
  app.post('/xui-export', { preHandler: sa }, async (req, reply) => {
    const { exportXui, XUI_FORMATS } = await import('../services/xuiExport.js');
    const format = String(req.body?.format || 'xui'); if (!XUI_FORMATS.includes(format)) return reply.code(400).send({ error: 'Format inconnu' });
    try { const r = await exportXui(format); await audit(req, 'backup.xui_export', 'backups', null, { format, size: r.size }); return { name: r.name, size: r.size, format, stats: r.stats, offsets: r.offsets }; }
    catch (e) { return reply.code(500).send({ error: `Export impossible : ${e.message}` }); }
  });
  app.get('/xui-export/:name', { preHandler: sa }, async (req, reply) => {
    const { exportPath } = await import('../services/xuiExport.js');
    let f; try { f = exportPath(req.params.name); } catch { return reply.code(404).send({ error: 'Introuvable' }); }
    if (!fs.existsSync(f)) return reply.code(404).send({ error: 'Introuvable' });
    reply.header('Content-Type', 'application/gzip').header('Content-Disposition', `attachment; filename="${path.basename(f)}"`);
    return reply.send(fs.createReadStream(f));
  });
  app.delete('/file/:name', { preHandler: sa }, async (req, reply) => {
    const f = path.join(backupDir(), path.basename(req.params.name));
    if (!fs.existsSync(f)) return reply.code(404).send({ error: 'Introuvable' });
    fs.unlinkSync(f); return { ok: true };
  });

  // ---- Restauration ----
  const nameOf = (req, reply) => { try { return safeName(req.body?.name); } catch (e) { reply.code(400).send({ error: e.message }); return null; } };
  const fail = (reply, e) => reply.code(400).send({ ok: false, error: e.message });
  // ---- Serveurs distants (SFTP) : table backup_remotes, mot de passe jamais renvoyé (has_password) ----
  app.get('/remotes', { preHandler: sa }, async () => ({ remotes: await listRemotes() }));
  /** Création (sans id) ou mise à jour (avec id) : { id?, name, host, port, username, password?, path, retention_days, enabled }. Mot de passe vide = inchangé. */
  app.post('/remotes', { preHandler: sa }, async (req, reply) => {
    const b = req.body || {};
    try { const r = await saveRemote(b); await audit(req, b.id ? 'backup.remote_update' : 'backup.remote_create', 'backup_remotes', r.id, { name: r.name, host: r.host }); return r; } catch (e) { return fail(reply, e); }
  });
  app.delete('/remotes/:id', { preHandler: sa }, async (req, reply) => {
    try { await deleteRemote(req.params.id); await audit(req, 'backup.remote_delete', 'backup_remotes', Number(req.params.id)); return { ok: true }; } catch (e) { return fail(reply, e); }
  });
  /** Test de connexion : corps optionnel (données du formulaire non enregistrées) sinon le serveur en base. `:id` = 0 ou "new" pour un serveur pas encore créé. */
  app.post('/remotes/:id/test', { preHandler: sa }, async (req, reply) => {
    const id = Number(req.params.id) || 0;
    const b = req.body && typeof req.body === 'object' && Object.keys(req.body).length ? { ...req.body, id: id || undefined } : id;
    if (!b) return reply.code(400).send({ ok: false, error: 'Hôte SFTP requis' });
    try { return await testRemote(b); } catch (e) { return fail(reply, e); }
  });
  /** Sauvegardes présentes dans le dossier distant du serveur */
  app.get('/remotes/:id/files', { preHandler: sa }, async (req, reply) => { try { return { files: await listRemoteBackups(req.params.id) }; } catch (e) { return fail(reply, e); } });
  /** Rapatrie une sauvegarde distante en local : { name } → { name, inspect } */
  app.post('/remotes/:id/fetch', { preHandler: sa }, async (req, reply) => {
    const name = nameOf(req, reply); if (!name) return;
    try { const file = await fetchRemoteBackup(req.params.id, name); await audit(req, 'backup.fetch_remote', 'backups', null, { name, remote_id: Number(req.params.id) }); return { ok: true, name, inspect: await inspectDump(file) }; } catch (e) { return fail(reply, e); }
  });
  /** Upload d'un fichier .sql / .sql.gz (multipart) → enregistré sous upload-<date>-<nom> */
  app.post('/upload', { preHandler: sa }, async (req, reply) => {
    const part = await req.file();
    if (!part) return reply.code(400).send({ error: 'Fichier requis' });
    const orig = path.basename(part.filename || 'backup.sql.gz').replace(/[^A-Za-z0-9._-]/g, '_');
    if (!/\.sql(\.gz)?$/.test(orig)) { part.file.resume(); return reply.code(400).send({ error: 'Fichier .sql ou .sql.gz attendu' }); }
    fs.mkdirSync(backupDir(), { recursive: true });
    const name = `upload-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-${orig}`;
    const dest = path.join(backupDir(), name);
    await new Promise((res, rej) => { const w = fs.createWriteStream(dest); part.file.pipe(w).on('finish', res).on('error', rej); part.file.on('error', rej); });
    if (part.file.truncated) { try { fs.unlinkSync(dest); } catch {} return reply.code(400).send({ error: 'Fichier trop volumineux (200 Mo max)' }); }
    await audit(req, 'backup.upload', 'backups', null, { name, size: fs.statSync(dest).size });
    try { return { ok: true, name, inspect: await inspectDump(dest) }; } catch (e) { return { ok: true, name, inspect: null, warning: e.message }; }
  });
  app.post('/inspect', { preHandler: sa }, async (req, reply) => { const name = nameOf(req, reply); if (!name) return; try { return await inspectDump(name); } catch (e) { return fail(reply, e); } });
  app.post('/test', { preHandler: sa }, async (req, reply) => {
    const name = nameOf(req, reply); if (!name) return;
    await audit(req, 'backup.test_restore', 'backups', null, { name });
    try { return await testRestore(name); } catch (e) { return fail(reply, e); }
  });
  app.post('/restore', { preHandler: sa }, async (req, reply) => {
    const name = nameOf(req, reply); if (!name) return;
    await audit(req, 'backup.restore', 'backups', null, { name });
    try { const r = await restoreBackup(name, { userId: req.user.id }); if (!r.ok) return reply.code(409).send(r); return r; } catch (e) { return fail(reply, e); }
  });
  app.get('/restore/status', { preHandler: sa }, async () => (await getRestoreStatus()) || { state: 'idle' });
}

export async function migrationRoutes(app) {
  const sa = app.requireRole('superadmin');
  /**
   * Réparation des textes d'affichage (titres, synopsis, casting, genres…) : mojibake (« Ã© », « Â° », « â€™ »), entités HTML
   * (&#39; &amp;), espaces invisibles. { apply: false } = simulation (compte + exemples), { apply: true } = enregistre.
   */
  const TEXT_TABLES = [
    ['movies', ['name', 'plot', 'genre', 'director', 'cast_list']], ['series', ['name', 'plot', 'genre', 'director', 'cast_list']],
    ['episodes', ['title', 'plot']], ['streams', ['name']], ['categories', ['name']], ['bouquets', ['name']],
  ];
  const SUSPECT = String.raw`(Ã|Â|â€|&#|&amp;|&quot;|&eacute;|[​-‍﻿])`;
  app.post('/repair-texts', { preHandler: sa }, async (req) => {
    const apply = req.body?.apply === true;
    const out = { apply, tables: {}, samples: [], total_rows: 0, total_fields: 0 };
    for (const [table, cols] of TEXT_TABLES) {
      const where = cols.map((c) => `${c} ~ $1`).join(' OR ');
      const rows = await many(`SELECT id, ${cols.join(', ')} FROM ${table} WHERE ${where}`, [SUSPECT]);
      let changedRows = 0, changedFields = 0;
      for (const r of rows) {
        const upd = {};
        for (const c of cols) { if (typeof r[c] !== 'string') continue; const fixed = repairText(r[c]); if (fixed !== r[c]) { upd[c] = fixed; if (out.samples.length < 30) out.samples.push({ table, id: r.id, field: c, before: r[c].slice(0, 160), after: fixed.slice(0, 160) }); } }
        const keys = Object.keys(upd); if (!keys.length) continue;
        changedRows++; changedFields += keys.length;
        if (apply) await query(`UPDATE ${table} SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(', ')} WHERE id=$1`, [r.id, ...keys.map((k) => upd[k])]);
      }
      out.tables[table] = { scanned: rows.length, rows: changedRows, fields: changedFields };
      out.total_rows += changedRows; out.total_fields += changedFields;
    }
    if (apply) { await cacheDelPattern('cat:*').catch(() => {}); await cacheDelPattern('cpc:*').catch(() => {}); await audit(req, 'tools.repair_texts', 'settings', null, { rows: out.total_rows, fields: out.total_fields }); }
    return out;
  });
  app.get('/jobs', { preHandler: sa }, async () => many('SELECT m.*, u.username AS created_by_name FROM migration_jobs m LEFT JOIN users u ON u.id=m.created_by ORDER BY m.id DESC LIMIT 20'));
  app.post('/test-mysql', { preHandler: sa }, async (req, reply) => {
    try { return { ok: true, counts: await testMysql(req.body || {}) }; } catch (e) { return reply.code(400).send({ ok: false, error: e.message }); }
  });
  /** Import depuis MySQL : { host, port, user, password, database, options } */
  app.post('/xui/mysql', { preHandler: sa }, async (req) => {
    const { options = {}, ...src } = req.body || {};
    const job = await one('INSERT INTO migration_jobs (source, created_by) VALUES ($1,$2) RETURNING *', ['xui_mysql', req.user.id]);
    await audit(req, 'migration.xui_mysql', 'migration_jobs', job.id, { host: src.host, database: src.database });
    runXuiImport(job.id, { type: 'mysql', ...src }, options);
    return job;
  });
  /** Import depuis un dump SQL (multipart : file + options JSON) */
  app.post('/xui/sql', { preHandler: sa }, async (req, reply) => {
    const parts = req.parts(); let filePath = null; let options = {};
    fs.mkdirSync(path.join(config.dataDir, 'uploads'), { recursive: true });
    for await (const part of parts) {
      if (part.type === 'file') { filePath = path.join(config.dataDir, 'uploads', `xui-${Date.now()}.sql`); await new Promise((res, rej) => { const w = fs.createWriteStream(filePath); part.file.pipe(w).on('finish', res).on('error', rej); }); }
      else if (part.fieldname === 'options') { try { options = JSON.parse(part.value); } catch {} }
    }
    if (!filePath) return reply.code(400).send({ error: 'Fichier .sql requis' });
    const job = await one('INSERT INTO migration_jobs (source, created_by) VALUES ($1,$2) RETURNING *', ['xui_sql', req.user.id]);
    await audit(req, 'migration.xui_sql', 'migration_jobs', job.id);
    runXuiImport(job.id, { type: 'sql', file: filePath }, options).finally(() => { try { fs.unlinkSync(filePath); } catch {} });
    return job;
  });

  /**
   * Import des e-mails des lines depuis un dump XUI / XC_VM (multipart : file .sql/.sql.gz, overwrite bool, dry_run bool)
   * → { found, matched, updated, unmatched: [username…] (max 50), sample: [{username, email}] (max 20), dry_run, by_table }
   * Cherche username → e-mail dans la table des lines (users XUI / lines XC_VM) puis dans toute table ayant une colonne username
   * et une valeur ressemblant à un e-mail (email, contact, notes, admin_notes, reseller_notes… ou colonne inconnue).
   */
  app.post('/emails', { preHandler: sa }, async (req, reply) => {
    const parts = req.parts(); let filePath = null; const fields = {};
    fs.mkdirSync(path.join(config.dataDir, 'uploads'), { recursive: true });
    for await (const part of parts) {
      if (part.type === 'file') { filePath = path.join(config.dataDir, 'uploads', `emails-${Date.now()}.sql`); await new Promise((res, rej) => { const w = fs.createWriteStream(filePath); part.file.pipe(w).on('finish', res).on('error', rej); part.file.on('error', rej); }); }
      else fields[part.fieldname] = part.value;
    }
    if (!filePath) return reply.code(400).send({ error: 'Fichier .sql ou .sql.gz requis' });
    const truthy = (v) => v === true || v === 'true' || v === '1' || v === 'on';
    const overwrite = truthy(fields.overwrite); const dryRun = truthy(fields.dry_run);
    try {
      const { map, by_table } = await scanDumpEmails(filePath);
      const usernames = Object.keys(map);
      const rows = usernames.length ? await many('SELECT username FROM lines WHERE username = ANY($1)', [usernames]) : [];
      const matchedSet = new Set(rows.map((r) => r.username));
      let updated = 0;
      if (!dryRun && usernames.length) {
        const r = await query(
          `UPDATE lines l SET email = s.email FROM unnest($1::text[], $2::text[]) AS s(username, email)
           WHERE l.username = s.username AND ($3 OR l.email IS NULL OR l.email = '')`,
          [usernames, usernames.map((u) => map[u]), overwrite]);
        updated = r.rowCount;
        await audit(req, 'migration.emails', 'lines', null, { found: usernames.length, matched: matchedSet.size, updated, overwrite });
      }
      return { ok: true, dry_run: dryRun, overwrite, found: usernames.length, matched: matchedSet.size, updated, by_table,
        unmatched: usernames.filter((u) => !matchedSet.has(u)).slice(0, 50), sample: usernames.slice(0, 20).map((u) => ({ username: u, email: map[u] })) };
    } catch (e) { return reply.code(400).send({ ok: false, error: e.message }); }
    finally { try { fs.unlinkSync(filePath); } catch {} }
  });
}

/** Journal unifié : system | activity (lines) | panel (connexions au panel) | changes (audit) | imports | errors */
export async function unifiedLogRoutes(app) {
  const admin = app.requireRole('admin');
  app.get('/unified', { preHandler: admin }, async (req) => {
    const { kind = 'system', q = '', level = '', source = '', limit = 300, since = '' } = req.query;
    const lim = Math.min(Number(limit) || 300, 2000);
    const params = []; const where = [];
    const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
    if (since) add('created_at > ?', new Date(since));
    if (kind === 'activity') {
      if (q) add('(l.username ILIKE ? OR a.ip::text ILIKE ? OR s.name ILIKE ?)'.replace(/\?/g, `$${params.length + 1}`), `%${q}%`);
      return many(`SELECT a.id, a.started_at AS created_at, l.username, a.stream_type, a.stream_id, s.name AS stream_name, host(a.ip) AS ip, a.country, a.isp, a.user_agent, a.container, a.ended_at, a.server_id
        FROM line_activity a JOIN lines l ON l.id=a.line_id LEFT JOIN streams s ON s.id=a.stream_id AND a.stream_type='live' ${where.length ? 'WHERE ' + where.join(' AND ').replace(/created_at/g, 'a.started_at') : ''} ORDER BY a.id DESC LIMIT ${lim}`, params);
    }
    if (kind === 'panel') {
      where.push(`(a.action IN ('login','2fa_enable','2fa_disable','logout') )`);
      if (q) add('(u.username ILIKE ? OR a.ip::text ILIKE ?)'.replace(/\?/g, `$${params.length + 1}`), `%${q}%`);
      const rows = await many(`SELECT a.id, a.created_at, u.username, a.action, host(a.ip) AS ip, a.details FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id ${where.length ? 'WHERE ' + where.join(' AND ').replace(/created_at/g, 'a.created_at') : ''} ORDER BY a.id DESC LIMIT ${lim}`, params);
      const fails = await many(`SELECT id, created_at, message, level FROM system_logs WHERE source='auth' ${since ? `AND created_at > $1` : ''} ORDER BY id DESC LIMIT ${lim}`, since ? [new Date(since)] : []);
      return [...rows.map((r) => ({ ...r, kind: 'ok' })), ...fails.map((f) => ({ id: 'f' + f.id, created_at: f.created_at, username: null, action: 'login_failed', ip: (f.message.match(/depuis (\S+)/) || [])[1] || null, details: { message: f.message }, kind: 'fail' }))].sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, lim);
    }
    if (kind === 'changes') {
      where.push(`a.action NOT IN ('login','logout','2fa_enable','2fa_disable')`);
      if (source) add('a.target_type = ?', source);
      if (q) add('(u.username ILIKE ? OR a.action ILIKE ? OR a.details::text ILIKE ?)'.replace(/\?/g, `$${params.length + 1}`), `%${q}%`);
      return many(`SELECT a.*, host(a.ip) AS ip, u.username FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id ${where.length ? 'WHERE ' + where.join(' AND ').replace(/created_at/g, 'a.created_at') : ''} ORDER BY a.id DESC LIMIT ${lim}`, params);
    }
    if (kind === 'imports') {
      const jobs = await many(`SELECT id, created_at, type, target, status, total, processed, matched, errors, finished_at FROM import_jobs ORDER BY id DESC LIMIT 50`);
      const migs = await many(`SELECT id, created_at, source, status, stats, errors, finished_at FROM migration_jobs ORDER BY id DESC LIMIT 20`);
      const logs = await many(`SELECT * FROM system_logs WHERE source='import' ORDER BY id DESC LIMIT ${lim}`);
      return { jobs, migrations: migs, logs };
    }
    // ---- 3.2 : crédits, revendeurs, événements MAG, classement des chaînes, erreurs du moteur ----
    if (kind === 'credits') {
      if (q) add('(u.username ILIKE ? OR ac.username ILIKE ? OR c.reason ILIKE ?)'.replace(/\?/g, `$${params.length + 1}`), `%${q}%`);
      return many(`SELECT c.id, c.created_at, u.username, u.role, ac.username AS actor, c.amount::float AS amount, c.balance::float AS balance, c.reason
        FROM credit_logs c JOIN users u ON u.id=c.user_id LEFT JOIN users ac ON ac.id=c.actor_id ${where.length ? 'WHERE ' + where.join(' AND ').replace(/created_at/g, 'c.created_at') : ''} ORDER BY c.id DESC LIMIT ${lim}`, params);
    }
    if (kind === 'reseller') {
      where.push(`u.role IN ('reseller','subreseller')`);
      if (q) add('(u.username ILIKE ? OR a.action ILIKE ? OR a.details::text ILIKE ?)'.replace(/\?/g, `$${params.length + 1}`), `%${q}%`);
      return many(`SELECT a.id, a.created_at, a.action, a.target_type, a.target_id, a.details, host(a.ip) AS ip, u.username, u.role FROM audit_logs a JOIN users u ON u.id=a.user_id WHERE ${where.join(' AND ').replace(/created_at/g, 'a.created_at')} ORDER BY a.id DESC LIMIT ${lim}`, params);
    }
    if (kind === 'mag') {
      if (q) add('(l.username ILIKE ? OR l.mac_address ILIKE ? OR e.msg ILIKE ?)'.replace(/\?/g, `$${params.length + 1}`), `%${q}%`);
      return many(`SELECT e.id, e.created_at, e.event, e.msg, e.status, e.sent_at, e.confirmed_at, l.username, l.mac_address, l.device_id, u.username AS actor
        FROM mag_events e JOIN lines l ON l.id=e.line_id LEFT JOIN users u ON u.id=e.created_by ${where.length ? 'WHERE ' + where.join(' AND ').replace(/created_at/g, 'e.created_at') : ''} ORDER BY e.id DESC LIMIT ${lim}`, params);
    }
    if (kind === 'rank') {
      const hours = Math.max(1, Math.min(720, Number(req.query.hours) || 24));
      const p2 = [String(hours)]; let w = ''; if (q) { p2.push(`%${q}%`); w = 'AND s.name ILIKE $2'; }
      return many(`SELECT s.id, s.name, s.is_radio, count(*)::int AS sessions, count(DISTINCT a.line_id)::int AS lines, coalesce(sum(EXTRACT(EPOCH FROM (coalesce(a.ended_at, now()) - a.started_at))), 0)::float AS watch_s, coalesce(s.clients, 0)::int AS clients
        FROM line_activity a JOIN streams s ON s.id=a.stream_id WHERE a.stream_type='live' AND a.started_at > now() - ($1 || ' hours')::interval ${w} GROUP BY s.id ORDER BY count(DISTINCT a.line_id) DESC, 6 DESC LIMIT ${Math.min(lim, 500)}`, p2);
    }
    // erreurs : « errors » = liées aux flux et à la lecture ; « engine » = le panel lui-même (serveurs, base, sauvegardes, système…)
    const STREAM_SRC = `('stream','playback','timeshift','ads','vod','epg')`;
    if (kind === 'errors') { where.push(`level IN ('error','warn') AND source IN ${STREAM_SRC}`); }
    else if (kind === 'engine') { where.push(`level IN ('error','warn') AND source NOT IN ${STREAM_SRC}`); }
    else { if (source) add('source = ?', source); if (level) add('level = ?', level); }
    if (q) add('message ILIKE ?', `%${q}%`);
    return many(`SELECT * FROM system_logs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ${lim}`, params);
  });
}
