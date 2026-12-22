// E-mail (SMTP via nodemailer) : test, envoi du « Bilan » (wrapped) à une line ou à toutes, avec suivi de progression.
import { one, many, query } from '../db/pool.js';
import { redis } from '../lib/redis.js';
import { getSetting, playerPublicUrl } from '../lib/settings.js';
import { sysLog } from '../lib/logger.js';
import { config } from '../config.js';
import { decrypt } from '../lib/crypto.js';
import crypto from 'node:crypto';
import { reminderDue, uniqDays } from '../lib/clientRules.js';
import { notifyLine } from './push.js';
import { lineStats, createWrappedToken } from './watchStats.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (s) => { s = Math.round(Number(s) || 0); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); if (h >= 48) return `${Math.floor(h / 24)} j ${h % 24} h`; if (h) return `${h} h ${String(m).padStart(2, '0')}`; return `${m} min`; };

export function smtpConfigured() { return !!(getSetting('smtp_host', '') && getSetting('smtp_from', '')); }

// ------------------------------------------------------------------ configuration résolue (panel / revendeur / parent)
/** Config SMTP + gabarit du panel (table settings) */
export function panelMailConfig() {
  return {
    source: 'panel', owner_id: null,
    smtp_host: getSetting('smtp_host', ''), smtp_port: Number(getSetting('smtp_port', 587)) || 587, smtp_secure: getSetting('smtp_secure', false) === true,
    smtp_user: getSetting('smtp_user', ''), smtp_password: getSetting('smtp_password', ''), smtp_from: getSetting('smtp_from', ''), smtp_from_name: getSetting('smtp_from_name', ''),
    expiry_mail_enabled: getSetting('expiry_mail_enabled', false) === true, expiry_mail_days: getSetting('expiry_mail_days', [7, 3, 1]) || [7, 3, 1],
    expiry_mail_subject: getSetting('expiry_mail_subject', 'Votre abonnement expire dans {days} jours'), expiry_mail_body: getSetting('expiry_mail_body', ''),
    welcome_mail_subject: getSetting('welcome_mail_subject', WELCOME_DEFAULT_SUBJECT), welcome_mail_body: getSetting('welcome_mail_body', '') || WELCOME_DEFAULT_BODY,
    reset_mail_subject: getSetting('reset_mail_subject', RESET_DEFAULT_SUBJECT), reset_mail_body: getSetting('reset_mail_body', '') || RESET_DEFAULT_BODY,
  };
}
/** Config d'un revendeur à partir de users.mail_settings (mot de passe déchiffré). null si pas de smtp_host. */
export function userMailConfig(u) {
  const m = u?.mail_settings || {};
  if (!m.smtp_host) return null;
  let pass = '';
  if (m.smtp_password) { try { pass = decrypt(m.smtp_password) || ''; } catch { pass = ''; } }
  const port = Number(m.smtp_port) || 587;
  const panel = panelMailConfig();
  return {
    source: 'reseller', owner_id: u.id, owner_name: u.username,
    smtp_host: String(m.smtp_host), smtp_port: port, smtp_secure: m.smtp_secure === true, smtp_user: m.smtp_user || '', smtp_password: pass,
    smtp_from: m.smtp_from || '', smtp_from_name: m.smtp_from_name || '',
    expiry_mail_enabled: m.expiry_mail_enabled === true,
    expiry_mail_days: Array.isArray(m.expiry_mail_days) && m.expiry_mail_days.length ? m.expiry_mail_days : panel.expiry_mail_days,
    expiry_mail_subject: m.expiry_mail_subject || panel.expiry_mail_subject, expiry_mail_body: m.expiry_mail_body || panel.expiry_mail_body,
    welcome_mail_subject: m.welcome_mail_subject || panel.welcome_mail_subject, welcome_mail_body: m.welcome_mail_body || panel.welcome_mail_body,
    reset_mail_subject: m.reset_mail_subject || panel.reset_mail_subject, reset_mail_body: m.reset_mail_body || panel.reset_mail_body,
  };
}
/**
 * Résout la configuration à utiliser pour les e-mails d'une line : celle du propriétaire (lines.owner_id) s'il a un SMTP,
 * sinon celle de son parent (sous-revendeur → revendeur), sinon celle du panel.
 */
