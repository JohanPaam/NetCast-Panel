// 3.21.0 — espace client sur une vraie base et un vrai Redis (workflow GitHub, après run.mjs qui a créé la base iptv_relais) :
//   node test/relais/client.mjs
// Reprise de lecture (écriture groupée, chaque line ne voit que ses positions) et rappels d'expiration (un par palier, sans doublon,
// retentés après un échec, remis à zéro par un renouvellement, désinscription), avec un faux serveur SMTP local.
import net from 'node:net';
const base = new URL(process.env.RELAIS_DATABASE_URL || 'postgres://postgres:postgres@127.0.0.1:5432/postgres'); base.pathname = '/iptv_relais';
process.env.DATABASE_URL = base.toString();
process.env.REDIS_URL = process.env.RELAIS_REDIS_URL || 'redis://127.0.0.1:6379/5';
const { query, one, many } = await import('../../src/db/pool.js');
const { redis } = await import('../../src/lib/redis.js');
const { _test_set } = await import('../../src/lib/settings.js');
const { saveProgress, removeProgress, listProgress, continueFor, flushProgress } = await import('../../src/services/progress.js');
const { sendExpiryReminders, unsubSig } = await import('../../src/services/mailer.js');
const check = (cond, what) => { if (!cond) throw new Error(`ÉCHEC : ${what}`); console.log(`ok — ${what}`); };

