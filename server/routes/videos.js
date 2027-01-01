import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import express from 'express';
import { get, all, run, insert, update, uid, now } from '../db.js';
import { config } from '../config.js';
import { storage, localPath } from '../storage.js';
import { enqueue } from '../jobs.js';
import { bad, owned, HttpError } from '../http.js';
import { checkUrl } from '../services/importer.js';
import { createClip, removeClip } from '../services/analyze.js';
import { generateMetadata } from '../services/metadata.js';

export const router = express.Router();
const EXT = {
  video: ['.mp4', '.mov', '.m4v'], audio: ['.mp3', '.wav', '.m4a', '.aac', '.ogg'],
  image: ['.png', '.jpg', '.jpeg', '.webp'], introvideo: ['.mp4', '.mov']
};
const consent = v => { if (v !== true) throw bad('Confirm that you own this content or have permission to use it.'); };
const cleanName = n => path.basename(String(n || '')).replace(/[^\p{L}\p{N} ._()-]/gu, '_').slice(-120);

/* ---- resumable chunked upload: nothing large is ever held in memory ---- */
router.post('/uploads', (req, res) => {
  const name = cleanName(req.body.name), size = Number(req.body.size), kind = req.body.kind || 'video';
  consent(req.body.rights);
  if (!EXT[kind]) throw bad('Unknown upload type');
  if (!EXT[kind].includes(path.extname(name).toLowerCase())) throw bad(`Allowed file types: ${EXT[kind].join(', ')}`);
  if (!Number.isInteger(size) || size <= 0) throw bad('Empty file');
  if (size > config.maxUploadBytes) throw bad(`File is larger than ${config.maxUploadBytes / 1024 ** 3} GB`);
  // The same file picked again resumes where it stopped.
  const old = get('SELECT * FROM uploads WHERE user_id=? AND name=? AND size=? AND kind=?', req.user.id, name, size, kind);
  if (old) return res.json({ id: old.id, received: old.received, chunk: config.chunkBytes });
  const id = uid();
  insert('uploads', { id, user_id: req.user.id, name, size, kind, received: 0, created: now() });
  res.json({ id, received: 0, chunk: config.chunkBytes });
});

const partKey = u => `uploads/${u.id}.part`;
const busy = new Set();
router.put('/uploads/:id', async (req, res) => {
  const u = owned('uploads', req.params.id, req);
  const offset = Number(req.query.offset);
  if (offset !== u.received) return res.status(409).json({ error: 'Wrong offset', received: u.received });
  if (busy.has(u.id)) throw new HttpError(409, 'This upload is already in progress');
  busy.add(u.id);
  try {
    let got = 0;
    const limit = new Transform({
      transform(c, _e, cb) {
        got += c.length;
        if (got > config.chunkBytes || offset + got > u.size) return cb(bad('Chunk is too large'));
        cb(null, c);
      }
    });
    const file = localPath(partKey(u));
    if (fs.existsSync(file)) fs.truncateSync(file, offset); else if (offset) throw bad('Upload data was lost; start again');
    await pipeline(req, limit, fs.createWriteStream(file, { flags: offset ? 'r+' : 'w', start: offset }));
    update('uploads', u.id, { received: offset + got });
    res.json({ received: offset + got });
  } finally { busy.delete(u.id); }
});