export async function resolveMailConfig(ownerId) {
  if (ownerId) {
    const u = await one('SELECT id, username, role, parent_id, mail_settings FROM users WHERE id=$1', [ownerId]).catch(() => null);
    if (u) {
      const own = userMailConfig(u); if (own) return own;
      // sans SMTP propre : le serveur d'envoi du parent / du panel, mais les GABARITS personnalisés du revendeur restent appliqués
      let base = null;
      if (u.parent_id) { const p = await one('SELECT id, username, role, parent_id, mail_settings FROM users WHERE id=$1', [u.parent_id]).catch(() => null); const pc = userMailConfig(p); if (pc) base = { ...pc, source: 'parent' }; }
      return overlayTemplates(base || panelMailConfig(), u.mail_settings);
    }
  }
  return panelMailConfig();
}
const TEMPLATE_KEYS = ['expiry_mail_subject', 'expiry_mail_body', 'welcome_mail_subject', 'welcome_mail_body', 'reset_mail_subject', 'reset_mail_body'];
function overlayTemplates(cfg, m) { const o = { ...cfg }; for (const k of TEMPLATE_KEYS) if (m && typeof m[k] === 'string' && m[k].trim()) o[k] = m[k]; return o; }

// nodemailer chargé à la demande : un module manquant (edge sans npm install) ne doit jamais empêcher le service de démarrer
let nodemailer = null;
async function loadMailer() { if (!nodemailer) { try { nodemailer = (await import('nodemailer')).default; } catch (e) { throw new Error(`nodemailer indisponible (npm install) : ${e.message}`); } } return nodemailer; }
async function transporter(cfg = null) {
  cfg = cfg || panelMailConfig();
  if (!cfg.smtp_host || !cfg.smtp_from) throw new Error(cfg.source === 'panel' ? 'SMTP non configuré (Paramètres → E-mail)' : 'SMTP du revendeur incomplet (hôte et expéditeur requis)');
  const nodemailer = await loadMailer();
  const port = Number(cfg.smtp_port) || 587;
  return nodemailer.createTransport({
    host: cfg.smtp_host, port, secure: cfg.smtp_secure === true || port === 465,
    auth: cfg.smtp_user ? { user: cfg.smtp_user, pass: cfg.smtp_password || '' } : undefined, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000,
    tls: { rejectUnauthorized: false },
  });
}
const from = (cfg = null) => { cfg = cfg || panelMailConfig(); const name = cfg.smtp_from_name || getSetting('panel_name', 'NetCast'); return `"${String(name).replace(/"/g, '')}" <${cfg.smtp_from}>`; };

/** Envoi : `config` = configuration déjà résolue, sinon `ownerId` (revendeur propriétaire) → resolveMailConfig, sinon panel */
export async function sendMail({ to, subject, html, text, ownerId = null, config: cfg = null }) {
  cfg = cfg || (ownerId ? await resolveMailConfig(ownerId) : panelMailConfig());
  const t = await transporter(cfg);
  const dest = Array.isArray(to) ? to.join(', ') : String(to);
  try {
    // copies (Paramètres → E-mail) : ajoutées à TOUS les envois du panel, pour vérifier qu'un e-mail est bien parti
    const copies = (k) => { const l = String(getSetting(k, '') || '').split(/[,;\s]+/).filter((x) => /^[^@\s]+@[^@\s]+$/.test(x)); return l.length ? l : undefined; };
    const info = await t.sendMail({ from: from(cfg), to, cc: copies('mail_cc'), bcc: copies('mail_bcc'), subject, html, text: text || html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() });
    // trace de chaque envoi (Logs → mail) : qui, quoi, pourquoi — pour retrouver l'origine d'un e-mail inattendu
    sysLog('mail', `E-mail envoyé à ${dest} : « ${subject} » (expéditeur ${cfg.smtp_from}${cfg.source && cfg.source !== 'panel' ? `, SMTP ${cfg.source}` : ''}, id ${info.messageId || '?'})`, { meta: { to: dest, subject } });
    return { ok: true, id: info.messageId, accepted: info.accepted, source: cfg.source };
  } catch (e) { sysLog('mail', `E-mail NON envoyé à ${dest} : « ${subject} » — ${e.message}`, { level: 'error', meta: { to: dest, subject } }); throw e; }
}
export async function testSmtp(to, { config: cfg = null } = {}) {
  const panel = getSetting('panel_name', 'NetCast');
  return sendMail({ to, subject: `${panel} — test SMTP`, html: `<p>Ceci est un e-mail de test envoyé par <b>${esc(panel)}</b>. La configuration SMTP fonctionne.</p>`, config: cfg });
}

