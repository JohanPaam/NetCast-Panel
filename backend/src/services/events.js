// Mode événement (3.20.0) : un match programmé à l'avance. Avant le début, les chaînes choisies sont démarrées et gardées allumées ;
// pendant l'événement, des lines et des serveurs sont activés ; à la fin, tout ce que l'événement a changé revient à l'état d'avant.
// Les décisions sont dans lib/eventRules.js (pures). Ici : l'application, étape par étape, chacune enregistrée en base avant la suivante.
// Fin en douceur : une line désactivée n'accepte d'abord plus de NOUVELLES connexions (clé Redis line:drain:<id>, lue par
// touchConnection) et n'est réellement désactivée que quand ses lecteurs sont partis, ou au bout de 2 h. Un serveur retiré de la
// répartition ne reçoit plus de nouveaux lecteurs ; ceux qui y sont déjà continuent.
import { many, one, query } from '../db/pool.js';
import { redis } from '../lib/redis.js';
import { config } from '../config.js';
import { sysLog } from '../lib/logger.js';
import { getSetting } from '../lib/settings.js';
import * as sm from './streamManager.js';
import { invalidateLine, activeCount, streamClientCounts } from './lineAuth.js';
import { notifyAlert } from './alerts.js';
import { eventDecision, claim, release, revertAction } from '../lib/eventRules.js';

const LOCK = 'events:lock';
export const DRAIN_KEY = (lineId) => `line:drain:${lineId}`;
const ids = (a) => (Array.isArray(a) ? a.map(Number).filter(Boolean) : []);

async function note(ev, text, level = 'info') {
  ev.journal = [...(ev.journal || []), { at: new Date().toISOString(), text }].slice(-100);
  sysLog('event', `Événement « ${ev.name} » : ${text}`, { level, meta: { event_id: ev.id } });
  notifyAlert(`Événement « ${ev.name} »`, text, level === 'warn' ? 'remind' : 'info').catch(() => {});
}
const save = (ev) => query('UPDATE events SET state=$2, snapshot=$3, journal=$4, ending_since=$5 WHERE id=$1', [ev.id, ev.state, JSON.stringify(ev.snapshot || {}), JSON.stringify(ev.journal || []), ev.ending_since || null]);
/** Modifié à la main depuis que l'événement l'a changé ? (journal d'audit du panel : toute action d'un utilisateur sur cette fiche) */
const touched = async (type, id, since) => !!(await one('SELECT 1 AS x FROM audit_logs WHERE target_type=$1 AND target_id=$2 AND created_at > $3 LIMIT 1', [type, id, since]));

async function startStreams(ev, holders) {
  const snap = (ev.snapshot ||= {}); snap.streams ||= [];
  for (const id of ids(ev.stream_ids)) {
    const s = await one('SELECT id, name, enabled, on_demand, admin_stopped, server_ids FROM streams WHERE id=$1', [id]);
    if (!s || !s.enabled) { await note(ev, `chaîne #${id} introuvable ou désactivée : ignorée`, 'warn'); continue; }
    let running = await sm.runningServers(id).catch(() => []);
    running = running.filter((r) => r !== config.serverId); if (sm.isRunning(id) || sm.localState(id).running) running.push(config.serverId);
    const own = ids(s.server_ids); const chosen = ids(ev.stream_server_ids);
    // serveurs choisis pour l'événement, limités aux serveurs de la chaîne si elle en impose (sinon elle y serait arrêtée d'office)
    let targets = chosen.length ? (own.length ? chosen.filter((t) => own.includes(t)) : chosen) : (own.length ? own : (running.length ? [] : [config.serverId]));
    if (chosen.length && !targets.length) { await note(ev, `« ${s.name} » : aucun des serveurs choisis ne fait partie des serveurs de cette chaîne, démarrage sur ses serveurs habituels`, 'warn'); targets = own; }
    const toStart = targets.filter((t) => !running.includes(t)); const started = [];
    // seule une chaîne arrêtée par un administrateur sera arrêtée de nouveau à la fin ; les autres s'éteignent seules (à la demande) ou restent (permanentes)
    // (ou déjà démarrée, pour la même raison, par un autre événement en cours : le dernier à finir l'arrêtera) — noté avant le démarrage
    const inherited = holders.some((o) => (o.snapshot?.streams || []).some((x) => x.id === id));
    if (((toStart.length && s.admin_stopped) || inherited) && !snap.streams.some((x) => x.id === id)) { snap.streams.push({ id, at: new Date().toISOString() }); await save(ev); }
    for (const t of toStart) {
      if (t === config.serverId) await sm.start(id, { manual: true }).catch((e) => note(ev, `« ${s.name} » : démarrage impossible (${e.message})`, 'warn'));
      else await redis.publish(`server:${t}:cmd`, JSON.stringify({ cmd: 'start', id, manual: true }));
      started.push(t);
    }
    await note(ev, started.length ? `chaîne « ${s.name} » démarrée sur ${started.length} serveur(s)` : `chaîne « ${s.name} » déjà en cours`);
  }
}

