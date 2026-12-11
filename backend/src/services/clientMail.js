// Espace client : e-mails automatiques liés aux demandes (accusé de réception, changement de statut, alerte admin).
// Gabarits dans la table settings (client_mail_<received|statut>_subject / _body), variables {panel} {username} {title}
// {kind_label} {status_label} {note} {portal_url} {exp_date} {days} {contact}. SMTP résolu par le propriétaire de la line.
import { one } from '../db/pool.js';
import { getSetting, playerPublicUrl } from '../lib/settings.js';
import { sysLog } from '../lib/logger.js';
import { sendMail, renderTemplate, mailFrame, escapeHtml, resolveMailConfig, smtpConfigured } from './mailer.js';

export const KIND_LABELS = {
  add_movie: 'Ajout de film',
  add_series: 'Ajout de série',
  bug_channel: 'Bug sur une chaîne',
  bug_movie: 'Bug sur un film',
  bug_series: 'Bug sur une série',
  bug_device: 'Problème d\'appareil',
  other: 'Autre demande',
};
export const STATUS_LABELS = {
  pending: 'En attente',
  acknowledged: 'Demande prise en charge',
  in_progress: 'En cours de traitement',
  bug_fixed: 'Bug réglé',
  processed: 'Traité',
  added: 'Ajouté',
  unavailable: 'Pas encore dispo',
};
export const BUG_TYPE_LABELS = {
  loop: 'Programme en boucle',
  low_quality: 'Qualité basse',
  av: 'Bug image / son',
  restart: 'Demande redémarrage chaîne',
};
export const KINDS = Object.keys(KIND_LABELS);
export const STATUSES = Object.keys(STATUS_LABELS);

const fmtDateFr = (d) => new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
const daysLeft = (exp) => (exp ? Math.ceil((new Date(exp).getTime() - Date.now()) / 86400e3) : null);

/** URL publique de l'espace client : https://<client_portal_domain> si défini, sinon <playerPublicUrl()>/client/ */
export async function portalUrl() {
  const dom = String(getSetting('client_portal_domain', '') || '').trim().toLowerCase();
  if (dom) return `https://${dom}`;
  return `${String(await playerPublicUrl()).replace(/\/$/, '')}/client/`;
}

/** Titre lisible d'une demande (titre saisi, sinon chaîne, sinon libellé du type) */
export function requestTitle(request) {
  return String(request.title || request.channel_name || KIND_LABELS[request.kind] || 'Demande').trim();
}

/** Variables des gabarits ; `cfg` = configuration SMTP résolue (contact = expéditeur), sinon panel */
export async function requestVars(request, line, cfg = null) {
  const panel = getSetting('panel_name', 'NetCast');
  const contact = String(getSetting('client_portal_contact_email', '') || '').trim() || (cfg ? cfg.smtp_from || '' : getSetting('smtp_from', ''));
  const note = String(request.admin_note || '').trim();
  return {
    panel,
    username: escapeHtml(line?.username || request.username || ''),
    title: escapeHtml(requestTitle(request)),
    kind_label: KIND_LABELS[request.kind] || request.kind || '',
    status_label: STATUS_LABELS[request.status] || request.status || '',
    note: note ? escapeHtml(note).replace(/\r?\n/g, '<br>') : '',
    portal_url: await portalUrl(),
    exp_date: line?.exp_date ? fmtDateFr(line.exp_date) : '',
    days: line?.exp_date ? daysLeft(line.exp_date) : '',
    contact: escapeHtml(contact),
  };
}

/**
 * Envoie au client l'e-mail correspondant à `kindOrStatus` ('received' ou un statut). Ne lève pas : retourne { sent, reason? }.
 * Conditions : client_mail_enabled, gabarit (corps) non vide, adresse e-mail (demande, sinon line).
 */
/** Événements d'e-mail côté client et préférences par défaut (seul « Ajouté » actif) */
export const MAIL_EVENTS = ['received', 'acknowledged', 'in_progress', 'bug_fixed', 'processed', 'added', 'unavailable'];
export const DEFAULT_MAIL_PREFS = Object.fromEntries(MAIL_EVENTS.map((e) => [e, e === 'added']));
/** Défauts configurables dans le panel (client_mail_default_prefs = { event: bool }) : s'appliquent aux clients qui n'ont pas encore choisi */
export function defaultMailPrefs() { const d = getSetting('client_mail_default_prefs', null); const o = d && typeof d === 'object' ? d : {}; return { ...DEFAULT_MAIL_PREFS, ...Object.fromEntries(MAIL_EVENTS.filter((e) => e in o).map((e) => [e, o[e] === true])) }; }
export function mailPrefs(line) { const p = line?.mail_prefs && typeof line.mail_prefs === 'object' ? line.mail_prefs : {}; return { ...defaultMailPrefs(), ...Object.fromEntries(MAIL_EVENTS.filter((e) => e in p).map((e) => [e, p[e] === true])) }; }

