// 3.25.0 — sous-droits des revendeurs (lib/permissions.js) et masquage des réponses (lib/visibility.js). Fonctions pures : ni base ni réseau.
// Les mêmes règles sont vérifiées par de vraies requêtes dans test/relais/visibility.mjs (workflow GitHub).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PERMISSIONS, PERMISSION_KEYS, hasPermission, effectivePermissions, cleanPermissions, groupPermissions } from '../src/lib/permissions.js';
import { RULES, maskDeep, maskResponse, hiddenKeys, hiddenTest, serverColTest, typeOf, stripIps } from '../src/lib/visibility.js';

const SUBS = PERMISSIONS.flatMap((g) => g.items.flatMap((i) => (i.sub || []).map((s) => ({ ...s, parent: i.key }))));
const INFO = PERMISSIONS.filter((g) => g.info).flatMap((g) => g.items);
const reseller = (permissions = {}, extra = {}) => ({ role: 'reseller', permissions, ...extra });

test('catalogue : chaque sous-droit est une clé connue, les anciennes clés existent toujours', () => {
  for (const k of ['streams_view', 'streams_logs', 'vod_view', 'servers_manage', 'logs_view', 'epg_manage']) assert.ok(PERMISSION_KEYS.includes(k), k);
  for (const s of [...SUBS, ...INFO]) assert.ok(PERMISSION_KEYS.includes(s.key), s.key);
  assert.equal(new Set(PERMISSION_KEYS).size, PERMISSION_KEYS.length, 'aucune clé en double');
  // tout champ masqué dépend d'un droit qui existe
  for (const [type, rules] of Object.entries(RULES)) for (const perm of Object.values(rules)) for (const p of [].concat(perm === false ? [] : perm)) assert.ok(PERMISSION_KEYS.includes(p), `${type} → ${p}`);
});

test('valeurs à la mise à jour : un revendeur garde tout, sauf les informations sensibles', () => {
  const r = reseller({ streams_view: true, vod_view: true, servers_manage: true, logs_view: true });
  for (const s of SUBS) assert.equal(hasPermission(r, s.key), !s.sensitive, s.key);
  for (const i of INFO) assert.equal(hasPermission(reseller(), i.key), !i.sensitive, i.key);
  // les informations sensibles : liens sources, chemins de fichiers, serveurs
  for (const k of ['streams_view_sources', 'streams_view_servers', 'vod_view_sources', 'vod_view_servers', 'conn_server', 'servers_view_network']) assert.equal(hasPermission(r, k), false, k);
  // droits classiques : inchangés (rien par défaut pour un revendeur)
  assert.equal(hasPermission(reseller(), 'streams_view'), false);
  assert.equal(hasPermission(reseller(), 'streams_restart'), false);
});

test('admins et superadmins : rien ne change, les sous-droits suivent le droit principal', () => {
  for (const role of ['admin', 'superadmin']) for (const k of PERMISSION_KEYS) assert.equal(hasPermission({ role, permissions: {} }, k), true, `${role} ${k}`);
  // un sous-droit décoché (groupe ou compte) ne retire rien à un admin
  const a = { role: 'admin', permissions: { streams_view_sources: false }, group_permissions: { vod_view_servers: false, conn_server: false } };
  for (const k of ['streams_view_sources', 'vod_view_servers', 'conn_server']) assert.equal(hasPermission(a, k), true, k);
  // mais un admin privé du droit principal perd ses sous-droits
  assert.equal(hasPermission({ role: 'admin', permissions: { streams_view: false } }, 'streams_view_clients'), false);
});

test('droit principal décoché : tous ses sous-droits sont refusés, même cochés', () => {
  const r = reseller({ streams_view_clients: true, streams_view_sources: true });
  for (const s of SUBS.filter((x) => x.parent === 'streams_view')) assert.equal(hasPermission(r, s.key), false, s.key);
  const on = reseller({ streams_view: true, streams_view_sources: true, streams_view_clients: false });
  assert.equal(hasPermission(on, 'streams_view_sources'), true);
  assert.equal(hasPermission(on, 'streams_view_clients'), false);
  assert.equal(hasPermission(on, 'streams_view_tech'), true);
});