router.post('/uploads/:id/complete', async (req, res) => {
  const u = owned('uploads', req.params.id, req);
  if (u.received !== u.size) throw bad('Upload is not complete');
  const id = uid(), ext = path.extname(u.name).toLowerCase();
  if (u.kind === 'video') {
    const key = `videos/${id}/source${ext}`;
    fs.renameSync(localPath(partKey(u)), localPath(key));
    insert('videos', { id, user_id: req.user.id, name: u.name, status: 'processing', size: u.size, key, created: now() });
    enqueue(req.user.id, 'ingest', id);
  } else {
    const kind = u.kind === 'introvideo' ? 'video' : u.kind;
    const key = `assets/${req.user.id}/${id}${ext}`;
    fs.renameSync(localPath(partKey(u)), localPath(key));
    const { probe } = await import('../media/ffmpeg.js');
    let info;
    try { info = await probe(localPath(key)); } catch { info = null; }
    if (!info || (kind === 'audio' ? !info.audio : !info.video)) {
      fs.rmSync(localPath(key), { force: true });
      run('DELETE FROM uploads WHERE id=?', u.id);
      throw bad(`That file is not a readable ${kind}`);
    }
    await storage.save(key);
    insert('assets', { id, user_id: req.user.id, kind, name: u.name, key, duration: info.duration, created: now() });
  }
  run('DELETE FROM uploads WHERE id=?', u.id);
  res.json({ id });
});

router.post('/imports', (req, res) => {
  consent(req.body.rights);
  let url;
  try { url = checkUrl(String(req.body.url || '')); } catch (e) { throw bad(e.message); }
  const id = uid();
  const ext = EXT.video.includes(path.extname(url.pathname).toLowerCase()) ? path.extname(url.pathname).toLowerCase() : '.mp4';
  const name = cleanName(decodeURIComponent(path.basename(url.pathname))) || 'imported video';
  insert('videos', { id, user_id: req.user.id, name, status: 'processing', size: 0, key: `videos/${id}/source${ext}`, created: now() });
  enqueue(req.user.id, 'import', id, { url: url.href });
  res.json({ id });
});

/* ---- videos ---- */
const publicVideo = v => ({
  id: v.id, name: v.name, status: v.status, error: v.error, size: v.size, duration: v.duration, width: v.width, height: v.height,
  hasAudio: Boolean(v.has_audio), thumb: Boolean(v.thumb_key), hasTranscript: Boolean(v.transcript), created: v.created,
  job: get("SELECT type,status,progress,stage,error FROM jobs WHERE target=? ORDER BY created DESC, rowid DESC LIMIT 1", v.id) || null
});
export const publicClip = c => ({
  id: c.id, videoId: c.video_id, start: c.start, end: c.end, title: c.title, description: c.description, hook: c.hook,
  category: c.category, score: c.score, reason: c.reason, kept: Boolean(c.kept), source: c.source,
  metadata: c.metadata ? JSON.parse(c.metadata) : null
});

