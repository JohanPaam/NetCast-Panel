import React from 'react';
import { t } from '../lib/i18n.js';

/** Affiche l'erreur d'une page au lieu d'un écran vide (et permet de la copier pour le support). */
export default class ErrorBoundary extends React.Component {
  constructor(p) { super(p); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error, info) { this.setState({ info }); try { console.error('[NetCast] erreur de rendu', error, info?.componentStack); } catch {} }
  componentDidUpdate(prev) { if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null, info: null }); }
  render() {
    if (!this.state.error) return this.props.children;
    const e = this.state.error; const details = `${e?.message || e}\n${e?.stack || ''}\n${this.state.info?.componentStack || ''}`;
    return (
      <div className="m-6 rounded-xl border border-red-500/40 bg-red-500/10 p-5 text-sm text-slate-200 space-y-3">
        <div className="font-semibold text-red-300">{t('Cette page a rencontré une erreur')}</div>
        <div>{t('Le reste du panel fonctionne. Rechargez la page ; si le problème persiste, copiez le détail ci-dessous et transmettez-le au support.')}</div>
        <pre className="max-h-64 overflow-auto rounded-md bg-black/40 p-3 text-[11px] whitespace-pre-wrap break-all">{details}</pre>
        <div className="flex gap-2">
          <button className="btn-primary" onClick={() => location.reload()}>{t('Recharger')}</button>
          <button className="btn-secondary" onClick={() => { try { navigator.clipboard.writeText(details); } catch {} }}>{t('Copier le détail')}</button>
        </div>
      </div>
    );
  }
}
