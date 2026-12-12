/**
 * Serveurs à afficher pour un flux (page Streams) : uniquement ceux qui existent encore ET qui sont
 * sélectionnés pour ce flux ou en train de le diffuser. Un serveur supprimé n'apparaît jamais.
 *  - r        : { server_ids, server_modes, relay_map }
 *  - existing : ids des serveurs de la table servers
 *  - running  : ids des serveurs qui diffusent le flux en ce moment
 *  - mainId   : id du main (flux sans serveur imposé : affiché sur le main)
 * Renvoie { list: [{ id, m (source du relais, 0 = source directe), mode }], extra: [ids diffuseurs non sélectionnés] }.
 */
export function streamServers(r, existing, running = [], mainId = 0) {
  const ok = new Set(existing.map(Number));
  const modes = r.server_modes || {};
  const selected = Object.keys(modes).length ? Object.keys(modes).map(Number) : r.server_ids?.length ? r.server_ids.map(Number) : (mainId ? [Number(mainId)] : []);
  const list = selected.filter((id) => ok.has(id)).map((id) => { const m = Number(r.relay_map?.[String(id)] || 0); return { id, m: ok.has(m) ? m : 0, mode: modes[String(id)] }; });
  const shown = new Set(list.flatMap((x) => [x.id, x.m]));
  return { list, extra: [...new Set(running.map(Number))].filter((id) => ok.has(id) && !shown.has(id)) };
}
