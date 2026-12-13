// RPC entre workers (API HTTP) et processus principal (moteur de flux) — mode cluster.
//  worker :  await rpc('sm.start', [id, opts])  -> exécuté dans le principal, résultat renvoyé par IPC
//  principal : registerRpc('sm.start', (id, opts) => sm.start(id, opts))
//  Le principal diffuse aussi l'état des flux locaux (stateMirror) à tous les workers, pour les lectures synchrones (isRunning…).
import cluster from 'node:cluster';

const pending = new Map(); let seq = 0;
const handlers = new Map();
export const stateMirror = new Map(); // worker : id -> localState (diffusé par le principal)
const listeners = new Set();
export const onState = (fn) => listeners.add(fn);

// 3.17.0 — worker en fin de service (son principal est arrêté) : plus d'appel possible, plus d'état diffusé
let orphan = false;
export function setOrphan() { orphan = true; stateMirror.clear(); for (const p of pending.values()) { clearTimeout(p.t); p.reject(new Error('ancienne version en fin de service')); } pending.clear(); }
export function rpc(method, args = [], timeoutMs = 90000) {
  if (cluster.isWorker && (orphan || !process.connected)) return Promise.reject(new Error('ancienne version en fin de service'));
  if (!cluster.isWorker) { const h = handlers.get(method); if (!h) return Promise.reject(new Error(`rpc: ${method} inconnu`)); return Promise.resolve().then(() => h(...args)); }
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const t = setTimeout(() => { pending.delete(id); reject(new Error(`rpc ${method} : pas de réponse du processus principal`)); }, timeoutMs);
    pending.set(id, { resolve, reject, t });
    process.send({ rpc: { id, method, args } });
  });
}
export function registerRpc(method, fn) { handlers.set(method, fn); }

if (cluster.isWorker) {
  process.on('message', (msg) => {
    if (msg?.rpcReply) { const p = pending.get(msg.rpcReply.id); if (!p) return; pending.delete(msg.rpcReply.id); clearTimeout(p.t); msg.rpcReply.ok ? p.resolve(msg.rpcReply.result) : p.reject(new Error(msg.rpcReply.error || 'rpc error')); }
    else if (msg?.smState) { stateMirror.clear(); for (const [k, v] of Object.entries(msg.smState)) stateMirror.set(Number(k), v); for (const fn of listeners) { try { fn(stateMirror); } catch {} } }
  });
}

// Démarrage : les workers sont lancés avant que le principal ait adopté les flux ; leurs appels attendent cette promesse
let gate = null;
export function setRpcGate(p) { gate = p; }
/** Principal : traite les appels RPC des workers */
export function serveRpc() {
  if (!cluster.isPrimary) return;
  cluster.on('message', async (worker, msg) => {
    if (!msg?.rpc) return;
    const { id, method, args } = msg.rpc;
    try {
      if (gate) await gate;
      const h = handlers.get(method);
      if (!h) throw new Error(`rpc: ${method} inconnu`);
      const result = await h(...(args || []));
      broadcastState();
      worker.send({ rpcReply: { id, ok: true, result: result === undefined ? null : result } });
    } catch (e) { try { worker.send({ rpcReply: { id, ok: false, error: e.message } }); } catch {} }
  });
}
let stateFn = null;
export function setStateProvider(fn) { stateFn = fn; }
export function broadcastState() {
  if (!cluster.isPrimary || !stateFn) return;
  let state; try { state = stateFn(); } catch { return; }
  for (const w of Object.values(cluster.workers || {})) { try { w.send({ smState: state }); } catch {} }
}
