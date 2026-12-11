import test from 'node:test';
import assert from 'node:assert/strict';
import { validWebhook, statusEmbed } from '../src/services/discordStatus.js';

test.after(() => setTimeout(() => process.exit(), 50));

test('webhook Discord : seuls les liens de webhook Discord sont acceptés', () => {
  for (const ok of ['https://discord.com/api/webhooks/123456789012345678/AbC-def_123', 'https://discordapp.com/api/webhooks/1/x', 'https://ptb.discord.com/api/v10/webhooks/1/x']) assert.ok(validWebhook(ok), ok);
  for (const bad of ['', 'http://discord.com/api/webhooks/1/x', 'https://discord.com.evil.tld/api/webhooks/1/x', 'https://evil.tld/api/webhooks/1/x', 'https://discord.com/api/webhooks/1/x/messages/2', 'https://127.0.0.1/api/webhooks/1/x', 'https://discord.com/api/webhooks/1/x?wait=true']) assert.ok(!validWebhook(bad), bad);
});

test('message Discord : une ligne par service, couleur selon les pannes', () => {
  const e = statusEmbed([{ name: 'Live', ok: true, latency_ms: 42, uptime_24h: 99.9 }, { name: 'VOD', ok: false }, { name: 'EPG', ok: null }], 'Panel', Date.UTC(2026, 11, 6));
  assert.equal(e.description, '🟢 **Live** — 42 ms · 99.9 % sur 24 h\n🔴 **VOD** — en panne\n⚪ **EPG** — en attente');
  assert.equal(e.color, 0xe5484d); assert.equal(e.footer.text, '1 service(s) en panne sur 3'); assert.equal(e.timestamp, '2026-12-06T00:00:00.000Z');
  assert.equal(statusEmbed([{ name: 'Live', ok: true }], 'Panel').color, 0x30a46c);
});
