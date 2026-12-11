// Onglet « Status des services » de l'espace client
import { Link } from 'react-router-dom';
import { ArrowLeft, LogOut } from 'lucide-react';
import { useClient } from '../App.jsx';
import { Brand, ThemeToggle } from '../components/ui.jsx';
import ServiceStatus from '../components/ServiceStatus.jsx';
import { STR } from '../strings.js';

export default function Status() {
  const { config, logout } = useClient();
  return <div className="min-h-screen">
    <header className="sticky top-0 z-20 bg-bg/80 backdrop-blur border-b border-line" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
      <div className="max-w-5xl mx-auto px-4 h-14 flex items-center gap-2">
        <Link to="/" className="btn-icon" aria-label={STR.back}><ArrowLeft size={18} /></Link>
        <Brand config={config} />
        <div className="ml-auto flex items-center gap-1"><ThemeToggle /><button type="button" className="btn-secondary !py-1.5 !px-3" onClick={logout} aria-label={STR.logout}><LogOut size={16} /><span className="hidden sm:inline">{STR.logout}</span></button></div>
      </div>
    </header>
    <main className="max-w-5xl mx-auto px-4 py-6 pb-16">
      <h1 className="text-2xl sm:text-3xl font-bold text-ink-strong mb-1">{STR.status.title}</h1>
      <p className="text-sm text-ink-soft mb-5">{STR.status.sub}</p>
      <ServiceStatus />
    </main>
  </div>;
}