export async function sendRequestMail(request, kindOrStatus, { line = null } = {}) {
  try {
    if (getSetting('client_mail_enabled', true) !== true) return { sent: false, reason: 'disabled' };
    const key = String(kindOrStatus || '').replace(/[^a-z_]/g, '');
    if (!key || (key !== 'received' && !STATUSES.includes(key))) return { sent: false, reason: 'unknown' };
    const bodyTpl = String(getSetting(`client_mail_${key}_body`, '') || '').trim();
    const subjectTpl = String(getSetting(`client_mail_${key}_subject`, '') || '').trim();
    if (!bodyTpl) return { sent: false, reason: 'empty_template' };
    if (getSetting(`client_mail_${key}_enabled`, true) === false) return { sent: false, reason: 'event_disabled' };
    line = line || (request.line_id ? await one('SELECT id, username, email, exp_date, owner_id, mail_prefs FROM lines WHERE id=$1', [request.line_id]) : null);
    if (line && !mailPrefs(line)[key]) return { sent: false, reason: 'client_pref' };
    const to = String(request.email || line?.email || '').trim();
    if (!to) return { sent: false, reason: 'no_email' };
    const cfg = await resolveMailConfig(request.owner_id ?? line?.owner_id ?? null);
    if (cfg.source === 'panel' && !smtpConfigured()) return { sent: false, reason: 'smtp' };
    const vars = await requestVars(request, line, cfg);
    const subject = renderTemplate(subjectTpl || `${vars.panel} — ${vars.status_label || 'Votre demande'}`, { ...vars, username: line?.username || request.username || '', title: requestTitle(request), note: String(request.admin_note || '') });
    const footer = `Demande n°${Number(request.id) || ''} · ${escapeHtml(vars.kind_label)} · ${escapeHtml(vars.status_label)}`;
    const html = mailFrame(vars.panel, renderTemplate(bodyTpl, vars), footer);
    const r = await sendMail({ to, subject, html, config: cfg });
    return { sent: true, to, source: r.source };
  } catch (e) {
    sysLog('panel', `Espace client : e-mail « ${kindOrStatus} » pour la demande #${request?.id ?? '?'} non envoyé : ${e.message}`, { level: 'warn', meta: { request_id: request?.id } });
    return { sent: false, reason: e.message };
  }
}

/** Alerte l'adresse admin (client_mail_admin_notify) d'une nouvelle demande. Ne lève pas. */
export async function sendAdminNotify(request, line = null) {
  try {
    const to = String(getSetting('client_mail_admin_notify', '') || '').trim();
    if (!to || getSetting('client_mail_enabled', true) !== true || !smtpConfigured()) return { sent: false };
    const panel = getSetting('panel_name', 'NetCast');
    const title = requestTitle(request);
    const rows = [
      ['Abonné', request.username || line?.username || ''],
      ['E-mail', request.email || line?.email || ''],
      ['Type', KIND_LABELS[request.kind] || request.kind],
      ['Titre', title],
      request.year ? ['Année', request.year] : null,
      request.season ? ['Saison', `${request.season}${request.episode ? ` · épisode ${request.episode}` : ''}`] : null,
      request.platform ? ['Plateforme', request.platform] : null,
      request.channel_name || request.stream_id ? ['Chaîne', `${request.channel_name || ''}${request.stream_id ? ` (#${request.stream_id})` : ''}`] : null,
      request.bug_type ? ['Problème', BUG_TYPE_LABELS[request.bug_type] || request.bug_type] : null,
      request.description ? ['Description', request.description] : null,
    ].filter(Boolean);
    const table = `<table role="presentation" cellpadding="0" cellspacing="0" style="font-size:14px">${rows.map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#7f83a8;white-space:nowrap;vertical-align:top">${escapeHtml(k)}</td><td style="padding:4px 0">${escapeHtml(v).replace(/\r?\n/g, '<br>')}</td></tr>`).join('')}</table>`;
    const adminUrl = `${String(await playerPublicUrl()).replace(/\/$/, '')}/requests`;
    const body = `<p>Nouvelle demande <b>n°${Number(request.id) || ''}</b> déposée depuis l'espace client${request.poster ? ` <img src="${escapeHtml(request.poster)}" width="60" style="display:block;border-radius:6px;margin:10px 0" alt="">` : ''}</p>${table}
<p style="margin-top:18px"><a href="${escapeHtml(adminUrl)}" style="display:inline-block;background:#1b1d2e;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">Ouvrir les demandes</a></p>`;
    await sendMail({ to, subject: `[${panel}] Nouvelle demande : ${KIND_LABELS[request.kind] || request.kind} — ${title}`, html: mailFrame(panel, body, `Espace client · ${escapeHtml(request.username || '')}`) });
    return { sent: true, to };
  } catch (e) {
    sysLog('panel', `Espace client : alerte admin pour la demande #${request?.id ?? '?'} non envoyée : ${e.message}`, { level: 'warn', meta: { request_id: request?.id } });
    return { sent: false, reason: e.message };
  }
}

