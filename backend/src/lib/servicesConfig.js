// Services (v2.9.25) — UN seul réglage, `services_config`, décrit qui sert quoi :
//   client   : { server: <id>,      domains: [...], primary }   espace client (SPA) hébergé sur UN serveur, servi sur les domaines choisis
//   api      : { servers: [<id>…],  domains: [...], primary }   API & flux Xtream : un ou plusieurs serveurs, domaines choisis
//   panel    : {                    domains: [...], primary }   panel admin : toujours le main
// Un domaine non coché ne sert pas le service ; un serveur non coché ne sert pas le service.
// Les anciens réglages (client_portal_domain, admin_domain, player_public_url, domain_roles, service_hosting)
// sont DÉRIVÉS de cette configuration (jamais saisis à la main) pour que le reste du code continue de fonctionner.
import { many, one, query } from '../db/pool.js';
import { getSetting, setSetting } from './settings.js';

export const SERVICE_KEYS = ['client', 'api', 'panel'];
const low = (s) => String(s || '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0];

export function readConfig() {
  const c = getSetting('services_config', null);
  const norm = (x, withServer, withServers) => ({
    ...(withServer ? { server: Number(x?.server) || null } : {}),
    ...(withServers ? { servers: Array.isArray(x?.servers) ? x.servers.map(Number).filter(Boolean) : [] } : {}),
    domains: Array.isArray(x?.domains) ? [...new Set(x.domains.map(low).filter(Boolean))] : [],
    primary: low(x?.primary) || '',
  });
  return {
    client: norm(c?.client, true, false),
    api: norm(c?.api, false, true), panel: norm(c?.panel, false, false),
    _init: !!c,
  };
}

/** Première initialisation : déduite de l'existant (rôles des domaines, modes, réglages) pour ne rien casser à la mise à jour */
export async function bootstrapConfig() {
  if (getSetting('services_config', null)) return readConfig();
  const main = await one(`SELECT id FROM servers WHERE type='main' ORDER BY id LIMIT 1`).catch(() => null);
  const servers = await many(`SELECT id FROM servers WHERE enabled = true`).catch(() => []);
  const doms = await many(`SELECT name, kind, services, server_id FROM domains WHERE status='approved'`).catch(() => []);
  const hosting = getSetting('service_hosting', null) || {};
  const pick = (svc, kinds) => doms.filter((d) => (kinds.includes(d.kind) || (Array.isArray(d.services) && d.services.includes(svc))) && (!Array.isArray(d.services) || d.services.includes(svc))).map((d) => low(d.name));
  const c = {
    client: { server: Number(hosting.client) || main?.id || null, domains: pick('client', ['client']), primary: low(getSetting('client_portal_domain', '')) },
    api: { servers: servers.map((s) => Number(s.id)), domains: pick('api', ['any', 'xtream', 'reseller']), primary: low(getSetting('player_public_url', '')) },
    panel: { domains: pick('panel', ['admin']), primary: low(getSetting('admin_domain', '')) },
  };
  await saveConfig(c);
  return readConfig();
}

/** Valide, enregistre et dérive tous les réglages dépendants */
export async function saveConfig(next) {
  const cur = readConfig();
  const c = {};
  for (const k of SERVICE_KEYS) {
    const x = { ...cur[k], ...(next[k] || {}) };
    x.domains = [...new Set((x.domains || []).map(low).filter(Boolean))];
    x.primary = x.domains.includes(low(x.primary)) ? low(x.primary) : x.domains[0] || '';
    if (k === 'client') { x.server = Number(x.server) || null; delete x.servers; }
    else if (k === 'api') { x.servers = [...new Set((x.servers || []).map(Number).filter(Boolean))]; delete x.server; }
    else { delete x.server; delete x.servers; }
    c[k] = x;
  }
  // un domaine ne peut porter qu'UN de ces trois services (leur racine « / » est différente) : le service en cours d'enregistrement l'emporte
  const excl = ['panel', 'client']; const changed = excl.filter((k) => next[k]);
  for (const k of excl) if (!changed.includes(k)) c[k].domains = c[k].domains.filter((d) => !changed.some((o) => c[o].domains.includes(d)));
  for (const k of excl) { c[k].primary = c[k].domains.includes(c[k].primary) ? c[k].primary : c[k].domains[0] || ''; }
  await setSetting('services_config', c);
  // ---- dérivés ----
  await setSetting('domain_roles', { client: c.client.domains, admin: c.panel.domains, xtream: c.api.domains, reseller: [] });
  await setSetting('service_hosting', { client: c.client.server });
  await setSetting('client_portal_domain', c.client.primary);
  await setSetting('admin_domain', c.panel.primary);
  if (c.api.primary) {
    const d = await one(`SELECT force_https, ssl_status FROM domains WHERE lower(name)=$1`, [c.api.primary]).catch(() => null);
    await setSetting('player_public_url', `${d?.force_https ? 'https' : 'http'}://${c.api.primary}`);
  } else await setSetting('player_public_url', '');
  // colonne domains.kind (affichage / tri) : premier service servi
  await query(`UPDATE domains SET kind = CASE
      WHEN lower(name) = ANY($1) THEN 'admin' WHEN lower(name) = ANY($2) THEN 'client'
      WHEN lower(name) = ANY($3) THEN 'xtream' ELSE 'any' END,
    is_admin = (lower(name) = ANY($1)), services = NULL`,
    [c.panel.domains, c.client.domains, c.api.domains]).catch(() => {});
  return c;
}

/** Services qu'un hôte sert (liste vide = domaine connu qui ne sert rien ; null = hôte inconnu / IP → pas de restriction) */
export function servicesOfHost(host, knownHosts) {
  const h = low(host); const c = readConfig();
  const list = SERVICE_KEYS.filter((k) => c[k].domains.includes(h));
  if (!list.length && knownHosts && !knownHosts.has(h)) return null;
  return list;
}
/** Ce serveur sert-il l'API & flux Xtream ? (liste vide à l'initialisation = tous) */
export function apiServedHere(serverId) { const c = readConfig(); return !c._init || !c.api.servers.length || c.api.servers.includes(Number(serverId)); }
/** Retire un domaine supprimé de tous les services */
export async function forgetDomain(name) {
  const c = readConfig(); const h = low(name); let changed = false;
  for (const k of SERVICE_KEYS) if (c[k].domains.includes(h)) { c[k].domains = c[k].domains.filter((x) => x !== h); changed = true; }
  if (changed) await saveConfig(c);
}
/** Domaine de revendeur approuvé → sert l'API & flux (white-label) */
export async function addApiDomain(name) {
  const c = readConfig(); const h = low(name);
  if (!c.api.domains.includes(h)) { c.api.domains.push(h); await saveConfig(c); }
}
