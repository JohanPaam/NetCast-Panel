// Pré-configurateur des profils de transcodage (3.7) : des choix simples → arguments FFmpeg (placés entre -i et la sortie HLS).
// Fonction pure, sans dépendance : testée par backend/test/v37.test.mjs.
export const FFMPEG_DEFAULTS = { video: 'x264', height: '', bitrate: '2500', fps: '', deinterlace: false, speed: 'fast', audio: 'aac', audioBitrate: '128', stereo: true };
const ENC = {
  x264: { codec: 'libx264', preset: { fast: 'veryfast', balanced: 'fast', quality: 'medium' }, quality: ['-crf', '23'], extra: ['-pix_fmt', 'yuv420p'] },
  nvenc: { codec: 'h264_nvenc', preset: { fast: 'p2', balanced: 'p4', quality: 'p6' }, quality: ['-rc', 'vbr', '-cq', '23', '-b:v', '0'], extra: [] },
  qsv: { codec: 'h264_qsv', preset: { fast: 'veryfast', balanced: 'fast', quality: 'medium' }, quality: ['-global_quality', '23'], extra: [] },
  x265: { codec: 'libx265', preset: { fast: 'veryfast', balanced: 'fast', quality: 'medium' }, quality: ['-crf', '26'], extra: ['-pix_fmt', 'yuv420p', '-tag:v', 'hvc1'] },
  hevc_qsv: { codec: 'hevc_qsv', preset: { fast: 'veryfast', balanced: 'fast', quality: 'medium' }, quality: ['-global_quality', '26'], extra: ['-tag:v', 'hvc1'] },
  hevc_nvenc: { codec: 'hevc_nvenc', preset: { fast: 'p2', balanced: 'p4', quality: 'p6' }, quality: ['-rc', 'vbr', '-cq', '26', '-b:v', '0'], extra: ['-tag:v', 'hvc1'] },
};
const int = (v, min, max) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= min && n <= max ? n : null; };

export function buildFfmpegArgs(opts = {}) {
  const o = { ...FFMPEG_DEFAULTS, ...opts }; const a = [];
  const enc = ENC[o.video];
  if (!enc) a.push('-c:v', 'copy'); // copie : résolution, débit, images/s et désentrelacement n'ont pas de sens (ils exigent un réencodage)
  else {
    const filters = []; if (o.deinterlace) filters.push('yadif=0:-1:0');
    const h = int(o.height, 144, 4320); if (h) filters.push(`scale=-2:${h}`);
    if (filters.length) a.push('-vf', filters.join(','));
    a.push('-c:v', enc.codec, '-preset', enc.preset[o.speed] || enc.preset.fast);
    const kb = int(o.bitrate, 100, 100000);
    if (kb) a.push('-b:v', `${kb}k`, '-maxrate', `${kb}k`, '-bufsize', `${kb * 2}k`); else a.push(...enc.quality);
    const fps = int(o.fps, 1, 120); if (fps) a.push('-r', String(fps), '-g', String(fps * 2)); // image clé toutes les 2 s : segments HLS réguliers
    a.push(...enc.extra);
  }
  if (o.audio === 'copy') a.push('-c:a', 'copy');
  else { a.push('-c:a', 'aac', '-b:a', `${int(o.audioBitrate, 32, 512) || 128}k`); if (o.stereo) a.push('-ac', '2'); }
  return a.join(' ');
}
