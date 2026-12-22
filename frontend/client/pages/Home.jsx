// Accueil de l'espace client : en-tête + blocs du site builder (mise en page publiée par l'admin, ou mise en page par défaut)
import { Link } from 'react-router-dom';
import { LogOut, Activity, CalendarDays, Gauge } from 'lucide-react';
import { useClient } from '../App.jsx';
import { Brand, ThemeToggle, useConfirm } from '../components/ui.jsx';
import { BlockRenderer, SmartLink } from '../components/blocks.jsx';
import { STR } from '../strings.js';

export default function Home() {
  const { config, me, logout, site, preview } = useClient();
  const [confirm, confirmDialog] = useConfirm();
  const s = site || { header: {}, home: { blocks: [] }, nav: [], footer: {} }; const H = s.header || {};
  return (
    <div className="min-h-screen">
      {preview && <div className="bg-amber-500 text-black text-xs text-center py-1 font-medium">{STR.previewBanner}</div>}
      <header className="sticky top-0 z-20 bg-bg/80 backdrop-blur border-b border-line" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
        <div className="max-w-5xl mx-auto px-4 h-14 flex items-center gap-2">
          {H.show_logo !== false && <Brand config={config} />}
          <nav className="hidden md:flex items-center gap-1 ml-4">{(s.nav || []).map((l, i) => <SmartLink key={i} to={l.to || l.href} className="px-3 py-1.5 rounded-lg text-sm text-ink-soft hover:text-ink hover:bg-bg-3">{l.label}</SmartLink>)}</nav>
          <div className="ml-auto flex items-center gap-1">
            <Link to="/guide" className="btn-secondary !py-1.5 !px-3" title={STR.watch.guide}><CalendarDays size={16} /><span className="hidden sm:inline">{STR.watch.guide}</span></Link>
            {config?.speedtest && <Link to="/speedtest" className="btn-secondary !py-1.5 !px-3" title={STR.speed.tab}><Gauge size={16} /><span className="hidden sm:inline">{STR.speed.tab}</span></Link>}
            {H.show_status_link !== false && <Link to="/status" className="btn-secondary !py-1.5 !px-3" title={STR.status.tab}><Activity size={16} /><span className="hidden sm:inline">{STR.status.tab}</span></Link>}
            {H.show_theme_toggle !== false && (s.theme?.mode || 'user') === 'user' && <ThemeToggle />}
            {H.show_logout !== false && <button type="button" className="btn-secondary !py-1.5 !px-3" onClick={logout} aria-label={STR.logout} title={STR.logout}><LogOut size={16} /><span className="hidden sm:inline">{STR.logout}</span></button>}
          </div>
        </div>
        {!!(s.nav || []).length && <div className="md:hidden flex gap-1 overflow-x-auto px-4 pb-2">{(s.nav || []).map((l, i) => <SmartLink key={i} to={l.to || l.href} className="chip whitespace-nowrap">{l.label}</SmartLink>)}</div>}
      </header>
      <main className="max-w-5xl mx-auto px-4 py-6 pb-16">
        {H.greeting !== false && <h1 className="text-2xl sm:text-3xl font-bold text-ink-strong mb-5 break-words">{STR.hello(me.username)}</h1>}
        <BlockRenderer blocks={s.home?.blocks || []} layout={s.home?.layout || 'default'} confirm={confirm} />
      </main>
      {(s.footer?.text || s.footer?.links?.length) ? <footer className="border-t border-line py-6 text-center text-xs text-ink-muted"><div className="max-w-5xl mx-auto px-4 space-y-2">{!!s.footer.links?.length && <div className="flex flex-wrap justify-center gap-3">{s.footer.links.map((l, i) => <SmartLink key={i} to={l.to || l.href} className="hover:text-ink">{l.label}</SmartLink>)}</div>}{s.footer.text && <div className="whitespace-pre-wrap">{s.footer.text}</div>}</div></footer> : null}
      {confirmDialog}
    </div>
  );
}
