#!/usr/bin/env node
// Import d'un dump XUI.one / XC_VM / Xtream Codes en ligne de commande, avec avancement en direct.
//   cd /opt/iptv-panel/backend && node src/cli/xui-import.js /chemin/xui.sql.gz [options]
// Options : --continue-on-error (noter les erreurs et continuer ; par défaut la PREMIÈRE erreur arrête l'import),
//           --new-ids (ne pas conserver les identifiants d'origine), --catchup, --direct-source-vod,
//           --no-streams --no-vod --no-lines --no-users --no-bouquets --no-packages --no-epg --no-servers, --force (voir plus bas).
// En cas d'erreur : code de sortie 1, erreur affichée et écrite dans <dump>.import-erreur.txt.
import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

// Mémoire : relance du script avec une limite adaptée à la machine (60 % de la RAM, entre 1 et 8 Go) — la limite par défaut de Node
// peut être trop basse pour les tables de lines et de correspondances d'un très gros panel
if (!process.env.XUI_IMPORT_CHILD && !process.execArgv.some((a) => a.includes('max-old-space-size'))) {
  process.on('SIGINT', () => {}); // Ctrl+C : c'est l'enfant qui gère l'interruption
  const mb = Math.max(1024, Math.min(8192, Math.round((os.totalmem() / 1048576) * 0.6)));
  const r = spawnSync(process.execPath, [`--max-old-space-size=${mb}`, ...process.argv.slice(1)], { stdio: 'inherit', env: { ...process.env, XUI_IMPORT_CHILD: '1' } });
  process.exit(r.status ?? 1);
}

const args = process.argv.slice(2); const file = args.find((a) => !a.startsWith('--')); const flag = (f) => args.includes(`--${f}`);
if (!file || flag('help')) { console.log('Usage : node src/cli/xui-import.js <dump.sql | dump.sql.gz> [--continue-on-error] [--new-ids] [--catchup] [--direct-source-vod] [--no-streams|vod|lines|users|bouquets|packages|epg|servers] [--force]'); process.exit(file ? 0 : 2); }
if (!fs.existsSync(file)) { console.error(`Fichier introuvable : ${file}`); process.exit(2); }
if (!fs.existsSync('.env') && !process.env.DATABASE_URL) { console.error('Lancez la commande depuis /opt/iptv-panel/backend (le fichier .env du panel y est lu).'); process.exit(2); }

// validation des écritures sans attendre le disque à chaque ligne (des centaines de milliers de lignes) : en cas de coupure de
// courant, seules les toutes dernières lignes seraient à réimporter — la base reste cohérente
process.env.PGOPTIONS = `${process.env.PGOPTIONS || ''} -c synchronous_commit=off`.trim();
const { query, one, pool } = await import('../db/pool.js');
const { runXuiImport, inspectMysqlDump } = await import('../services/xuiImport.js');
const fmt = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const dur = (s) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')} min` : s >= 60 ? `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s` : `${Math.round(s)} s`);
const now = () => new Date().toTimeString().slice(0, 8);
const quit = async (code) => { try { await pool.end(); } catch {} process.exit(code); };

// un import lancé depuis le panel tourne peut-être encore : deux imports en parallèle créeraient des doublons
const running = (await query(`SELECT id, created_at FROM migration_jobs WHERE status='running' ORDER BY id`)).rows;
if (running.length && !flag('force')) {
  console.error(`Un import est déjà marqué « en cours » (n° ${running.map((r) => r.id).join(', ')}, lancé le ${new Date(running[0].created_at).toLocaleString('fr-FR')}).`);
  console.error('S\'il vient du panel et qu\'il est bloqué : arrêtez-le avec « systemctl restart iptv-panel », puis relancez cette commande avec --force.');
  await quit(2);
}
if (running.length) await query(`UPDATE migration_jobs SET status='error', finished_at=now(), errors = errors || '["interrompu (remplacé par un import en ligne de commande)"]'::jsonb WHERE status='running'`);

