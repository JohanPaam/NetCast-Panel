import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMaster, pickRenditions, masterPlaylist } from '../src/services/abr.js';

const SRC = `#EXTM3U
#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=8192000,CODECS="avc1.64002a,mp4a.40.2",RESOLUTION=1920x1080,VIDEO-RANGE=SDR
https://cdn.example/live/playlist.m3u8?bitrate=8192000
#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=5192000,CODECS="avc1.640020,mp4a.40.2",RESOLUTION=1280x720,VIDEO-RANGE=SDR
https://cdn.example/live/playlist.m3u8?bitrate=5192000
#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=692000,CODECS="avc1.64001e,mp4a.40.2",RESOLUTION=640x360,VIDEO-RANGE=SDR
https://cdn.example/live/playlist.m3u8?bitrate=692000
#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=1192000,CODECS="avc1.64001f,mp4a.40.2",RESOLUTION=960x540,VIDEO-RANGE=SDR
https://cdn.example/live/playlist.m3u8?bitrate=1192000
#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=3192000,CODECS="avc1.64001f,mp4a.40.2",RESOLUTION=960x540,VIDEO-RANGE=SDR
https://cdn.example/live/playlist.m3u8?bitrate=3192000
`;

test('qualité adaptative : lecture d\'une playlist maîtresse (ordre de la source = programme FFmpeg)', () => {
  const v = parseMaster(SRC);
  assert.equal(v.length, 5);
  assert.deepEqual(v.map((x) => x.program), [0, 1, 2, 3, 4]);
  assert.deepEqual(v[0], { program: 0, bandwidth: 8192000, resolution: '1920x1080', height: 1080, codecs: 'avc1.64002a,mp4a.40.2' });
  assert.deepEqual(parseMaster('#EXTM3U\n#EXTINF:6,\nseg1.ts\n'), []); // playlist simple : pas de variantes
});

test('qualité adaptative : qualités triées de la plus haute à la plus basse, q0 = flux principal', () => {
  const r = pickRenditions(parseMaster(SRC));
  assert.deepEqual(r.map((x) => [x.q, x.height, x.bandwidth, x.program]), [[0, 1080, 8192000, 0], [1, 720, 5192000, 1], [2, 540, 3192000, 4], [3, 540, 1192000, 3], [4, 360, 692000, 2]]);
  assert.deepEqual(pickRenditions(parseMaster(SRC).slice(0, 1)), []);                                   // une seule qualité : pas d'adaptatif
  assert.deepEqual(pickRenditions([{ program: 0, bandwidth: 128000, height: 0 }, { program: 1, bandwidth: 64000, height: 0 }]), []); // audio seul
});

test('qualité adaptative : playlist maîtresse servie aux lecteurs', () => {
  const txt = masterPlaylist(pickRenditions(parseMaster(SRC)).slice(0, 2), (q) => `http://x/live/u/p/7.m3u8?q=${q}`);
  assert.equal(txt, '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=8192000,RESOLUTION=1920x1080,CODECS="avc1.64002a,mp4a.40.2"\nhttp://x/live/u/p/7.m3u8?q=0\n#EXT-X-STREAM-INF:BANDWIDTH=5192000,RESOLUTION=1280x720,CODECS="avc1.640020,mp4a.40.2"\nhttp://x/live/u/p/7.m3u8?q=1\n');
});
