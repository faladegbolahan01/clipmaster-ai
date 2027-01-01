import fs from 'node:fs';
import crypto from 'node:crypto';
import express from 'express';
import { get, all, run, insert, update, uid, now } from '../db.js';
import { storage, localPath } from '../storage.js';
import { enqueue } from '../jobs.js';
import { bad, owned, HttpError } from '../http.js';
import { render, editWords, timeline, SIZES, TRANSITIONS } from '../media/render.js';
import { STYLES } from '../media/captions.js';
import { transcribeVideo } from '../services/analyze.js';
import { generateMetadata, keywordsFrom } from '../services/metadata.js';
import { translateWords } from '../services/translate.js';
import { PRESETS, status, imager } from '../providers/index.js';
import { userSettings, saveSettings } from '../settings.js';
import * as yt from '../services/youtube.js';

export const router = express.Router();
const num = (v, min, max, d) => { const n = Number(v ?? d); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
const hex = (v, d) => /^#[0-9a-f]{6}$/i.test(v) ? v : d;
const str = (v, n) => String(v ?? '').slice(0, n);

export const LANGUAGES = ['English', 'French', 'Spanish', 'Portuguese', 'German', 'Swahili', 'Hausa', 'Yoruba', 'Igbo', 'Nigerian Pidgin'];

// Every value that reaches FFmpeg is validated or clamped here.
export function sanitiseDoc(doc, userId) {
  if (!doc || !Array.isArray(doc.segments) || !doc.segments.length) throw bad('The timeline is empty');
  if (doc.segments.length > 50) throw bad('Too many segments');
  const segments = doc.segments.map(s => {
    const v = get('SELECT id,duration,status FROM videos WHERE id=? AND user_id=?', str(s.videoId, 40), userId);
    if (!v || v.status !== 'ready') throw bad('A source video is missing or still processing');
    const start = num(s.start, 0, v.duration, 0), end = num(s.end, 0, v.duration, v.duration);
    if (end - start < 0.2) throw bad('Each segment must be at least 0.2 seconds long');
    const crop = {};
    for (const side of ['left', 'right', 'top', 'bottom']) crop[side] = num(s.crop?.[side], 0, 40, 0);
    return { videoId: v.id, start, end, speed: num(s.speed, 0.25, 4, 1), volume: num(s.volume, 0, 3, 1), focusX: num(s.focusX, 0, 100, 50),
      transition: TRANSITIONS.includes(s.transition) ? s.transition : 'none', crop };
  });
  if (segments.reduce((n, s) => n + (s.end - s.start) / s.speed, 0) > 3600) throw bad('An edit can be at most 60 minutes');
  const c = doc.captions || {};
  const card = k => k && (k.text || k.assetId) ? { text: str(k.text, 120), assetId: str(k.assetId, 40) || null, duration: num(k.duration, 1, 15, 2.5) } : null;
  const words = Array.isArray(doc.words) ? doc.words.slice(0, 20000).map(w => ({ w: str(w.w, 60), s: num(w.s, 0, 3600, 0), e: num(w.e, 0, 3600, 0) })).filter(w => w.w.trim()) : null;
  return {
    aspect: SIZES[doc.aspect] ? doc.aspect : '9:16',
    reframe: ['auto', 'center', 'fit', 'manual'].includes(doc.reframe) ? doc.reframe : 'auto',
    segments, words,
    tighten: Boolean(doc.tighten), zoom: Boolean(doc.zoom), progressBar: Boolean(doc.progressBar),
    handle: str(doc.handle, 40).trim(), logoId: str(doc.logoId, 40) || null, language: LANGUAGES.includes(doc.language) ? doc.language : '',
    captions: {
      enabled: Boolean(c.enabled), style: STYLES[c.style] ? c.style : 'bold', size: num(c.size, 24, 180, 72), position: num(c.position, 5, 95, 72),
      color: hex(c.color, '#ffffff'), highlight: hex(c.highlight, '#a855f7'), outlineColor: hex(c.outlineColor, '#000000'),
      background: Boolean(c.background), backgroundColor: hex(c.backgroundColor, '#000000'), animate: c.animate !== false,
      wordHighlight: c.wordHighlight !== false, wordsPerLine: Math.round(num(c.wordsPerLine, 0, 10, 0)),
      keywords: (Array.isArray(c.keywords) ? c.keywords : []).slice(0, 60).map(k => str(k, 40))
    },
    texts: (doc.texts || []).slice(0, 40).map(t => ({ text: str(t.text, 200), start: num(t.start, 0, 3600, 0), end: num(t.end, 0, 3600, 3), x: num(t.x, 0, 100, 50), y: num(t.y, 0, 100, 15), size: num(t.size, 16, 200, 64), color: hex(t.color, '#ffffff') })),
    music: doc.music?.assetId ? { assetId: str(doc.music.assetId, 40), volume: num(doc.music.volume, 0, 2, 0.2), duck: doc.music.duck !== false } : null,
    intro: card(doc.intro), outro: card(doc.outro)
  };
}

const publicEdit = e => ({ id: e.id, name: e.name, doc: JSON.parse(e.doc), clipId: e.clip_id, hasPreview: Boolean(e.preview_key), updated: e.updated,
  job: get('SELECT type,status,progress,stage,error FROM jobs WHERE target=? ORDER BY created DESC, rowid DESC LIMIT 1', e.id) || null });
const wordsFor = doc => {
  const t = {};
  for (const s of doc.segments) { const v = get('SELECT transcript FROM videos WHERE id=?', s.videoId); if (v?.transcript) t[s.videoId] = JSON.parse(v.transcript); }
  return editWords(doc.segments, t);
};

router.get('/edits', (req, res) => res.json(all('SELECT * FROM edits WHERE user_id=? ORDER BY updated DESC', req.user.id).map(publicEdit)));
router.post('/edits', (req, res) => {
  let segments, name = 'Untitled edit', clipId = null, hook = '';
  if (req.body.clipId) {
    const c = owned('clips', req.body.clipId, req);
    segments = [{ videoId: c.video_id, start: c.start, end: c.end }];
    name = c.title || name; clipId = c.id; hook = c.hook || '';
    update('clips', c.id, { kept: 1 });
  } else {
    const v = owned('videos', req.body.videoId, req);
    segments = [{ videoId: v.id, start: 0, end: v.duration }];
    name = v.name;
  }
  const hasWords = Boolean(get('SELECT transcript FROM videos WHERE id=?', segments[0].videoId)?.transcript);
  const doc = sanitiseDoc({ segments, aspect: req.body.aspect || '9:16', captions: { enabled: hasWords },
    texts: hook ? [{ text: hook, start: 0, end: 3, y: 14, size: 58 }] : [] }, req.user.id);
  const id = uid();
  insert('edits', { id, user_id: req.user.id, name: name.slice(0, 120), doc: JSON.stringify(doc), clip_id: clipId, created: now(), updated: now() });
  res.json({ id });
});
router.get('/edits/:id', (req, res) => {
  const e = publicEdit(owned('edits', req.params.id, req));
  res.json({ ...e, autoWords: wordsFor(e.doc) });
});
router.put('/edits/:id', (req, res) => {
  const e = owned('edits', req.params.id, req);
  const doc = sanitiseDoc(req.body.doc, req.user.id);
  update('edits', e.id, { doc: JSON.stringify(doc), name: str(req.body.name || e.name, 120), updated: now() });
  res.json({ doc, autoWords: wordsFor(doc) });
});
router.delete('/edits/:id', async (req, res) => {
  const e = owned('edits', req.params.id, req);
  await storage.remove(e.preview_key);
  run('DELETE FROM edits WHERE id=?', e.id);
  res.json({});
});
router.post('/edits/:id/transcribe', (req, res) => {
  const e = owned('edits', req.params.id, req);
  enqueue(req.user.id, 'transcribe', e.id);
  res.json({});
});
router.post('/edits/:id/translate', async (req, res) => {
  const e = owned('edits', req.params.id, req);
  const doc = JSON.parse(e.doc);
  const language = req.body.language;
  if (!LANGUAGES.includes(language)) throw bad('Choose a language');
  // Translate from the original speech, never from an earlier translation.
  const words = !doc.language && doc.words?.length ? doc.words : wordsFor(doc);
  if (!words.length) throw bad('Generate subtitles first');
  const translated = await translateWords(req.user.id, words, language);
  const next = { ...doc, words: translated, language, captions: { ...doc.captions, enabled: true } };
  update('edits', e.id, { doc: JSON.stringify(next), updated: now() });
  res.json({ doc: next });
});
router.post('/edits/:id/keywords', async (req, res) => {
  const e = owned('edits', req.params.id, req);
  const doc = JSON.parse(e.doc);
  const words = doc.words?.length ? doc.words : wordsFor(doc);
  if (!words.length) throw bad('Generate subtitles first');
  res.json({ keywords: await keywordsFrom(req.user.id, words.map(w => w.w).join(' ')) });
});
for (const [route, type] of [['preview', 'preview'], ['export', 'export']]) {
  router.post(`/edits/:id/${route}`, (req, res) => {
    const e = owned('edits', req.params.id, req);
    sanitiseDoc(JSON.parse(e.doc), req.user.id);
    enqueue(req.user.id, type, e.id);
    res.json({});
  });
}
router.get('/edits/:id/preview', async (req, res) => {
  const e = owned('edits', req.params.id, req);
  if (!e.preview_key) throw new HttpError(404, 'No preview yet');
  await storage.send(res, e.preview_key);
});

export const jobs = {
  async transcribe(job, _p, progress) {
    const e = get('SELECT * FROM edits WHERE id=?', job.target);
    const doc = JSON.parse(e.doc);
    for (const id of new Set(doc.segments.map(s => s.videoId))) {
      const v = get('SELECT * FROM videos WHERE id=? AND user_id=?', id, job.user_id);
      await transcribeVideo(v, job.user_id, progress);
    }
    update('edits', e.id, { doc: JSON.stringify({ ...doc, words: null, captions: { ...doc.captions, enabled: true } }), updated: now() });
  },
  async preview(job, _p, progress) {
    const e = get('SELECT * FROM edits WHERE id=?', job.target);
    const key = `previews/${e.id}-${uid()}.mp4`;
    const result = await render({ doc: JSON.parse(e.doc), userId: job.user_id, outFile: localPath(key), draft: true, progress });
    await storage.save(key);
    await storage.remove(e.preview_key);
    update('edits', e.id, { preview_key: key });
    return result;
  },
  async export(job, _p, progress) {
    const e = get('SELECT * FROM edits WHERE id=?', job.target);
    const doc = JSON.parse(e.doc);
    const id = uid(), key = `exports/${job.user_id}/${id}.mp4`, thumb = `exports/${job.user_id}/${id}.jpg`;
    const result = await render({ doc, userId: job.user_id, outFile: localPath(key), progress });
    const { frame } = await import('../media/ffmpeg.js');
    await frame(localPath(key), Math.min(1, result.duration / 3), localPath(thumb));
    await storage.save(key); await storage.save(thumb);
    const clip = e.clip_id && get('SELECT metadata FROM clips WHERE id=?', e.clip_id);
    insert('exports', { id, user_id: job.user_id, edit_id: e.id, name: e.name, key, thumb_key: thumb, duration: result.duration,
      size: fs.statSync(localPath(key)).size, aspect: doc.aspect, metadata: clip?.metadata || null, created: now() });
    return { exportId: id, ...result };
  }
};

/* ---- exports and downloads ---- */
router.get('/exports', (req, res) => res.json(all('SELECT * FROM exports WHERE user_id=? ORDER BY created DESC', req.user.id)
  .map(x => ({ id: x.id, name: x.name, editId: x.edit_id, duration: x.duration, size: x.size, aspect: x.aspect, created: x.created, metadata: x.metadata ? JSON.parse(x.metadata) : null }))));
router.get('/exports/:id/stream', async (req, res) => storage.send(res, owned('exports', req.params.id, req).key));
router.get('/exports/:id/thumb', async (req, res) => storage.send(res, owned('exports', req.params.id, req).thumb_key));
router.get('/exports/:id/download', async (req, res) => {
  const x = owned('exports', req.params.id, req);
  if (!req.headers.range) insert('downloads', { id: uid(), user_id: req.user.id, export_id: x.id, name: x.name, created: now() });
  await storage.send(res, x.key, `${x.name.replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 80) || 'clip'}.mp4`);
});
router.delete('/exports/:id', async (req, res) => {
  const x = owned('exports', req.params.id, req);
  await storage.remove(x.key); await storage.remove(x.thumb_key);
  run('DELETE FROM exports WHERE id=?', x.id);
  res.json({});
});
router.post('/exports/:id/metadata', async (req, res) => {
  const x = owned('exports', req.params.id, req);
  const e = get('SELECT * FROM edits WHERE id=?', x.edit_id);
  const doc = e ? JSON.parse(e.doc) : null;
  const words = doc ? (doc.words?.length ? doc.words : wordsFor(doc)).map(w => w.w).join(' ') : '';
  const notes = str(req.body.notes, 1000);
  if (!words && !notes) throw bad('No transcript is available. Type a short note about the clip first.');
  const metadata = await generateMetadata(req.user.id, `Title: ${x.name}\nNotes: ${notes}\nTranscript: ${words}`);
  update('exports', x.id, { metadata: JSON.stringify(metadata) });
  res.json(metadata);
});
router.get('/downloads', (req, res) => res.json(all('SELECT * FROM downloads WHERE user_id=? ORDER BY created DESC LIMIT 100', req.user.id)));
router.get('/jobs', (req, res) => res.json(all('SELECT id,type,target,status,progress,stage,error,created,updated FROM jobs WHERE user_id=? ORDER BY created DESC LIMIT 50', req.user.id)));

/* ---- brand kit ---- */
router.get('/brand', (req, res) => res.json(userSettings(req.user.id).brand || {}));
router.put('/brand', (req, res) => {
  const b = req.body;
  const logoId = b.logoId ? owned('assets', b.logoId, req).id : null;
  const brand = {
    template: /^[a-z]{1,20}$/.test(b.template) ? b.template : '',
    highlight: /^#[0-9a-f]{6}$/i.test(b.highlight) ? b.highlight : '',
    handle: String(b.handle || '').trim().slice(0, 40), logoId
  };
  saveSettings(req.user.id, { ...userSettings(req.user.id), brand });
  res.json(brand);
});

/* ---- assets (music, intro/outro, images) ---- */
router.get('/assets', (req, res) => res.json(all('SELECT id,kind,name,duration,created FROM assets WHERE user_id=? ORDER BY created DESC', req.user.id)));
router.get('/assets/:id/file', async (req, res) => storage.send(res, owned('assets', req.params.id, req).key));
router.delete('/assets/:id', async (req, res) => {
  const a = owned('assets', req.params.id, req);
  await storage.remove(a.key);
  run('DELETE FROM assets WHERE id=?', a.id);
  res.json({});
});

/* ---- thumbnails ---- */
router.get('/thumbnails', (req, res) => res.json(all('SELECT id,name,created FROM thumbnails WHERE user_id=? ORDER BY created DESC', req.user.id)));
router.get('/thumbnails/:id/file', async (req, res) => storage.send(res, owned('thumbnails', req.params.id, req).key));
router.post('/thumbnails', express.raw({ type: 'image/jpeg', limit: '2mb' }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || req.body[0] !== 0xff || req.body[1] !== 0xd8) throw bad('Send a JPEG under 2 MB');
  const id = uid(), key = `thumbnails/${req.user.id}/${id}.jpg`;
  fs.writeFileSync(localPath(key), req.body);
  await storage.save(key);
  insert('thumbnails', { id, user_id: req.user.id, name: str(req.query.name || 'Thumbnail', 100), key, created: now() });
  res.json({ id });
});
router.delete('/thumbnails/:id', async (req, res) => {
  const t = owned('thumbnails', req.params.id, req);
  await storage.remove(t.key);
  run('DELETE FROM thumbnails WHERE id=?', t.id);
  res.json({});
});
router.post('/thumbnails/background', async (req, res) => {
  const prompt = str(req.body.prompt, 600).trim();
  if (!prompt) throw bad('Describe the background you want');
  const image = await imager(req.user.id).generate(`YouTube thumbnail background, no text, no logos, no real people: ${prompt}`);
  res.type(image[0] === 0x89 ? 'image/png' : 'image/jpeg').send(image);
});