export const WRAPPED_DEFAULT_SUBJECT = 'Votre Bilan {year} sur {panel}';
export const WRAPPED_DEFAULT_BODY = '<p>Bonjour {username}, voici le résumé de votre année {year} sur {panel}.</p>';
/** Données d'exemple pour l'aperçu et le test du gabarit (Paramètres → E-mail → Composer l'e-mail du Bilan) */
export const WRAPPED_SAMPLE = { total_seconds: 412 * 3600, rank: { position: 10, ranked: true }, top_channels: [{ id: 1, name: 'Chaîne Sport', seconds: 96 * 3600 }], top_movies: [{ id: 1, name: 'Film exemple', launches: 3 }], top_series: [{ id: 1, name: 'Série exemple', launches: 24 }], channels_watched: 48, movies_launched: 37, series_launched: 112, active_days: 201 };
/**
 * Gabarit e-mail du Bilan : message composé dans les paramètres + quelques chiffres + bouton vers la page « story » (tableaux, styles inline).
 * Mode sombre des téléphones (3.10.0) : l'e-mail se déclare « sombre uniquement » (color-scheme) pour que les clients mail ne réinversent pas ses couleurs ;
 * chaque fond a une couleur unie de repli (bgcolor) quand le dégradé est retiré, et le bouton est coloré (un bouton blanc était inversé en noir).
 */
