// Inventaire de l'archive catch-up d'une chaîne sur les serveurs qui l'enregistrent : fenêtre « Enregistrements » du panel et replay du lecteur web.
import fs from 'node:fs';
import { request as undiciRequest } from 'undici';
import { config } from '../config.js';
import { many } from '../db/pool.js';
import * as sm from './streamManager.js';

export const archiveServersFor = async (stream) => {
  const ids = new Set();
  if (stream.tv_archive_server_id) ids.add(Number(stream.tv_archive_server_id));
  else { ids.add(config.serverId); for (const x of await sm.runningServers(stream.id).catch(() => [])) ids.add(Number(x)); }
  return many('SELECT id, name, host, http_port, type FROM servers WHERE id = ANY($1)', [[...ids]]);
};
export const remoteArchive = async (srv, id, method = 'GET', qs = '') => {
  const url = `http://${srv.host}${srv.http_port === 80 ? '' : ':' + srv.http_port}/internal/archive/${id}?token=${sm.relayToken(id)}${qs}`;
  const res = await undiciRequest(url, { method, headersTimeout: 8000, bodyTimeout: 20000 });
  const txt = await res.body.text(); if (res.statusCode !== 200) throw new Error(`${srv.name || srv.id} : HTTP ${res.statusCode}`); return JSON.parse(txt);
};

/** Débuts (secondes, triés) des fichiers minute de l'archive d'une chaîne, tous serveurs confondus. Un serveur injoignable est ignoré. */
export async function archiveTimes(stream) {
  const set = new Set();
  for (const srv of await archiveServersFor(stream)) {
    try {
      if (srv.id === config.serverId) { for (const f of await fs.promises.readdir(sm.archivePath(stream.id))) if (/^\d+\.ts$/.test(f)) set.add(Number(f.slice(0, -3))); }
      else for (const x of (await remoteArchive(srv, stream.id)).segments) set.add(Number(x.t));
    } catch {}
  }
  return [...set].sort((a, b) => a - b);
}
