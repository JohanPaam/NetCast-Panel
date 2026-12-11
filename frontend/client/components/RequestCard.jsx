// Carte d'une demande (poster, titre, type, détails, statut, note admin, suppression si en attente)
import { Film, Clapperboard, Tv, MonitorSmartphone, MessageSquareText, Trash2 } from 'lucide-react';
import { StatusBadge } from './ui.jsx';
import { fmtDate } from '../lib/api.js';
import { STR } from '../strings.js';

const ICONS = { add_movie: Film, add_series: Clapperboard, bug_channel: Tv, bug_movie: Film, bug_series: Clapperboard, bug_device: MonitorSmartphone, other: MessageSquareText };

export function requestDetails(r) {
  const d = [];
  if (r.kind === 'bug_channel') {
    if (r.channel_name) d.push([STR.detail.channel, r.channel_name]);
    if (r.bug_type) d.push([STR.detail.bugType, STR.bugTypes[r.bug_type] || r.bug_type]);
  }
  if (r.year) d.push([STR.detail.year, r.year]);
  if (r.season) d.push([STR.detail.season, r.season]);
  if (r.episode) d.push([STR.detail.episode, r.episode]);
  if (r.platform) d.push([STR.detail.platform, r.platform]);
  if (r.kind !== 'bug_channel' && r.bug_type && r.kind.startsWith('bug_')) d.push([STR.detail.bugType, STR.bugTypes[r.bug_type] || r.bug_type]);
  return d;
}

export default function RequestCard({ r, onDelete }) {
  const Icon = ICONS[r.kind] || MessageSquareText;
  const title = r.title || r.channel_name || STR.kinds[r.kind] || '—';
  const details = requestDetails(r);
  return (
    <article className="card p-4 flex gap-4 animate-[fadeIn_.2s]">
      {r.poster ? <img src={r.poster} alt="" loading="lazy" className="w-14 h-20 sm:w-16 sm:h-24 rounded-lg object-cover bg-bg-3 shrink-0" />
        : <div className="w-14 h-20 sm:w-16 sm:h-24 rounded-lg bg-bg-3 text-ink-muted flex items-center justify-center shrink-0" aria-hidden="true"><Icon size={22} /></div>}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
          <div className="min-w-0">
            <h3 className="font-semibold text-ink-strong leading-tight break-words">{title}</h3>
            <div className="text-xs text-accent font-medium mt-0.5">{STR.kinds[r.kind] || r.kind}</div>
          </div>
          <StatusBadge status={r.status} />
        </div>
        {details.length > 0 && <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-0.5 text-sm">{details.map(([k, v]) => <div key={k} className="flex gap-1 min-w-0"><dt className="text-ink-muted">{k} :</dt><dd className="text-ink truncate">{v}</dd></div>)}</dl>}
        {r.description && <p className="mt-2 text-sm text-ink-soft whitespace-pre-wrap break-words">{r.description}</p>}
        {r.admin_note && <div className="mt-2 rounded-lg bg-accent/10 border border-accent/25 px-3 py-2 text-sm"><span className="text-xs font-semibold text-accent block mb-0.5">{STR.adminNote}</span><span className="text-ink whitespace-pre-wrap break-words">{r.admin_note}</span></div>}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
          <span>{STR.updatedAt(fmtDate(r.updated_at || r.created_at))}</span>
          {r.status === 'pending' && onDelete && <button type="button" className="btn-ghost !py-1 !px-2 text-xs text-red-400 hover:text-red-500" onClick={() => onDelete(r)}><Trash2 size={14} />{STR.delete}</button>}
        </div>
      </div>
    </article>
  );
}