test('héritage : groupe, puis exception du compte, puis retour aux droits du groupe', () => {
  const group = groupPermissions({ streams_view: true, streams_view_sources: true, streams_view_clients: false });
  assert.equal(group.streams_view_sources, true); assert.equal(group.streams_view_clients, false);
  assert.equal(group.streams_view_tech, true, 'sous-droit absent du formulaire : accordé');
  assert.equal(group.streams_view_servers, false, 'information sensible absente : masquée');
  assert.equal(group.streams_restart, false, 'droit classique absent : refusé');
  const member = reseller({}, { group_permissions: group });
  assert.equal(hasPermission(member, 'streams_view_sources'), true);
  assert.equal(hasPermission(member, 'streams_view_clients'), false);
  const exception = reseller({ streams_view_sources: false, streams_view_clients: true }, { group_permissions: group });
  assert.equal(hasPermission(exception, 'streams_view_sources'), false);
  assert.equal(hasPermission(exception, 'streams_view_clients'), true);
  // exception effacée (bouton « Revenir aux droits du groupe ») = droits du groupe
  assert.deepEqual(effectivePermissions(reseller({}, { group_permissions: group })), effectivePermissions(member));
  // un groupe créé avant la 3.25 n'a pas les nouvelles clés : défaut du revendeur
  const old = reseller({}, { group_permissions: { streams_view: true, vod_view: false } });
  assert.equal(hasPermission(old, 'streams_view_tech'), true); assert.equal(hasPermission(old, 'streams_view_sources'), false);
  assert.deepEqual(cleanPermissions({ streams_view_tech: false, inconnu: true, vod_view: 'oui' }), { streams_view_tech: false });
});

test('un sous-revendeur n\'a jamais un droit que son revendeur n\'a pas', () => {
  const parent = { role: 'reseller', permissions: { streams_view: true, streams_view_sources: false, streams_view_clients: false }, group_permissions: null };
  const child = { role: 'subreseller', permissions: { streams_view: true, streams_view_sources: true, streams_view_clients: true, vod_view: true }, ancestors: [parent] };
  assert.equal(hasPermission(child, 'streams_view'), true);
  assert.equal(hasPermission(child, 'streams_view_sources'), false);
  assert.equal(hasPermission(child, 'streams_view_clients'), false);
  assert.equal(hasPermission(child, 'vod_view'), false, 'le parent n\'a pas le catalogue VOD');
  assert.equal(hasPermission(child, 'streams_view_tech'), true);
  // un parent admin ne limite pas
  assert.equal(hasPermission({ ...child, ancestors: [{ role: 'admin', permissions: { vod_view: false } }] }, 'vod_view'), true);
  // deux niveaux : le plus restrictif gagne
  const top = { role: 'reseller', permissions: { streams_view: false } };
  assert.equal(hasPermission({ ...child, ancestors: [parent, top] }, 'streams_view'), false);
});