console.log(`[${now()}] Analyse de ${file} (${fmt(fs.statSync(file).size / 1048576)} Mo)…`);
const insp = await inspectMysqlDump(file);
console.log(`[${now()}] Format ${insp.dialect} — ${insp.tables.map((t) => `${t} : ${fmt(insp[t])}`).join(', ')}`);
if (Object.keys(insp.streams_by_type).length) console.log(`           contenus : ${Object.entries(insp.streams_by_type).map(([k, v]) => `${fmt(v)} ${k}`).join(', ')}`);
if (!((insp.streams || 0) + (insp.users || 0) + (insp.lines || 0))) { console.error('Aucune table XUI / XC_VM reconnue dans ce dump (streams, users, lines…). Rien n\'a été importé.'); await quit(1); }

const options = { fail_fast: !flag('continue-on-error'), keep_ids: !flag('new-ids'), catchup: flag('catchup'), direct_source_vod: flag('direct-source-vod') };
for (const k of ['streams', 'vod', 'lines', 'users', 'bouquets', 'packages', 'epg', 'servers']) if (flag(`no-${k}`)) options[k] = false;
const job = await one('INSERT INTO migration_jobs (source) VALUES ($1) RETURNING id', ['xui_sql']);
const t0 = Date.now(); let step = '', stepT = t0, lastPrint = 0, prevT = t0, lastDone = -1;
options.on_progress = (name, done, total) => {
  if (name !== step) { step = name; stepT = prevT; lastDone = -1; if (!total) { prevT = Date.now(); console.log(`[${now()}] ${name}…`); return; } } // l'étape a commencé à la fin de la précédente
  prevT = Date.now();
  if (!total || done === lastDone || (Date.now() - lastPrint < 2000 && done < total)) return; lastPrint = Date.now(); lastDone = done;
  const el = (Date.now() - stepT) / 1000; const rate = done / Math.max(el, 0.001);
  console.log(`[${now()}] ${name} : ${fmt(done)} / ${fmt(total)} (${Math.floor((done / total) * 100)} %) — ${fmt(rate)}/s${done < total && rate > 0 ? ` — reste environ ${dur((total - done) / rate)}` : ''}`);
};
let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { if (stopping) return; stopping = true; console.error(`\n[${now()}] Interrompu (${sig}). Ce qui est déjà importé reste en base ; relancer la commande reprend sans créer de doublons.`); await query(`UPDATE migration_jobs SET status='error', finished_at=now(), errors = errors || '["interrompu par l\\'utilisateur"]'::jsonb WHERE id=$1`, [job.id]).catch(() => {}); await quit(130); });

console.log(`[${now()}] Import n° ${job.id} lancé (${options.fail_fast ? 'arrêt à la première erreur' : 'les erreurs sont notées, l\'import continue'} ; identifiants d'origine ${options.keep_ids ? 'conservés' : 'recréés'}).`);
const r = await runXuiImport(job.id, { type: 'sql', file }, options);
const stats = Object.entries(r.stats).filter(([, v]) => typeof v === 'number').map(([k, v]) => `${k} : ${fmt(v)}`).join(', ');
if (r.ok) {
  console.log(`[${now()}] IMPORT TERMINÉ en ${dur((Date.now() - t0) / 1000)} — ${stats}`);
  if (r.errors.length) { console.log(`${r.errors.length} avertissement(s) :`); for (const e of r.errors.slice(0, 30)) console.log(`  - ${e}`); if (r.errors.length > 30) console.log(`  … et ${r.errors.length - 30} autres (visibles dans le panel, import n° ${job.id})`); }
  await quit(0);
}
const report = [`IMPORT ARRÊTÉ SUR ERREUR — import n° ${job.id}, après ${dur((Date.now() - t0) / 1000)}, étape : ${step || 'démarrage'}`, `Erreur : ${r.error?.message}`, `Déjà importé : ${stats || 'rien'}`, `Dump : ${file} (${insp.dialect})`, `Version du panel : ${JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version}`, '', String(r.error?.stack || ''), '', ...r.errors.slice(0, -1).map((e) => `avertissement : ${e}`)].join('\n');
const out = `${file}.import-erreur.txt`; let saved = false; try { fs.writeFileSync(out, report + '\n'); saved = true; } catch {}
console.error(`\n${report.split('\n').slice(0, 5).join('\n')}`);
console.error(`\n${saved ? `Rapport complet à transmettre : ${out}` : 'Copiez les lignes ci-dessus pour les transmettre.'}`);
console.error('Ce qui est déjà importé reste en base ; une fois l\'erreur corrigée, relancer la même commande reprend sans créer de doublons.');
await quit(1);