export function wrappedEmailHtml(d, { username, panel, year, url, body = null }) {
  const c0 = d.top_channels?.[0], m0 = d.top_movies?.[0], s0 = d.top_series?.[0];
  const vars = { username: esc(username), panel: esc(panel), year: esc(year), hours: esc(fmt(d.total_seconds)) };
  const msg = renderTemplate(body ?? getSetting('wrapped_mail_body', '') ?? '', vars) || renderTemplate(WRAPPED_DEFAULT_BODY, vars);
  const tile = (v, l) => `<td style="padding:6px"><div style="background-color:#15162b;border-radius:14px;padding:16px;text-align:left"><div style="font-size:24px;font-weight:800;color:#ffffff">${esc(v)}</div><div style="font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#a5a8c5;margin-top:2px">${esc(l)}</div></div></td>`;
  const row = (label, name, img, poster) => `<tr><td style="padding:10px 0;border-top:1px solid #2c2d5a"><table role="presentation" cellpadding="0" cellspacing="0"><tr>${img ? `<td style="padding-right:12px"><img src="${esc(img)}" width="${poster ? 40 : 56}" height="${poster ? 58 : 36}" style="display:block;border-radius:8px;object-fit:${poster ? 'cover' : 'contain'};background-color:#000000" alt=""></td>` : ''}<td><div style="font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#a5a8c5">${esc(label)}</div><div style="font-size:17px;font-weight:700;color:#ffffff">${esc(name)}</div></td></tr></table></td></tr>`;
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><meta name="supported-color-schemes" content="dark">
<style>:root{color-scheme:dark;supported-color-schemes:dark}a{color:#b7a6ff}@media (max-width:480px){.wr-card{padding:26px 16px!important}.wr-big{font-size:46px!important}.wr-h1{font-size:26px!important}}</style></head>
<body bgcolor="#07070f" style="margin:0;background-color:#07070f;font-family:Inter,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#e6e7f2">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#07070f" style="background-color:#07070f"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#141433" class="wr-card" style="max-width:560px;background-color:#141433;background-image:linear-gradient(160deg,#1b1340,#0b1d33);border-radius:22px;padding:34px 28px">
  <tr><td style="text-align:center">
    <div style="font-size:11px;letter-spacing:.2em;text-transform:uppercase;color:#a5a8c5;font-weight:700">${esc(panel)} · Bilan ${esc(year)}</div>
    <h1 class="wr-h1" style="font-size:32px;line-height:1.1;margin:14px 0 6px;color:#ffffff;font-weight:800">Votre année en ${esc(panel)}</h1>
    <div style="color:#a5a8c5;font-size:15px">${esc(username)}</div>
    <div style="color:#d6d8ee;font-size:15px;line-height:1.5;margin-top:14px">${msg}</div>
    <div class="wr-big" style="font-size:64px;font-weight:900;color:#ffffff;letter-spacing:-.03em;margin:22px 0 4px">${esc(fmt(d.total_seconds))}</div>
    <div style="color:#a5a8c5;font-size:14px">passées devant l'écran en ${esc(year)}${d.rank?.ranked ? ` · n°${d.rank.position} du classement` : ''}</div>
  </td></tr>
  <tr><td style="padding-top:22px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">
    ${c0 ? row('Chaîne préférée', `${c0.name || '#' + c0.id} · ${fmt(c0.seconds)}`, c0.logo) : ''}
    ${m0 ? row('Film le plus lancé', `${m0.name || '#' + m0.id}${m0.launches > 1 ? ` · ${m0.launches} fois` : ''}`, m0.poster, true) : ''}
    ${s0 ? row('Série la plus suivie', `${s0.name || '#' + s0.id} · ${s0.launches} épisode${s0.launches > 1 ? 's' : ''}`, s0.poster, true) : ''}
  </table></td></tr>
  <tr><td style="padding-top:14px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${tile(d.channels_watched, 'chaînes')}${tile(d.movies_launched, 'films lancés')}</tr><tr>${tile(d.series_launched, 'épisodes')}${tile(d.active_days, 'jours actifs')}</tr></table></td></tr>
  <tr><td style="text-align:center;padding-top:26px">
    <a href="${esc(url)}" style="display:inline-block;background-color:#6d4aff;color:#ffffff;font-weight:800;text-decoration:none;padding:14px 26px;border-radius:999px;font-size:15px">Voir mon Bilan complet →</a>
    <div style="color:#8f93b8;font-size:12px;margin-top:14px">Lien personnel, valable ${esc(getSetting('wrapped_link_days', 60))} jours. Vous pouvez le partager.</div>
  </td></tr>
</table>
<div style="color:#8f93b8;font-size:11px;margin-top:18px">Vous recevez cet e-mail car vous êtes abonné à ${esc(panel)}.</div>
</td></tr></table></body></html>`;
}

export const wrappedSubject = (year, panel, tpl = null) => String(tpl || getSetting('wrapped_mail_subject', '') || WRAPPED_DEFAULT_SUBJECT).replace(/\{year\}/g, year).replace(/\{panel\}/g, panel);
const subjectFor = (year, panel) => wrappedSubject(year, panel);

/** Envoie le Bilan d'une line à son e-mail (ou à `to`) */
export async function sendWrappedToLine(lineId, { year, to = null, base = null } = {}) {
  const line = await one('SELECT id, username, email, is_restreamer FROM lines WHERE id=$1', [lineId]);
  if (!line) throw new Error('Line introuvable');
  const dest = to || line.email;
  if (!dest) throw new Error('Cette line n\'a pas d\'adresse e-mail');
  if (line.is_restreamer) throw new Error('Les lines restreamer n\'ont pas de Bilan');
  year = Number(year) || new Date().getFullYear();
  const panel = getSetting('panel_name', 'NetCast');
  const data = await lineStats(line.id, { year, top: 5 });
  const t = await createWrappedToken(line.id, { year });
  const { playerPublicUrl } = await import('../lib/settings.js');
  const url = `${String(base || await playerPublicUrl()).replace(/\/$/, '')}/wrapped/${t.token}?year=${year}`;
  const r = await sendMail({ to: dest, subject: subjectFor(year, panel), html: wrappedEmailHtml(data, { username: line.username, panel, year, url }) });
  await query('UPDATE lines SET wrapped_sent_at = now() WHERE id=$1', [line.id]).catch(() => {});
  return { ...r, to: dest, url };
}

/** Envoi en masse (arrière-plan) : toutes les lines avec e-mail (non restreamer), scope revendeur optionnel. Progression dans Redis. */
const JOB = 'wrapped:mailjob';
export async function sendWrappedToAll({ year, ownerIds = null, onlyActive = true, base = null, lineIds = null } = {}) {
  if (await redis.get(JOB)) { const j = JSON.parse(await redis.get(JOB)); if (j.running) throw new Error('Un envoi est déjà en cours'); }
  const params = []; const where = ['email IS NOT NULL', "email <> ''", 'is_restreamer = false'];
  if (onlyActive) where.push('enabled = true', '(exp_date IS NULL OR exp_date > now())');
  if (ownerIds?.length) { params.push(ownerIds.map(Number)); where.push(`owner_id = ANY($${params.length})`); }
  if (lineIds?.length) { params.push(lineIds.map(Number)); where.push(`id = ANY($${params.length})`); }
  const rows = await many(`SELECT id, username, email FROM lines WHERE ${where.join(' AND ')} ORDER BY id`, params);
  const job = { running: true, total: rows.length, sent: 0, failed: 0, started_at: Date.now(), year, errors: [] };
  await redis.set(JOB, JSON.stringify(job), 'EX', 6 * 3600);
  (async () => {
    for (const l of rows) {
      try { await sendWrappedToLine(l.id, { year, base }); job.sent++; }
      catch (e) { job.failed++; if (job.errors.length < 20) job.errors.push(`${l.username} : ${e.message}`); }
      await redis.set(JOB, JSON.stringify(job), 'EX', 6 * 3600);
      await new Promise((r) => setTimeout(r, 400)); // ménage le serveur SMTP
    }
    job.running = false; job.finished_at = Date.now();
    await redis.set(JOB, JSON.stringify(job), 'EX', 6 * 3600);
    sysLog('panel', `Bilan ${year} envoyé par e-mail : ${job.sent} OK, ${job.failed} échec(s) sur ${job.total}`);
  })().catch(() => {});
  return job;
}
export async function wrappedMailJob() { const raw = await redis.get(JOB); return raw ? JSON.parse(raw) : null; }

// ------------------------------------------------------------------ rappels d'expiration
const fmtDateFr = (d) => new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
export function renderTemplate(tpl, vars) { return String(tpl || '').replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m)); }
/** Variables du gabarit ; `cfg` = configuration résolue (contact = expéditeur résolu), sinon celle du panel */
export function expiryVars(line, days, cfg = null) {
  const panel = getSetting('panel_name', 'NetCast');
  // 3.21.0 — {name}, {renew_url} (lien de renouvellement de l'espace client) et {days_text} (« dans 3 jours », « demain », « aujourd'hui »)
  const days_text = days <= 0 ? 'aujourd\'hui' : days === 1 ? 'demain' : `dans ${days} jours`;
  return { panel, username: line.username, name: line.username, renew_url: String(getSetting('client_portal_renew_url', '') || ''), days_text, email: line.email || '', exp_date: line.exp_date ? fmtDateFr(line.exp_date) : '', days, contact: cfg ? cfg.smtp_from || '' : getSetting('smtp_from', ''), max_connections: line.max_connections || 1 };
}
export const escapeHtml = esc;
/**
 * Cadre HTML commun des e-mails « clair » (rappels d'expiration, espace client) : en-tête = nom du panel, corps HTML fourni,
 * pied de page (HTML déjà échappé par l'appelant ; vide = pas de pied de page).
 */
export function mailFrame(panel, bodyHtml, footer = '') {
  return `<!doctype html><html lang="fr"><body style="margin:0;background:#f4f5fb;font-family:Inter,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1b1d2e">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:18px;padding:30px 28px;border:1px solid #e6e7f2">
  <tr><td style="font-size:11px;letter-spacing:.2em;text-transform:uppercase;color:#7f83a8;font-weight:700;padding-bottom:14px">${esc(panel)}</td></tr>
  <tr><td style="font-size:15px;line-height:1.55">${bodyHtml}</td></tr>
${footer ? `  <tr><td style="padding-top:22px;border-top:1px solid #eceef6;margin-top:20px;font-size:12px;color:#7f83a8">${footer}</td></tr>\n` : ''}</table></td></tr></table></body></html>`;
}
/** Gabarit HTML complet (cadre + corps saisi dans les paramètres, ou celui de la config résolue `config`) */
export function expiryEmailHtml(line, days, { body: bodyTpl = null, config: cfg = null, extra = null } = {}) {
  const v = { ...expiryVars(line, days, cfg), ...(extra || {}) };
  // sécurité : les valeurs issues de la line (username, e-mail, contact…) sont échappées dans le corps HTML (XSS stockée par e-mail)
  const safe = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === 'string' ? esc(x) : x]));
  // le jour de l'expiration (0 jour restant) : gabarit dédié s'il existe
  const body = renderTemplate(bodyTpl ?? ((days <= 0 && getSetting('expiry_mail_body_0', '')) || (cfg ? cfg.expiry_mail_body : getSetting('expiry_mail_body', ''))), safe);
  const unsub = v.unsubscribe_url ? ` · <a href="${esc(v.unsubscribe_url)}" style="color:#7f83a8">Ne plus recevoir ces rappels</a>` : '';
  return mailFrame(v.panel, body, `Abonnement : ${esc(v.username)} · expiration le ${esc(v.exp_date)}${unsub}`);
}
/** Envoi du rappel : SMTP + gabarit résolus via line.owner_id (revendeur → parent → panel), sauf `config` fourni */
export async function sendExpiryMail(line, days, { to = null, config: cfg = null } = {}) {
  const dest = to || line.email; if (!dest) throw new Error('Pas d\'adresse e-mail');
  cfg = cfg || await resolveMailConfig(line.owner_id);
  // 3.21.0 — lien de renouvellement (réglage de l'espace client, sinon l'espace client) et lien de désinscription signé (vraie line seulement)
  const portal = line.id ? await import('./clientMail.js').then((m) => m.portalUrl()).catch(() => '') : '';
  const extra = { renew_url: String(getSetting('client_portal_renew_url', '') || '') || portal };
  if (line.id && portal) extra.unsubscribe_url = `${portal.replace(/\/client\/?$/, '').replace(/\/$/, '')}/client/api/unsubscribe/${line.id}/${unsubSig(line.id)}`;
  const subject = renderTemplate((days <= 0 && getSetting('expiry_mail_subject_0', '')) || cfg.expiry_mail_subject || 'Votre abonnement expire dans {days} jours', { ...expiryVars(line, days, cfg), ...extra });
  return sendMail({ to: dest, subject, html: expiryEmailHtml(line, days, { config: cfg, extra }), config: cfg });
}// ------------------------------------------------------------------ e-mail de réinitialisation du mot de passe (espace client)
export const RESET_DEFAULT_SUBJECT = '{panel} — réinitialisation de votre mot de passe';
export const RESET_DEFAULT_BODY = `<p>Bonjour,</p>
<p>Une réinitialisation du mot de passe de votre compte <b>{username}</b> a été demandée depuis l'espace client {panel}.</p>
<p><a href="{reset_url}" style="display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;padding:10px 18px;border-radius:10px;font-weight:600">Choisir un nouveau mot de passe</a></p>
<p>Ce lien est valable <b>{expires_min} minutes</b>. Si vous n'êtes pas à l'origine de cette demande, ignorez simplement cet e-mail : votre mot de passe reste inchangé.</p>
<p>Besoin d'aide ? {contact}</p>`;
export async function resetVars(line, resetUrl, expiresMin, cfg = null) {
  const panel = getSetting('panel_name', 'NetCast');
  return { panel, username: line.username || '', email: line.email || '', reset_url: resetUrl, expires_min: expiresMin, contact: cfg ? cfg.smtp_from || '' : getSetting('smtp_from', '') };
}
export async function resetEmailHtml(line, resetUrl, expiresMin, { subject: subjTpl = null, body: bodyTpl = null, config: cfg = null } = {}) {
  cfg = cfg || panelMailConfig();
  const v = await resetVars(line, resetUrl, expiresMin, cfg);
  const safe = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === 'string' ? esc(x) : x]));
  return { subject: renderTemplate(subjTpl ?? cfg.reset_mail_subject ?? RESET_DEFAULT_SUBJECT, v), html: mailFrame(v.panel, renderTemplate(bodyTpl ?? cfg.reset_mail_body ?? RESET_DEFAULT_BODY, safe), `Compte : ${esc(v.username)}`), vars: v };
}
export async function sendResetMail(line, resetUrl, expiresMin, { to = null, config: cfg = null } = {}) {
  const dest = to || line.email; if (!dest) throw new Error('Pas d\'adresse e-mail');
  cfg = cfg || await resolveMailConfig(line.owner_id);
  const { subject, html } = await resetEmailHtml(line, resetUrl, expiresMin, { config: cfg });
  return sendMail({ to: dest, subject, html, config: cfg });
}

