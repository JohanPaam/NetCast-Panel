// Gestion des demandes de l'espace client (panel admin) — prefix /api/requests.
// Admins : toutes les demandes ; revendeurs / sous-revendeurs : celles dont owner_id ∈ app.scopeUserIds(req).
import { one, many, query } from '../db/pool.js';
import { audit, sysLog } from '../lib/logger.js';
import { KINDS, STATUSES, sendRequestMail, previewRequestMail } from '../services/clientMail.js';
import { readMysqlDump } from '../services/xuiImport.js';
import { config } from '../config.js';
import fs from 'node:fs';
import path from 'node:path';

const LINE_STATUS_SQL = `CASE WHEN l.id IS NULL THEN 'Deleted' WHEN NOT l.enabled OR NOT l.admin_enabled THEN 'Disabled' WHEN l.exp_date IS NOT NULL AND l.exp_date < now() THEN 'Expired' ELSE 'Active' END`;
const SELECT = `SELECT r.*, ${LINE_STATUS_SQL} AS line_status, u.username AS owner_name FROM client_requests r LEFT JOIN lines l ON l.id = r.line_id LEFT JOIN users u ON u.id = r.owner_id`;
const ids = (v) => [...new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];

export default async function clientRequests(app) {
  const auth = app.authenticate;
  /** Périmètre revendeur : clause SQL supplémentaire (alias r) ou '' */
  // Revendeurs : uniquement les demandes « secondaires » de leurs lines (retrait d'appareil / bug appareil, autre) ;
  // les ajouts de films / séries et les bugs chaîne / film / série sont traités par les admins.
  const RESELLER_KINDS = ['other']; // (bug_device retiré en 2.5.9 : les appareils se gèrent depuis l'espace client)
  const scopeWhere = async (req, params) => { const scope = await app.scopeUserIds(req); if (!scope) return ''; params.push(scope); const a = ` AND r.owner_id = ANY($${params.length})`; params.push(RESELLER_KINDS); return a + ` AND r.kind = ANY($${params.length})`; };
  /** Demande visible par req.user, sinon null */
  const scoped = async (req, id) => {
    const params = [Number(id)]; const sc = await scopeWhere(req, params);
    return one(`${SELECT} WHERE r.id=$1${sc}`, params);
  };
  /** Demande regroupable (ajout film / série avec identifiant TMDB) */
  const isGrouped = (r) => !!r.tmdb_id && ['add_movie', 'add_series'].includes(r.kind);
  /** Toutes les demandes du même groupe TMDB (visibles par req.user), la demande elle-même incluse. Une demande sans TMDB est seule dans son groupe. */
  const groupMembers = async (req, r) => {
    if (!isGrouped(r)) return [r];
    const params = [r.tmdb_id, r.kind]; const sc = await scopeWhere(req, params);
    return many(`${SELECT} WHERE r.tmdb_id=$1 AND r.kind=$2${sc} ORDER BY r.created_at, r.id`, params);
  };
  /** Applique un statut / une note ; envoie l'e-mail au client si le statut change. Retourne la demande mise à jour. */
  const applyUpdate = async (req, r, { status, admin_note }) => {
    const sets = ['updated_at = now()']; const params = [r.id];
    const statusChanged = status !== undefined && status !== r.status;
    if (statusChanged) { params.push(status); sets.push(`status = $${params.length}`, 'status_changed_at = now()'); }
    if (admin_note !== undefined) { params.push(admin_note); sets.push(`admin_note = $${params.length}`); }
    await query(`UPDATE client_requests SET ${sets.join(', ')} WHERE id=$1`, params);
    const row = await one(`${SELECT} WHERE r.id=$1`, [r.id]);
    let mail = null;
    if (statusChanged) {
      mail = await sendRequestMail(row, status);
      sysLog('panel', `Demande #${row.id} (${row.username}) : ${r.status} → ${status} par ${req.user.username}${mail?.sent ? ` · e-mail envoyé à ${mail.to}` : ''}`, { meta: { request_id: row.id } });
    }
    await audit(req, 'request.update', 'client_requests', row.id, { from: r.status, status: statusChanged ? status : undefined, admin_note: admin_note !== undefined ? true : undefined, mail_sent: mail ? !!mail.sent : undefined });
    return mail ? { ...row, mail: { sent: !!mail.sent, reason: mail.reason || null, to: mail.to || null } } : row;
  };

  app.get('/', { preHandler: auth }, async (req) => {
    const q = req.query || {};
    const page = Math.max(1, Number(q.page) || 1), limit = Math.min(200, Math.max(1, Number(q.limit) || 50));
    const params = []; let where = 'WHERE 1=1';
    where += await scopeWhere(req, params);
    if (q.status && STATUSES.includes(q.status)) { params.push(q.status); where += ` AND r.status = $${params.length}`; }
    const kinds = String(q.kind || '').split(',').map((x) => x.trim()).filter((x) => KINDS.includes(x));
    if (kinds.length) { params.push(kinds); where += ` AND r.kind = ANY($${params.length})`; }
    const text = String(q.q || '').trim();
    // recherche utilisateur / e-mail : fait aussi remonter un groupe TMDB dont UN des demandeurs correspond
    if (text) { params.push(`%${text}%`); const p = `$${params.length}`; where += ` AND (r.title ILIKE ${p} OR r.channel_name ILIKE ${p} OR r.description ILIKE ${p} OR EXISTS (SELECT 1 FROM client_requests r2 WHERE (r2.id = r.id OR (r.tmdb_id IS NOT NULL AND r.kind IN ('add_movie','add_series') AND r2.tmdb_id = r.tmdb_id AND r2.kind = r.kind)) AND (r2.username ILIKE ${p} OR r2.email ILIKE ${p})))`; }
    const order = q.sort === 'oldest' ? 'min_created ASC, rep_id ASC' : 'min_created DESC, rep_id DESC';
    params.push(limit, (page - 1) * limit);
    // Regroupement par TMDB ID pour les ajouts film/série, demandes individuelles sinon.
    // Une « clé de groupe » est formée : tmdb_id::text||'_'||kind pour les ajouts avec TMDB, 'solo_'||id pour le reste.
    // Le représentant du groupe est la demande la plus ancienne (row_number = 1).
    // request_count indique combien de demandes partagent ce groupe.
    const sql = `
      WITH base AS (
        SELECT r.*, ${LINE_STATUS_SQL} AS line_status, u.username AS owner_name,
          CASE WHEN r.tmdb_id IS NOT NULL AND r.kind IN ('add_movie','add_series')
            THEN r.tmdb_id::text || '_' || r.kind
            ELSE 'solo_' || r.id::text END AS _gkey
        FROM client_requests r
        LEFT JOIN lines l ON l.id = r.line_id
        LEFT JOIN users u ON u.id = r.owner_id
        ${where}
      ),
      ranked AS (
        SELECT *,
          row_number() OVER (PARTITION BY _gkey ORDER BY created_at, id) AS _rn,
          count(*) OVER (PARTITION BY _gkey)::int AS request_count,
          min(created_at) OVER (PARTITION BY _gkey) AS min_created,
          min(id) OVER (PARTITION BY _gkey) AS rep_id
        FROM base
      ),
      deduped AS (SELECT * FROM ranked WHERE _rn = 1)
      SELECT *, count(*) OVER()::int AS _total FROM deduped
      ORDER BY ${order}
      LIMIT $${params.length - 1} OFFSET $${params.length}`;
    const rows = await many(sql, params);
    const total = rows[0]?._total ?? 0;
    for (const r of rows) { delete r._total; delete r._rn; delete r._gkey; delete r.min_created; delete r.rep_id; }
    return { rows, total, page, limit };
  });

  /** Retourne tous les demandeurs d'un groupe TMDB (pour le panneau de détail) */
  app.get('/group/:tmdb_id/:kind', { preHandler: auth }, async (req, reply) => {
    const tmdbId = Number(req.params.tmdb_id);
    const kind = req.params.kind;
    if (!Number.isInteger(tmdbId) || tmdbId <= 0 || !['add_movie', 'add_series'].includes(kind)) return reply.code(400).send({ error: 'Paramètres invalides' });
    const params = [tmdbId, kind];
    const sc = await scopeWhere(req, params);
    const rows = await many(`SELECT r.id, r.username, r.email, r.line_id, r.created_at, r.status, r.admin_note, ${LINE_STATUS_SQL} AS line_status FROM client_requests r LEFT JOIN lines l ON l.id = r.line_id WHERE r.tmdb_id=$1 AND r.kind=$2${sc} ORDER BY r.created_at`, params);
    return rows;
  });

  /** Met à jour le statut / note de tous les membres d'un groupe TMDB */
  app.put('/group/:tmdb_id/:kind', { preHandler: auth }, async (req, reply) => {
    const tmdbId = Number(req.params.tmdb_id);
    const kind = req.params.kind;
    if (!Number.isInteger(tmdbId) || tmdbId <= 0 || !['add_movie', 'add_series'].includes(kind)) return reply.code(400).send({ error: 'Paramètres invalides' });
    const b = req.body || {}; const upd = {};
    if (b.status !== undefined) { if (!STATUSES.includes(b.status)) return reply.code(400).send({ error: 'Statut invalide' }); upd.status = b.status; }
    if (b.admin_note !== undefined) upd.admin_note = b.admin_note == null ? null : String(b.admin_note).trim().slice(0, 4000) || null;
    if (!upd.status && upd.admin_note === undefined) return reply.code(400).send({ error: 'Rien à modifier' });
    const params = [tmdbId, kind]; const sc = await scopeWhere(req, params);
    const rows = await many(`${SELECT} WHERE r.tmdb_id=$1 AND r.kind=$2${sc}`, params);
    if (!rows.length) return reply.code(404).send({ error: 'Groupe introuvable' });
    let updated = 0;
    for (const r of rows) { await applyUpdate(req, r, upd); updated++; }
    return { updated, tmdb_id: tmdbId, kind };
  });


  /** Aperçu d'un e-mail (gabarit enregistré, ou sujet/corps fournis non enregistrés), sur une demande réelle ou un exemple */
  app.post('/mail-preview', { preHandler: app.requireRole('admin') }, async (req, reply) => {
    const b = req.body || {}; const key = String(b.event || 'received');
    if (key !== 'received' && !STATUSES.includes(key)) return reply.code(400).send({ error: 'Événement inconnu' });
    const request = b.request_id ? await one('SELECT * FROM client_requests WHERE id=$1', [Number(b.request_id)]) : null;
    try { return await previewRequestMail(key, { request, subject: b.subject ?? null, body: b.body ?? null }); } catch (e) { return reply.code(400).send({ error: e.message }); }
  });

  /**
   * Import depuis l'ancien site (dump MySQL .sql / .sql.gz) : table `users` (username, email, exp_date) → e-mails des lines
   * (correspondance par username, adresses @import.com ignorées), table `requests` (user_id, type, category, title, details JSON,
   * tmdb_id, poster_url, status, created_at) → demandes. Champs multipart : file, dry_run, overwrite_emails.
   */
  app.post('/import', { preHandler: app.requireRole('admin') }, async (req, reply) => {
    const parts = req.parts(); let filePath = null; const fields = {};
    fs.mkdirSync(path.join(config.dataDir, 'uploads'), { recursive: true });
    for await (const part of parts) {
      if (part.type === 'file') { filePath = path.join(config.dataDir, 'uploads', `requests-${Date.now()}.sql`); await new Promise((res, rej) => { const w = fs.createWriteStream(filePath); part.file.pipe(w).on('finish', res).on('error', rej); part.file.on('error', rej); }); }
      else fields[part.fieldname] = part.value;
    }
    if (!filePath) return reply.code(400).send({ error: 'Fichier .sql ou .sql.gz requis' });
    const truthy = (v) => v === true || v === 'true' || v === '1' || v === 'on';
    const dryRun = truthy(fields.dry_run), overwrite = truthy(fields.overwrite_emails);
    try {
      const data = await readMysqlDump(filePath, ['users', 'requests', 'demandes']);
      const users = data.users || []; const reqs = data.requests?.length ? data.requests : data.demandes || [];
      if (!users.length && !reqs.length) return reply.code(400).send({ error: 'Aucune table users / requests trouvée dans ce dump' });
      const lines = await many('SELECT id, username, email, owner_id FROM lines');
      const byName = new Map(lines.map((l) => [String(l.username).toLowerCase(), l]));
      const userById = new Map(users.map((u) => [String(u.id), u]));
      const report = { users: users.length, requests: reqs.length, emails_updated: 0, emails_skipped_import: 0, emails_kept: 0, users_unmatched: [], requests_imported: 0, requests_duplicates: 0, requests_unmatched: 0, requests_invalid: 0, dry_run: dryRun };
      // 1) e-mails
      for (const u of users) {
        if (String(u.role || 'user') !== 'user') continue;
        const l = byName.get(String(u.username || '').toLowerCase());
        if (!l) { report.users_unmatched.push(u.username); continue; }
        const email = String(u.email || '').trim().toLowerCase();
        if (!email || /@import\.com$/i.test(email) || !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) { report.emails_skipped_import++; continue; }
        if (l.email && !overwrite) { report.emails_kept++; continue; }
        if (l.email === email) { report.emails_kept++; continue; }
        if (!dryRun) await query('UPDATE lines SET email=$2 WHERE id=$1', [l.id, email]);
        l.email = email; report.emails_updated++;
      }
      // 2) demandes
      const KIND = { 'ajout|film': 'add_movie', 'ajout|serie': 'add_series', 'bug|chaine': 'bug_channel', 'bug|film': 'bug_movie', 'bug|serie': 'bug_series', 'bug|appareil': 'bug_device' };
      const STATUS = { en_attente: 'pending', demande_prise_en_charge: 'acknowledged', prise_en_charge: 'acknowledged', en_cours_de_traitement: 'in_progress', en_cours: 'in_progress', bug_regle: 'bug_fixed', traite: 'processed', ajoute: 'added', pas_encore_dispo: 'unavailable' };
      const norm = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z_]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
      for (const r of reqs) {
        const u = userById.get(String(r.user_id)); const l = u ? byName.get(String(u.username || '').toLowerCase()) : null;
        if (!l) { report.requests_unmatched++; continue; }
        const kind = KIND[`${norm(r.type).replace(/s$/, '')}|${norm(r.category).replace(/s$/, '')}`] || (norm(r.type) === 'ajout' ? 'add_movie' : norm(r.type) === 'bug' ? 'bug_device' : 'other');
        const status = STATUS[norm(r.status)] || 'pending';
        let det = {}; try { det = r.details ? JSON.parse(r.details) : {}; } catch { det = {}; }
        const title = String(r.title || det.titre || det.title || '').trim().slice(0, 255);
        if (!title && !det.description) { report.requests_invalid++; continue; }
        const created = r.created_at ? new Date(String(r.created_at).replace(' ', 'T') + (String(r.created_at).includes('T') || String(r.created_at).endsWith('Z') ? '' : 'Z')) : new Date();
        const yy = Number(det.annee || det.year || det.année); const year = yy >= 1800 && yy <= 2100 ? yy : null; const season = det.saison || det.season || null;
        const dup = await one('SELECT id FROM client_requests WHERE line_id=$1 AND kind=$2 AND title=$3 AND created_at BETWEEN $4::timestamptz - interval \'1 minute\' AND $4::timestamptz + interval \'1 minute\'', [l.id, kind, title, created]);
        if (dup) { report.requests_duplicates++; continue; }
        if (!dryRun) try { await query(`INSERT INTO client_requests (line_id, username, email, kind, title, tmdb_id, poster, year, season, episode, platform, channel_name, bug_type, description, status, owner_id, created_at, updated_at, status_changed_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$17,$17)`,
          [l.id, l.username, l.email || null, kind, title || null, Number(r.tmdb_id) || null, r.poster_url || null, year, season ? String(season).slice(0, 64) : null, det.episode ? String(det.episode).slice(0, 64) : null, det.platform || det.plateforme ? String(det.platform || det.plateforme).slice(0, 255) : null, (kind === 'bug_channel' ? (det.chaine || det.channel || title) : (det.chaine || det.channel || null)), det.bug_type || det.type_bug ? String(det.bug_type || det.type_bug).slice(0, 64) : null, det.description ? String(det.description).slice(0, 4000) : null, status, l.owner_id, created]); }
        catch (e) { report.requests_invalid++; (report.errors ||= []).length < 20 && report.errors.push(`#${r.id} ${title} : ${e.message}`); continue; }
        report.requests_imported++;
      }
      report.users_unmatched = report.users_unmatched.slice(0, 200);
      if (!dryRun) { await audit(req, 'request.import', 'client_requests', null, { requests: report.requests_imported, emails: report.emails_updated }); sysLog('panel', `Import de l'ancien espace client : ${report.requests_imported} demande(s), ${report.emails_updated} e-mail(s) de line mis à jour`); }
      return report;
    } catch (e) { return reply.code(400).send({ error: e.message }); }
    finally { try { fs.unlinkSync(filePath); } catch {} }
  });

  app.get('/count', { preHandler: auth }, async (req) => {
    const params = []; const sc = await scopeWhere(req, params);
    const r = await one(`SELECT count(*)::int AS pending FROM client_requests r WHERE r.status = 'pending'${sc}`, params);
    return { pending: r?.pending ?? 0 };
  });

  app.get('/:id', { preHandler: auth }, async (req, reply) => {
    const r = await scoped(req, req.params.id);
    if (!r) return reply.code(404).send({ error: 'Demande introuvable' });
    // Pour les ajouts avec TMDB ID : ajouter la liste des co-demandeurs
    if (r.tmdb_id && ['add_movie', 'add_series'].includes(r.kind)) {
      const params = [r.tmdb_id, r.kind]; const sc = await scopeWhere(req, params);
      r.requesters = await many(`SELECT r.id, r.username, r.email, r.line_id, r.created_at, r.status, ${LINE_STATUS_SQL} AS line_status FROM client_requests r LEFT JOIN lines l ON l.id = r.line_id WHERE r.tmdb_id=$1 AND r.kind=$2${sc} ORDER BY r.created_at`, params);
    }
    return r;
  });

  app.put('/:id', { preHandler: auth }, async (req, reply) => {
    const r = await scoped(req, req.params.id);
    if (!r) return reply.code(404).send({ error: 'Demande introuvable' });
    const b = req.body || {}; const upd = {};
    if (b.status !== undefined) { if (!STATUSES.includes(b.status)) return reply.code(400).send({ error: 'Statut invalide' }); upd.status = b.status; }
    if (b.admin_note !== undefined) upd.admin_note = b.admin_note == null ? null : String(b.admin_note).trim().slice(0, 4000) || null;
    if (upd.status === undefined && upd.admin_note === undefined) return reply.code(400).send({ error: 'Rien à modifier' });
    // Les demandes d'un même groupe TMDB sont traitées comme une seule : statut et note propagés à tous les demandeurs
    const members = await groupMembers(req, r);
    let out = null;
    for (const m of members) { const res = await applyUpdate(req, m, upd); if (m.id === r.id) out = res; }
    return { ...(out || r), request_count: members.length };
  });

  app.post('/bulk', { preHandler: auth }, async (req, reply) => {
    const list = ids(req.body?.ids); const status = req.body?.status;
    if (!list.length) return reply.code(400).send({ error: 'Aucune demande sélectionnée' });
    if (!STATUSES.includes(status)) return reply.code(400).send({ error: 'Statut invalide' });
    const params = [list]; const sc = await scopeWhere(req, params);
    const rows = await many(`${SELECT} WHERE r.id = ANY($1)${sc}`, params);
    // étendu aux membres des groupes TMDB sélectionnés (une ligne de la liste = tout son groupe)
    const seen = new Set(); const targets = [];
    for (const r of rows) for (const m of await groupMembers(req, r)) if (!seen.has(m.id)) { seen.add(m.id); targets.push(m); }
    let updated = 0;
    for (const r of targets) { if (r.status === status) continue; await applyUpdate(req, r, { status }); updated++; }
    return { updated };
  });

  app.delete('/:id', { preHandler: auth }, async (req, reply) => {
    const r = await scoped(req, req.params.id);
    if (!r) return reply.code(404).send({ error: 'Demande introuvable' });
    // ?group=1 : supprime toutes les demandes du groupe TMDB (sinon uniquement celle-ci)
    const members = String(req.query?.group || '') === '1' ? await groupMembers(req, r) : [r];
    await query('DELETE FROM client_requests WHERE id = ANY($1)', [members.map((m) => m.id)]);
    await audit(req, 'request.delete', 'client_requests', r.id, { username: r.username, kind: r.kind, title: r.title, group_ids: members.length > 1 ? members.map((m) => m.id) : undefined });
    return { ok: true, deleted: members.length };
  });

  app.post('/bulk-delete', { preHandler: auth }, async (req, reply) => {
    const list = ids(req.body?.ids);
    if (!list.length) return reply.code(400).send({ error: 'Aucune demande sélectionnée' });
    const params = [list]; const sc = await scopeWhere(req, params);
    const rows = await many(`${SELECT} WHERE r.id = ANY($1)${sc}`, params);
    const all = new Set();
    for (const r of rows) for (const m of await groupMembers(req, r)) all.add(m.id);
    const { rowCount } = await query(`DELETE FROM client_requests WHERE id = ANY($1)`, [[...all]]);
    await audit(req, 'request.delete', 'client_requests', null, { ids: list, deleted: rowCount });
    return { deleted: rowCount };
  });
}