/** Garde les chaînes allumées même à la demande : rafraîchit la date de dernier accès lue par l'arrêt à la demande */
async function keepAlive(ev) {
  const list = ids(ev.stream_ids); if (!list.length) return;
  // shortcut: rafraîchi toutes les 20 s ; un délai d'arrêt à la demande réglé sous 30 s laisserait la chaîne s'éteindre entre deux passages
  const pipe = redis.pipeline(); for (const id of list) pipe.set(`stream:${id}:last_access`, Date.now()); await pipe.exec();
}

async function activate(ev, holders) {
  const snap = (ev.snapshot ||= {}); const at = new Date().toISOString(); snap.at ||= at;
  const lines = ids(ev.line_ids).length ? await many('SELECT id, username, password, enabled, admin_enabled FROM lines WHERE id = ANY($1)', [ids(ev.line_ids)]) : [];
  const blocked = lines.filter((l) => !l.admin_enabled); const off = lines.filter((l) => !l.enabled && l.admin_enabled);
  if (blocked.length) await note(ev, `line(s) désactivée(s) par un administrateur, laissée(s) telle(s) quelle(s) : ${blocked.map((l) => l.username).join(', ')}`, 'warn');
  const uniq = (a) => [...new Set(a.map(Number))];
  // enregistré AVANT de changer quoi que ce soit : un arrêt du panel entre les deux ne fait pas oublier ce qu'il faudra remettre
  snap.lines = claim(ids(ev.line_ids), uniq([...(snap.lines || []), ...off.map((l) => l.id)]), holders.map((o) => o.snapshot?.lines || []));
  await save(ev);
  if (off.length) { await query('UPDATE lines SET enabled=true WHERE id = ANY($1)', [off.map((l) => l.id)]); await invalidateLine(off); await note(ev, `line(s) activée(s) : ${off.map((l) => l.username).join(', ')}`); }
  if (lines.length) await redis.del(...lines.map((l) => DRAIN_KEY(l.id))); // une fin d'événement précédente les fermait peut-être

  const servers = ids(ev.server_ids).length ? await many('SELECT id, name, enabled FROM servers WHERE id = ANY($1)', [ids(ev.server_ids)]) : [];
  const soff = servers.filter((s) => !s.enabled);
  snap.servers = claim(ids(ev.server_ids), uniq([...(snap.servers || []), ...soff.map((s) => s.id)]), holders.map((o) => o.snapshot?.servers || []));
  await save(ev);
  if (soff.length) { await query('UPDATE servers SET enabled=true WHERE id = ANY($1)', [soff.map((s) => s.id)]); await note(ev, `serveur(s) ajouté(s) à la répartition de charge : ${soff.map((s) => s.name).join(', ')}`); }
}

