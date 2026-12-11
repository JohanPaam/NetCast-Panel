// node --test test/v35.test.mjs   (aucune base requise)
import test from 'node:test'; import assert from 'node:assert/strict';
process.env.DATABASE_URL ||= 'postgres://x@127.0.0.1:1/x'; process.env.REDIS_URL ||= 'redis://127.0.0.1:1'; process.env.JWT_SECRET ||= 'x'.repeat(32);
const { pickByBandwidth } = await import('../src/services/loadBalancer.js');
const G = 1e9; const srv = (id, limGbps, outGbps, weight = 1) => ({ id, max_bandwidth_mbps: limGbps * 1000, net_out: outGbps * G, weight });
test('mode bande passante : le plus gros serveur d\'abord, jusqu\'à 90 %', () => {
  assert.equal(pickByBandwidth([srv(1, 3, 1), srv(2, 3, 0)]).id, 1);            // même limite : le premier se remplit
  assert.equal(pickByBandwidth([srv(1, 3, 2.69), srv(2, 3, 0)]).id, 1);         // 89,7 % : encore lui
  assert.equal(pickByBandwidth([srv(1, 3, 2.9), srv(2, 3, 0)]).id, 2);          // exemple de Julien : 2,9 / 3 Gbps → Edge 02
  assert.equal(pickByBandwidth([srv(1, 3, 0), srv(2, 10, 5)]).id, 2);           // 10 Gbps prioritaire
  assert.equal(pickByBandwidth([srv(1, 3, 0), srv(2, 10, 9.5)]).id, 1);         // 10 Gbps à 95 % → le 3 Gbps
  assert.equal(pickByBandwidth([srv(1, 3, 0, 1), srv(2, 3, 0, 5)]).id, 2);      // même limite : poids le plus fort
  assert.equal(pickByBandwidth([srv(1, 0, 0), srv(2, 1, 0.5)]).id, 2);          // sans limite : après les serveurs limités
  assert.equal(pickByBandwidth([srv(1, 0, 4), srv(2, 1, 0.95)]).id, 1);         // limité plein → le serveur sans limite
  assert.equal(pickByBandwidth([srv(1, 3, 2.9), srv(2, 3, 2.8)]).id, 2);        // tous au-dessus de 90 % : le moins rempli
  assert.equal(pickByBandwidth([srv(1, 0, 3), srv(2, 0, 1)]).id, 2);            // aucun n'a de limite : le moins de débit
  assert.equal(pickByBandwidth([]), null);
});
test.after(() => setTimeout(() => process.exit(), 50));