// ------------------------------------------------------------------ e-mail de création de compte (bienvenue)
export const WELCOME_DEFAULT_SUBJECT = 'Bienvenue sur {panel} — vos identifiants';
export const WELCOME_DEFAULT_BODY = `<p>Bonjour,</p>
<p>Votre compte <b>{panel}</b> est prêt. Voici vos identifiants :</p>
<p>Identifiant : <b>{username}</b><br>Mot de passe : <b>{password}</b><br>Serveur : <b>{server_url}</b><br>Connexions simultanées : <b>{max_connections}</b><br>Expiration : <b>{exp_date}</b></p>
<p>Lien M3U : <a href="{m3u_url}">{m3u_url}</a></p>
<p>Espace client (suivi, demandes, lecteur web) : <a href="{client_url}">{client_url}</a></p>
<p>Besoin d'aide ? Écrivez-nous : {contact}</p>`;
/** Variables du gabarit de bienvenue : identifiants en clair (envoyés une seule fois, à la création) + URLs utiles */
export async function welcomeVars(line, cfg = null) {
  const panel = getSetting('panel_name', 'NetCast');
  const base = await playerPublicUrl().catch(() => config.publicUrl || '');
  const cd = String(getSetting('client_portal_domain', '') || '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const client_url = getSetting('client_portal_enabled', false) === true ? (cd ? `https://${cd}/` : `${base}/client/`) : '';
  const u = encodeURIComponent(line.username || ''), pw = encodeURIComponent(line.password || '');
  return { panel, username: line.username || '', password: line.password || '', email: line.email || '', exp_date: line.exp_date ? fmtDateFr(line.exp_date) : 'illimitée', max_connections: line.max_connections || 1,
    contact: cfg ? cfg.smtp_from || '' : getSetting('smtp_from', ''), server_url: base, m3u_url: `${base}/get.php?username=${u}&password=${pw}&type=m3u_plus&output=ts`, epg_url: `${base}/xmltv.php?username=${u}&password=${pw}`, client_url };
}
export async function welcomeEmailHtml(line, { subject: subjTpl = null, body: bodyTpl = null, config: cfg = null } = {}) {
  cfg = cfg || panelMailConfig();
  const v = await welcomeVars(line, cfg);
  const safe = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === 'string' ? esc(x) : x]));
  const subject = renderTemplate(subjTpl ?? cfg.welcome_mail_subject ?? WELCOME_DEFAULT_SUBJECT, v);
  const html = mailFrame(v.panel, renderTemplate(bodyTpl ?? cfg.welcome_mail_body ?? WELCOME_DEFAULT_BODY, safe), `Compte : ${esc(v.username)}${v.exp_date ? ` · expiration le ${esc(v.exp_date)}` : ''}`);
  return { subject, html, vars: v };
}
/** Envoi de l'e-mail de création : SMTP + gabarit résolus via line.owner_id (revendeur → parent → panel) */
export async function sendWelcomeMail(line, { to = null, config: cfg = null } = {}) {
  const dest = to || line.email; if (!dest) throw new Error('Pas d\'adresse e-mail');
  cfg = cfg || await resolveMailConfig(line.owner_id);
  const { subject, html } = await welcomeEmailHtml(line, { config: cfg });
  return sendMail({ to: dest, subject, html, config: cfg });
}
/** Signature du lien de désinscription des rappels (utilisable sans être connecté, propre à chaque line) */
export const unsubSig = (lineId) => crypto.createHmac('sha256', config.jwt.secret).update(`unsub-expiry:${lineId}`).digest('hex').slice(0, 32);

