import test from 'node:test';
import assert from 'node:assert/strict';
import proxyaddr from '@fastify/proxy-addr';
import { trustHop, setServerIps, isServerIp, redactUrls, normIp } from '../src/lib/trustedPeers.js';

test.after(() => setTimeout(() => process.exit(), 50));
// même calcul que Fastify : adresse du socket (Nginx local) puis X-Forwarded-For
const ipOf = (remote, xff) => proxyaddr({ connection: { remoteAddress: remote }, socket: { remoteAddress: remote }, headers: xff ? { 'x-forwarded-for': xff } : {} }, trustHop);

test('adresse IP réelle : un client ne peut plus choisir son adresse avec X-Forwarded-For', () => {
  setServerIps(['203.0.113.10', '203.0.113.20']);
  assert.equal(ipOf('127.0.0.1', '198.51.100.7'), '198.51.100.7');                       // client normal derrière Nginx
  assert.equal(ipOf('127.0.0.1', '1.2.3.4, 198.51.100.7'), '198.51.100.7');              // client qui ajoute une fausse adresse : ignorée
  assert.equal(ipOf(undefined, '90.1.1.1, 8.8.8.8, 198.51.100.7'), '198.51.100.7');      // socket Unix (Nginx → Node)
  assert.equal(ipOf('127.0.0.1', '90.5.5.5, 203.0.113.10'), '90.5.5.5');                 // le main relaie l'adresse du vrai client vers un edge
  assert.equal(ipOf('127.0.0.1', '203.0.113.10'), '203.0.113.10');                       // appel interne d'un serveur du panel
  assert.equal(ipOf('127.0.0.1', '203.0.113.10, 198.51.100.7'), '198.51.100.7');         // client qui prétend être passé par le main : ignoré
  assert.equal(ipOf('127.0.0.1'), '127.0.0.1');
});

test('serveurs du panel et masquage des liens', () => {
  setServerIps(['::ffff:203.0.113.10']); assert.ok(isServerIp('203.0.113.10')); assert.ok(!isServerIp('203.0.113.11')); assert.equal(normIp('::FFFF:1.2.3.4'), '1.2.3.4');
  const log = 'Error opening input file http://edge.example/internal/relay/5.ts?token=0123456789abcdef&from=1. | https://src.example/a.m3u8: Server returned 404';
  const out = redactUrls(log); assert.ok(!/token|edge\.example|src\.example/.test(out)); assert.ok(out.includes('Error opening input file [lien masqué]'));
});
