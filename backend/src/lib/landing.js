// Page d'accueil publique (racine du panel) : mise en page par défaut, fusion avec la configuration, rendu HTML côté serveur.
// Servie sur « / » quand un access code masque le panel (sinon sur /landing). Aucun JS requis côté visiteur.
export const LANDING_VERSION = 1;

export const LANDING_BLOCKS = {
  hero: { label: 'Hero (logo + titre + boutons)', props: { logo: '', title: 'NetCast', subtitle: 'Votre télévision, partout.', text: '', align: 'center', buttons: [{ label: 'Découvrir nos offres', href: 'https://', style: 'primary' }], logo_size: 96 } },
  text: { label: 'Texte', props: { title: '', text: '', align: 'left' } },
  buttons: { label: 'Boutons', props: { buttons: [{ label: 'Notre site', href: 'https://', style: 'primary' }], align: 'center' } },
  cards: { label: 'Cartes (grille)', props: { columns: 3, items: [{ icon: '📺', title: 'TV en direct', text: 'Des centaines de chaînes en HD.' }, { icon: '🎬', title: 'Films & séries', text: 'Un catalogue mis à jour chaque semaine.' }, { icon: '⚡', title: 'Stable', text: 'Des serveurs répartis pour une lecture fluide.' }] } },
  image: { label: 'Image', props: { url: '', caption: '', link: '', width: 'md' } },
  html: { label: 'HTML libre', props: { html: '' } },
  divider: { label: 'Séparateur', props: { spacing: 'md' } },
  footer: { label: 'Pied de page', props: { text: '© NetCast', links: [] } },
};

export function defaultLanding() {
  return {
    version: LANDING_VERSION,
    enabled: true,
    title: 'NetCast',
    theme: { bg: '#0b0f17', bg2: '#121a28', text: '#e5e7eb', muted: '#94a3b8', accent: '#6366f1', font: '', radius: '14', css: '' },
    blocks: [
      { id: 'l_hero', type: 'hero', visible: true, props: { ...LANDING_BLOCKS.hero.props } },
      { id: 'l_cards', type: 'cards', visible: true, props: { ...LANDING_BLOCKS.cards.props } },
      { id: 'l_footer', type: 'footer', visible: true, props: { ...LANDING_BLOCKS.footer.props } },
    ],
  };
}

