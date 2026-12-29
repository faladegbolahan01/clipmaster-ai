import path from 'node:path';
import { get, update } from '../db.js';
import { storage, localPath } from '../storage.js';
import { config } from '../config.js';
import { ffmpeg, input, probe, frame } from '../media/ffmpeg.js';

export async function ingest(job, _payload, progress) {
  const video = get('SELECT * FROM videos WHERE id=?', job.target);
  if (!video) return;
  const src = await storage.ensure(video.key);
  progress(0.02, 'Reading video');
  const info = await probe(src);
  if (!info.video || !info.duration) throw new Error('This file has no readable video stream.');
  if (!/mp4|mov|matroska|webm/.test(info.format)) throw new Error('Unsupported format. Upload MP4 or MOV.');
  if (info.duration > config.maxVideoSeconds) throw new Error(`Video is longer than the ${config.maxVideoSeconds / 3600} hour limit.`);
  update('videos', video.id, { duration: info.duration, width: info.width, height: info.height, has_audio: info.audio ? 1 : 0 });

  const thumb = `videos/${video.id}/thumb.jpg`;
  await frame(src, Math.min(3, info.duration / 10), localPath(thumb));
  await storage.save(thumb);
  update('videos', video.id, { thumb_key: thumb });
  await storage.save(video.key);

  // Browser-friendly H.264 preview copy (MOV/HEVC originals often will not play in a browser).
  progress(0.05, 'Making preview copy');
  const proxy = `videos/${video.id}/proxy.mp4`;
  await ffmpeg([...input(src), '-map', '0:v:0', '-map', '0:a:0?', '-vf', "scale='min(1280,iw)':-2",
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k',
    '-movflags', '+faststart', localPath(proxy)], { duration: info.duration, progress: p => progress(0.05 + p * 0.93) });
  await storage.save(proxy);
  update('videos', video.id, { proxy_key: proxy, status: 'ready', error: null });
}
export function ingestFailed(job, message) {
  update('videos', job.target, { status: 'failed', error: message });
}
