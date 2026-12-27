// « Bilan » (wrapped) : page publique par jeton (/wrapped/<token>), JSON associé, audience globale (admin / revendeur).
import { one } from '../db/pool.js';
import { getSetting } from '../lib/settings.js';
import { lineStats, audienceStats, readWrappedToken, globalHighlights, resetStats } from '../services/watchStats.js';
import { sendWrappedToAll, wrappedMailJob, sendWrappedToLine, smtpConfigured } from '../services/mailer.js';
import { audit } from '../lib/logger.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Page autonome (aucune dépendance externe) : cartes façon « story », navigation clavier / clic / swipe */
export function renderWrappedHtml(data, { username, panel, year }) {
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${esc(panel)} — Bilan ${year} de ${esc(username)}</title>
<meta name="robots" content="noindex">
<style>
:root{--bg:#07070f;--fg:#fff;--muted:rgba(255,255,255,.7);--a:#7c3aed;--b:#06b6d4;--c:#f43f5e;--d:#f59e0b;--e:#10b981}
*{box-sizing:border-box;margin:0;padding:0}html,body{height:100%;background:var(--bg);color:var(--fg);font-family:Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased;overflow:hidden}
#app{position:fixed;inset:0;display:flex;align-items:center;justify-content:center}
.card{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:48px 28px 64px;opacity:0;transform:scale(.96) translateY(12px);transition:opacity .45s ease,transform .45s ease;pointer-events:none}
.card.on{opacity:1;transform:none;pointer-events:auto}
.card .in{max-width:560px;width:100%}
.eyebrow{font-size:13px;letter-spacing:.2em;text-transform:uppercase;color:var(--muted);margin-bottom:18px;font-weight:600}
h1{font-size:clamp(34px,7vw,64px);line-height:1.02;font-weight:800;letter-spacing:-.02em}
h2{font-size:clamp(26px,5.5vw,44px);line-height:1.08;font-weight:800;letter-spacing:-.02em}
.big{font-size:clamp(56px,14vw,128px);font-weight:900;line-height:1;letter-spacing:-.04em;background:linear-gradient(120deg,#fff,rgba(255,255,255,.65));-webkit-background-clip:text;background-clip:text;color:transparent}
.sub{font-size:clamp(15px,2.4vw,19px);color:var(--muted);margin-top:14px;line-height:1.45}
.list{margin-top:26px;text-align:left;width:100%}
.row{display:flex;align-items:center;gap:14px;padding:10px 0;border-bottom:1px solid rgba(255,255,255,.12)}
.row:last-child{border:0}.row .n{width:28px;font-weight:800;font-size:20px;color:var(--muted)}
.row img{width:56px;height:36px;object-fit:contain;background:rgba(0,0,0,.35);border-radius:8px;padding:3px}
.row img.poster{width:38px;height:56px;object-fit:cover}
.row .t{flex:1;min-width:0}.row .t b{display:block;font-size:17px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.row .t small{color:var(--muted)}
.row .v{font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap}
.bar{height:8px;border-radius:99px;background:rgba(255,255,255,.14);overflow:hidden;margin-top:6px}.bar i{display:block;height:100%;border-radius:99px;background:#fff}
.hours{display:flex;align-items:flex-end;gap:3px;height:110px;margin-top:26px;width:100%}.hours b{flex:1;background:rgba(255,255,255,.25);border-radius:3px 3px 0 0;min-height:3px}.hours b.peak{background:#fff}
.hl{display:flex;justify-content:space-between;color:var(--muted);font-size:11px;margin-top:6px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:26px;width:100%}.tile{background:rgba(255,255,255,.1);border-radius:16px;padding:16px;text-align:left}.tile b{display:block;font-size:26px;font-weight:800;letter-spacing:-.02em}.tile span{font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.08em}
.hero{width:120px;height:120px;border-radius:24px;object-fit:contain;background:rgba(0,0,0,.35);padding:10px;margin:0 auto 22px;box-shadow:0 20px 60px rgba(0,0,0,.45)}
.hero.poster{width:150px;height:222px;object-fit:cover;padding:0;border-radius:18px}
.dots{position:fixed;top:14px;left:16px;right:16px;display:flex;gap:5px;z-index:5}.dots i{flex:1;height:3px;border-radius:99px;background:rgba(255,255,255,.25);overflow:hidden}.dots i b{display:block;height:100%;width:0;background:#fff}.dots i.done b{width:100%}.dots i.cur b{width:100%;transition:width 7s linear}
.nav{position:fixed;inset:0;display:flex;z-index:4}.nav a{flex:1}
.foot{position:fixed;bottom:18px;left:0;right:0;text-align:center;font-size:12px;color:var(--muted);z-index:5}
.brand{font-weight:800;letter-spacing:.06em;text-transform:uppercase;font-size:12px;color:var(--muted);margin-bottom:26px}
.bg{position:fixed;inset:-20%;filter:blur(90px);opacity:.55;z-index:0;transition:background 1s}
.glob{border:1px solid rgba(255,255,255,.22);border-radius:22px;padding:22px 20px;background:rgba(0,0,0,.28)}.glob .eyebrow{color:#fbbf24}
.hint{position:fixed;bottom:44px;left:0;right:0;text-align:center;font-size:12px;color:var(--muted);z-index:5;opacity:.8}
@media(max-width:480px){.card{padding:40px 20px 70px}.row img{width:48px;height:32px}}
</style></head><body>
<div class="bg" id="bg"></div><div id="app"></div><div class="dots" id="dots"></div><div class="nav"><a id="prev"></a><a id="next"></a></div>
<div class="hint" id="hint">Touchez à droite pour continuer</div><div class="foot">${esc(panel)} · Bilan ${year} · ${esc(username)}</div>
<script>
const D=${json};const PANEL=${JSON.stringify(panel)};const USER=${JSON.stringify(username)};const YEAR=${JSON.stringify(year)};
const fmt=(s)=>{s=Math.round(s||0);const h=Math.floor(s/3600),m=Math.floor(s%3600/60);if(h>=48)return Math.floor(h/24)+' j '+(h%24)+' h';if(h)return h+' h '+String(m).padStart(2,'0')+' min';return m+' min'};
const fmtLong=(s)=>{const h=Math.floor((s||0)/3600);if(h>=24)return (h/24).toFixed(h>=2400?0:1).replace('.0','').replace('.',',')+' jours';return h+' heures'};
const esc=(x)=>String(x??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const days=['dimanche','lundi','mardi','mercredi','jeudi','vendredi','samedi'];
const grad=['linear-gradient(135deg,#7c3aed,#06b6d4)','linear-gradient(135deg,#f43f5e,#f59e0b)','linear-gradient(135deg,#10b981,#06b6d4)','linear-gradient(135deg,#8b5cf6,#ec4899)','linear-gradient(135deg,#f59e0b,#ef4444)','linear-gradient(135deg,#0ea5e9,#8b5cf6)','linear-gradient(135deg,#22c55e,#eab308)','linear-gradient(135deg,#ec4899,#7c3aed)'];
const cards=[];
const empty=!D.total_seconds&&!D.movies_launched&&!D.series_launched;
cards.push('<div class="brand">'+esc(PANEL)+'</div><div class="eyebrow">Bilan '+esc(YEAR)+'</div><h1>Votre année<br>en '+esc(PANEL)+'</h1><p class="sub">'+esc(USER)+(empty?'<br><br>Pas encore de visionnage enregistré sur cette période.':'<br><br>On rembobine ?')+'</p>');
if(!empty){
 cards.push('<div class="eyebrow">Temps passé devant l\\'écran</div><div class="big">'+esc(fmtLong(D.total_seconds))+'</div><p class="sub">soit '+esc(fmt(D.total_seconds))+' au total'+(D.live_seconds?' · '+esc(fmt(D.live_seconds))+' de direct':'')+(D.vod_seconds?' · '+esc(fmt(D.vod_seconds))+' de films et séries relayés':'')+'</p>'+(D.rank&&D.rank.ranked?'<p class="sub">Ça vous place <b>n°'+D.rank.position+'</b> du classement'+(D.rank.avg_seconds?' (moyenne : '+esc(fmt(D.rank.avg_seconds))+')':'')+'</p>':''));
 if(D.top_channels&&D.top_channels.length){const c=D.top_channels[0];cards.push('<div class="eyebrow">Votre chaîne préférée</div>'+(c.logo?'<img class="hero" src="'+esc(c.logo)+'" alt="" onerror="this.remove()">':'')+'<h2>'+esc(c.name||('Chaîne #'+c.id))+'</h2><p class="sub">'+esc(fmt(c.seconds))+' passées dessus'+(c.category?' · '+esc(c.category):'')+(D.total_seconds?' · '+Math.round(c.seconds/D.total_seconds*100)+' % de votre temps':'')+'</p>');
  const mx=D.top_channels[0].seconds||1;cards.push('<div class="eyebrow">Top chaînes</div><h2>'+D.channels_watched+' chaînes regardées</h2><div class="list">'+D.top_channels.slice(0,5).map((c,i)=>'<div class="row"><span class="n">'+(i+1)+'</span>'+(c.logo?'<img src="'+esc(c.logo)+'" alt="" onerror="this.remove()">':'<span style="width:56px"></span>')+'<div class="t"><b>'+esc(c.name||('#'+c.id))+'</b><div class="bar"><i style="width:'+Math.max(4,Math.round(c.seconds/mx*100))+'%"></i></div></div><span class="v">'+esc(fmt(c.seconds))+'</span></div>').join('')+'</div>');}
 if(D.top_categories&&D.top_categories.length>1){cards.push('<div class="eyebrow">Vos genres</div><h2>'+esc(D.top_categories[0].name)+'</h2><p class="sub">C\\'est ce que vous regardez le plus en direct.</p><div class="list">'+D.top_categories.map((c,i)=>'<div class="row"><span class="n">'+(i+1)+'</span><div class="t"><b>'+esc(c.name)+'</b></div><span class="v">'+esc(fmt(c.seconds))+'</span></div>').join('')+'</div>');}
 if(D.top_movies&&D.top_movies.length){const m=D.top_movies[0];cards.push('<div class="eyebrow">Côté films</div>'+(m.poster?'<img class="hero poster" src="'+esc(m.poster)+'" alt="" onerror="this.remove()">':'')+'<h2>'+esc(m.name||('Film #'+m.id))+'</h2><p class="sub">Votre film le plus lancé'+(m.launches>1?' — '+m.launches+' fois':'')+(m.year?' · '+m.year:'')+'<br>'+D.movies_launched+' lancement'+(D.movies_launched>1?'s':'')+' de '+D.movies_distinct+' film'+(D.movies_distinct>1?'s':'')+' différents cette année</p>'+(D.top_movies.length>1?'<div class="list">'+D.top_movies.slice(1,5).map((x,i)=>'<div class="row"><span class="n">'+(i+2)+'</span>'+(x.poster?'<img class="poster" src="'+esc(x.poster)+'" alt="" onerror="this.remove()">':'<span style="width:38px"></span>')+'<div class="t"><b>'+esc(x.name||('#'+x.id))+'</b>'+(x.year?'<small>'+x.year+'</small>':'')+'</div><span class="v">'+x.launches+'×</span></div>').join('')+'</div>':''));}
 if(D.top_series&&D.top_series.length){const s=D.top_series[0];cards.push('<div class="eyebrow">Côté séries</div>'+(s.poster?'<img class="hero poster" src="'+esc(s.poster)+'" alt="" onerror="this.remove()">':'')+'<h2>'+esc(s.name||('Série #'+s.id))+'</h2><p class="sub">Votre série la plus suivie — '+s.launches+' épisode'+(s.launches>1?'s':'')+' lancé'+(s.launches>1?'s':'')+'<br>'+D.series_distinct+' série'+(D.series_distinct>1?'s':'')+' suivie'+(D.series_distinct>1?'s':'')+' · '+D.series_launched+' épisodes au total</p>'+(D.top_series.length>1?'<div class="list">'+D.top_series.slice(1,5).map((x,i)=>'<div class="row"><span class="n">'+(i+2)+'</span>'+(x.poster?'<img class="poster" src="'+esc(x.poster)+'" alt="" onerror="this.remove()">':'<span style="width:38px"></span>')+'<div class="t"><b>'+esc(x.name||('#'+x.id))+'</b></div><span class="v">'+x.launches+' ép.</span></div>').join('')+'</div>':''));}
 if(D.peak_hour!=null){const mx=Math.max.apply(null,D.hours)||1;const wd=D.weekday.indexOf(Math.max.apply(null,D.weekday));const night=D.peak_hour>=0&&D.peak_hour<6;cards.push('<div class="eyebrow">Vos habitudes</div><h2>'+(night?'Oiseau de nuit':D.peak_hour<12?'Lève-tôt':D.peak_hour<18?'L\\'après-midi, c\\'est sacré':'Prime time, évidemment')+'</h2><p class="sub">Vous regardez surtout vers <b>'+D.peak_hour+' h</b>'+(D.weekday.some(Boolean)?', et le <b>'+days[wd]+'</b> est votre jour préféré':'')+'.</p><div class="hours">'+D.hours.map((v,h)=>'<b class="'+(h===D.peak_hour?'peak':'')+'" style="height:'+Math.max(3,Math.round(v/mx*100))+'%" title="'+h+' h"></b>').join('')+'</div><div class="hl"><span>0 h</span><span>6 h</span><span>12 h</span><span>18 h</span><span>23 h</span></div>');}
 cards.push('<div class="eyebrow">En chiffres</div><h2>'+D.active_days+' jour'+(D.active_days>1?'s':'')+' devant l\\'écran</h2><div class="grid"><div class="tile"><b>'+esc(fmt(D.total_seconds))+'</b><span>au total</span></div><div class="tile"><b>'+D.channels_watched+'</b><span>chaînes</span></div><div class="tile"><b>'+D.movies_launched+'</b><span>films lancés</span></div><div class="tile"><b>'+D.series_launched+'</b><span>épisodes lancés</span></div>'+(D.best_day?'<div class="tile" style="grid-column:1/-1"><b>'+esc(fmt(D.best_day.seconds))+'</b><span>record le '+esc(new Date(D.best_day.day).toLocaleDateString('fr-FR',{day:'numeric',month:'long'}))+'</span></div>':'')+'</div>');
 if(D.global&&D.global.total_seconds){const g=D.global;cards.push('<div class="glob"><div class="eyebrow">Bilan général '+esc(YEAR)+'</div><h2>Et chez '+esc(PANEL)+',<br>tous abonnés confondus</h2><p class="sub">'+esc(fmtLong(g.total_seconds))+' de visionnage cumulé par '+g.active_lines+' abonné'+(g.active_lines>1?'s':'')+(g.peak_hour!=null?' · pic à '+g.peak_hour+' h':'')+'</p><div class="list">'+g.top_channels.slice(0,3).map((c,i)=>'<div class="row"><span class="n">'+(i+1)+'</span>'+(c.logo?'<img src="'+esc(c.logo)+'" alt="" onerror="this.remove()">':'<span style="width:56px"></span>')+'<div class="t"><b>'+esc(c.name||('#'+c.id))+'</b><small>chaîne la plus regardée'+(i?'':' 🏆')+'</small></div><span class="v">'+esc(fmt(c.seconds))+'</span></div>').join('')+(g.top_movie?'<div class="row">'+(g.top_movie.poster?'<img class="poster" src="'+esc(g.top_movie.poster)+'" alt="" onerror="this.remove()">':'<span style="width:38px"></span>')+'<div class="t"><b>'+esc(g.top_movie.name||'')+'</b><small>film le plus regardé</small></div><span class="v">'+g.top_movie.launches+'×</span></div>':'')+(g.top_series?'<div class="row">'+(g.top_series.poster?'<img class="poster" src="'+esc(g.top_series.poster)+'" alt="" onerror="this.remove()">':'<span style="width:38px"></span>')+'<div class="t"><b>'+esc(g.top_series.name||'')+'</b><small>série la plus suivie</small></div><span class="v">'+g.top_series.launches+' ép.</span></div>':'')+'</div><p class="sub" style="font-size:12px;margin-top:18px">Ces chiffres concernent l\\'ensemble des abonnés, pas seulement vous.</p></div>');}
 const c0=D.top_channels&&D.top_channels[0];cards.push('<div class="brand">'+esc(PANEL)+'</div><h1>Merci d\\'être<br>avec nous.</h1><p class="sub">'+esc(fmtLong(D.total_seconds))+' de télé'+(c0?', une chaîne fétiche ('+esc(c0.name)+')':'')+(D.top_movies&&D.top_movies[0]?', un film culte ('+esc(D.top_movies[0].name)+')':'')+'.<br><br>Rendez-vous l\\'année prochaine.</p>');
}
const app=document.getElementById('app'),dots=document.getElementById('dots'),bg=document.getElementById('bg');let i=0,timer=null;
app.innerHTML=cards.map((c,k)=>'<section class="card" data-i="'+k+'"><div class="in">'+c+'</div></section>').join('');
dots.innerHTML=cards.map(()=>'<i><b></b></i>').join('');
function show(k){i=Math.max(0,Math.min(cards.length-1,k));document.querySelectorAll('.card').forEach((el,n)=>el.classList.toggle('on',n===i));document.querySelectorAll('.dots i').forEach((el,n)=>{el.className=n<i?'done':n===i?'cur':'';});bg.style.background=grad[i%grad.length];document.getElementById('hint').style.display=i?'none':'';clearTimeout(timer);if(i<cards.length-1)timer=setTimeout(()=>show(i+1),7000);}
document.getElementById('next').onclick=()=>show(i+1);document.getElementById('prev').onclick=()=>show(i-1);
document.addEventListener('keydown',(e)=>{if(e.key==='ArrowRight'||e.key===' ')show(i+1);if(e.key==='ArrowLeft')show(i-1);});
let tx=null;document.addEventListener('touchstart',(e)=>{tx=e.touches[0].clientX;},{passive:true});document.addEventListener('touchend',(e)=>{if(tx==null)return;const dx=e.changedTouches[0].clientX-tx;if(Math.abs(dx)>50)show(i+(dx<0?1:-1));tx=null;});
show(0);
</script></body></html>`;
}

export default async function wrappedRoutes(app) {
  const page = async (req, reply) => {
    if (getSetting('wrapped_public_enabled', true) === false) return reply.code(404).send('Not found');
    const t = await readWrappedToken(req.params.token);
    if (!t) return reply.code(404).type('text/html').send('<!doctype html><meta charset="utf-8"><body style="background:#07070f;color:#fff;font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><p>Ce lien de bilan a expiré ou n\'existe pas.</p>');
    const line = await one('SELECT id, username FROM lines WHERE id=$1', [t.line_id]);
    if (!line) return reply.code(404).send('Not found');
    const year = Number(req.query.year) || t.year;
    const data = await lineStats(line.id, { year, top: 10 });
    data.global = await globalHighlights(year).catch(() => null);
    const panel = getSetting('panel_name', 'NetCast');
    if (req.params.token.endsWith('.json') || req.query.format === 'json') return { line: { username: line.username }, panel, ...data };
    return reply.type('text/html').header('Cache-Control', 'no-store').send(renderWrappedHtml(data, { username: line.username, panel, year }));
  };
  app.get('/wrapped/:token', page);
  app.get('/wrapped/:token/json', async (req, reply) => { req.query.format = 'json'; return page(req, reply); });
}

/** /api/stats : audience globale (admin) ou du revendeur connecté */
export async function statsRoutes(app) {
  const auth = app.authenticate;
  const admin = app.requireRole('admin');
  /** Envoi du Bilan par e-mail à toutes les lines (avec e-mail, non restreamer) — admin : tout ou un revendeur ; revendeur : ses lines */
  app.post('/wrapped/send-all', { preHandler: auth }, async (req, reply) => {
    if (!smtpConfigured()) return reply.code(400).send({ error: 'SMTP non configuré (Paramètres → E-mail)' });
    const isAdmin = ['admin', 'superadmin'].includes(req.user.role);
    const ownerIds = isAdmin ? (req.body?.owner_id ? [Number(req.body.owner_id)] : null) : await app.scopeUserIds(req);
    const base = String(req.body?.base_url || '').trim() || undefined;
    try { const job = await sendWrappedToAll({ year: req.body?.year, ownerIds, base, lineIds: req.body?.line_ids }); await audit(req, 'wrapped.send_all', 'lines', null, { year: req.body?.year, total: job.total }); return job; }
    catch (e) { return reply.code(409).send({ error: e.message }); }
  });
  app.get('/wrapped/send-job', { preHandler: auth }, async () => (await wrappedMailJob()) || { running: false });
  /** Remise à zéro des statistiques (admin) : tout, un revendeur, une line, une année */
  app.post('/wrapped/reset', { preHandler: admin }, async (req) => {
    const r = await resetStats({ lineId: req.body?.line_id, ownerIds: req.body?.owner_id ? [Number(req.body.owner_id)] : null, year: req.body?.year });
    await audit(req, 'wrapped.reset', 'lines', req.body?.line_id || null, { owner_id: req.body?.owner_id, year: req.body?.year, deleted: r.deleted });
    return r;
  });
  app.get('/global', { preHandler: auth }, async (req, reply) => (app.hasPermission(req, 'stats_global') ? globalHighlights(req.query.year) : reply.code(403).send({ error: 'Permission refusée' })));
  app.get('/audience', { preHandler: auth }, async (req) => {
    const isAdmin = ['admin', 'superadmin'].includes(req.user.role);
    const ownerIds = isAdmin ? (req.query.owner_id ? [Number(req.query.owner_id)] : null) : await app.scopeUserIds(req);
    return audienceStats({ year: req.query.year, month: req.query.month, ownerIds, top: Math.min(Number(req.query.top) || 20, 100) });
  });
}
