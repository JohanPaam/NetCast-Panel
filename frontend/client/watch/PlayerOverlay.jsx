// Lecture plein écran d'un film ou d'un épisode (overlay) : titre, fermeture, épisode suivant/précédent, enchaînement auto.
import { useEffect, useState } from 'react';
import { ChevronLeft, SkipForward, X } from 'lucide-react';
import { STR } from '../strings.js';
import Player from './Player.jsx';
import { useClient } from '../App.jsx';

const S = STR.watch;
const AUTO_NEXT_SECS = 8;

export default function PlayerOverlay({ play, title, subtitle, startAt = 0, resumeKey, onClose, onNext, onPrev, onAudioChange, noIntro = false }) {
  const { config } = useClient();
  const [countdown, setCountdown] = useState(null);
  useEffect(() => { document.body.style.overflow = 'hidden'; const h = (e) => { if (e.key === 'Escape' && !document.fullscreenElement) onClose(); }; window.addEventListener('keydown', h); return () => { document.body.style.overflow = ''; window.removeEventListener('keydown', h); }; }, [onClose]);
  useEffect(() => { setCountdown(null); }, [play?.url]);
  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) { onNext && onNext(); return; }
    const id = setTimeout(() => setCountdown((c) => c - 1), 1000); return () => clearTimeout(id);
  }, [countdown, onNext]);
  const ended = () => { if (onNext) setCountdown(AUTO_NEXT_SECS); };
  return (
    <div className="fixed inset-0 z-[70] bg-black flex flex-col" role="dialog" aria-modal="true" aria-label={title}>
      <div className="flex items-center gap-2 px-2 sm:px-3 h-12 text-white shrink-0" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
        <button type="button" className="p-2 rounded-lg hover:bg-white/10" onClick={onClose} aria-label={S.close}><ChevronLeft size={22} /></button>
        <div className="min-w-0"><div className="font-semibold truncate">{title}</div>{subtitle && <div className="text-xs text-white/70 truncate">{subtitle}</div>}</div>
        <button type="button" className="ml-auto p-2 rounded-lg hover:bg-white/10" onClick={onClose} aria-label={S.close}><X size={20} /></button>
      </div>
      <div className="flex-1 min-h-0 relative">
        <div className="absolute inset-0"><Player play={play} startAt={startAt} resumeKey={resumeKey} intro={noIntro ? null : config?.vod_intro || null} onAudioChange={onAudioChange} onEnded={ended} onNext={onNext} onPrev={onPrev} className="w-full h-full" /></div>
        {countdown !== null && (
          <div className="absolute bottom-16 right-4 card p-3 flex items-center gap-3 shadow-2xl z-10">
            <span className="text-sm text-ink">{S.nextIn(countdown)}</span>
            <button type="button" className="btn-primary !py-1.5 !px-3" onClick={() => { setCountdown(null); onNext && onNext(); }}><SkipForward size={16} />{S.nextEp}</button>
            <button type="button" className="btn-secondary !py-1.5 !px-3" onClick={() => setCountdown(null)}>{STR.cancel}</button>
          </div>
        )}
      </div>
    </div>
  );
}
