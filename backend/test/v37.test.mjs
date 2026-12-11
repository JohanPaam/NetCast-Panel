// node --test test/v37.test.mjs   (aucune base requise)
import test from 'node:test'; import assert from 'node:assert/strict';
import { buildFfmpegArgs } from '../../frontend/src/lib/ffmpegArgs.js';
test('pré-configurateur des profils de transcodage', () => {
  assert.equal(buildFfmpegArgs(), '-c:v libx264 -preset veryfast -b:v 2500k -maxrate 2500k -bufsize 5000k -pix_fmt yuv420p -c:a aac -b:a 128k -ac 2');
  assert.equal(buildFfmpegArgs({ video: 'copy', audio: 'copy', height: '720', deinterlace: true, fps: '25' }), '-c:v copy -c:a copy'); // copie : rien d'autre
  assert.equal(buildFfmpegArgs({ video: 'x264', height: '720', bitrate: '', fps: '25', deinterlace: true, speed: 'quality', audio: 'copy' }), '-vf yadif=0:-1:0,scale=-2:720 -c:v libx264 -preset medium -crf 23 -r 25 -g 50 -pix_fmt yuv420p -c:a copy');
  assert.equal(buildFfmpegArgs({ video: 'nvenc', bitrate: '4000', speed: 'balanced', audioBitrate: '192', stereo: false }), '-c:v h264_nvenc -preset p4 -b:v 4000k -maxrate 4000k -bufsize 8000k -c:a aac -b:a 192k');
  assert.equal(buildFfmpegArgs({ video: 'hevc_nvenc', bitrate: '' }), '-c:v hevc_nvenc -preset p2 -rc vbr -cq 26 -b:v 0 -tag:v hvc1 -c:a aac -b:a 128k -ac 2');
  assert.equal(buildFfmpegArgs({ video: 'qsv', bitrate: '', height: '1080' }), '-vf scale=-2:1080 -c:v h264_qsv -preset veryfast -global_quality 23 -c:a aac -b:a 128k -ac 2');
  // valeurs hors bornes ou injectées : ignorées, jamais recopiées dans la commande
  assert.equal(buildFfmpegArgs({ height: '720; rm -rf /', bitrate: '-1', fps: 'abc', audioBitrate: '9999' }), '-c:v libx264 -preset veryfast -crf 23 -pix_fmt yuv420p -c:a aac -b:a 128k -ac 2');
});