/** Lines à examiner : fin dans <= maxDays jours, ou passée depuis moins d'un jour ; avec les paliers déjà envoyés pour leur date de fin actuelle */
async function reminderRows(maxDays, ownerIds = null) {
  const params = [String(maxDays)]; let scope = ''; if (ownerIds) { params.push(ownerIds); scope = ' AND l.owner_id = ANY($2)'; }
  return many(`SELECT l.*, COALESCE((SELECT array_agg(r.tier) FROM line_reminder_log r WHERE r.line_id = l.id AND r.exp_date = l.exp_date AND r.ok), '{}') AS reminders_sent
      FROM lines l WHERE l.enabled AND l.email IS NOT NULL AND l.email <> '' AND l.exp_date IS NOT NULL
       AND l.exp_date > now() - interval '1 day' AND l.exp_date <= now() + ($1 || ' days')::interval${scope} ORDER BY l.exp_date`, params);
}
/**
 * Toutes les 6 h : rappel d'expiration par e-mail (et notification push sur les appareils du client) aux lines dont la fin approche.
 * Quel rappel pour quelle line : reminderDue (lib/clientRules.js) — un seul envoi par palier et par date de fin, le jour de l'expiration
 * compris ; un renouvellement change la date de fin, donc remet les paliers à zéro ; essais exclus sauf réglage ; client désinscrit exclu.
 * 1) réglage global du panel (toutes les lines, SMTP / gabarit résolus par propriétaire) ;
 * 2) revendeurs ayant activé leurs propres rappels (expiry_mail_enabled dans mail_settings) avec leurs propres paliers, pour leurs lines
 *    et celles de leurs sous-revendeurs sans config propre.
 * Envoi étalé (300 ms entre deux). Un envoi échoué est noté dans line_reminder_log et retenté au passage suivant, sans doublon.
 */
