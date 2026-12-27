// Règles d'accès d'une line (3.22.0) : fonctions pures, sans base ni Redis, pour être testées et utilisées telles quelles
// par le contrôle à l'ouverture (lineAuth), le balayage des connexions en cours (accessSweep) et l'outil « Tester une IP ».

/** Motif ISP / ASN nettoyé : `as14061`, `AS 14061`, ` 14061 ` → `AS14061` ; un nom d'opérateur garde son texte, sans espaces autour */
export function normIspPattern(v) {
  const s = String(v ?? '').trim().replace(/\s+/g, ' ');
  const m = /^(?:as)?\s*0*([1-9]\d{0,9})$/i.exec(s);
  return m ? `AS${m[1]}` : s;
}
/** Valeur de la liste d'autorisation : seules les formes « AS… » sont nettoyées (un nombre seul n'est pas un ASN ici : ce peut être une saisie d'IP incomplète) */
export function normAllowValue(v) {
  const s = String(v ?? '').trim();
  const m = /^as\s*0*([1-9]\d{0,9})$/i.exec(s);
  return m ? `AS${m[1]}` : s;
}

// ---------- user-agents bloqués : deux modes ----------
export const UA_MODES = ['contains', 'exact'];
export const cleanUaRule = (r) => ({ pattern: String(r?.pattern ?? '').trim(), mode: r?.mode === 'exact' ? 'exact' : 'contains' });
/** « contains » : le user-agent contient le texte ; « exact » : il lui est strictement égal. Casse ignorée, espaces de début et de fin ignorés. */
export function uaRuleMatches(rule, ua) {
  const p = String(rule?.pattern ?? '').trim().toLowerCase(); const u = String(ua ?? '').trim().toLowerCase();
  if (!p || !u) return false;
  return rule.mode === 'exact' ? u === p : u.includes(p);
}
export const uaBlockedBy = (rules, ua) => (rules || []).find((r) => uaRuleMatches(r, ua)) || null;

// ---------- ISP / ASN bloqués ----------
/** Première règle (texte) qui correspond à l'opérateur ou à l'ASN de cette IP ; null si aucune, ou si ni l'un ni l'autre n'est connu */
export function ispRuleFor(patterns, geo) {
  const name = String(geo?.isp || '').toLowerCase(); const key = geo?.asn ? `as${Number(geo.asn)}` : '';
  if (!name && !key) return null;
  for (const raw of patterns || []) {
    const p = normIspPattern(raw).toLowerCase(); if (!p) continue;
    if (key === p || (name && name.includes(p))) return normIspPattern(raw);
  }
  return null;
}
export const hasAsnRule = (patterns) => (patterns || []).some((p) => /^AS\d+$/.test(normIspPattern(p)));

/**
 * Règle ISP / ASN seule (utilisée aussi pour couper les lecteurs déjà connectés).
 * L = { isps, ispsAll } ; allowed = IP ou ASN dans la liste d'autorisation ; line = null → seules les règles « Toutes les lines » comptent.
 */
export function ispDecision(line, geo, allowed, L) {
  if (allowed) return { ok: true, allowlisted: true };
  const g = ispRuleFor(L?.ispsAll, geo);
  if (g) return { ok: false, reason: 'ISP blocked', rule: g, scope: 'all' };
  if (line && !line.blocked_isps_bypass && !line.is_restreamer) { const r = ispRuleFor(L?.isps, geo); if (r) return { ok: false, reason: 'ISP blocked', rule: r, scope: 'normal' }; }
  return { ok: true };
}

/**
 * Décision d'accès complète d'une line. ctx = { status, ip, ua, geo, allowed, inCidr(ip, cidr), lists: { uas, isps, ispsAll }, blockVpn, blockDatacenter }.
 * Renvoie { ok, reason?, rule?, scope?, allowlisted?, asn_unknown?, setIspLock? } — setIspLock : ASN à mémoriser pour une line « ISP lock » vue pour la première fois.
 */
