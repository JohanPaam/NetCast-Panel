// WebSocket temps réel (/api/ws) : UNE seule connexion partagée par toute l'application,
// avec reconnexion automatique. Chaque composant s'abonne via useRealtime().
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getAccess } from './api.js';

const subs = new Set();
let ws = null, timer = null, connected = false, wanted = 0;
const connListeners = new Set();
const setConnected = (v) => { if (connected !== v) { connected = v; connListeners.forEach((l) => l()); } };

function connect() {
  if (ws || !wanted) return;
  const tok = getAccess(); if (!tok) { timer = setTimeout(connect, 3000); return; }
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/api/ws?token=${tok}`);
  ws.onopen = () => setConnected(true);
  ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } for (const s of subs) { try { s(m); } catch {} } };
  ws.onclose = () => { ws = null; setConnected(false); if (wanted) timer = setTimeout(connect, 3000); };
  ws.onerror = () => { try { ws?.close(); } catch {} };
}
function disconnect() { clearTimeout(timer); timer = null; if (ws) { const w = ws; ws = null; w.onclose = null; w.close(); } setConnected(false); }

export function useRealtime(onMessage) {
  const cb = useRef(onMessage); cb.current = onMessage;
  useEffect(() => {
    const fn = (m) => cb.current?.(m);
    subs.add(fn); wanted++; connect();
    return () => { subs.delete(fn); wanted--; if (!wanted) disconnect(); };
  }, []);
  return useSyncExternalStore((l) => { connListeners.add(l); return () => connListeners.delete(l); }, () => connected);
}
