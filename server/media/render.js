// Turns an edit document into an MP4: each segment is normalised to the same format,
// joined (optionally with transitions), then captions, text and music are applied.
import fs from 'node:fs';
import path from 'node:path';
import { get } from '../db.js';
import { storage, localPath } from '../storage.js';
import { config, ROOT } from '../config.js';
import { ffmpeg, input, probe, exec, LOW_MEMORY } from './ffmpeg.js';
import { buildASS } from './captions.js';
import { speechRanges, keptLength, remap, between, zoomRanges, isFiller } from './polish.js';

export const SIZES = { '9:16': [1080, 1920], '16:9': [1920, 1080], '1:1': [1080, 1080] };
export const TRANSITIONS = ['none', 'fade', 'fadeblack', 'wipeleft', 'slideleft', 'slideup', 'circleopen', 'dissolve'];
const MODEL = path.join(ROOT, 'server/models/face_detection_yunet_2023mar.onnx');
const FPS = 30;
const even = n => Math.max(2, Math.round(n / 2) * 2);
const atempo = speed => { // atempo accepts 0.5-2 per stage
  const parts = [];
  while (speed > 2) { parts.push('atempo=2'); speed /= 2; }
  while (speed < 0.5) { parts.push('atempo=0.5'); speed *= 2; }
  parts.push(`atempo=${speed}`);
  return parts.join(',');
};

export function segmentLength(s) { return (s.end - s.start) / (s.speed || 1); }
export function timeline(segments) { // start time of each segment in the output
  let t = 0;
  return segments.map((s, i) => {
    const overlap = i && s.transition && s.transition !== 'none' ? Math.min(0.5, segmentLength(s) / 3, segmentLength(segments[i - 1]) / 3) : 0;
    const at = t - overlap;
    t = at + segmentLength(s);
    return { at, overlap, end: t };
  });
}
// Words from the source transcript, mapped onto the edited timeline.
export function editWords(segments, transcripts) {
  const times = timeline(segments);
  return segments.flatMap((s, i) => (transcripts[s.videoId]?.words || [])
    .filter(w => (w.s + w.e) / 2 >= s.start && (w.s + w.e) / 2 <= s.end)
    .map(w => ({ w: w.w, s: times[i].at + Math.max(0, w.s - s.start) / (s.speed || 1), e: times[i].at + (Math.min(s.end, w.e) - s.start) / (s.speed || 1) })));
}