// faux serveur SMTP : accepte tout, garde les messages reçus
const mails = [];
const smtp = net.createServer((s) => {
  let data = false, buf = ''; s.write('220 essai ESMTP\r\n');
  s.on('data', (d) => { buf += d.toString('latin1');
    if (data) { if (buf.includes('\r\n.\r\n')) { mails.push(buf); buf = ''; data = false; s.write('250 OK\r\n'); } return; }
    let i; while ((i = buf.indexOf('\r\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 2);
      if (/^EHLO|^HELO/i.test(l)) s.write('250 essai\r\n'); else if (/^DATA/i.test(l)) { data = true; s.write('354 go\r\n'); } else if (/^QUIT/i.test(l)) { s.write('221 bye\r\n'); s.end(); } else s.write('250 OK\r\n'); }
  }); s.on('error', () => {});
});
await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
const DAY = 86400e3; let code = 0;
const clean = async () => { await query(`DELETE FROM lines WHERE username LIKE 'cli_%'`); await query(`DELETE FROM movies WHERE name LIKE 'cli-essai%'`); await query(`DELETE FROM series WHERE name LIKE 'cli-essai%'`); };
try {
  await clean();
  const mk = async (u, extra = {}) => one(`INSERT INTO lines (id, username, password, email, exp_date, is_trial, max_connections) VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM lines), $1, 'x', $2, $3, $4, 1) RETURNING *`, [u, extra.email ?? `${u}@example.test`, extra.exp ?? null, !!extra.trial]);
  const A = await mk('cli_a'), B = await mk('cli_b');
  const mv = await one(`INSERT INTO movies (id, name, source) VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM movies), 'cli-essai film', 'x') RETURNING id`);
  const se = await one(`INSERT INTO series (id, name) VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM series), 'cli-essai série') RETURNING id`);
  const ep = async (n) => (await one(`INSERT INTO episodes (id, series_id, season, episode, source) VALUES ((SELECT COALESCE(MAX(id), 0) + 1000 FROM episodes), $1, 1, $2, 'x') RETURNING id`, [se.id, n])).id;
  const e1 = await ep(1), e2 = await ep(2);
  const content = { streams: [], movies: [mv.id], series: [se.id] };

  // ---------- reprise de lecture ----------
  await redis.del(`cp:prog:${A.id}`, `cp:prog:${B.id}`, 'cp:prog:dirty');
  await saveProgress(A.id, { kind: 'movie', id: mv.id, pos: 600, dur: 6000 });
  await saveProgress(A.id, { kind: 'movie', id: mv.id, pos: 900, dur: 6000 }); // 2e envoi du lecteur : même titre
  await saveProgress(A.id, { kind: 'episode', id: e1, pos: 2500, dur: 2600 }); // épisode terminé
  check((await one('SELECT count(*)::int AS n FROM line_progress WHERE line_id=$1', [A.id])).n === 0, 'les envois du lecteur ne font aucune écriture en base');
  check((await listProgress(A.id)).length === 2 && (await listProgress(A.id)).find((r) => r.kind === 'movie').pos === 900, 'la position est lisible tout de suite (autre appareil)');
  check((await listProgress(B.id)).length === 0, 'une autre line ne voit rien');
  const n = await flushProgress();
  check(n === 2 && (await one('SELECT pos FROM line_progress WHERE line_id=$1 AND kind=\'movie\'', [A.id])).pos === 900, 'écriture groupée : 2 positions en une fois');
  check(Object.keys(await redis.hgetall(`cp:prog:${A.id}`)).length === 0 && (await flushProgress()) === 0, 'rien à réécrire ensuite');
  const c = await continueFor(A.id, content);
  check(c.items.length === 2 && c.items.some((x) => x.kind === 'movie' && x.name === 'cli-essai film') && c.items.some((x) => x.kind === 'episode' && x.id === e2 && x.next), '« Continuer à regarder » : le film, et l\'épisode suivant de la série');
  check((await continueFor(A.id, { streams: [], movies: [], series: [] })).items.length === 0, 'un titre sorti des bouquets de la line n\'apparaît plus');
  check((await continueFor(B.id, content)).items.length === 0, 'la rangée d\'une autre line est vide');
  await removeProgress(A.id, 'movie', mv.id);
  check(!(await listProgress(A.id)).some((r) => r.kind === 'movie'), 'titre retiré : disparaît tout de suite');
  await flushProgress(); check((await one('SELECT count(*)::int AS n FROM line_progress WHERE line_id=$1 AND kind=\'movie\'', [A.id])).n === 0, 'titre retiré : effacé en base');
  await query(`UPDATE line_progress SET updated_at = now() - interval '200 days' WHERE line_id=$1`, [A.id]);
  check((await listProgress(A.id)).length === 0, 'une position de plus de 6 mois n\'est plus proposée');

  // ---------- rappels d'expiration ----------
  for (const [k, v] of Object.entries({ expiry_mail_enabled: true, expiry_mail_days: [7, 3, 1], expiry_mail_day_of: true, expiry_mail_trials: false, expiry_push_enabled: true, smtp_host: '127.0.0.1', smtp_port: 1, smtp_from: 'panel@example.test', smtp_user: '', panel_name: 'Panel essai',
    expiry_mail_subject: 'Fin {days_text}', expiry_mail_body: '<p>{name} {exp_date} {renew_url}</p>', expiry_mail_subject_0: 'Fin aujourd\'hui', expiry_mail_body_0: '<p>jour J {name}</p>', client_portal_renew_url: 'https://renouveler.example.test/', client_portal_domain: 'client.example.test' })) _test_set(k, v);
  const exp = (d) => new Date(Date.now() + d * DAY);
  const L1 = await mk('cli_r1', { exp: exp(2.5) }), L2 = await mk('cli_r2', { exp: exp(20) }), L3 = await mk('cli_essai', { exp: exp(2), trial: true }), L4 = await mk('cli_desinscrit', { exp: exp(2) }), L5 = await mk('cli_jourj', { exp: exp(-0.2) });
  await query(`UPDATE lines SET mail_prefs = '{"expiry": false}' WHERE id=$1`, [L4.id]);
  const log = (id) => many('SELECT tier, ok, attempts, error FROM line_reminder_log WHERE line_id=$1 ORDER BY tier', [id]);
  // SMTP en panne : échec noté, rien de perdu
  let r = await sendExpiryReminders();
  check(r.sent === 0 && r.failed === 2, `SMTP en panne : ${r.failed} échecs notés, aucun envoi`);
  check((await log(L1.id))[0]?.ok === false && (await log(L1.id))[0].attempts === 1, 'l\'échec est dans le journal');
  // SMTP rétabli : l'envoi échoué est retenté, une seule ligne au journal
  _test_set('smtp_port', smtp.address().port);
  r = await sendExpiryReminders();
  check(r.sent === 2 && r.failed === 0 && mails.length === 2, 'SMTP rétabli : les deux rappels partent (palier 3 jours, et jour de l\'expiration)');
  const l1 = await log(L1.id);
  check(l1.length === 1 && l1[0].tier === 3 && l1[0].ok && l1[0].attempts === 2, 'retenté sans doublon : une seule ligne, palier 3, 2 essais');
  check((await log(L5.id))[0]?.tier === 0, 'message du jour de l\'expiration envoyé');
  check((await log(L2.id)).length === 0 && (await log(L3.id)).length === 0 && (await log(L4.id)).length === 0, 'pas de rappel : fin lointaine, essai, client désinscrit');
  const m1 = mails.find((m) => m.includes('cli_r1@example.test')) || '';
  const plain = m1.replace(/=\r\n/g, '').replace(/=3D/g, '=');
  check(/renouveler\.example\.test/.test(plain), 'le lien de renouvellement est dans l\'e-mail');
  check(plain.includes(`client.example.test/client/api/unsubscribe/${L1.id}/${unsubSig(L1.id)}`), 'le lien de désinscription signé est dans l\'e-mail');
  // nouveau passage : rien ne repart
  r = await sendExpiryReminders(); check(r.sent === 0 && mails.length === 2, 'passage suivant : aucun doublon');
  // la fin approche : palier suivant
  await query(`DELETE FROM line_reminder_log WHERE line_id=$1 AND tier <> 3`, [L1.id]);
  await query(`UPDATE lines SET exp_date = exp_date - interval '2 days' WHERE id=$1`, [L1.id]); // même abonnement vu 2 jours plus tard (date déplacée pour l'essai)
  await query(`UPDATE line_reminder_log SET exp_date = (SELECT exp_date FROM lines WHERE id=$1) WHERE line_id=$1`, [L1.id]);
  r = await sendExpiryReminders(); check(r.sent === 1 && (await log(L1.id)).map((x) => x.tier).join() === '1,3', 'à moins d\'un jour : palier 1 envoyé, une seule fois');
  // renouvellement : la date de fin change, les paliers repartent de zéro
  await query(`UPDATE lines SET exp_date = $2 WHERE id=$1`, [L1.id, exp(2.5)]);
  r = await sendExpiryReminders(); check(r.sent === 1 && (await many('SELECT 1 FROM line_reminder_log WHERE line_id=$1', [L1.id])).length === 3, 'après renouvellement : le palier 3 repart pour la nouvelle date');
  // essais inclus sur réglage
  _test_set('expiry_mail_trials', true); r = await sendExpiryReminders(); check(r.sent === 1 && (await log(L3.id)).length === 1, 'réglage « essais » : l\'essai est prévenu');
  console.log('ESSAI ESPACE CLIENT : OK');
} catch (e) { console.error(e.stack || e.message); code = 1; }
finally { await clean().catch(() => {}); smtp.close(); }
process.exit(code);