/** Aperçu d'un gabarit (admin) : HTML rendu avec une demande réelle ou un exemple ; gabarit fourni = non enregistré */
export async function previewRequestMail(kindOrStatus, { request = null, subject = null, body = null } = {}) {
  const key = String(kindOrStatus || '').replace(/[^a-z_]/g, '');
  const line = request?.line_id ? await one('SELECT id, username, email, exp_date, owner_id FROM lines WHERE id=$1', [request.line_id]) : { username: 'jean.dupont', email: 'jean.dupont@example.com', exp_date: new Date(Date.now() + 40 * 86400e3), owner_id: null };
  const r = request || { id: 1234, username: line.username, kind: 'add_movie', title: 'Interstellar', year: 2014, status: key === 'received' ? 'pending' : key, admin_note: '' };
  if (key !== 'received') r.status = key;
  const cfg = await resolveMailConfig(r.owner_id ?? line?.owner_id ?? null);
  const vars = await requestVars(r, line, cfg);
  const subjectTpl = subject ?? String(getSetting(`client_mail_${key}_subject`, '') || '');
  const bodyTpl = body ?? String(getSetting(`client_mail_${key}_body`, '') || '');
  const footer = `Demande n°${Number(r.id) || ''} · ${escapeHtml(vars.kind_label)} · ${escapeHtml(vars.status_label)}`;
  return { subject: renderTemplate(subjectTpl, vars), html: mailFrame(vars.panel, renderTemplate(bodyTpl, vars), footer), to: line.email || '', enabled: !!bodyTpl.trim() && getSetting(`client_mail_${key}_enabled`, true) !== false, vars };
}

/** Webhook Discord (client_discord_webhook) : message « embed » à chaque nouvelle demande. Ne lève jamais. */
export async function sendDiscordNotify(request, line = null) {
  try {
    const url = String(getSetting('client_discord_webhook', '') || '').trim();
    if (!/^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\//.test(url)) return { sent: false };
    const { request: undici } = await import('undici');
    const panel = getSetting('panel_name', 'NetCast');
    const kind = KIND_LABELS[request.kind] || request.kind;
    const fields = [];
    if (request.year) fields.push({ name: 'Année', value: String(request.year), inline: true });
    if (request.season) fields.push({ name: 'Saison', value: String(request.season), inline: true });
    if (request.platform) fields.push({ name: 'Plateforme', value: String(request.platform).slice(0, 200), inline: true });
    if (request.channel_name) fields.push({ name: 'Chaîne', value: String(request.channel_name).slice(0, 200), inline: true });
    if (request.bug_type) fields.push({ name: 'Problème', value: BUG_TYPE_LABELS[request.bug_type] || String(request.bug_type), inline: true });
    if (request.description) fields.push({ name: 'Description', value: String(request.description).slice(0, 900) });
    const body = { username: panel, embeds: [{ title: `${kind} — ${requestTitle(request).slice(0, 200)}`, description: `Demande n°${request.id} de **${line?.username || request.username}**`, url: `${await portalUrlAdmin()}`, color: request.kind.startsWith('bug') ? 0xef4444 : 0x6366f1, fields, thumbnail: request.poster ? { url: request.poster } : undefined, timestamp: new Date(request.created_at || Date.now()).toISOString() }] };
    const res = await undici(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), headersTimeout: 10000, bodyTimeout: 10000 });
    await res.body.text().catch(() => {});
    if (res.statusCode >= 400) throw new Error(`HTTP ${res.statusCode}`);
    return { sent: true };
  } catch (e) {
    sysLog('panel', `Espace client : webhook Discord non envoyé pour la demande #${request?.id ?? '?'} : ${e.message}`, { level: 'warn' });
    return { sent: false, reason: e.message };
  }
}
async function portalUrlAdmin() { try { const { playerPublicUrl } = await import('../lib/settings.js'); return `${(await playerPublicUrl()).replace(/\/+$/, '')}/requests`; } catch { return ''; } }
