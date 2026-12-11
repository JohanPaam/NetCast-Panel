// Site builder de l'espace client : mise en page par défaut (identique à l'accueil historique) + fusion avec la configuration enregistrée.
export const SITE_VERSION = 1;

/** Types de blocs disponibles : système (données du panel) et libres (contenu) */
export const BLOCK_TYPES = {
  watch_cta: { label: 'Lecteur web (bandeau)', system: true, props: { title: '', subtitle: '' } },
  subscription: { label: 'Abonnement + e-mail', system: true, props: { title: '' } },
  help: { label: 'Aide / nouvelle demande', system: true, props: { title: '', text: '' } },
  requests: { label: 'Mes demandes', system: true, props: {} },
  status: { label: 'Status des services', system: true, props: { title: '', compact: false } },
  notice: { label: 'Bandeau d\'information (réglage « notice »)', system: true, props: {} },
  hero: { label: 'Hero (grand titre)', props: { title: 'Bienvenue', subtitle: '', image: '', align: 'left', buttons: [] } },
  text: { label: 'Texte', props: { title: '', text: '', align: 'left' } },
  html: { label: 'HTML libre', props: { html: '' } },
  image: { label: 'Image', props: { url: '', caption: '', link: '', width: 'full' } },
  buttons: { label: 'Boutons', props: { buttons: [{ label: 'Lecteur web', to: '/watch', style: 'primary' }], align: 'left' } },
  cards: { label: 'Cartes (grille)', props: { columns: 3, items: [{ icon: '📺', title: 'TV en direct', text: 'Des centaines de chaînes.', link: '' }] } },
  faq: { label: 'FAQ (questions / réponses)', props: { title: 'Questions fréquentes', items: [{ q: 'Comment installer l\'application ?', a: 'Installez une application IPTV compatible Xtream Codes puis saisissez vos identifiants.' }] } },
  video: { label: 'Vidéo (URL mp4 / YouTube)', props: { url: '', caption: '' } },
  divider: { label: 'Séparateur', props: { spacing: 'md' } },
  countdown: { label: 'Compte à rebours', props: { title: '', date: '' } },
};

export function defaultSite() {
  return {
    version: SITE_VERSION,
    theme: { mode: 'user', accent: '', bg: '', card: '', text: '', font: '', radius: '', css: '' }, // mode : user (bouton clair/sombre) | dark | light
    header: { show_logo: true, show_theme_toggle: true, show_status_link: true, show_logout: true, greeting: true },
    nav: [], // liens supplémentaires du menu : { label, to (interne) | href (externe) }
    footer: { text: '', links: [] },
    home: {
      blocks: [
        { id: 'b_watch', type: 'watch_cta', visible: true, props: { title: '', subtitle: '' } },
        { id: 'b_sub', type: 'subscription', visible: true, props: { title: '' } },
        { id: 'b_help', type: 'help', visible: true, props: { title: '', text: '' } },
        { id: 'b_requests', type: 'requests', visible: true, props: {} },
      ],
      layout: 'default', // default : abonnement + aide côte à côte comme avant ; stack : chaque bloc sur toute la largeur
    },
    login: { title: '', text: '', image: '' },
  };
}

/** Fusionne une configuration enregistrée avec les valeurs par défaut (tolérant aux champs manquants) */
export function mergeSite(saved) {
  const d = defaultSite();
  if (!saved || typeof saved !== 'object') return d;
  const out = { ...d, ...saved, theme: { ...d.theme, ...(saved.theme || {}) }, header: { ...d.header, ...(saved.header || {}) }, footer: { ...d.footer, ...(saved.footer || {}) }, login: { ...d.login, ...(saved.login || {}) }, home: { ...d.home, ...(saved.home || {}) } };
  out.nav = Array.isArray(saved.nav) ? saved.nav : d.nav;
  out.home.blocks = Array.isArray(saved.home?.blocks) ? saved.home.blocks.filter((b) => b && BLOCK_TYPES[b.type]).map((b, i) => ({ id: b.id || `b_${i}`, type: b.type, visible: b.visible !== false, props: { ...BLOCK_TYPES[b.type].props, ...(b.props || {}) } })) : d.home.blocks;
  return out;
}
