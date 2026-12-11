import test from 'node:test';
import assert from 'node:assert/strict';
import { allowedTypes, SEARCH_TYPES, fold } from '../src/routes/search.js';
import { wrappedEmailHtml, WRAPPED_SAMPLE } from '../src/services/mailer.js';

test.after(() => setTimeout(() => process.exit(), 50));

test('recherche globale : un revendeur ne cherche que dans les lines ; un admin partout, sauf droit retiré', () => {
  const keys = (u) => allowedTypes(u).map((t) => t.key);
  assert.deepEqual(keys({ role: 'reseller' }), ['lines']);
  assert.deepEqual(keys({ role: 'subreseller' }), ['lines']);
  assert.deepEqual(keys({ role: 'superadmin' }), SEARCH_TYPES.map((t) => t.key));
  assert.ok(!keys({ role: 'admin', permissions: { vod_view: false } }).includes('movies'));
  assert.ok(keys({ role: 'admin', permissions: { vod_view: false } }).includes('streams'));
});

test('e-mail du Bilan : jamais le nombre d\'abonnés, message composé inséré, variables échappées', () => {
  const html = wrappedEmailHtml({ ...WRAPPED_SAMPLE, rank: { position: 10, ranked: true, of: 150 } }, { username: '<bob>', panel: 'Panel', year: 2026, url: 'https://x/y', body: '<p>Salut {username}, {hours} en {year}</p>' });
  assert.ok(html.includes('n°10 du classement')); assert.ok(!/150|abonnés<|sur \d+ abonn/.test(html));
  assert.ok(html.includes('<p>Salut &lt;bob&gt;, 17 j 4 h en 2026</p>'));
  assert.ok(html.includes('name="color-scheme" content="dark"'));
});

test('recherche globale : accents et casse repliés', () => {
  assert.equal(fold('Série Éco ÇA Noël'), 'serie eco ca noel');
  assert.equal(fold('L\'Odyssée "4K"'), 'l\'odyssee "4k"');
  assert.equal(fold('Cœur'), 'coeur');
});