/** Remet l'état d'avant, en douceur. Renvoie true quand il ne reste plus rien à remettre. */
async function revert(ev, others, now) {
  const snap = (ev.snapshot ||= {}); const since = snap.at || ev.starts_at;
  if (!ev.ending_since) { ev.ending_since = new Date(now).toISOString(); await note(ev, 'fin de l\'événement : retour à l\'état d\'avant'); }
  const waitedMs = now - new Date(ev.ending_since).getTime();

  // serveurs : retirés de la répartition tout de suite — plus de nouveaux lecteurs, ceux déjà présents continuent
  const sv = release(snap.servers || [], others.map((o) => o.snapshot?.servers || []));
  for (const id of sv.now) {
    const s = await one('SELECT id, name, enabled FROM servers WHERE id=$1', [id]);
    const a = revertAction({ stillOn: !!s?.enabled, touchedByHand: s ? await touched('servers', id, since) : false });
    if (a === 'revert') { await query('UPDATE servers SET enabled=false WHERE id=$1', [id]); await note(ev, `serveur ${s.name} retiré de la répartition de charge (les lecteurs déjà présents continuent)`); }
    else if (a === 'leave') await note(ev, `serveur ${s.name} modifié à la main pendant l'événement : laissé activé`, 'warn');
  }
  if (sv.kept.length && !snap.kept_servers) { snap.kept_servers = true; await note(ev, `${sv.kept.length} serveur(s) encore utilisé(s) par un autre événement : laissé(s) activé(s)`); }
  snap.servers = [];

  // lines : d'abord fermées aux nouvelles connexions, désactivées quand leurs lecteurs sont partis (ou au bout de 2 h)
  const ln = release(snap.lines || [], others.map((o) => o.snapshot?.lines || []));
  const pendingLines = [];
  for (const id of ln.now) {
    const l = await one('SELECT id, username, password, enabled FROM lines WHERE id=$1', [id]);
    const viewers = l?.enabled ? await activeCount(id).catch(() => 0) : 0;
    const a = revertAction({ stillOn: !!l?.enabled, touchedByHand: l ? await touched('lines', id, since) : false, viewers, waitedMs, gentle: true });
    if (a === 'wait') { await redis.set(DRAIN_KEY(id), '1', 'EX', 3 * 3600); pendingLines.push(id); if (!(snap.draining ||= []).includes(id)) { snap.draining.push(id); await note(ev, `line ${l.username} : plus de nouvelles connexions, ${viewers} lecteur(s) en cours terminent`); } continue; }
    await redis.del(DRAIN_KEY(id));
    if (a === 'revert') { await query('UPDATE lines SET enabled=false WHERE id=$1', [id]); await invalidateLine(l); await note(ev, `line ${l.username} désactivée${viewers ? ` (${viewers} lecteur(s) coupé(s) après 2 h d'attente)` : ''}`); }
    else if (a === 'leave') await note(ev, `line ${l.username} modifiée à la main pendant l'événement : laissée activée`, 'warn');
  }
  if (ln.kept.length && !snap.kept_lines) { snap.kept_lines = true; await note(ev, `${ln.kept.length} line(s) encore utilisée(s) par un autre événement : laissée(s) activée(s)`); }
  snap.lines = pendingLines;

  // chaînes arrêtées par un administrateur avant l'événement : arrêtées de nouveau quand plus personne ne les regarde (ou au bout de 2 h)
  const heldStreams = new Set(others.flatMap((o) => ids(o.stream_ids)));
  const pendingStreams = []; const mine = (snap.streams || []).filter((x) => !heldStreams.has(x.id));
  const counts = mine.length ? await streamClientCounts(mine.map((x) => x.id)).catch(() => ({})) : {};
  for (const x of mine) {
    const s = await one('SELECT id, name, admin_stopped FROM streams WHERE id=$1', [x.id]);
    const a = revertAction({ stillOn: !!s && !s.admin_stopped, touchedByHand: s ? await touched('streams', x.id, x.at) : false, viewers: Number(counts[x.id]) || 0, waitedMs, gentle: true });
    if (a === 'wait') { pendingStreams.push(x); continue; }
    if (a === 'revert') { const { stopAnywhere } = await import('../routes/streams.js'); await stopAnywhere(x.id, { admin: true }); await note(ev, `chaîne « ${s.name} » arrêtée de nouveau (elle l'était avant l'événement)`); }
    else if (a === 'leave') await note(ev, `chaîne « ${s.name} » modifiée à la main pendant l'événement : laissée en marche`, 'warn');
  }
  snap.streams = pendingStreams;
  return !pendingLines.length && !pendingStreams.length;
}

/** Un passage sur tous les événements non terminés. Un seul à la fois (verrou Redis) : appelé par le planificateur et par les boutons. */
export async function eventsTick(now = Date.now()) {
  const me = `${process.pid}:${now}`;
  if (!(await redis.set(LOCK, me, 'EX', 120, 'NX'))) return { busy: true };
  try {
    const rows = await many(`SELECT * FROM events WHERE state NOT IN ('done','cancelled') ORDER BY starts_at, id`);
    for (const ev of rows) {
      const d = eventDecision(ev, now); if (!d.steps.length) continue;
      const others = rows.filter((o) => o.id !== ev.id && (o.state === 'prestart' || o.state === 'running')); // événements en cours : ce qu'ils utilisent n'est pas remis
      const holders = rows.filter((o) => o.id !== ev.id && o.state !== 'planned'); // y compris ceux qui se terminent : ce qu'ils avaient activé est repris par celui qui commence
      try {
        let done = false;
        for (const step of d.steps) {
          if (step === 'missed') await note(ev, 'événement entièrement passé pendant que le panel était arrêté : rien n\'a été fait', 'warn');
          if (step === 'start_streams') { await note(ev, 'pré-démarrage des chaînes'); await startStreams(ev, holders); }
          if (step === 'activate') { await note(ev, 'début de l\'événement'); await activate(ev, holders); }
          if (step === 'keepalive') await keepAlive(ev);
          if (step === 'revert') done = await revert(ev, others, now);
        }
        const next = done ? 'done' : d.next;
        if (done) await note(ev, 'événement terminé : tout est revenu à l\'état d\'avant');
        if (next !== ev.state || d.steps.some((s) => s !== 'keepalive')) { ev.state = next; await save(ev); } // l'état est enregistré avant de passer à l'événement suivant
      } catch (e) { sysLog('event', `Événement « ${ev.name} » : erreur (${e.message}), nouvel essai au prochain passage`, { level: 'error', meta: { event_id: ev.id } }); await save(ev).catch(() => {}); }
    }
    return { events: rows.length };
  } finally { await redis.eval("if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) end return 0", 1, LOCK, me).catch(() => {}); }
}

export function startEvents() {
  if (config.isEdge) return;
  setInterval(() => eventsTick().catch((e) => console.warn('[événements]', e.message)), 20_000).unref();
}
