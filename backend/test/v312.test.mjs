import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAsnList } from '../src/services/asnLists.js';
import { setAsnLists, asnKind } from '../src/lib/geoip.js';

test.after(() => setTimeout(() => process.exit(), 50));

test('parseAsnList : format X4BNet (tabulation, double #, doublon, exclusion « -AS »)', () => {
  const m = parseAsnList(['AS45090 # Tencent cloud computing', 'AS55286\t# SERVER-MANIA, CA', 'AS8560  # IONOS SE', 'AS42473 # ANEXIA-AS A-9020 # Klagenfurt, AT', 'AS20773 # HOSTEUROPE-AS', 'AS20773 # GODADDY',
    'AS208172 # ProtonVPN (https://github.com/X4BNet/lists_vpn/issues/248)', 'AS132717 # NxtGen Datacenter &amp; Cloud Technologies', 'AS12360 # KEVAG', '-AS12360 # KEVAG Telekom residential ISP', '', '# commentaire', 'pas un ASN', 'AS99999999999 # trop grand'].join('\n'));
  assert.deepEqual([...m.keys()], [45090, 55286, 8560, 42473, 20773, 208172, 132717]);
  assert.equal(m.get(42473), 'ANEXIA-AS A-9020 # Klagenfurt, AT'); assert.equal(m.get(20773), 'HOSTEUROPE-AS');
  assert.equal(m.get(208172), 'ProtonVPN'); assert.equal(m.get(132717), 'NxtGen Datacenter & Cloud Technologies');
  assert.ok(!m.has(12360));
});

test('asnKind : VPN prioritaire sur datacenter ; liste intégrée tant que rien n\'est téléchargé', () => {
  setAsnLists(null);
  assert.equal(asnKind(16276), 'datacenter'); assert.equal(asnKind(3215), null); // OVH dans la liste intégrée ; Orange non
  setAsnLists({ datacenter: new Map([[9009, 'M247'], [24940, 'Hetzner']]), vpn: new Map([[9009, 'M247 (NordVPN)']]) });
  assert.equal(asnKind(9009), 'vpn'); assert.equal(asnKind(24940), 'datacenter'); assert.equal(asnKind(16276), null); assert.equal(asnKind(null), null);
  setAsnLists(null);
});
