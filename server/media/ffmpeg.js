import { spawn } from 'node:child_process';

export function exec(cmd, args, { onStdout, onStderr, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, windowsHide: true });
    let out = '', err = '';
    child.stdout.on('data', d => { if (onStdout) onStdout(String(d)); else if (out.length < 5e6) out += d; });
    child.stderr.on('data', d => { onStderr?.(String(d)); err = (err + d).slice(-8000); });
    child.on('error', e => reject(new Error(e.code === 'ENOENT' ? `${cmd} is not installed or not on PATH` : e.message)));
    child.on("close", code => code === 0 ? resolve({ out, err }) : reject(new Error(`${cmd} failed: ${err.trim().split('\n').slice(-4).join(' | ')}`)));
  });
}

// Only allow local files as inputs, so a crafted upload cannot make FFmpeg open URLs.
const SAFE = ['-hide_banner', '-nostdin', '-y'];
export const LOW_MEMORY = process.env.LOW_MEMORY === '1'; // for servers with about 512 MB of RAM
const lean = args => !LOW_MEMORY ? args : ['-filter_threads', '1', '-filter_complex_threads', '1',
  ...args.flatMap((a, i) => a === '-i' ? ['-threads', '1', a] : a === 'libx264' ? [a, '-threads', '1', '-x264-params', 'rc-lookahead=5:ref=1:sync-lookahead=0'] : [a])];
export function ffmpeg(args, { duration, progress, cwd } = {}) {
  return exec('ffmpeg', [...SAFE, '-progress', 'pipe:1', '-nostats', ...lean(args)], {
    cwd,
    onStdout: s => {
      const m = [...s.matchAll(/out_time_us=(\d+)/g)].pop();
      if (m && duration && progress) progress(Math.min(1, m[1] / 1e6 / duration));
    }
  });
}
export const input = file => ['-protocol_whitelist', 'file,pipe', '-i', file];

export async function probe(file) {
  const { out } = await exec('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const info = JSON.parse(out);
  const v = info.streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const a = info.streams.find(s => s.codec_type === 'audio');
  let width = v?.width, height = v?.height;
  const rotation = Math.abs(Number(v?.side_data_list?.find(d => d.rotation !== undefined)?.rotation || v?.tags?.rotate || 0));
  if (rotation % 180 === 90) [width, height] = [height, width];
  return { format: info.format.format_name, duration: Number(info.format.duration) || 0, video: Boolean(v), audio: Boolean(a), width, height };
}

export const frame = (src, at, out, width = 480) =>
  ffmpeg(['-ss', String(Math.max(0, at)), ...input(src), '-frames:v', '1', '-vf', `scale=${width}:-2`, '-q:v', '4', out]);