export function mergeLanding(saved) {
  const d = defaultLanding();
  if (!saved || typeof saved !== 'object') return d;
  const out = { ...d, ...saved, theme: { ...d.theme, ...(saved.theme || {}) } };
  out.enabled = saved.enabled !== false;
  out.blocks = Array.isArray(saved.blocks) ? saved.blocks.filter((b) => b && LANDING_BLOCKS[b.type]).map((b, i) => ({ id: b.id || `l_${i}`, type: b.type, visible: b.visible !== false, props: { ...LANDING_BLOCKS[b.type].props, ...(b.props || {}) } })) : d.blocks;
  return out;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => { const s = String(u || '').trim(); return /^(https?:\/\/|\/|mailto:|tel:|#)/i.test(s) ? s : '#'; };
const safeColor = (c, fb) => (/^#[0-9a-f]{3,8}$/i.test(String(c || '')) || /^(rgb|hsl)a?\([^)]*\)$/i.test(String(c || ''))) ? c : fb;
const nl2p = (t) => esc(t).split(/\n{2,}/).map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');
const btns = (list, align) => {
  const items = (Array.isArray(list) ? list : []).filter((b) => b && b.label);
  if (!items.length) return '';
  return `<div class="btns ${esc(align || 'center')}">${items.map((b) => `<a class="btn ${['primary', 'secondary', 'link'].includes(b.style) ? b.style : 'primary'}" href="${esc(safeUrl(b.href))}"${/^https?:/i.test(b.href || '') ? ' target="_blank" rel="noopener"' : ''}>${esc(b.label)}</a>`).join('')}</div>`;
};

function renderBlock(b, ctx) {
  const p = b.props || {};
  switch (b.type) {
    case 'hero': {
      const logo = p.logo || ctx.logo;
      return `<section class="hero ${esc(p.align || 'center')}">${logo ? `<img class="logo" src="${esc(safeUrl(logo))}" alt="${esc(ctx.name)}" style="height:${Number(p.logo_size) || 96}px">` : ''}${p.title ? `<h1>${esc(p.title)}</h1>` : ''}${p.subtitle ? `<p class="sub">${esc(p.subtitle)}</p>` : ''}${p.text ? `<div class="body">${nl2p(p.text)}</div>` : ''}${btns(p.buttons, p.align || 'center')}</section>`;
    }
    case 'text': return `<section class="text ${esc(p.align || 'left')}">${p.title ? `<h2>${esc(p.title)}</h2>` : ''}${p.text ? `<div class="body">${nl2p(p.text)}</div>` : ''}</section>`;
    case 'buttons': return `<section>${btns(p.buttons, p.align || 'center')}</section>`;
    case 'cards': {
      const cols = Math.min(4, Math.max(1, Number(p.columns) || 3));
      const items = (Array.isArray(p.items) ? p.items : []).filter(Boolean);
      return `<section class="cards" style="--cols:${cols}">${items.map((c) => `<div class="card">${c.icon ? `<div class="icon">${esc(c.icon)}</div>` : ''}${c.title ? `<h3>${esc(c.title)}</h3>` : ''}${c.text ? `<p>${esc(c.text)}</p>` : ''}${c.link ? `<a href="${esc(safeUrl(c.link))}" class="more">${esc(c.link_label || 'En savoir plus')} →</a>` : ''}</div>`).join('')}</section>`;
    }
    case 'image': {
      if (!p.url) return '';
      const w = { sm: '320px', md: '640px', lg: '900px', full: '100%' }[p.width] || '640px';
      const img = `<img src="${esc(safeUrl(p.url))}" alt="${esc(p.caption || '')}" style="max-width:${w}">`;
      return `<section class="image">${p.link ? `<a href="${esc(safeUrl(p.link))}">${img}</a>` : img}${p.caption ? `<div class="caption">${esc(p.caption)}</div>` : ''}</section>`;
    }
    case 'html': return `<section class="html">${String(p.html || '')}</section>`;
    case 'divider': return `<hr class="divider ${esc(p.spacing || 'md')}">`;
    case 'footer': {
      const links = (Array.isArray(p.links) ? p.links : []).filter((l) => l && l.label);
      return `<footer>${p.text ? `<div>${esc(p.text)}</div>` : ''}${links.length ? `<nav>${links.map((l) => `<a href="${esc(safeUrl(l.href))}">${esc(l.label)}</a>`).join('')}</nav>` : ''}</footer>`;
    }
    default: return '';
  }
}

/** HTML complet de la page. ctx : { name (nom du panel), logo (URL par défaut) } */
export function renderLanding(page, ctx = {}) {
  const l = mergeLanding(page);
  const th = l.theme || {};
  const bg = safeColor(th.bg, '#0b0f17'), bg2 = safeColor(th.bg2, '#121a28'), text = safeColor(th.text, '#e5e7eb'), muted = safeColor(th.muted, '#94a3b8'), accent = safeColor(th.accent, '#6366f1');
  const radius = Math.max(0, Math.min(40, Number(th.radius) || 14));
  const font = th.font ? `${String(th.font).replace(/[<>"']/g, '')}, ` : '';
  const title = esc(l.title || ctx.name || 'NetCast');
  const body = l.blocks.filter((b) => b.visible !== false).map((b) => renderBlock(b, { name: l.title || ctx.name || 'NetCast', logo: ctx.logo || '' })).join('\n');
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><meta name="robots" content="noindex">
<link rel="icon" href="/icons/icon-192.png"><style>
:root{--bg:${bg};--bg2:${bg2};--text:${text};--muted:${muted};--accent:${accent};--radius:${radius}px}
*{box-sizing:border-box}html,body{margin:0;padding:0}body{background:var(--bg);color:var(--text);font-family:${font}system-ui,-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.55;min-height:100vh;display:flex;flex-direction:column}
main{flex:1;width:100%;max-width:1040px;margin:0 auto;padding:40px 20px;display:flex;flex-direction:column;gap:36px}
section.center,section.hero.center{text-align:center}section.right{text-align:right}
.hero{padding:48px 0 16px}.hero .logo{display:inline-block;object-fit:contain;margin-bottom:20px;max-width:80%}
h1{font-size:clamp(2rem,5vw,3.4rem);line-height:1.1;margin:0 0 12px;letter-spacing:-.02em}h2{font-size:1.7rem;margin:0 0 10px}h3{margin:0 0 6px;font-size:1.1rem}
.sub{font-size:1.25rem;color:var(--muted);margin:0 0 18px}.body p{margin:0 0 10px;color:var(--text)}
.btns{display:flex;flex-wrap:wrap;gap:12px;margin-top:22px}.btns.center{justify-content:center}.btns.right{justify-content:flex-end}
.btn{display:inline-flex;align-items:center;padding:12px 24px;border-radius:999px;font-weight:600;text-decoration:none;font-size:1rem;transition:transform .12s,filter .12s}.btn:hover{transform:translateY(-1px);filter:brightness(1.1)}
.btn.primary{background:var(--accent);color:#fff;box-shadow:0 8px 24px -8px var(--accent)}.btn.secondary{background:var(--bg2);color:var(--text);border:1px solid rgba(255,255,255,.1)}.btn.link{color:var(--accent);padding-left:6px;padding-right:6px}
.cards{display:grid;grid-template-columns:repeat(var(--cols),minmax(0,1fr));gap:16px}@media(max-width:760px){.cards{grid-template-columns:1fr 1fr}}@media(max-width:480px){.cards{grid-template-columns:1fr}}
.card{background:var(--bg2);border:1px solid rgba(255,255,255,.06);border-radius:var(--radius);padding:22px}.card .icon{font-size:1.8rem;margin-bottom:8px}.card p{margin:0;color:var(--muted)}.card .more{display:inline-block;margin-top:10px;color:var(--accent);text-decoration:none}
.image{text-align:center}.image img{width:100%;height:auto;border-radius:var(--radius)}.caption{color:var(--muted);font-size:.9rem;margin-top:8px}
hr.divider{border:0;border-top:1px solid rgba(255,255,255,.08);margin:0}hr.divider.sm{margin:-18px 0}hr.divider.lg{margin:24px 0}
footer{padding:24px 20px;text-align:center;color:var(--muted);font-size:.9rem;border-top:1px solid rgba(255,255,255,.06)}footer nav{display:flex;gap:16px;justify-content:center;margin-top:8px;flex-wrap:wrap}footer a{color:var(--muted);text-decoration:none}footer a:hover{color:var(--text)}
${String(th.css || '').replace(/<\/style/gi, '')}
</style></head><body><main>
${body}
</main></body></html>`;
}
