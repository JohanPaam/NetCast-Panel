// Fin de service d'un worker (3.17.0).
// Au redémarrage du service, le processus principal s'arrête et un nouveau démarre. Les lecteurs en cours (.ts, replay, films)
// sont tenus par les workers de l'ancienne version : au lieu d'être coupés, ces workers cessent d'accepter, finissent de servir
// leurs lecteurs, puis s'arrêtent au dernier parti — ou après `maxMs`, en coupant ceux qui restent.

/** Suit les connexions ouvertes d'un serveur HTTP dans `set` (à appeler dès l'écoute). */
export function trackSockets(server, set) {
  server.on('connection', (s) => { set.add(s); s.once('close', () => set.delete(s)); });
}

/**
 * Lance la fin de service. `servers` : serveurs HTTP à fermer ; `sockets` : ensemble tenu par trackSockets ;
 * `closeExtra` : ferme ce qui n'est pas un lecteur (WebSocket) ; `exit(reason, cut)` : appelé une seule fois, à la fin.
 */
export function startDrain({ servers, sockets, maxMs, closeExtra = null, log = () => {}, exit, tickMs = 1000, graceTicks = 5 }) {
  for (const s of servers) { try { s.close(); } catch {} }
  try { closeExtra?.(); } catch {}
  const t0 = Date.now(); let empty = 0; let announced = false;
  const timer = setInterval(() => {
    // connexions keep-alive sans requête en cours (nginx les réutiliserait pour de nouvelles requêtes) : fermées à chaque passage
    for (const s of servers) { try { s.closeIdleConnections?.(); } catch {} }
    // plus aucune connexion : on attend encore quelques passages, le temps que les relais ferment leur fiche de connexion dans Redis
    if (sockets.size === 0) { if (++empty >= graceTicks) { clearInterval(timer); exit('dernier lecteur parti', 0); } return; }
    empty = 0;
    if (!announced && Date.now() - t0 >= 3 * tickMs) { announced = true; log(sockets.size); }
    if (Date.now() - t0 >= maxMs) {
      clearInterval(timer); const n = sockets.size;
      for (const s of sockets) { try { s.destroy(); } catch {} }
      exit('durée maximale atteinte', n);
    }
  }, tickMs);
  return timer;
}