// ---------- masquage : pour chaque sous-droit, le champ est absent quand il est décoché, présent quand il est coché ----------
const SAMPLE = {
  stream: { id: 7, name: 'Chaîne', status: 'running', enabled: true, clients: 3, started_at: 'x', restart_count: 2, restarts_24h: 1, current_source_idx: 0, pid: 99, last_error: 'http://source.invalid/x 404',
    sources: ['http://source.invalid/live'], sources_info: [{ url: 'http://source.invalid/live' }], notes: 'fournisseur X', web_source: 'u', user_agent: 'ua', http_headers: {}, custom_ffmpeg_args: '-x',
    server_ids: [2], server_modes: { 2: 'relay' }, relay_map: { 2: 1 }, server_id: 2, tv_archive_server_id: 2, codec_info: { video: {} }, bitrate_kbps: 4000, transcode_profile_id: 1, profile_name: 'p',
    tv_archive_hours: 120, tv_archive_duration: 5, tv_archive_quality: 'hd', category_id: 1, category_ids: [1], category_names: ['Sport'], bouquet_ids: [4] },
  vod: { id: 3, name: 'Film', source: '/srv/films/a.mkv', direct_source: false, server_ids: [2], container: 'mkv', duration_secs: 60, category_ids: [1], category_names: ['Action'], bouquet_ids: [1] },
  line: { id: 1, username: 'u', notes: 'note admin', forced_server_id: 2, connections: [{ connId: 'c', country: 'FR', isp: 'Opérateur', ua: 'VLC', server_id: 2, tok: 't' }] },
  server: { id: 2, name: 'edge', host: 'h', private_ip: 'p', ssh_host: 's', ssh_user: 'r', domains: ['d'], http_port: 80, stats: { cpu: 3, hostname: 'x' }, live: { cpu: 3 } },
  log: { id: 1, level: 'error', source: 'engine', message: 'http://source.invalid 404 sur edge', meta: { server_id: 2 }, created_at: 'x' },
};
const FIELDS = {
  streams_view_clients: ['stream', ['clients']], streams_view_state: ['stream', ['started_at', 'restart_count', 'restarts_24h', 'current_source_idx', 'pid']],
  streams_view_sources: ['stream', ['sources', 'sources_info', 'notes', 'web_source', 'user_agent', 'http_headers', 'custom_ffmpeg_args']],
  streams_view_servers: ['stream', ['server_ids', 'server_modes', 'relay_map', 'server_id', 'tv_archive_server_id']],
  streams_view_tech: ['stream', ['codec_info', 'bitrate_kbps', 'transcode_profile_id', 'profile_name']],
  streams_view_archive: ['stream', ['tv_archive_hours', 'tv_archive_duration', 'tv_archive_quality']],
  streams_view_bouquets: ['stream', ['category_id', 'category_ids', 'category_names', 'bouquet_ids']],
  vod_view_sources: ['vod', ['source', 'direct_source']], vod_view_servers: ['vod', ['server_ids']], vod_view_tech: ['vod', ['container', 'duration_secs']], vod_view_bouquets: ['vod', ['category_ids', 'category_names', 'bouquet_ids']],
  servers_view_network: ['server', ['host', 'private_ip', 'ssh_host', 'ssh_user', 'domains', 'http_port']], servers_view_load: ['server', ['stats', 'live']],
  logs_view_detail: ['log', ['message', 'meta']],
  conn_view: ['line', ['connections']], conn_server: ['line', ['forced_server_id']],
};
const PARENTS = { streams_view: true, vod_view: true, servers_manage: true, logs_view: true };
const allOn = Object.fromEntries(PERMISSION_KEYS.map((k) => [k, true]));

test('chaque sous-droit : décoché, ses champs sont absents de la réponse ; coché, ils sont présents', () => {
  for (const [perm, [type, fields]] of Object.entries(FIELDS)) {
    const off = maskDeep(type, reseller({ ...allOn, [perm]: false }), { rows: [SAMPLE[type]], one: SAMPLE[type] });
    const on = maskDeep(type, reseller(allOn), { rows: [SAMPLE[type]], one: SAMPLE[type] });
    for (const f of fields) {
      assert.equal(f in off.rows[0], false, `${perm} décoché : ${f} encore dans la liste`);
      assert.equal(f in off.one, false, `${perm} décoché : ${f} encore dans la fiche`);
      assert.equal(f in on.rows[0], true, `${perm} coché : ${f} manquant`);
    }
    // les autres champs ne bougent pas
    assert.equal(off.rows[0].id, SAMPLE[type].id); assert.equal(off.rows[0].name, SAMPLE[type].name);
  }
  assert.deepEqual(maskDeep('stream', { role: 'admin', permissions: {} }, SAMPLE.stream), SAMPLE.stream, 'un admin reçoit tout');
});

test('valeurs par défaut d\'un revendeur : aucun lien source, chemin de fichier ni serveur dans la réponse', () => {
  const r = reseller(PARENTS);
  const text = JSON.stringify([maskDeep('stream', r, SAMPLE.stream), maskDeep('vod', r, SAMPLE.vod), maskDeep('line', r, SAMPLE.line), maskDeep('log', r, SAMPLE.log)]);
  for (const leak of ['source.invalid', '/srv/films', 'fournisseur X', 'note admin', 'server_id', 'server_ids', 'relay_map', '"tok"']) assert.equal(text.includes(leak), false, `fuite : ${leak}`);
  // le dernier message d'erreur cite le lien source : il demande l'état détaillé ET les liens sources
  assert.equal('last_error' in maskDeep('stream', reseller({ ...PARENTS, streams_view_state: true }), SAMPLE.stream), false);
  assert.equal('last_error' in maskDeep('stream', reseller({ ...PARENTS, streams_view_sources: true }), SAMPLE.stream), true);
  // connexions : pays, opérateur et appareil suivent leur sous-droit
  const c = maskDeep('line', reseller({ conn_network: false }), SAMPLE.line).connections[0];
  assert.deepEqual(Object.keys(c), ['connId']);
  assert.equal(maskDeep('line', reseller(), SAMPLE.line).connections[0].isp, 'Opérateur');
});

