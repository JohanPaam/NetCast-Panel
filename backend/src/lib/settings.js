import { many, query } from '../db/pool.js';
import { redis } from './redis.js';

let cache = {};
let loadedAt = 0;

export async function loadSettings(force = false) {
  if (!force && Date.now() - loadedAt < 30_000) return cache;
  const rows = await many('SELECT key, value FROM settings');
  cache = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  loadedAt = Date.now();
  return cache;
}

export function getSetting(key, def) {
  return cache[key] !== undefined ? cache[key] : def;
}

export async function setSetting(key, value) {
  await query(
    `INSERT INTO settings (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, JSON.stringify(value)],
  );
  cache[key] = value;
  await redis.publish('settings:changed', key);
}

export const allSettings = () => ({ ...cache });
export const _test_set = (k, v) => { cache[k] = v; }; // tests

/** Rôles des domaines (v2.9.18) : `domain_roles` = { admin:[…], client:[…], xtream:[…] }, maintenu par /api/domains */
export const roleDomains = (kind) => { const r = cache.domain_roles; return Array.isArray(r?.[kind]) ? r[kind].map((x) => String(x).toLowerCase()) : []; };
/** Nom d'hôte de la requête (sans port, minuscules) */
export const reqHost = (req) => String(req.headers?.host || '').split(':')[0].toLowerCase();
/** Vrai si l'hôte de la requête porte ce rôle (liste `domain_roles` ou réglage principal `settingKey`) */
export function hostHasRole(req, kind, settingKey) {
  const h = reqHost(req); if (!h) return false;
  if (roleDomains(kind).includes(h)) return true;
  const p = String(getSetting(settingKey, '') || '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
  return !!p && h === p;
}

/** URL publique à donner aux lecteurs / clients (liens des lines, Bilan, Enigma2) : paramètre `player_public_url`,
 *  sinon le premier domaine du serveur main (Domaines), sinon PUBLIC_URL du .env (souvent l'IP du main). */
let _mainDomain = { v: null, at: 0 };
export async function playerPublicUrl() {
  const set = String(getSetting('player_public_url', '') || '').trim().replace(/\/$/, '');
  if (set) return /^https?:\/\//i.test(set) ? set : `http://${set}`;
  if (Date.now() - _mainDomain.at > 60000) {
    try { const { one } = await import('../db/pool.js'); const r = await one("SELECT domains, https_enabled FROM servers WHERE type='main' ORDER BY id LIMIT 1"); _mainDomain = { v: r?.domains?.[0] ? `${r.https_enabled ? 'https' : 'http'}://${r.domains[0]}` : null, at: Date.now() }; } catch { _mainDomain = { v: null, at: Date.now() }; }
  }
  const { config } = await import('../config.js');
  return (_mainDomain.v || config.publicUrl).replace(/\/$/, '');
}
