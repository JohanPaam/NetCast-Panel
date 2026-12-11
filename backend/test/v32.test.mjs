// node --test test/v32.test.mjs   (aucune base requise)
import test from 'node:test'; import assert from 'node:assert/strict';
import { hasPermission, groupPermissions, PERMISSION_KEYS } from '../src/lib/permissions.js';
test('priorité : surcharge utilisateur > groupe > défaut du rôle', () => {
  const g = groupPermissions({ streams_view: true });
  assert.equal(Object.keys(g).length, PERMISSION_KEYS.length); assert.equal(g.streams_view, true); assert.equal(g.vod_view, false);
  assert.equal(hasPermission({ role: 'admin' }, 'vod_view'), true);                                   // défaut admin
  assert.equal(hasPermission({ role: 'admin', group_permissions: g }, 'vod_view'), false);            // le groupe retire
  assert.equal(hasPermission({ role: 'reseller', group_permissions: g }, 'streams_view'), true);      // le groupe accorde
  assert.equal(hasPermission({ role: 'admin', group_permissions: g, permissions: { vod_view: true } }, 'vod_view'), true);       // exception du compte
  assert.equal(hasPermission({ role: 'reseller', group_permissions: g, permissions: { streams_view: false } }, 'streams_view'), false);
  assert.equal(hasPermission({ role: 'superadmin', group_permissions: g }, 'vod_view'), true);        // jamais restreint
  assert.equal(hasPermission({ role: 'reseller', group_permissions: null }, 'streams_view'), false);
});