/**
 * 3.23.0 — user-agent AUTORISÉ d'une line, deux modes comme pour les user-agents bloqués :
 *   « VLC »  → contient (comportement de toujours : les entrées existantes ne changent pas)
 *   « =VLC » → exactement égal (le « = » en tête choisit le mode, il ne fait pas partie du texte)
 */
export function allowedUaMatches(entry, ua) {
  const e = String(entry ?? '').trim();
  return e.startsWith('=') ? uaRuleMatches({ pattern: e.slice(1), mode: 'exact' }, ua) : uaRuleMatches({ pattern: e, mode: 'contains' }, ua);
}
export function accessDecision(line, ctx) {
  const { status, ip, ua = '', geo = {}, allowed = false, inCidr, lists = {}, blockVpn = true, blockDatacenter = true } = ctx;
  if (status !== 'Active') return { ok: false, reason: status };
  if (line.allowed_ips?.length && !line.allowed_ips.some((c) => inCidr(ip, c))) return { ok: false, reason: 'IP not allowed' };
  if (!line.bypass_ua) { const r = uaBlockedBy(lists.uas, ua); if (r) return { ok: false, reason: 'User-Agent blocked', rule: r.pattern, mode: r.mode }; }
  if (line.allowed_user_agents?.length && !line.allowed_user_agents.some((p) => allowedUaMatches(p, ua))) return { ok: false, reason: 'User-Agent not allowed' };
  if (line.forced_country && geo.country && geo.country !== line.forced_country) return { ok: false, reason: 'Country not allowed' };
  let setIspLock = null;
  if (line.is_isplock && geo.asn) {
    const asn = `AS${geo.asn}`;
    if (!line.isp_lock_asn) setIspLock = asn; else if (line.isp_lock_asn !== asn) return { ok: false, reason: 'ISP lock' };
  }
  const isp = ispDecision(line, geo, allowed, lists);
  if (!isp.ok) return isp;
  if (!line.blocked_isps_bypass && !line.is_restreamer && !allowed) {
    // VPN connu et hébergeur sont deux règles distinctes (3.12.0) : réglage global + autorisation par line
    if (geo.vpn) { if (blockVpn && !line.allow_vpn) return { ok: false, reason: 'VPN blocked' }; }
    else if (geo.datacenter && blockDatacenter && !line.allow_datacenter) return { ok: false, reason: 'Datacenter blocked' };
  }
  // ASN inconnu alors que des règles ASN existent : accepté comme avant, mais signalé (aucune règle ASN ne peut s'appliquer à cette IP)
  const asn_unknown = !allowed && !geo.asn && geo.asn_unknown === true && (hasAsnRule(lists.ispsAll) || hasAsnRule(lists.isps));
  return { ok: true, ...(allowed ? { allowlisted: true } : {}), ...(asn_unknown ? { asn_unknown: true } : {}), ...(setIspLock ? { setIspLock } : {}) };
}

/** Âge d'une base en jours (date AAAA-MM-JJ) ; null si la date est inconnue */
export const baseAgeDays = (date, now = Date.now()) => { const t = Date.parse(String(date || '')); return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / 86400e3)) : null; };
export const GEO_MAX_AGE_DAYS = 120;
/** Problèmes d'une fiche d'état des bases d'un serveur (geoipStatus) : liste de phrases, vide si tout va bien */
export function geoProblems(st, now = Date.now()) {
  const out = [];
  if (!st) return ['état des bases inconnu (serveur hors ligne ou pas encore à jour)'];
  if (!st.asn) out.push('base ASN absente : aucune règle ASN / ISP, VPN ou hébergeur ne peut s\'appliquer sur ce serveur');
  else { const a = baseAgeDays(st.asn_date, now); if (a != null && a > GEO_MAX_AGE_DAYS) out.push(`base ASN ancienne (${st.asn_date}, ${a} jours)`); }
  if (st.asn && !st.asn2) out.push('base ASN de complément absente : les IP inconnues de la base principale restent sans ASN');
  if (!st.country) out.push('base pays absente');
  return out;
}
