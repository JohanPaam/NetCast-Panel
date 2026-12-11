// Façade du moteur de flux.
//  - processus unique ou principal (cluster) : les vraies fonctions (streamManagerCore.js)
//  - worker (cluster) : les fonctions qui touchent aux processus FFmpeg locaux passent par RPC vers le principal ;
//    les lectures synchrones (isRunning, localState, runningIds) utilisent le miroir d'état diffusé par le principal.
import cluster from 'node:cluster';
import * as core from './streamManagerCore.js';
import * as webVod from './webVod.js';
import { rpc, stateMirror } from '../lib/rpc.js';

const W = cluster.isWorker;

// sans état de processus (fichiers, Redis, base) : identiques partout
export const { archivePath, ON_HASH, ON_TTL_MS, DENY_KEY, relayToken, probe, qualityLabel, freeBytes, buildFfmpegArgs, runningMap, runningDetails, runningOn, purgeStalePresence, runningServers, locate, liveBytes, readLogTail, logTail, sweepStrays, holeEnd, hlsPath, archivingIds } = core;

// état local des FFmpeg : miroir dans les workers
export const isRunning = W ? (id) => { const s = stateMirror.get(Number(id)); return !!s && s.running && s.ready; } : core.isRunning;
export const localState = W ? (id) => stateMirror.get(Number(id)) || { running: false } : core.localState;
export const runningIds = W ? () => [...stateMirror.keys()] : core.runningIds;

// actions sur les FFmpeg : RPC vers le principal
// Court-circuit : si le miroir d'état local indique que le flux tourne déjà (et qu'on ne force pas),
// on évite le round-trip IPC vers le principal. À 500 viewers HLS (1 m3u8/6 s), ça élimine ~83 IPC/s.
export const start = W
  ? (id, opts = {}) => {
      if (!opts.force && isRunning(id)) return Promise.resolve();
      return rpc('sm.start', [Number(id), opts]);
    }
  : core.start;
export const stop = W ? (id) => rpc('sm.stop', [Number(id)]) : core.stop;
export const stopAndWait = W ? (id, maxMs) => rpc('sm.stopAndWait', [Number(id), maxMs]) : core.stopAndWait;
export const restart = W ? (id) => rpc('sm.restart', [Number(id)]) : core.restart;
export const switchSource = W ? (id, idx) => rpc('sm.switchSource', [Number(id), idx]) : core.switchSource;
export const resetRestarts = W ? (id) => rpc('sm.resetRestarts', [id == null ? null : Number(id)]) : core.resetRestarts;

// cycle de vie : uniquement dans le processus qui possède les FFmpeg
export const startMaintenance = W ? () => {} : core.startMaintenance;
export const bootPermanentStreams = W ? async () => {} : core.bootPermanentStreams;
export const shutdownAll = W ? async () => {} : core.shutdownAll;
export const adoptOrphans = W ? async () => 0 : core.adoptOrphans;
export const ARCHIVE_QUALITIES = core.ARCHIVE_QUALITIES;
export const archiverState = W ? (id) => rpc('sm.archiverState', [Number(id)]) : core.archiverState;

// lecteur web (espace client) : variante HLS navigateur d'un flux live + sessions VOD HLS — processus FFmpeg dans le principal
export const { webDecisionFromRow, webDecisionFromInfo, webPath, webLastKey, WEB_IDLE_MS } = core;
export const ensureWebVariant = W ? (id) => rpc('sm.ensureWebVariant', [Number(id)]) : core.ensureWebVariant;
export const ensureWebVariantSource = W ? (id, url) => rpc('sm.ensureWebVariantSource', [Number(id), String(url)]) : core.ensureWebVariantSource;
export const ensureWebVariantRemote = W ? (id, url) => rpc('sm.ensureWebVariantRemote', [Number(id), String(url)]) : core.ensureWebVariantRemote;
export const webVariantState = W ? (id) => rpc('sm.webVariantState', [Number(id)]) : async (id) => core.webVariantState(id);
export const ensureVodSession = W ? (token, file, opts) => rpc('sm.vodEnsure', [String(token), String(file), opts || {}]) : webVod.ensureVodSession;
export const vodSessionState = W ? (token) => rpc('sm.vodState', [String(token)]) : async (token) => webVod.vodSessionState(token);
export const stopVodSession = W ? (token) => rpc('sm.vodStop', [String(token)]) : async (token) => webVod.stopVodSession(token);
export const touchVodSession = webVod.touchVodSession; // Redis : utilisable partout
export const startWebVod = W ? () => {} : webVod.startWebVod;
export const stopAllVodSessions = W ? () => {} : webVod.stopAllVodSessions;

/** Principal : enregistre les handlers RPC et le fournisseur d'état pour les workers */
export function registerClusterRpc(registerRpc, setStateProvider) {
  registerRpc('sm.start', (id, opts) => core.start(id, opts));
  registerRpc('sm.archiverState', (id) => core.archiverState(id));
  registerRpc('sm.stop', (id) => core.stop(id));
  registerRpc('sm.stopAndWait', (id, maxMs) => core.stopAndWait(id, maxMs));
  registerRpc('sm.restart', (id) => core.restart(id));
  registerRpc('sm.switchSource', (id, idx) => core.switchSource(id, idx));
  registerRpc('sm.resetRestarts', (id) => core.resetRestarts(id == null ? undefined : id));
  registerRpc('sm.ensureWebVariant', (id) => core.ensureWebVariant(id));
  registerRpc('sm.ensureWebVariantRemote', (id, url) => core.ensureWebVariantRemote(id, url));
  registerRpc('sm.ensureWebVariantSource', (id, url) => core.ensureWebVariantSource(id, url));
  registerRpc('sm.webVariantState', (id) => core.webVariantState(id));
  registerRpc('sm.vodEnsure', (token, file, opts) => webVod.ensureVodSession(token, file, opts));
  registerRpc('sm.vodState', (token) => webVod.vodSessionState(token));
  registerRpc('sm.vodStop', (token) => webVod.stopVodSession(token));
  setStateProvider(() => Object.fromEntries(core.runningIds().map((id) => [id, core.localState(id)])));
}
