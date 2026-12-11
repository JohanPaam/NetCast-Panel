// node --test test/v33.test.mjs   (aucune base requise)
import test from 'node:test'; import assert from 'node:assert/strict';
process.env.DATABASE_URL ||= 'postgres://x@127.0.0.1:1/x'; process.env.REDIS_URL ||= 'redis://127.0.0.1:1'; process.env.JWT_SECRET ||= 'x'.repeat(32);
const { vodTheftScore } = await import('../src/services/restreamDetect.js');
const { accessCodes, codeAllows, cleanCodes, validCode } = await import('../src/lib/accessCodes.js');
const { _test_set } = await import('../src/lib/settings.js');
test('vodTheftScore', () => {
  const base = { titles: 3, sessions: 5, short: 1, dc: 0, tools: 0 };
  assert.equal(vodTheftScore(base, 24).score, 0);
  assert.equal(vodTheftScore({ ...base, titles: 12 }, 24).score, 30);
  assert.equal(vodTheftScore({ ...base, titles: 25 }, 24).score, 50);
  assert.equal(vodTheftScore({ ...base, titles: 25 }, 168).score, 0);      // 25 titres en 7 jours : normal
  assert.equal(vodTheftScore({ ...base, tools: 2, dc: 1 }, 24).score, 50);
  assert.equal(vodTheftScore({ ...base, sessions: 20, short: 12 }, 24).score, 15);
  assert.equal(vodTheftScore({ titles: 99, sessions: 99, short: 90, dc: 3, tools: 9 }, 24).score, 100);
});
test('codes d\'accès', () => {
  assert.equal(validCode('revendeurs2026'), true); assert.equal(validCode('lines'), false); assert.equal(validCode('enigma2'), false); assert.equal(validCode('ab1'), false); assert.equal(validCode('a/b123456'), false);
  _test_set('panel_access_code', ''); _test_set('panel_access_codes', [{ code: 'revendeurs2026', scope: 'reseller' }]);
  assert.deepEqual(accessCodes(), []);                                       // sans code principal, les codes supplémentaires ne comptent pas
  _test_set('panel_access_code', 'admin9x');
  _test_set('panel_access_codes', [{ code: 'revendeurs2026', scope: 'reseller' }, { code: 'coupe2026', scope: 'admin', enabled: false }, { code: 'lines' }]);
  assert.deepEqual(accessCodes().map((c) => [c.code, c.scope]), [['admin9x', 'all'], ['revendeurs2026', 'reseller']]);
  assert.equal(codeAllows('all', 'reseller'), true); assert.equal(codeAllows('reseller', 'subreseller'), true); assert.equal(codeAllows('reseller', 'admin'), false);
  assert.equal(codeAllows('admin', 'superadmin'), true); assert.equal(codeAllows('admin', 'reseller'), false);
  assert.throws(() => cleanCodes([{ code: 'court' }])); assert.throws(() => cleanCodes([{ code: 'admin9x' }], 'admin9x')); assert.throws(() => cleanCodes([{ code: 'abc12345' }, { code: 'abc12345' }]));
  assert.deepEqual(cleanCodes([{ code: 'abc12345', scope: 'x', label: ' Rev ' }]), [{ code: 'abc12345', label: 'Rev', scope: 'all', enabled: true }]);
});
test.after(() => setTimeout(() => process.exit(), 50));
