// Lecteur vidéo : HLS (hls.js ou natif Safari), fichier direct, URL externe. Gestion erreurs/retry, autoplay avec
// fallback, volume mémorisé, plein écran, reprise, barre de progression « durée totale » pour les sessions VOD HLS.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import { AlertTriangle, Loader2, Maximize, Minimize, Pause, Play, RotateCw, SkipBack, SkipForward, Volume2, VolumeX, Captions } from 'lucide-react';
import { STR } from '../strings.js';
import { get } from '../lib/api.js';
import { fmtTime, getVolume, saveVolume, setResume, flushResume, browserCaps } from './lib.js';
import { shiftVtt } from './pure.js';

const S = STR.watch;
const LIVE_RETRIES = 6;
const isM3u8 = (u) => /\.m3u8(\?|$)/i.test(u || '');
const LANGS = { fra: 'Français', fre: 'Français', fr: 'Français', eng: 'English', en: 'English', spa: 'Español', es: 'Español', ita: 'Italiano', it: 'Italiano', deu: 'Deutsch', ger: 'Deutsch', de: 'Deutsch', por: 'Português', pt: 'Português', ara: 'العربية', ar: 'العربية', nld: 'Nederlands', dut: 'Nederlands', nl: 'Nederlands', tur: 'Türkçe', tr: 'Türkçe', jpn: '日本語', ja: '日本語', kor: '한국어', ko: '한국어', rus: 'Русский', ru: 'Русский', pol: 'Polski', pl: 'Polski', und: '' };
const trackLabel = (t) => { const l = t.lang ? (LANGS[String(t.lang).toLowerCase()] ?? String(t.lang).toUpperCase()) : ''; const title = t.title && t.title.toLowerCase() !== String(t.lang || '').toLowerCase() ? t.title : ''; return [l, title].filter(Boolean).join(' — ') || `${S.track} ${t.index}`; };
const withStart = (url, sec) => { const u = url.replace(/([?&])start=\d+(&|$)/, (m, a, b) => (b ? a : '')).replace(/[?&]$/, ''); return sec > 0 ? `${u}${u.includes('?') ? '&' : '?'}start=${Math.floor(sec)}` : u; };

/**
 * props : play = réponse de POST /play { kind, url, mime, title, live, vod } ; startAt (s) ; resumeKey (sauvegarde toutes les 5 s) ;
 * onEnded ; onNext/onPrev (boutons) ; onKeyNav(dir) (flèches quand le lecteur a le focus) ; subtitle (programme en cours) ; className.
 */