test('point unique : type de donnée selon l\'adresse, erreurs intactes, adresses IP retirées', () => {
  assert.equal(typeOf('/api/streams?page=1'), 'stream'); assert.equal(typeOf('/api/streams/7/full'), 'stream'); assert.equal(typeOf('/api/streamsx'), null);
  assert.equal(typeOf('/api/movies/3'), 'vod'); assert.equal(typeOf('/api/series/3/episodes'), 'vod'); assert.equal(typeOf('/api/episodes/list?q=a'), 'vod');
  assert.equal(typeOf('/api/dashboard'), 'line'); assert.equal(typeOf('/api/users'), null);
  const r = reseller(PARENTS);
  assert.equal('sources' in maskResponse(r, '/api/streams/7/full', SAMPLE.stream), false);
  assert.equal('source' in maskResponse(r, '/api/movies?limit=5', { rows: [SAMPLE.vod] }).rows[0], false);
  assert.deepEqual(maskResponse(r, '/api/streams/7/log', { error: 'Permission refusée' }, 403), { error: 'Permission refusée' });
  assert.equal(maskResponse(r, '/api/users', { rows: [{ ip: '192.0.2.1', name: 'x' }] }).rows[0].ip, '');
  assert.equal(stripIps({ a: [{ last_ip: '192.0.2.9' }] }).a[0].last_ip, '');
  const admin = { role: 'admin', permissions: {} };
  assert.equal(maskResponse(admin, '/api/streams', SAMPLE.stream), SAMPLE.stream);
  assert.equal(maskResponse(null, '/api/streams', SAMPLE.stream), SAMPLE.stream, 'pas de compte : pas une réponse du panel');
});

test('liste des serveurs pour un compte qui ne les gère pas : un nom, ou rien', () => {
  const rows = { rows: [SAMPLE.server], total: 1 };
  const none = maskResponse(reseller({ streams_view: true }), '/api/servers?limit=100', rows);
  assert.deepEqual(none.rows, []); assert.equal(none.total, 0);
  const named = maskResponse(reseller({ streams_view: true, streams_view_servers: true }), '/api/servers?limit=100', rows);
  assert.deepEqual(named.rows, [{ id: 2, name: 'edge' }]);
  const manager = maskResponse(reseller({ servers_manage: true }), '/api/servers/live/status', [SAMPLE.server]);
  assert.equal('host' in manager[0], false); assert.equal('live' in manager[0], true);
  assert.equal('host' in maskResponse(reseller({ servers_manage: true, servers_view_network: true }), '/api/servers', [SAMPLE.server])[0], true);
});

test('tri, filtre et recherche : un champ masqué est refusé', () => {
  const r = reseller(PARENTS);
  const hid = hiddenTest('stream', r);
  for (const col of ['sources', 'notes', 'server_ids', 'server_id', 'relay_map', "array_to_string(streams.sources, ' ')", 'streams.notes']) assert.equal(hid(col), true, col);
  for (const col of ['name', 'streams.name', 'streams.epg_channel_id', 'clients', 'status', 'id']) assert.equal(hid(col), false, col);
  assert.equal(hiddenTest('stream', reseller({ ...PARENTS, streams_view_clients: false }))('clients'), true);
  assert.equal(hiddenTest('vod', r)('movies.source'), true); assert.equal(hiddenTest('vod', r)('movies.name'), false);
  assert.equal(hiddenTest('vod', reseller({ ...PARENTS, vod_view_sources: true, vod_view_servers: true })), null, 'rien de masqué : pas de test');
  assert.equal(hiddenTest('stream', { role: 'admin' }), null);
  assert.equal(hiddenTest('line', reseller(), ['last_ip'])('last_ip'), true); assert.equal(hiddenTest('line', reseller(), ['last_ip'])('notes'), true);
  const pick = serverColTest(reseller({ streams_view: true }));
  assert.equal(pick('host'), true); assert.equal(pick('agent_token'), true); assert.equal(pick('name'), false);
  assert.equal(serverColTest({ role: 'superadmin' }), null);
  assert.equal(hiddenKeys('stream', { role: 'superadmin' }).size, 0);
});
