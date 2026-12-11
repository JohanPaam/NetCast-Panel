import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import { initTheme } from './lib/theme.js';
import { detectLang, loadLang } from './lib/i18n.js';
initTheme();
// la langue est chargée AVANT l'application : les textes des modules (tableaux de paramètres…) sont traduits à l'import
loadLang(detectLang()).then(() => import('./App.jsx')).then(({ default: App }) => {
  ReactDOM.createRoot(document.getElementById('root')).render(<React.StrictMode><App /></React.StrictMode>);
});
