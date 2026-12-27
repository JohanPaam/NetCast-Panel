// Même règle que le serveur (backend/src/lib/accessRules.js, uaRuleMatches) : sert seulement à l'essai en direct de la page Sécurité.
export function uaRuleMatches(rule, ua) {
  const p = String(rule?.pattern ?? '').trim().toLowerCase(); const u = String(ua ?? '').trim().toLowerCase();
  if (!p || !u) return false;
  return rule.mode === 'exact' ? u === p : u.includes(p);
}