function Player({ play, startAt = 0, resumeKey, onEnded, onNext, onPrev, onKeyNav, subtitle, intro = null, onAudioChange = null, className = '' }) {
  const boxRef = useRef(null); const videoRef = useRef(null); const hlsRef = useRef(null);
  const lastServerMsgRef = useRef('');
  const errLogRef = useRef([]); // derniers événements d'erreur hls.js / <video> (diagnostic)
  const [diag, setDiag] = useState('');
  const [slow, setSlow] = useState(false); // chargement > 12 s → propose le diagnostic
  // Diagnostic copiable : résultat de chaque étape (playlist, segment, codecs du navigateur) pour le support
  const runDiag = async () => {
    setDiag('…'); const out = [`UA: ${navigator.userAgent}`, `page: ${location.href}`, `kind: ${play?.kind} url: ${play?.url}`, `hls.js: ${typeof Hls !== 'undefined' && Hls.isSupported()} native: ${document.createElement('video').canPlayType('application/vnd.apple.mpegurl') || 'non'}`];
    try { const ms = typeof MediaSource !== 'undefined' ? MediaSource : null; out.push(`MSE h264/aac: ${ms ? ms.isTypeSupported('video/mp4; codecs="avc1.42E01E, mp4a.40.2"') : 'n/a'} hevc: ${ms ? ms.isTypeSupported('video/mp4; codecs="hvc1.1.6.L93.B0"') : 'n/a'}`); } catch (e) { out.push('MSE: ' + e.message); }
    try {
      const t0 = Date.now(); const r = await fetch(play.url, { cache: 'no-store' }); const txt = await r.text();
      out.push(`playlist: HTTP ${r.status} en ${Date.now() - t0} ms, ${r.headers.get('content-type')}`); out.push(txt.slice(0, 400));
      if (r.ok && /\.(ts|m4s)/.test(txt)) {
        const seg = txt.split('\n').find((l) => l && !l.startsWith('#')); const segUrl = new URL(seg, new URL(play.url, location.href)).href;
        const t1 = Date.now(); const rs = await fetch(segUrl, { cache: 'no-store' }); const buf = await rs.arrayBuffer(); const b = new Uint8Array(buf);
        const fmp4 = /\.m4s/.test(seg); const sync = fmp4 ? (String.fromCharCode(b[4], b[5], b[6], b[7]) === 'moof' || String.fromCharCode(b[4], b[5], b[6], b[7]) === 'styp' ? 'ok (fMP4)' : 'KO') : (b[0] === 0x47 ? 'ok (0x47)' : 'KO');
        out.push(`segment: HTTP ${rs.status} ${buf.byteLength} octets en ${Date.now() - t1} ms, ${rs.headers.get('content-type')} sync=${sync}`);
      }
      out.push(`caps: ${JSON.stringify(browserCaps())}`);
    } catch (e) { out.push('fetch: ' + (e?.message || e)); }
    try { const v = videoRef.current; if (v?.error) out.push(`video.error: code ${v.error.code} ${v.error.message || ''}`); } catch {}
    if (errLogRef.current.length) out.push('hls.js: ' + errLogRef.current.join(' ; '));
    try { const m = /\/play\/(live|vod)\/[^/]+\//.exec(play.url); if (m) { const r = await fetch(play.url.replace(/index\.m3u8.*$/, 'diag'), { cache: 'no-store' }); out.push('serveur: ' + (await r.text()).slice(0, 1500)); } } catch (e) { out.push('diag serveur: ' + (e?.message || e)); }
    out.push(`dernier message serveur: ${lastServerMsgRef.current || '—'}`);
    const text = out.join('\n'); setDiag(text);
    // mobile (iPhone) : la zone du lecteur est trop petite / en plein écran → copie + partage système
    try { if (navigator.share && /iPhone|iPad|Android/i.test(navigator.userAgent)) { await navigator.share({ title: 'Diagnostic NetCast', text }); } else if (navigator.clipboard) { await navigator.clipboard.writeText(text); } } catch {}
  };
  const [status, setStatus] = useState('loading'); // loading | playing | blocked | retry | error
  useEffect(() => { setSlow(false); if (status !== 'loading' && status !== 'retry') return; const tm = setTimeout(() => setSlow(true), 12000); return () => clearTimeout(tm); }, [status]);
  const [errMsg, setErrMsg] = useState('');
  const [fs, setFs] = useState(false);
  // Pistes (VOD) : audio = relance la lecture avec la piste choisie (session HLS avec -map, via onAudioChange) ; sous-titres = <track> WebVTT
  const [tracksOpen, setTracksOpen] = useState(false); const [subIdx, setSubIdx] = useState(() => { const d = (play?.tracks?.subs || []).find((x) => x.default && !x.forced); return d ? d.index : null; });
  const tracks = play?.tracks || null; const hasTracks = !!tracks && ((tracks.audio?.length || 0) > 1 || (tracks.subs?.length || 0) > 0);
  const [muted, setMuted] = useState(() => getVolume().muted);
  const [offset, setOffset] = useState(0); // décalage (s) de la session VOD HLS lancée avec ?start=
  const offsetRef = useRef(0); useEffect(() => { offsetRef.current = offset; }, [offset]);
  const [cur, setCur] = useState(0); const [produced, setProduced] = useState(0);
  const [paused, setPaused] = useState(true);
  const [drag, setDrag] = useState(null); // position (s) pendant le glissement de la barre — appliquée au relâchement seulement
  const [ui, setUi] = useState(true); // contrôles visibles (masqués après 3 s d'inactivité en lecture)
  const uiTimerRef = useRef(null); const touchRef = useRef(false);
  const [vol, setVol] = useState(() => { const v = getVolume().vol; return typeof v === 'number' ? v : 1; });
  const retriesRef = useRef(0); const attemptRef = useRef(0); const lastSaveRef = useRef(0);
  const url = play?.url; const kind = play?.kind; const live = !!play?.live || play?.type === 'live';
  const vodDur = play?.vod?.duration_secs || 0;
  const useHls = kind === 'hls' || (kind === 'external' && isM3u8(url));
  // Session VOD HLS (playlist event qui grandit) : le seek natif est limité à la partie produite → barre de progression dédiée
  const session = !live && kind === 'hls' && vodDur > 0;
  // Sous-titres (3.16.0) : extraits côté serveur (statut pending / ready / error), chargés en texte puis recalés sur la chronologie du lecteur.
  // Avant, le fichier WebVTT était attaché tel quel : décalé dès que la lecture ne partait pas du début du fichier (reprise, changement
  // de piste audio), refusé par le navigateur quand un edge le sert (autre adresse), et l'attente ne s'arrêtait jamais en cas d'échec.
  const [subState, setSubState] = useState({}); // idx -> { status, text }
  const [subMsg, setSubMsg] = useState('');
  useEffect(() => { if (!subMsg) return; const tm = setTimeout(() => setSubMsg(''), 5000); return () => clearTimeout(tm); }, [subMsg]);
  useEffect(() => {
    if (subIdx === null || !play?.token) return;
    let stop = false, fails = 0; const t0 = Date.now();
    const giveUp = () => { if (stop) return; setSubMsg(S.subUnavailable); setSubIdx(null); };
    const tick = async () => {
      if (stop) return;
      try {
        const j = await get(`/play/sub/${play.token}/${subIdx}.json`); if (stop) return;
        if (j.status === 'ready') {
          const r = await fetch(j.url); if (!r.ok) return giveUp();
          const text = await r.text(); if (stop) return;
          if (!text.includes('-->')) return giveUp();
          setSubState((st) => ({ ...st, [subIdx]: { status: 'ready', text } })); return;
        }
        if (j.status === 'error' || Date.now() - t0 > 20 * 60000) return giveUp();
        setSubState((st) => ({ ...st, [subIdx]: { status: 'pending' } })); setTimeout(tick, 4000);
      } catch (e) { if (stop) return; if ((e?.status >= 400 && e.status < 500 && e.status !== 429) || ++fails >= 5) return giveUp(); setTimeout(tick, 6000); }
    };
    tick(); return () => { stop = true; };
  }, [subIdx, play?.token]);
  const subTrack = subIdx === null ? null : (tracks?.subs || []).find((x) => x.index === subIdx) || null;
  const subText = subIdx === null ? null : subState[subIdx]?.text || null;
  const subUrl = useMemo(() => (subText ? URL.createObjectURL(new Blob([shiftVtt(subText, -offset)], { type: 'text/vtt' })) : null), [subText, offset]);
  useEffect(() => () => { if (subUrl) URL.revokeObjectURL(subUrl); }, [subUrl]);
  useEffect(() => { const v = videoRef.current; if (!v) return; for (const tt of v.textTracks || []) tt.mode = tt.id === 'sub-on' ? 'showing' : 'disabled'; }, [subUrl, status]);
  // battement toutes les 30 s (même en pause) : garde la session VOD et le jeton vivants côté serveur
  useEffect(() => {
    if (!session || !play?.token) return;
    const iv = setInterval(() => { get(`/play/vod/${play.token}/keepalive`).catch(() => {}); }, 30000);
    return () => clearInterval(iv);
  }, [session, play?.token]);
  // Intro VOD (clip façon Netflix) : jouée avant le film / épisode, uniquement depuis le début (pas sur une reprise) et hors live
  const introRef = useRef(null);
  useEffect(() => () => flushResume(), []); // fermeture du lecteur : dernière position envoyée sans attendre
  const wantIntro = !!intro && !live && (startAt || 0) <= 0;
  const [introDone, setIntroDone] = useState(!wantIntro);

  const destroy = () => { if (hlsRef.current) { try { hlsRef.current.destroy(); } catch {} hlsRef.current = null; } };

  const load = useCallback((start) => {
    const video = videoRef.current; if (!video || !url) return;
    destroy(); attemptRef.current += 1; const attempt = attemptRef.current;
    setStatus('loading'); setErrMsg('');
    const nativeHls = video.canPlayType('application/vnd.apple.mpegurl');
    let src = url; let seekTo = 0;
    if (session) { setOffset(start > 0 ? start : 0); src = withStart(url, start); } else { seekTo = start; setOffset(0); }
    // session VOD : le serveur cale la session sur l'image clé ≤ start (son et image partent ensemble) et l'indique dans la playlist
    // (#EXT-X-PANEL-START) ; on recale la chronologie et on se positionne localement sur la position demandée
    const applyActualStart = (text) => {
      if (!session || attempt !== attemptRef.current) return;
      const m = /#EXT-X-[A-Z]+-START:(\d+)/.exec(text || ''); if (!m) return;
      const actual = Number(m[1]) || 0; const delta = Math.max(0, start - actual);
      setOffset(actual);
      if (delta > 0.5) seekTo = delta;
    };
    const tryPlay = () => {
      if (attempt !== attemptRef.current) return;
      if (seekTo > 0) { try { video.currentTime = seekTo; } catch {} }
      const p = video.play();
      if (p && p.catch) p.catch((e) => { if (attempt !== attemptRef.current) return; if (e?.name === 'NotAllowedError' || e?.name === 'AbortError') setStatus((s) => (s === 'loading' ? 'blocked' : s)); });
    };
    const delay = () => Math.min(8000, 2000 + retriesRef.current * 1500);
    const serverMsg = (data) => { try { const b = data?.response?.data || data?.networkDetails?.responseText || data?.networkDetails?.response; const j = typeof b === 'string' ? JSON.parse(b) : b; return j?.error || ''; } catch { return ''; } };
    const fail = (fatalMsg) => {
      if (attempt !== attemptRef.current) return;
      if (live && retriesRef.current < LIVE_RETRIES) { retriesRef.current += 1; setStatus('retry'); setTimeout(() => { if (attempt === attemptRef.current) load(0); }, delay()); }
      else { setStatus('error'); setErrMsg(fatalMsg || lastServerMsgRef.current || (live ? S.streamErrorLive : S.streamError)); }
    };
    if (useHls && Hls.isSupported()) {
      const hls = new Hls({ lowLatencyMode: false, enableWorker: true, backBufferLength: 60, maxBufferLength: live ? 20 : 40, liveSyncDurationCount: 3, fragLoadingMaxRetry: 6, manifestLoadingMaxRetry: 4, manifestLoadingRetryDelay: 2000, manifestLoadingMaxRetryTimeout: 16000, levelLoadingMaxRetry: 6, fragLoadingRetryDelay: 1500 });
      hlsRef.current = hls;
      hls.on(Hls.Events.MANIFEST_PARSED, () => { if (attempt !== attemptRef.current) return; tryPlay(); });
      hls.on(Hls.Events.LEVEL_LOADED, (_e, d) => { if (attempt !== attemptRef.current) return; applyActualStart(d?.details?.m3u8); });
      hls.on(Hls.Events.LEVEL_UPDATED, (_e, d) => { if (attempt !== attemptRef.current) return; const det = d?.details; if (det && !det.live) setProduced(det.totalduration || 0); else if (det) setProduced(det.totalduration || 0); });
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (attempt !== attemptRef.current) return;
        const sm_ = serverMsg(data); if (sm_) lastServerMsgRef.current = sm_;
        errLogRef.current.push(`${new Date().toISOString().slice(11, 19)} ${data?.fatal ? 'FATAL ' : ''}${data?.type}/${data?.details}${data?.response?.code ? ' HTTP ' + data.response.code : ''}${data?.reason ? ' ' + data.reason : ''}${data?.error?.message ? ' ' + data.error.message : ''}`); if (errLogRef.current.length > 12) errLogRef.current.shift();
        if (!data?.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          if (data.response?.code === 403 || data.response?.code === 429) return fail(sm_ || S.streamErrorLive);
          // Playlist pas encore prête (session VOD qui démarre) → on relance le chargement du manifeste
          if (data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR && data.response?.code === 404 && !live && retriesRef.current < 5) { retriesRef.current += 1; setTimeout(() => { if (attempt === attemptRef.current) hls.loadSource(src); }, 1500); return; }
          if (live && retriesRef.current < LIVE_RETRIES) { retriesRef.current += 1; setStatus('retry'); setTimeout(() => { if (attempt === attemptRef.current) { if (data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR) hls.loadSource(src); else hls.startLoad(); } }, delay()); return; }
          // session VOD disparue (segments 404 après une longue pause, redémarrage du serveur…) : on relance à la position courante
          if (session && retriesRef.current < 3) { retriesRef.current += 1; setStatus('retry'); const pos = offsetRef.current + (video.currentTime || 0); setTimeout(() => { if (attempt === attemptRef.current) load(pos); }, delay()); return; }
          return fail();
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) { if (retriesRef.current < LIVE_RETRIES) { retriesRef.current += 1; hls.recoverMediaError(); return; } }
        fail();
      });
      hls.attachMedia(video); hls.loadSource(src);
    } else if (useHls && nativeHls) {
      if (session) fetch(src, { credentials: 'include' }).then((r) => r.text()).then((txt) => { applyActualStart(txt); video.src = src; video.load(); tryPlay(); }).catch(() => { video.src = src; video.load(); tryPlay(); });
      else { video.src = src; video.load(); tryPlay(); }
    } else if (useHls) { setStatus('error'); setErrMsg(S.streamError); }
    else { video.src = src; video.load(); tryPlay(); }
  }, [url, useHls, live, session]);

  // Chargement initial / changement de source
  useEffect(() => {
    retriesRef.current = 0; setCur(0); setProduced(0);
    if (!introDone) return; // l'intro est jouée d'abord par l'overlay ci-dessous, puis le film se charge
    load(startAt || 0);
    return () => { attemptRef.current += 1; destroy(); const v = videoRef.current; if (v) { try { v.removeAttribute('src'); v.load(); } catch {} } };
  }, [url, introDone]); // eslint-disable-line react-hooks/exhaustive-deps

  // Lecture de l'intro (volume mémorisé). Pas d'attribut autoPlay sur l'élément : on lance nous-mêmes pour éviter l'AbortError
  // (autoplay + play() simultanés). Si l'autoplay est réellement refusé (NotAllowedError) ou le clip échoue, on passe au film.
  useEffect(() => {
    if (introDone || !intro) return;
    const v = introRef.current; if (!v) return;
    try { const { vol, muted: m } = getVolume(); v.volume = typeof vol === 'number' ? vol : 1; v.muted = !!m; } catch {}
    let cancelled = false;
    const go = () => { if (cancelled) return; const p = v.play(); if (p && p.catch) p.catch((e) => { if (e?.name === 'NotAllowedError') setIntroDone(true); }); };
    if (v.readyState >= 2) go(); else { v.addEventListener('loadeddata', go, { once: true }); v.load(); }
    return () => { cancelled = true; v.removeEventListener('loadeddata', go); };
  }, [introDone, intro]);

  // Volume mémorisé
  useEffect(() => { const v = videoRef.current; if (!v) return; const { vol, muted: m } = getVolume(); v.volume = typeof vol === 'number' ? vol : 1; v.muted = !!m; }, []);

  // Événements vidéo
  useEffect(() => {
    const v = videoRef.current; if (!v) return;
    const onPlaying = () => { setStatus('playing'); retriesRef.current = 0; };
    const onWaiting = () => setStatus((s) => (s === 'playing' ? 'loading' : s));
    const onVol = () => { setMuted(v.muted); setVol(v.volume); saveVolume(v.volume, v.muted); };
    // 3.21.0 — à la pause, la position part tout de suite au serveur (reprise sur un autre appareil)
    const onPause = () => { setPaused(true); if (resumeKey && !live && v.currentTime > 0) setResume(resumeKey, offset + v.currentTime, vodDur || v.duration || 0, true); }; const onPlay = () => setPaused(false);
    const onTime = () => {
      const t = v.currentTime || 0; setCur(t);
      if (!session && v.duration && isFinite(v.duration)) setProduced(v.duration);
      if (resumeKey && !live) { const now = Date.now(); if (now - lastSaveRef.current > 5000) { lastSaveRef.current = now; setResume(resumeKey, offset + t, vodDur || v.duration || 0); } }
    };
    // lecture native (Safari iOS) : pas de retry intégré → on relance nous-mêmes (playlist VOD « pas encore prête », coupure réseau)
    const onErr = () => { if (hlsRef.current) return; /* géré par hls.js */ const vv = videoRef.current; const code = vv?.error?.code; if (!vv?.currentSrc && !vv?.src) return; /* pas de source (phase intro / reset) : ignorer */ if ((retriesRef.current < LIVE_RETRIES && code !== 4) || (code === 4 && session && retriesRef.current < 3)) { retriesRef.current += 1; setStatus('retry'); setTimeout(() => { if (videoRef.current) load(session ? offset + (vv?.currentTime || 0) : 0); }, Math.min(8000, 2000 + retriesRef.current * 1500)); } else { setStatus('error'); setErrMsg(code === 4 ? S.streamErrorFormat : live ? S.streamErrorLive : S.streamError); } };
    const onEnd = () => { if (resumeKey && !live) setResume(resumeKey, vodDur || v.duration || 0, vodDur || v.duration || 0); onEnded && onEnded(); };
    v.addEventListener('playing', onPlaying); v.addEventListener('waiting', onWaiting); v.addEventListener('volumechange', onVol); v.addEventListener('pause', onPause); v.addEventListener('play', onPlay);
    v.addEventListener('timeupdate', onTime); v.addEventListener('error', onErr); v.addEventListener('ended', onEnd);
    return () => { v.removeEventListener('playing', onPlaying); v.removeEventListener('waiting', onWaiting); v.removeEventListener('volumechange', onVol); v.removeEventListener('pause', onPause); v.removeEventListener('play', onPlay); v.removeEventListener('timeupdate', onTime); v.removeEventListener('error', onErr); v.removeEventListener('ended', onEnd); };
  }, [offset, resumeKey, live, vodDur, session, onEnded, load]);

  // Plein écran
  useEffect(() => { const h = () => setFs(!!document.fullscreenElement); document.addEventListener('fullscreenchange', h); return () => document.removeEventListener('fullscreenchange', h); }, []);
  const toggleFs = () => {
    const box = boxRef.current, v = videoRef.current;
    if (document.fullscreenElement) return document.exitFullscreen?.();
    if (box?.requestFullscreen) box.requestFullscreen().catch(() => {});
    else if (v?.webkitEnterFullscreen) v.webkitEnterFullscreen(); // iOS
  };
  const toggleMute = () => { const v = videoRef.current; if (v) v.muted = !v.muted; };
  const setVolume = (x) => { const v = videoRef.current; if (!v) return; v.volume = x; v.muted = x === 0; };
  const togglePlay = () => { const v = videoRef.current; if (!v) return; if (v.paused) v.play().then(() => setStatus('playing')).catch(() => {}); else v.pause(); };
  // Affichage des contrôles : visibles au mouvement / toucher, masqués après 3 s en lecture (jamais en pause / chargement)
  const showUi = useCallback(() => {
    setUi(true); clearTimeout(uiTimerRef.current);
    uiTimerRef.current = setTimeout(() => { const v = videoRef.current; if (v && !v.paused && drag === null) setUi(false); }, 3000);
  }, [drag]);
  useEffect(() => { showUi(); return () => clearTimeout(uiTimerRef.current); }, [paused, status, showUi]);
  // Toucher : 1er tap = afficher les contrôles, tap sur la vidéo quand ils sont visibles = lecture/pause
  const onSurfaceClick = () => { if (touchRef.current) { if (!ui) { showUi(); return; } } togglePlay(); showUi(); };
  const manualPlay = () => { const v = videoRef.current; if (!v) return; v.play().then(() => setStatus('playing')).catch(() => {}); };
  const retry = () => { retriesRef.current = 0; load(session ? offset + cur : 0); };

  // Seek « durée totale » pour les sessions VOD HLS
  const seekTo = (t) => {
    const v = videoRef.current; if (!v) return;
    const local = t - offset;
    if (local >= 0 && local < Math.max(0, produced - 2)) { v.currentTime = local; }
    else { retriesRef.current = 0; load(t); } // au-delà de la partie produite → nouvelle session ?start=
  };

  const onKey = (e) => {
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    const v = videoRef.current;
    if (e.key === 'ArrowUp' && onKeyNav) { e.preventDefault(); onKeyNav(-1); }
    else if (e.key === 'ArrowDown' && onKeyNav) { e.preventDefault(); onKeyNav(1); }
    else if (e.key === 'f' || e.key === 'F') { e.preventDefault(); toggleFs(); }
    else if (e.key === 'm' || e.key === 'M') { e.preventDefault(); toggleMute(); }
    else if (e.key === ' ' && v) { e.preventDefault(); v.paused ? v.play().catch(() => {}) : v.pause(); }
    else if (!live && v && e.key === 'ArrowRight' && !onKeyNav) { e.preventDefault(); seekAny(offset + cur + 10); }
    else if (!live && v && e.key === 'ArrowLeft' && !onKeyNav) { e.preventDefault(); seekAny(Math.max(0, offset + cur - 10)); }
    showUi();
  };

  const total = session ? vodDur : produced;
  const pos = drag !== null ? drag : offset + cur;
  const seekAny = (t) => { const v = videoRef.current; if (!v) return; if (session) seekTo(t); else { try { v.currentTime = Math.max(0, Math.min(t, (v.duration || t))); } catch {} } };
  const commitDrag = () => { if (drag === null) return; const t = drag; setDrag(null); seekAny(t); showUi(); };
  const canSeek = !live && total > 0;

  const btn = 'p-2 rounded-lg text-white hover:bg-white/15 active:bg-white/25 shrink-0';
  const showBar = ui || paused || status !== 'playing';
  return (
    <div ref={boxRef} tabIndex={0} onKeyDown={onKey} onMouseMove={showUi} onTouchStart={() => { touchRef.current = true; }} onMouseLeave={() => { const v = videoRef.current; if (v && !v.paused && drag === null) setUi(false); }}
      className={`relative bg-black select-none outline-none focus-visible:ring-2 focus-visible:ring-accent group overflow-hidden ${showBar ? '' : 'cursor-none'} ${fs ? 'flex items-center justify-center' : ''} ${className}`} aria-label={play?.title || ''}>
      {/* un seul lecteur : pas de contrôles natifs (ils doublaient la barre « durée totale » des sessions VOD) */}
      <video ref={videoRef} className={`w-full h-full ${fs ? 'max-h-screen' : ''} bg-black`} playsInline autoPlay preload="auto" controlsList="nodownload noplaybackrate" poster={play?.poster || undefined} onClick={onSurfaceClick} onDoubleClick={toggleFs}>{subUrl && <track key={subUrl} id="sub-on" kind="subtitles" src={subUrl} srcLang={subTrack?.lang || 'und'} label={subTrack ? trackLabel(subTrack) : ''} default />}</video>
      {!introDone && intro && (
        <div className="absolute inset-0 z-30 bg-black flex items-center justify-center">
          <video ref={introRef} src={intro} className="w-full h-full object-contain bg-black" playsInline preload="auto" onEnded={() => setIntroDone(true)} onError={() => setIntroDone(true)} />
          <button type="button" onClick={() => setIntroDone(true)} className="absolute bottom-6 right-6 px-3 py-1.5 rounded-lg bg-white/15 hover:bg-white/30 text-white text-sm backdrop-blur transition-colors" style={{ bottom: 'max(1.5rem, env(safe-area-inset-bottom))' }}>{S.skipIntro} »</button>
        </div>
      )}
      {subIdx !== null && subState[subIdx]?.status === 'pending' && status === 'playing' && <div className="absolute bottom-20 left-1/2 -translate-x-1/2 text-xs bg-black/60 text-white px-2 py-1 rounded pointer-events-none">{S.subPreparingLong}</div>}
      {subMsg && <div className="absolute bottom-20 left-1/2 -translate-x-1/2 text-xs bg-black/70 text-white px-2 py-1 rounded pointer-events-none" role="status">{subMsg}</div>}
      {/* Titre (haut) — n'empiète plus sur les boutons : ceux-ci sont dans la barre du bas */}
      {(play?.title || subtitle) && status !== 'error' && (
        <div className={`absolute top-0 inset-x-0 p-3 pointer-events-none bg-gradient-to-b from-black/70 to-transparent transition-opacity ${showBar ? 'opacity-100' : 'opacity-0'}`}>
          <div className="text-white font-semibold truncate drop-shadow">{play?.title}</div>
          {subtitle && <div className="text-white/80 text-sm truncate">{subtitle}</div>}
        </div>
      )}
      {/* États */}
      {(status === 'loading' || status === 'retry') && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 pointer-events-none text-white/90">
          <Loader2 size={36} className="animate-spin" />
          <span className="text-sm bg-black/50 px-2 py-0.5 rounded">{status === 'retry' ? S.streamRetry : S.loadingStream}</span>
          {slow && <div className="pointer-events-auto flex flex-col items-center gap-2"><button type="button" className="btn-secondary btn-sm" onClick={runDiag} disabled={diag === '…'}>{S.diag}</button></div>}
        </div>
      )}
      {status === 'blocked' && (
        <button type="button" onClick={manualPlay} className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/50 text-white" aria-label={S.play}>
          <span className="w-20 h-20 rounded-full bg-accent flex items-center justify-center shadow-lg"><Play size={40} className="ml-1" /></span>
          <span className="text-sm">{S.clickToPlay}</span>
        </button>
      )}
      {status === 'playing' && paused && (
        <button type="button" onClick={togglePlay} className="absolute inset-0 flex items-center justify-center text-white" aria-label={S.play}>
          <span className="w-16 h-16 rounded-full bg-black/55 flex items-center justify-center"><Play size={32} className="ml-1" /></span>
        </button>
      )}
      {status === 'error' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/80 text-white p-4 text-center">
          <AlertTriangle size={36} className="text-amber-400" />
          <p className="text-sm max-w-sm">{errMsg}</p>
          <div className="flex gap-2"><button type="button" className="btn-primary" onClick={retry}><RotateCw size={16} />{S.retry}</button><button type="button" className="btn-secondary" onClick={runDiag} disabled={diag === '…'}>{S.diag}</button></div>
        </div>
      )}
      {diag && diag !== '…' && <div className="fixed inset-0 z-[100] bg-black/85 flex flex-col items-center justify-center p-4 gap-3" onClick={() => setDiag('')}>
        <textarea readOnly className="w-full max-w-lg h-[60vh] text-[11px] font-mono bg-black/80 text-white border border-white/20 rounded p-2 text-left" value={diag} onClick={(e) => e.stopPropagation()} onFocus={(e) => e.target.select()} />
        <div className="flex gap-2" onClick={(e) => e.stopPropagation()}><button type="button" className="btn-primary" onClick={() => { try { navigator.clipboard?.writeText(diag); } catch {} }}>Copier</button><button type="button" className="btn-secondary" onClick={() => setDiag('')}>Fermer</button></div>
      </div>}
      {/* Barre de contrôle unique (bas) : lecture, position / durée totale, précédent / suivant, son, plein écran */}
      {status !== 'error' && (
        <div className={`absolute bottom-0 inset-x-0 px-2 pt-8 pb-1 bg-gradient-to-t from-black/80 via-black/40 to-transparent transition-opacity ${showBar ? 'opacity-100' : 'opacity-0 pointer-events-none'}`} onClick={(e) => e.stopPropagation()} style={{ paddingBottom: fs ? 'max(.25rem, env(safe-area-inset-bottom))' : undefined }}>
          {canSeek && (
            <div className="flex items-center gap-2 text-[11px] sm:text-xs text-white font-mono px-1">
              <span className="tabular-nums">{fmtTime(pos)}</span>
              <input type="range" min={0} max={Math.floor(total)} step={1} value={Math.floor(pos)} aria-label={S.duration}
                onChange={(e) => setDrag(Number(e.target.value))} onPointerUp={commitDrag} onMouseUp={commitDrag} onTouchEnd={commitDrag} onKeyUp={commitDrag} onBlur={commitDrag}
                className="flex-1 accent-indigo-500 h-1.5 cursor-pointer min-w-0"
                style={{ background: `linear-gradient(90deg, rgba(255,255,255,.35) ${Math.min(100, (session ? (offset + produced) / total : 1) * 100)}%, rgba(255,255,255,.12) 0)` }} />
              <span className="tabular-nums">{fmtTime(total)}</span>
            </div>
          )}
          <div className="flex items-center gap-0.5 sm:gap-1">
            <button type="button" className={btn} onClick={togglePlay} title={paused ? S.play : S.pause} aria-label={paused ? S.play : S.pause}>{paused ? <Play size={20} /> : <Pause size={20} />}</button>
            {onPrev && <button type="button" className={btn} onClick={onPrev} title={S.prevEp} aria-label={S.prevEp}><SkipBack size={18} /></button>}
            {onNext && <button type="button" className={btn} onClick={onNext} title={S.nextEp} aria-label={S.nextEp}><SkipForward size={18} /></button>}
            {live && <span className="ml-1 inline-flex items-center gap-1 text-[11px] font-semibold text-white"><span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />{S.live.toUpperCase()}</span>}
            <span className="flex-1" />
            <button type="button" className={btn} onClick={toggleMute} title={muted ? S.unmute : S.mute} aria-label={muted ? S.unmute : S.mute}>{muted || vol === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}</button>
            <input type="range" min={0} max={1} step={0.05} value={muted ? 0 : vol} onChange={(e) => setVolume(Number(e.target.value))} className="hidden sm:block w-20 accent-indigo-500 h-1 cursor-pointer" aria-label={S.volume} />
            {hasTracks && <div className="relative"><button type="button" className={`${btn} ${tracksOpen ? 'bg-white/20' : ''}`} onClick={() => setTracksOpen((o) => !o)} title={S.tracks} aria-label={S.tracks} aria-expanded={tracksOpen}><Captions size={18} /></button>
              {tracksOpen && <div className="absolute bottom-12 right-0 w-64 max-h-[60vh] overflow-y-auto rounded-xl bg-black/90 border border-white/15 shadow-2xl text-sm p-2 space-y-2 z-20" onMouseLeave={() => setTracksOpen(false)}>
                {(tracks.audio?.length || 0) > 1 && <div><div className="px-2 py-1 text-[11px] uppercase tracking-wide text-white/50">{S.audioTracks}</div>{tracks.audio.map((a) => <button key={a.index} type="button" className={`w-full text-left px-2 py-1.5 rounded-lg hover:bg-white/10 ${play?.audio === a.index ? 'text-accent font-semibold' : 'text-white'}`} onClick={() => { setTracksOpen(false); if (play?.audio !== a.index && onAudioChange) onAudioChange(a.index, videoRef.current ? offset + (videoRef.current.currentTime || 0) : 0); }}>{play?.audio === a.index ? '● ' : '○ '}{trackLabel(a)}{a.channels ? <span className="text-white/40 text-xs"> · {a.channels === 6 ? '5.1' : a.channels === 8 ? '7.1' : a.channels === 1 ? 'mono' : 'stéréo'}{a.codec ? ` ${a.codec.toUpperCase()}` : ''}</span> : null}</button>)}</div>}
                {(tracks.subs?.length || 0) > 0 && <div><div className="px-2 py-1 text-[11px] uppercase tracking-wide text-white/50">{S.subtitles}</div><button type="button" className={`w-full text-left px-2 py-1.5 rounded-lg hover:bg-white/10 ${subIdx === null ? 'text-accent font-semibold' : 'text-white'}`} onClick={() => { setSubIdx(null); setTracksOpen(false); }}>{subIdx === null ? '● ' : '○ '}{S.subtitlesOff}</button>{tracks.subs.map((t) => <button key={t.index} type="button" className={`w-full text-left px-2 py-1.5 rounded-lg hover:bg-white/10 ${subIdx === t.index ? 'text-accent font-semibold' : 'text-white'}`} onClick={() => { setSubIdx(t.index); setTracksOpen(false); }}>{subIdx === t.index ? '● ' : '○ '}{trackLabel(t)}{t.forced ? <span className="text-white/40 text-xs"> · {S.forced}</span> : null}{subIdx === t.index && subState[t.index]?.status === 'pending' ? <span className="text-amber-300 text-xs"> · {S.subPreparing}</span> : subIdx === t.index && subState[t.index]?.status === 'error' ? <span className="text-red-300 text-xs"> · {S.subError}</span> : null}</button>)}</div>}
              </div>}
            </div>}
            <button type="button" className={btn} onClick={toggleFs} title={fs ? S.exitFullscreen : S.fullscreen} aria-label={fs ? S.exitFullscreen : S.fullscreen}>{fs ? <Minimize size={18} /> : <Maximize size={18} />}</button>
          </div>
        </div>
      )}
    </div>
  );
}
export default memo(Player);