async function cropFilters(seg, info, src, W, H, mode, work, i) {
  const crop = seg.crop || {};
  // Manual crop (percent trimmed from each side) is applied first.
  const l = (crop.left || 0) / 100, r = (crop.right || 0) / 100, t = (crop.top || 0) / 100, b = (crop.bottom || 0) / 100;
  const sw = even(info.width * (1 - l - r)), sh = even(info.height * (1 - t - b));
  const pre = sw !== info.width || sh !== info.height ? `crop=${sw}:${sh}:${Math.floor(info.width * l)}:${Math.floor(info.height * t)},` : '';
  const srcRatio = sw / sh, outRatio = W / H;
  const fill = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`;
  const blur = `${pre}split[a][b];[a]scale=${W / 4}:${H / 4}:force_original_aspect_ratio=increase,crop=${W / 4}:${H / 4},boxblur=8,scale=${W}:${H},eq=brightness=-0.15[bg];[b]scale=${W}:${H}:force_original_aspect_ratio=decrease:force_divisible_by=2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2`;
  if (Math.abs(srcRatio - outRatio) < 0.02) return { vf: pre + fill, used: 'native' };
  if (mode === 'fit') return { vf: blur, used: 'fit' };
  if (srcRatio < outRatio) return mode === 'center' ? { vf: pre + fill, used: 'center' } : { vf: blur, used: 'fit' };
  const cw = even(sh * outRatio);
  if (mode === 'manual' || mode === 'center') {
    const cx = mode === 'manual' ? (seg.focusX ?? 50) / 100 : 0.5;
    const x = Math.round(Math.min(sw - cw, Math.max(0, cx * sw - cw / 2)));
    return { vf: `${pre}crop=${cw}:${sh}:${x}:0,scale=${W}:${H}`, used: mode };
  }
  let tracked = src;
  if (pre) { // track on the manually cropped picture
    tracked = path.join(work, `pre${i}.mp4`);
    await ffmpeg(['-ss', String(seg.start), ...input(src), '-t', String(seg.end - seg.start), '-an', '-vf', pre.slice(0, -1), '-c:v', 'libx264', '-preset', 'ultrafast', tracked]);
  }
  const { out } = await exec(config.python, [path.join(ROOT, 'server/media/track.py'), tracked, String(pre ? 0 : seg.start), String(seg.end - seg.start), String(cw / sw), MODEL]);
  const result = JSON.parse(out);
  if (result.mode !== 'track') return { vf: blur, used: 'fit (no face found)' };
  const cmds = result.points.map(([time, cx]) => `${time.toFixed(3)} crop@t x ${Math.round(Math.min(sw - cw, Math.max(0, cx * sw - cw / 2)))};`).join('\n');
  fs.writeFileSync(path.join(work, `crop${i}.cmd`), cmds);
  const x0 = Math.round(Math.max(0, result.points[0][1] * sw - cw / 2));
  return { vf: `${pre}sendcmd=f=crop${i}.cmd,crop@t=${cw}:${sh}:${x0}:0,scale=${W}:${H}`, used: 'subject tracking' };
}

export async function render({ doc, userId, outFile, draft = false, progress = () => {} }) {
  let [W, H] = SIZES[doc.aspect] || SIZES['9:16'];
  if (draft) [W, H] = [even(W / 3), even(H / 3)];
  else if (LOW_MEMORY) [W, H] = [even(W * 2 / 3), even(H * 2 / 3)]; // export at 720p
  const preset = draft ? ['-preset', 'ultrafast', '-crf', '30'] : ['-preset', 'veryfast', '-crf', '21'];
  const work = fs.mkdtempSync(path.join(config.dataDir, 'work-'));
  try {
    const videos = {}, transcripts = {};
    const videoFor = async id => {
      if (!videos[id]) {
        const v = get('SELECT * FROM videos WHERE id=? AND user_id=?', id, userId);
        if (!v) throw new Error('A source video used in this edit no longer exists.');
        const file = await storage.ensure(v.key);
        videos[id] = { file, info: await probe(file) };
        if (v.transcript) transcripts[id] = JSON.parse(v.transcript);
      }
      return videos[id];
    };
    const assetFor = async id => {
      const a = get('SELECT * FROM assets WHERE id=? AND user_id=?', id, userId);
      if (!a) throw new Error('An intro, outro or music file used in this edit no longer exists.');
      return { ...a, file: await storage.ensure(a.key) };
    };

    const parts = [], reframing = [];
    // One segment -> a file with identical video/audio parameters.
    async function normalise(src, info, seg, vf, name) {
      const out = path.join(work, name);
      const speed = seg.speed || 1, dur = (seg.end - seg.start) / speed;
      const audio = info.audio
        ? `[0:a:0]${atempo(speed)},volume=${seg.volume ?? 1},aresample=48000,aformat=channel_layouts=stereo,apad[a]`
        : `anullsrc=r=48000:cl=stereo[a]`;
      await ffmpeg(['-ss', String(seg.start), '-t', String(seg.end - seg.start), ...input(src),
        '-filter_complex', `[0:v:0]${vf},setsar=1,setpts=(PTS-STARTPTS)/${speed},fps=${FPS},format=yuv420p[v];${audio}`,
        '-map', '[v]', '-map', '[a]', '-t', dur.toFixed(3), '-c:v', 'libx264', ...preset, '-c:a', 'aac', '-b:a', '192k', out], { cwd: work });
      return out;
    }
    const card = async (c, name) => { // intro/outro: uploaded video, image, or a title card
      const dur = Math.min(15, Math.max(1, c.duration || 2.5));
      if (c.assetId) {
        const a = await assetFor(c.assetId);
        const vf = `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2`;
        if (a.kind === 'video') {
          const info = await probe(a.file);
          return { file: await normalise(a.file, info, { start: 0, end: info.duration }, vf, name), length: info.duration };
        }
        const out = path.join(work, name);
        await ffmpeg(['-loop', '1', '-t', String(dur), ...input(a.file), '-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=48000:cl=stereo',
          '-vf', `${vf},setsar=1,fps=${FPS},format=yuv420p`, '-c:v', 'libx264', ...preset, '-c:a', 'aac', '-shortest', out]);
        return { file: out, length: dur };
      }
      const assName = name + '.ass', out = path.join(work, name);
      fs.writeFileSync(path.join(work, assName), buildASS({ width: W, height: H, texts: [{ text: c.text, start: 0, end: dur, y: 50, size: 80 }] }));
      await ffmpeg(['-f', 'lavfi', '-i', `color=c=0x12101c:s=${W}x${H}:r=${FPS}:d=${dur}`, '-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=48000:cl=stereo',
        '-vf', `ass=${assName},format=yuv420p`, '-c:v', 'libx264', ...preset, '-c:a', 'aac', '-shortest', out], { cwd: work });
      return { file: out, length: dur };
    };

    const segs = doc.segments;
    let intro = 0;
    if (doc.intro?.text || doc.intro?.assetId) {
      const c = await card(doc.intro, 'intro.mp4');
      parts.push({ ...c, transition: 'none' });
      intro = c.length;
    }
    for (let i = 0; i < segs.length; i++) {
      progress(0.6 * i / segs.length, `Preparing segment ${i + 1} of ${segs.length}`);
      const s = segs[i];
      const v = await videoFor(s.videoId);
      const { vf, used } = await cropFilters(s, v.info, v.file, W, H, doc.reframe || 'auto', work, i);
      reframing.push(used);
      parts.push({ file: await normalise(v.file, v.info, s, vf, `seg${i}.mp4`), length: segmentLength(s), transition: i || parts.length ? s.transition : 'none' });
    }
    if (doc.outro?.text || doc.outro?.assetId) parts.push({ ...await card(doc.outro, 'outro.mp4'), transition: 'none' });

    progress(0.65, 'Joining segments');
    let joined = parts[0].file;
    if (parts.length > 1) {
      // xfade needs identical frame rate and timebase on both inputs.
      const filters = parts.map((_, i) => `[${i}:v]fps=${FPS},settb=AVTB[s${i}]`);
      let v = 's0', a = '0:a', total = parts[0].length;
      for (let i = 1; i < parts.length; i++) {
        const t = parts[i].transition;
        if (t && t !== 'none' && TRANSITIONS.includes(t)) {
          const d = Math.min(0.5, parts[i].length / 3, parts[i - 1].length / 3);
          filters.push(`[${v}][s${i}]xfade=transition=${t}:duration=${d}:offset=${(total - d).toFixed(3)}[v${i}]`, `[${a}][${i}:a]acrossfade=d=${d}[a${i}]`);
          total += parts[i].length - d;
        } else {
          filters.push(`[${v}][${a}][s${i}][${i}:a]concat=n=2:v=1:a=1[c${i}][a${i}]`, `[c${i}]fps=${FPS},settb=AVTB[v${i}]`);
          total += parts[i].length;
        }
        v = `v${i}`; a = `a${i}`;
      }
      joined = path.join(work, 'joined.mp4');
      await ffmpeg([...parts.flatMap(p => input(p.file)), '-filter_complex', filters.join(';'), '-map', `[${v}]`, '-map', `[${a}]`,
        '-c:v', 'libx264', ...preset, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', joined]);
    }

    progress(0.8, 'Adding captions, text and music');
    let total = (await probe(joined)).duration;
    const main = timeline(segs).at(-1).end;
    // Edited words are stored on the timeline of the main segments; the intro shifts them.
    const shift = w => ({ ...w, s: w.s + intro, e: w.e + intro });
    let words = (doc.words?.length ? doc.words : editWords(segs, transcripts)).map(shift).filter(w => w.s < intro + main);
    let texts = (doc.texts || []).map(t => ({ ...t, start: t.start + intro, end: t.end + intro }));
    let removed = 0;
    if (doc.tighten) {
      // Cuts follow the original speech timing, even when the subtitles were translated or corrected.
      const ranges = speechRanges(editWords(segs, transcripts).map(shift), intro, intro + main, total);
      const kept = keptLength(ranges);
      if (total - kept > 0.3) {
        progress(0.75, 'Cutting pauses and filler words');
        const tight = path.join(work, 'tight.mp4'), keep = between(ranges);
        fs.writeFileSync(path.join(work, 'tight.filter'),
          `[0:v]select='${keep}',setpts=N/(${FPS}*TB)[v];[0:a]aresample=48000,asetnsamples=n=480,aselect='${keep}',asetpts=N/SR/TB[a]`);
        await ffmpeg([...input(joined), '-filter_complex_script', 'tight.filter', '-map', '[v]', '-map', '[a]',
          '-c:v', 'libx264', ...preset, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', tight], { cwd: work });
        joined = tight;
        const move = w => ({ ...w, s: remap(w.s, ranges), e: remap(w.e, ranges) });
        words = words.filter(w => !(doc.words?.length ? false : isFiller(w.w))).map(move).filter(w => w.e - w.s > 0.02);
        texts = texts.map(t => ({ ...t, start: remap(t.start, ranges), end: remap(t.end, ranges) }));
        const now = (await probe(tight)).duration;
        removed = total - now;
        total = now;
      }
    }
    if (doc.handle) texts.push({ text: doc.handle, start: 0, end: total, x: 50, y: 7, size: 36, color: '#ffffff' });
    fs.writeFileSync(path.join(work, 'subs.ass'), buildASS({ width: W, height: H, captions: doc.captions, words, texts }));
    const fonts = config.fontsDir ? `:fontsdir='${config.fontsDir.replace(/\\/g, '/').replace(/:/g, '\\:')}'` : '';
    const args = [...input(joined)];
    let base = '[0:v]', graph = '', audioMap = '0:a';
    const zooms = doc.zoom ? zoomRanges(words, total) : [];
    if (zooms.length) {
      graph += `[0:v]split[wide][near];[near]scale=${even(W * 1.12)}:${even(H * 1.12)},crop=${W}:${H}[zoomed];[wide][zoomed]overlay=enable='${between(zooms)}'[punched];`;
      base = '[punched]';
    }
    let logo = null;
    if (doc.logoId) logo = await assetFor(doc.logoId);
    graph += `${base}ass=subs.ass${fonts}${doc.progressBar || logo ? '[captioned]' : '[v]'}`;
    if (doc.progressBar) {
      const bar = even(H / 120);
      graph += `;color=c=0x8b5cf6:s=${W}x${bar}:r=${FPS}:d=${total.toFixed(3)}[bar];[captioned][bar]overlay=x='-w+w*t/${total.toFixed(3)}':y=H-h${logo ? '[barred]' : '[v]'}`;
    }
    // The logo input comes after any music so the audio input numbers stay the same.
    const logoInput = doc.music?.assetId ? 2 : 1;
    if (logo) graph += `;[${logoInput}:v]scale=${even(Math.min(W, H) * 0.16)}:-2[logo];${doc.progressBar ? '[barred]' : '[captioned]'}[logo]overlay=x=W-w-${even(W * 0.04)}:y=${even(H * 0.04)}[v]`;
    if (doc.music?.assetId) {
      const m = await assetFor(doc.music.assetId);
      args.push('-stream_loop', '-1', ...input(m.file));
      graph += `;[1:a]volume=${doc.music.volume ?? 0.2},aresample=48000,aformat=channel_layouts=stereo,afade=t=out:st=${Math.max(0, total - 1.5)}:d=1.5[m];`;
      graph += doc.music.duck !== false
        ? `[0:a]asplit[voice][key];[m][key]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=400[duck];[voice][duck]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[a]`
        : `[0:a][m]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[a]`;
      audioMap = '[a]';
    }
    if (logo) args.push(...input(logo.file));
    await ffmpeg([...args, '-filter_complex', graph, '-map', '[v]', '-map', audioMap, '-t', total.toFixed(3),
      '-c:v', 'libx264', ...preset, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', outFile],
      { cwd: work, duration: total, progress: p => progress(0.8 + p * 0.19) });
    return { duration: total, reframing, removed: Math.round(removed * 10) / 10 };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