export async function sendExpiryReminders() {
  let sent = 0, failed = 0, skipped = null;
  const done = new Set(); // lines traitées dans cette passe
  const dayOf = getSetting('expiry_mail_day_of', true) !== false, trials = getSetting('expiry_mail_trials', false) === true, push = getSetting('expiry_push_enabled', true) !== false;
  const run = async (days, rows, cfg) => {
    for (const l of rows) {
      if (done.has(l.id)) continue;
      const due = reminderDue(l, { days, dayOf, trials, sent: l.reminders_sent || [], optOut: l.mail_prefs?.expiry === false });
      if (!due) continue;
      let useCfg = cfg;
      if (!useCfg) { useCfg = await resolveMailConfig(l.owner_id); if (useCfg.source === 'panel' && !smtpConfigured()) continue; } // panel sans SMTP : on n'insiste pas
      done.add(l.id);
      let ok = true, error = null, pushed = 0;
      try { await sendExpiryMail(l, due.days_left, { config: useCfg }); sent++; }
      catch (e) { ok = false; error = String(e.message || e).slice(0, 300); failed++; sysLog('panel', `Rappel d'expiration ${l.username} : ${e.message}`, { level: 'warn' }); }
      // notification sur les appareils du client, seulement avec un e-mail parti (un envoi retenté ne renotifie pas)
      if (ok && push) pushed = await notifyLine(l.id, { title: getSetting('panel_name', 'Abonnement'), body: due.tier === 0 ? 'Votre abonnement expire aujourd\'hui.' : `Votre abonnement expire ${due.days_left === 1 ? 'demain' : `dans ${due.days_left} jours`}.`, url: '/client/', tag: 'expiry' }).catch(() => 0);
      await query(`INSERT INTO line_reminder_log (line_id, tier, exp_date, ok, push, error) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (line_id, tier, exp_date) DO UPDATE SET ok = EXCLUDED.ok, push = EXCLUDED.push, error = EXCLUDED.error, attempts = line_reminder_log.attempts + 1, sent_at = now()`, [l.id, due.tier, l.exp_date, ok, pushed, error]);
      if (ok) await query(`INSERT INTO line_mail_log (line_id, kind) VALUES ($1,$2) ON CONFLICT (line_id, kind) DO UPDATE SET sent_at = now()`, [l.id, `expiry-${due.tier}`]); // « dernier rappel » de la fiche de la line
      await new Promise((r) => setTimeout(r, 300));
    }
  };
  // 1) global
  if (getSetting('expiry_mail_enabled', false) === true) {
    const days = uniqDays(getSetting('expiry_mail_days', [7, 3, 1]));
    await run(days, await reminderRows(Math.max(1, ...days)), null);
  } else skipped = 'disabled';
  // 2) revendeurs avec rappels propres
  const resellers = await many(`SELECT id, username, role, parent_id, mail_settings FROM users WHERE role IN ('reseller','subreseller') AND status = 'active'
    AND (mail_settings->>'expiry_mail_enabled') = 'true' AND coalesce(mail_settings->>'smtp_host','') <> '' ORDER BY id`).catch(() => []);
  for (const u of resellers) {
    const cfg = userMailConfig(u); if (!cfg || !cfg.smtp_from) continue;
    // ses lines + celles de ses sous-revendeurs n'ayant pas leur propre SMTP (ils héritent de la config du parent)
    const kids = await many(`SELECT id FROM users WHERE parent_id=$1 AND coalesce(mail_settings->>'smtp_host','') = ''`, [u.id]);
    const owners = [u.id, ...kids.map((k) => k.id)];
    const days = uniqDays(cfg.expiry_mail_days);
    await run(days, await reminderRows(Math.max(1, ...days), owners), cfg);
    if (skipped) skipped = null;
  }
  if (skipped && !resellers.length && !smtpConfigured()) return { sent: 0, skipped };
  if (sent || failed) sysLog('panel', `Rappels d'expiration : ${sent} e-mail(s) envoyé(s)${failed ? `, ${failed} échec(s)` : ''}`);
  return { sent, failed, ...(skipped ? { skipped } : {}) };
}