router.get('/videos', (req, res) => res.json(all('SELECT * FROM videos WHERE user_id=? ORDER BY created DESC', req.user.id).map(publicVideo)));
router.get('/videos/:id', (req, res) => {
  const v = owned('videos', req.params.id, req);
  const done = get("SELECT result FROM jobs WHERE target=? AND type='summary' AND status='done' ORDER BY created DESC, rowid DESC LIMIT 1", v.id);
  res.json({ ...publicVideo(v), summary: done ? JSON.parse(done.result) : null, clips: all('SELECT * FROM clips WHERE video_id=? ORDER BY start', v.id).map(publicClip),
    transcript: v.transcript ? JSON.parse(v.transcript) : null });
});
const file = (column, table, name) => async (req, res) => {
  const row = owned(table, req.params.id, req);
  if (!row[column]) throw new HttpError(404, 'Not ready');
  await storage.send(res, row[column], req.query.download !== undefined && name ? name(row) : undefined);
};
// Served from this origin (never redirected) so the thumbnail studio can draw it on a canvas.
router.get('/videos/:id/thumb', async (req, res) => {
  const v = owned('videos', req.params.id, req);
  if (!v.thumb_key) throw new HttpError(404, 'Not ready');
  res.sendFile(await storage.ensure(v.thumb_key), { dotfiles: 'allow' });
});
router.get('/videos/:id/stream', file('proxy_key', 'videos'));
router.delete('/videos/:id', async (req, res) => {
  const v = owned('videos', req.params.id, req);
  if (get("SELECT 1 FROM jobs WHERE target=? AND status='running'", v.id)) throw new HttpError(409, 'This video is still processing. Try again when it finishes.');
  for (const c of all('SELECT * FROM clips WHERE video_id=?', v.id)) await removeClip(c);
  for (const k of [v.key, v.proxy_key, v.thumb_key]) await storage.remove(k);
  run('DELETE FROM jobs WHERE target=?', v.id);
  run('DELETE FROM videos WHERE id=?', v.id);
  res.json({});
});
router.post('/videos/:id/retry', (req, res) => {
  const v = owned('videos', req.params.id, req);
  if (v.status !== 'failed' || !fs.existsSync(localPath(v.key))) throw bad('Nothing to retry. Upload the file again.');
  update('videos', v.id, { status: 'processing', error: null });
  enqueue(req.user.id, 'ingest', v.id);
  res.json({});
});
router.post('/videos/:id/analyze', (req, res) => {
  const v = owned('videos', req.params.id, req);
  if (v.status !== 'ready') throw bad('The video is still processing');
  const length = Math.round(Number(req.body.length) || 30), count = Math.round(Number(req.body.count) || 5);
  if (length < 5 || length > 180) throw bad('Clip length must be 5 to 180 seconds');
  if (count < 1 || count > 20) throw bad('Choose 1 to 20 clips');
  enqueue(req.user.id, 'analyze', v.id, { length, count, focus: String(req.body.focus || '').slice(0, 300) });
  res.json({});
});
router.post('/videos/:id/summary', (req, res) => {
  const v = owned('videos', req.params.id, req);
  if (v.status !== 'ready') throw bad('The video is still processing');
  enqueue(req.user.id, 'summary', v.id);
  res.json({});
});
router.post('/videos/:id/clips', async (req, res) => {
  const v = owned('videos', req.params.id, req);
  const start = Number(req.body.start), end = Number(req.body.end);
  if (v.status !== 'ready') throw bad('The video is still processing');
  if (!(start >= 0 && end > start + 0.5 && end <= v.duration + 0.5)) throw bad('Check the start and end times');
  if (end - start > 600) throw bad('A clip can be at most 10 minutes');
  const clip = await createClip(v, req.user.id, { start, end: Math.min(end, v.duration), title: String(req.body.title || 'Manual clip').slice(0, 100), source: 'manual' });
  update('clips', clip.id, { kept: 1 });
  res.json(publicClip({ ...clip, kept: 1 }));
});

/* ---- clips ---- */
router.get('/clips', (req, res) => res.json(all('SELECT * FROM clips WHERE user_id=? ORDER BY created DESC', req.user.id).map(publicClip)));
router.get('/clips/:id/stream', file('key', 'clips', c => `${cleanName(c.title) || 'clip'}.mp4`));
router.get('/clips/:id/thumb', file('thumb_key', 'clips'));
router.patch('/clips/:id', (req, res) => {
  const c = owned('clips', req.params.id, req);
  const patch = {};
  if (req.body.kept !== undefined) patch.kept = req.body.kept ? 1 : 0;
  for (const k of ['title', 'description', 'hook']) if (req.body[k] !== undefined) patch[k] = String(req.body[k]).slice(0, 600);
  if (Object.keys(patch).length) update('clips', c.id, patch);
  res.json(publicClip({ ...c, ...patch }));
});
router.delete('/clips/:id', async (req, res) => { await removeClip(owned('clips', req.params.id, req)); res.json({}); });
router.post('/clips/:id/metadata', async (req, res) => {
  const c = owned('clips', req.params.id, req);
  const v = get('SELECT transcript FROM videos WHERE id=?', c.video_id);
  const words = v?.transcript ? JSON.parse(v.transcript).words.filter(w => w.s >= c.start && w.e <= c.end + 0.5).map(w => w.w).join(' ') : '';
  if (!words && !c.description) throw bad('There is no transcript for this clip. Run AI analysis first, or add a description.');
  const metadata = await generateMetadata(req.user.id, `Title: ${c.title}\n${c.description || ''}\nTranscript: ${words}`);
  update('clips', c.id, { metadata: JSON.stringify(metadata) });
  res.json(metadata);
});