/* ---- settings (API keys are write-only and stored encrypted) ---- */
router.get('/settings', (req, res) => {
  const saved = userSettings(req.user.id);
  res.json({
    status: status(req.user.id),
    presets: Object.fromEntries(Object.entries(PRESETS).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([n, p]) => [n, p.model || '']))])),
    saved: Object.fromEntries(Object.entries(saved).map(([k, v]) => [k, { provider: v.provider, model: v.model, accountId: v.accountId, hasKey: Boolean(v.apiKey) }]))
  });
});
router.put('/settings/:kind', (req, res) => {
  const kind = req.params.kind;
  if (!PRESETS[kind]) throw bad('Unknown setting');
  const all_ = userSettings(req.user.id);
  const provider = req.body.provider;
  if (!provider) delete all_[kind];
  else {
    if (!PRESETS[kind][provider]) throw bad('Unknown provider');
    const keep = all_[kind]?.provider === provider ? all_[kind].apiKey : '';
    all_[kind] = { provider, apiKey: str(req.body.apiKey, 400).trim() || keep, model: str(req.body.model, 120).trim(), accountId: str(req.body.accountId, 64).trim() };
  }
  saveSettings(req.user.id, all_);
  res.json({ status: status(req.user.id) });
});

/* ---- YouTube ---- */
router.get('/youtube', (req, res) => res.json({
  configured: yt.configured(), redirectUri: yt.redirectUri(),
  channel: get('SELECT channel FROM yt_accounts WHERE user_id=?', req.user.id)?.channel || null,
  uploads: all('SELECT * FROM yt_uploads WHERE user_id=? ORDER BY created DESC LIMIT 50', req.user.id)
}));
router.get('/youtube/connect', (req, res) => {
  if (!yt.configured()) throw bad('Google OAuth is not configured on this server');
  const state = crypto.randomBytes(24).toString('base64url');
  run('UPDATE sessions SET oauth_state=? WHERE token=?', state, req.user.session);
  res.redirect(yt.authUrl(state));
});
router.get('/youtube/callback', async (req, res) => {
  const s = get('SELECT oauth_state FROM sessions WHERE token=?', req.user.session);
  run('UPDATE sessions SET oauth_state=NULL WHERE token=?', req.user.session);
  if (!req.query.code || !s?.oauth_state || req.query.state !== s.oauth_state) return res.redirect('/#/youtube?error=cancelled');
  try { await yt.connect(req.user.id, String(req.query.code)); res.redirect('/#/youtube?connected=1'); }
  catch (e) { console.error(e.message); res.redirect('/#/youtube?error=failed'); }
});
router.post('/youtube/disconnect', async (req, res) => { await yt.disconnect(req.user.id); res.json({}); });
router.post('/youtube/upload', (req, res) => {
  const b = req.body;
  if (b.confirm !== true) throw bad('Confirm the upload before it can be sent to YouTube');
  const x = owned('exports', b.exportId, req);
  if (!get('SELECT 1 FROM yt_accounts WHERE user_id=?', req.user.id)) throw bad('Connect your YouTube account first');
  const title = str(b.title, 100).replace(/[<>]/g, '').trim();
  if (!title) throw bad('A title is required');
  if (!['private', 'unlisted', 'public'].includes(b.privacy)) throw bad('Choose a visibility');
  if (typeof b.madeForKids !== 'boolean') throw bad('Say whether the video is made for kids');
  let tags = [], length = 0;
  for (const t of (Array.isArray(b.tags) ? b.tags : [])) {
    const tag = String(t).replace(/[<>,]/g, '').trim();
    if (tag && (length += tag.length + 3) <= 500) tags.push(tag);
  }
  const thumbnailKey = b.thumbnailId ? owned('thumbnails', b.thumbnailId, req).key : null;
  const id = uid();
  insert('yt_uploads', { id, user_id: req.user.id, export_id: x.id, title, status: 'queued', privacy: b.privacy, created: now() });
  enqueue(req.user.id, 'youtube', id, { title, description: str(b.description, 5000).replace(/[<>]/g, ''), tags, privacy: b.privacy, madeForKids: b.madeForKids, thumbnailKey });
  res.json({ id });
});
