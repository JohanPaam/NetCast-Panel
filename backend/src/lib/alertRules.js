// 3.19.0 — règles pures des alertes et de la capacité (aucun accès réseau ni base : testables seules).

/**
 * Faut-il alerter, rappeler, ou annoncer la résolution ?
 *  prev   : état gardé pour ce problème ({ since, alerted, sent }) ou null s'il n'était pas connu
 *  active : le problème est-il présent à ce contrôle
 * Une alerte par problème : rien tant qu'il n'a pas duré delayMs (à-coups ignorés), puis UNE alerte, puis un rappel au plus
 * toutes les remindMs, puis « résolu » quand il disparaît — seulement s'il avait été annoncé.
 */
export function decideAlert(prev, active, now, { delayMs = 0, remindMs = 6 * 3600e3 } = {}) {
  if (!active) return { action: prev?.alerted != null ? 'resolved' : 'none', state: null };
  const st = prev ? { ...prev } : { since: now, alerted: null, sent: null };
  if (st.alerted == null) {
    if (now - st.since < delayMs) return { action: 'none', state: st };
    st.alerted = now; st.sent = now; return { action: 'alert', state: st };
  }
  if (remindMs > 0 && now - st.sent >= remindMs) { st.sent = now; return { action: 'remind', state: st }; }
  return { action: 'none', state: st };
}

/** Plus de `max` flux qui changent d'état au même contrôle (panne de fournisseur) : un seul message qui les liste */
export function groupEvents(events, max = 5) {
  const out = [];
  for (const action of ['alert', 'remind', 'resolved']) {
    const mine = events.filter((e) => e.action === action);
    const streams = mine.filter((e) => e.type === 'stream'); const rest = mine.filter((e) => e.type !== 'stream');
    if (streams.length > max) {
      const names = streams.map((e) => e.name || e.title);
      out.push({ action, type: 'stream', title: action === 'resolved' ? `${streams.length} flux de nouveau en service` : `${streams.length} flux en panne en même temps`,
        detail: names.slice(0, 25).join(', ') + (names.length > 25 ? ` … et ${names.length - 25} autres` : '') });
    } else out.push(...streams);
    out.push(...rest);
  }
  return out;
}

/**
 * Charge d'un serveur par rapport à SES limites (0 = pas de limite). ratio = la plus chargée des deux limites.
 * state : none (aucune limite) | ok (à l'aise) | near (proche) | full (saturé). Les marges valent null sans limite : rien d'inventé.
 */
export function capacityState({ max_clients = 0, max_bandwidth_mbps = 0 } = {}, { clients = 0, net_out_bps = 0 } = {}, nearPct = 85) {
  const mc = Number(max_clients) || 0, mb = Number(max_bandwidth_mbps) || 0; const c = Number(clients) || 0, mbps = (Number(net_out_bps) || 0) / 1e6;
  const margin_clients = mc ? Math.max(0, mc - c) : null; const margin_mbps = mb ? Math.max(0, Math.round((mb - mbps) * 10) / 10) : null;
  if (!mc && !mb) return { state: 'none', ratio: null, margin_clients, margin_mbps };
  const ratio = Math.max(mc ? c / mc : 0, mb ? mbps / mb : 0);
  return { state: ratio >= 1 ? 'full' : ratio >= nearPct / 100 ? 'near' : 'ok', ratio: Math.round(ratio * 1000) / 1000, margin_clients, margin_mbps };
}

/** Disque presque plein : moins de minGb Go libres OU moins de minPct % libres */
export const diskLow = (free, total, minGb = 10, minPct = 10) => total > 0 && (free < minGb * 1024 ** 3 || (free / total) * 100 < minPct);
