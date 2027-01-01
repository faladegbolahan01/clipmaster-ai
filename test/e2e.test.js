// End-to-end test: real HTTP server, real FFmpeg, real face tracking, real S3 protocol.
// Only the paid third parties (AI models, Google) are replaced by local stand-ins.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import S3rver from 's3rver';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-'));
const fixtures = path.join(import.meta.dirname, 'fixtures');
let base, server, standIn, s3, cookie = '';
let claims = null;
const seen = { stt: 0, llm: 0, youtube: null, thumb: false };

const words = 'Um This is the first important lesson. Never skip your warm up before you train. That was the funniest thing I have seen all year. Here is the story of how we started.'.split(' ');
function transcript() {
  const list = words.map((w, i) => ({ word: w, start: 0.5 + i * 0.55 + (i > 8 ? 1.5 : 0), end: 0.95 + i * 0.55 + (i > 8 ? 1.5 : 0) }));
  return { words: list, segments: [[0, 6], [6, 15], [15, 25], [25, words.length]].map(([a, b]) => ({ text: words.slice(a, b).join(' '), start: list[a].start, end: list[b - 1].end })) };
}

before(async () => {
  standIn = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const json = (o, headers = {}, status = 200) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(o)); };
    if (req.url.endsWith('/audio/transcriptions')) { seen.stt++; return json(transcript()); }
    if (req.url.endsWith('/chat/completions')) {
      seen.llm++;
      const system = JSON.parse(body).messages[0].content;
      if (system.startsWith('Translate each subtitle')) return json({ choices: [{ message: { content: JSON.stringify({ lines: JSON.parse(JSON.parse(body).messages[1].content).lines.map(l => 'fr ' + l) }) } }] });
      if (system.startsWith('Summarise')) return json({ choices: [{ message: { content: JSON.stringify({ summary: 'A short talk about warming up.', points: ['Warm up first'] }) } }] });
      const content = system.includes('short-form video editor')
        ? { clips: [{ start: 0.5, end: 6, category: 'educational', title: 'Warm up first', description: 'A training tip', hook: 'Stop skipping this', score: 82, reason: 'Clear advice' }, { start: 9, end: 17, category: 'funny', title: 'Funniest moment', score: 71 }] }
        : { title: 'Warm up first', description: 'Why it matters.', hashtags: ['#fitness'], keywords: ['warm up'], thumbnailText: 'WARM UP', pinnedComments: ['Do you warm up?'] };
      return json({ choices: [{ message: { content: JSON.stringify(content) } }] });
    }
    if (req.url === '/token') return json({ access_token: 'a', refresh_token: 'r', expires_in: 3600, ...(claims && { id_token: `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y` }) });
    if (req.url.startsWith('/youtube/v3/channels')) return json({ items: [{ snippet: { title: 'Test Channel' } }] });
    if (req.url.startsWith('/upload/youtube/v3/videos') && req.method === 'POST') { seen.youtube = JSON.parse(body); return json({}, { location: `http://127.0.0.1:${standIn.address().port}/session` }); }
    if (req.url === '/session') return json({ id: 'YT123', status: { privacyStatus: 'private' } });
    if (req.url.startsWith('/upload/youtube/v3/thumbnails/set')) { seen.thumb = true; return json({}); }
    json({ error: 'unknown' }, {}, 404);
  });
  await new Promise(r => standIn.listen(0, '127.0.0.1', r));
  const fake = `http://127.0.0.1:${standIn.address().port}`;
  s3 = new S3rver({ port: 0, address: '127.0.0.1', silent: true, directory: path.join(tmp, 's3'), configureBuckets: [{ name: 'clips' }] });
  const s3addr = await s3.run();
  Object.assign(process.env, {
    DATA_DIR: path.join(tmp, 'data'), S3_BUCKET: 'clips', S3_ENDPOINT: `http://127.0.0.1:${s3addr.port}`, S3_FORCE_PATH_STYLE: 'true',
    S3_ACCESS_KEY_ID: 'S3RVER', S3_SECRET_ACCESS_KEY: 'S3RVER',
    STT_PROVIDER: 'custom', STT_BASE_URL: fake, STT_MODEL: 'm', LLM_PROVIDER: 'custom', LLM_BASE_URL: fake, LLM_MODEL: 'm',
    GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', GOOGLE_TOKEN_URL: fake + '/token', GOOGLE_REVOKE_URL: fake + '/revoke', YOUTUBE_API_BASE: fake
  });
  const { createApp, startWorker } = await import('../server/app.js');
  server = createApp().listen(0, '127.0.0.1');
  server.keepAliveTimeout = 120000; // synchronous ffmpeg calls below stall this process; keep idle sockets open
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  startWorker();
});
after(async () => { server.close(); standIn.close(); await s3.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

async function api(method, url, body, { raw, type, expect = 200 } = {}) {
  const res = await fetch(base + '/api' + url, {
    method, redirect: 'manual',
    headers: { cookie, 'x-requested-with': 'clipmaster', ...(body && { 'content-type': type || (raw ? 'application/octet-stream' : 'application/json') }) },
    body: raw ? body : body && JSON.stringify(body)
  });
  const set = res.headers.get('set-cookie');
  if (set?.startsWith('cm_session=')) cookie = set.split(';')[0];
  assert.equal(res.status, expect, `${method} ${url}: ${res.status} ${res.status !== expect ? await res.clone().text() : ''}`);
  return res.headers.get('content-type')?.includes('json') ? res.json() : res;
}
async function wait(get) {
  for (let i = 0; i < 900; i++) {
    const job = await get();
    if (job?.status === 'done') return job;
    if (job?.status === 'failed') assert.fail(job.error);
    await new Promise(r => setTimeout(r, 200));
  }
  assert.fail('timed out');
}
async function upload(file, kind = 'video') {
  const data = fs.readFileSync(file);
  const u = await api('POST', '/uploads', { name: path.basename(file), size: data.length, kind, rights: true });
  for (let off = u.received; off < data.length; off += u.chunk)
    await api('PUT', `/uploads/${u.id}?offset=${off}`, data.subarray(off, off + u.chunk), { raw: true });
  return (await api('POST', `/uploads/${u.id}/complete`, {})).id;
}
const probe = file => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file]));
async function save(url, name) { const res = await api('GET', url); const p = path.join(tmp, name); fs.writeFileSync(p, Buffer.from(await res.arrayBuffer())); return p; }
const ff = (...a) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...a]);

let videoId, clip, editId, exportId, musicId;
test('accounts and access control', async () => {
  await api('GET', '/videos', null, { expect: 401 });
  await api('POST', '/auth/register', { email: 'a@example.com', password: 'password123' });
  await api('POST', '/uploads', { name: 'x.mp4', size: 10 }, { expect: 400 }); // no rights confirmation
  await api('POST', '/uploads', { name: 'x.exe', size: 10, rights: true }, { expect: 400 });
  for (const url of ['http://127.0.0.1/a.mp4', 'http://[::1]/a.mp4', 'https://youtube.com/watch?v=1', 'file:///etc/passwd'])
    await api('POST', '/imports', { url, rights: true }, { expect: 400 });
});

test('resumable upload of a MOV, preview copy and cloud storage', async () => {
  const src = path.join(tmp, 'talk.mov');
  // 1920x1080, a face sliding from left to right, with a tone as audio.
  ff('-f', 'lavfi', '-i', 'color=c=0x223344:s=1920x1080:r=30:d=32', '-loop', '1', '-i', path.join(fixtures, 'face.jpg'),
    '-f', 'lavfi', '-i', 'sine=frequency=220:duration=32', '-filter_complex', "[0][1]overlay=x='200+t*30':y=280:shortest=1[v]",
    '-map', '[v]', '-map', '2:a', '-t', '32', '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0', '-c:a', 'aac', src);
  videoId = await upload(src);
  await wait(async () => (await api('GET', `/videos/${videoId}`)).job);
  const v = await api('GET', `/videos/${videoId}`);
  assert.equal(v.status, 'ready'); assert.equal(v.width, 1920); assert.ok(Math.abs(v.duration - 32) < 0.5);
  await api('GET', `/videos/${videoId}/thumb`);
  assert.ok(fs.existsSync(path.join(tmp, 's3', 'clips')));
  // Delete the local preview copy: it must come back from cloud storage.
  fs.rmSync(path.join(tmp, 'data/files/videos', videoId, 'proxy.mp4'));
  const res = await api('GET', `/videos/${videoId}/stream`, null, { expect: 302 });
  assert.equal((await fetch(res.headers.get('location'))).status, 200);
});

test('AI pipeline cuts real clips', async () => {
  await api('POST', `/videos/${videoId}/analyze`, { length: 8, count: 3 });
  await wait(async () => (await api('GET', `/videos/${videoId}`)).job);
  const v = await api('GET', `/videos/${videoId}`);
  assert.equal(v.clips.length, 2); assert.equal(seen.stt, 1);
  clip = v.clips[0];
  const info = probe(await save(`/clips/${clip.id}/stream`, 'clip.mp4'));
  assert.ok(Math.abs(Number(info.format.duration) - (clip.end - clip.start)) < 0.3);
  await api('POST', `/videos/${videoId}/summary`, {});
  await wait(async () => (await api('GET', `/videos/${videoId}`)).job);
  assert.equal((await api('GET', `/videos/${videoId}`)).summary.points[0], 'Warm up first');
  assert.equal(seen.stt, 1); // the transcript is reused
  const manual = await api('POST', `/videos/${videoId}/clips`, { start: 20, end: 24 });
  assert.equal(manual.source, 'manual');
  const meta = await api('POST', `/clips/${clip.id}/metadata`, {});
  assert.deepEqual(meta.hashtags, ['#fitness']);
});

test('edit, track the face, caption and export', async () => {
  editId = (await api('POST', '/edits', { clipId: clip.id })).id;
  const music = path.join(tmp, 'music.wav');
  ff('-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', music);
  musicId = await upload(music, 'audio');
  const e = await api('GET', `/edits/${editId}`);
  assert.ok(e.autoWords.length > 5);
  const doc = e.doc;
  // split into two, speed one up, add transition, crop, intro, outro, music, keywords
  doc.segments = [{ videoId, start: 1, end: 6 }, { videoId, start: 20, end: 26, speed: 1.5, transition: 'fade', volume: 0.8 }];
  doc.intro = { text: 'My Intro', duration: 1.5 }; doc.outro = { text: "Thanks: that's all", duration: 1.5 };
  doc.music = { assetId: musicId, volume: 0.2 };
  doc.captions.keywords = ['lesson'];
  await api('PUT', `/edits/${editId}`, { doc });
  await api('POST', `/edits/${editId}/preview`, {});
  await wait(async () => (await api('GET', `/edits/${editId}`)).job);
  await api('GET', `/edits/${editId}/preview`);
  await api('POST', `/edits/${editId}/export`, {});
  const job = await wait(async () => (await api('GET', '/jobs')).find(j => j.type === 'export'));
  assert.ok(job);
  const [x] = await api('GET', '/exports'); exportId = x.id;
  const file = await save(`/exports/${exportId}/download`, 'out.mp4');
  const info = probe(file);
  const v = info.streams.find(s => s.codec_type === 'video');
  assert.equal(`${v.width}x${v.height}`, process.env.LOW_MEMORY ? '720x1280' : '1080x1920');
  assert.ok(info.streams.some(s => s.codec_type === 'audio'));
  assert.ok(Math.abs(Number(info.format.duration) - (1.5 + 5 + 4 - 0.5 + 1.5)) < 0.3, info.format.duration);
  assert.equal((await api('GET', '/downloads')).length, 1);
  if (process.env.KEEP) fs.copyFileSync(file, path.join(process.env.KEEP, 'out.mp4'));
});

test('effects cut pauses and fillers, zoom, draw a bar and translate', async () => {
  const id = (await api('POST', '/edits', { videoId })).id;
  const { doc } = await api('GET', `/edits/${id}`);
  doc.segments = [{ videoId, start: 0, end: 22 }];
  await api('PUT', `/edits/${id}`, { doc: { ...doc, tighten: true, zoom: true, progressBar: true, handle: "@me: it's {x}" } });
  await api('POST', `/edits/${id}/export`, {});
  await wait(async () => (await api('GET', `/edits/${id}`)).job);
  const out = (await api('GET', '/exports')).find(x => x.editId === id);
  assert.ok(out.duration < 21.5 && out.duration > 10, `pauses should be cut: ${out.duration}`);
  const info = probe(await save(`/exports/${out.id}/download`, 'tight.mp4'));
  const [v, a] = ['video', 'audio'].map(t => Number(info.streams.find(s => s.codec_type === t).duration));
  assert.ok(Math.abs(v - a) < 0.25, `audio and video stay in step: ${v} ${a}`);
  await api('POST', `/edits/${id}/translate`, { language: 'Klingon' }, { expect: 400 });
  const r = await api('POST', `/edits/${id}/translate`, { language: 'French' });
  assert.equal(r.doc.language, 'French'); assert.ok(r.doc.words.length);
  await api('DELETE', `/exports/${out.id}`);
  await api('DELETE', `/edits/${id}`);
});

test('brand logo, recovery code, password reset and passkey sign-in', async () => {
  const send = (path, body, headers = {}) => fetch(base + '/api' + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'clipmaster', ...headers }, body: JSON.stringify(body) });
  const reg = await send('/auth/register', { email: 'reset@example.com', password: 'first-password' });
  const { recovery } = await reg.json();
  assert.match(recovery, /^[0-9A-F]{4}(-[0-9A-F]{4}){4}$/);
  assert.equal((await send('/auth/reset', { email: 'reset@example.com', code: 'AAAA', password: 'second-password' })).status, 401);
  const reset = await send('/auth/reset', { email: 'reset@example.com', code: recovery.toLowerCase(), password: 'second-password' });
  assert.equal(reset.status, 200);
  assert.equal((await send('/auth/login', { email: 'reset@example.com', password: 'first-password' })).status, 401);
  assert.equal((await send('/auth/reset', { email: 'reset@example.com', code: recovery, password: 'third-password' })).status, 401, 'a code works once');

  const cookie = reset.headers.get('set-cookie').split(';')[0];
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { config } = await import('../server/config.js');
  const site = new URL(config.baseUrl);
  const signed = (type, challenge, flags = 5) => {
    const clientData = Buffer.from(JSON.stringify({ type, challenge, origin: site.origin }));
    const auth = Buffer.concat([crypto.createHash('sha256').update(site.hostname).digest(), Buffer.from([flags, 0, 0, 0, 0])]);
    return { id: 'cred-1', clientDataJSON: clientData.toString('base64url'), authenticatorData: auth.toString('base64url'),
      signature: crypto.sign('sha256', Buffer.concat([auth, crypto.createHash('sha256').update(clientData).digest()]), privateKey).toString('base64url') };
  };
  assert.equal((await send('/auth/passkey/setup', { password: 'wrong' }, { cookie })).status, 403);
  let o = await (await send('/auth/passkey/setup', { password: 'second-password' }, { cookie })).json();
  assert.equal((await send('/auth/passkey/register', { ...signed('webauthn.create', o.challenge), publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url') }, { cookie })).status, 200);
  o = await (await send('/auth/passkey/options', {})).json();
  const answer = signed('webauthn.get', o.challenge);
  assert.equal((await send('/auth/passkey/login', answer)).status, 200);
  assert.equal((await send('/auth/passkey/login', answer)).status, 400, 'no replay');
  o = await (await send('/auth/passkey/options', {})).json();
  assert.equal((await send('/auth/passkey/login', signed('webauthn.get', o.challenge, 1))).status, 400, 'unlock must be verified');

  // Google sign-in: a password account must be linked while signed in first.
  const google = async (link, cookies, sub, email) => {
    const go = await fetch(base + '/api/auth/google' + (link ? '?link=1' : ''), { redirect: 'manual', headers: { cookie: cookies } });
    assert.equal(go.status, 302);
    const oauth = go.headers.get('set-cookie').split(';')[0];
    const state = new URL(go.headers.get('location')).searchParams.get('state');
    claims = { aud: 'id', iss: 'https://accounts.google.com', sub, email, email_verified: true, exp: Math.floor(Date.now() / 1000) + 600 };
    const back = await fetch(`${base}/api/auth/google/callback?code=c&state=${state}`, { redirect: 'manual', headers: { cookie: `${cookies}; ${oauth}` } });
    return { to: back.headers.get('location'), session: back.headers.get('set-cookie') };
  };
  assert.equal((await google(false, '', 'g-1', 'reset@example.com')).to, '/?signin=link-first');
  const signedIn = (await send('/auth/login', { email: 'reset@example.com', password: 'second-password' })).headers.get('set-cookie').split(';')[0];
  assert.equal((await google(true, signedIn, 'g-1', 'reset@example.com')).to, '/?signin=linked#/settings');
  const viaGoogle = await google(false, '', 'g-1', 'reset@example.com');
  assert.equal(viaGoogle.to, '/?signin=google');
  assert.match(viaGoogle.session, /cm_session=/);
  const forged = await fetch(base + '/api/auth/google/callback?code=c&state=made-up', { redirect: 'manual' });
  assert.equal(forged.headers.get('location'), '/?signin=cancelled');

  // The logo is drawn onto an export.
  const png = path.join(tmp, 'logo.png');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=100x100', '-frames:v', '1', png]);
  const logoId = await upload(png, 'image');
  await api('PUT', '/brand', { template: 'yellow', handle: '@me', highlight: '#00ff00', logoId });
  assert.equal((await api('GET', '/brand')).logoId, logoId);
  const id = (await api('POST', '/edits', { videoId })).id;
  const { doc } = await api('GET', `/edits/${id}`);
  await api('PUT', `/edits/${id}`, { doc: { ...doc, segments: [{ videoId, start: 0, end: 4 }], logoId, progressBar: true } });
  await api('POST', `/edits/${id}/export`, {});
  await wait(async () => (await api('GET', `/edits/${id}`)).job);
  const out = (await api('GET', '/exports')).find(x => x.editId === id);
  const file = await save(`/exports/${out.id}/download`, 'logo.mp4');
  const info = probe(file).streams.find(s => s.codec_type === 'video');
  const px = execFileSync('ffmpeg', ['-v', 'error', '-ss', '1', '-i', file, '-frames:v', '1', '-vf', `crop=4:4:${Math.round(info.width * 0.88)}:${Math.round(info.height * 0.06)}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  assert.ok(px[0] > 180 && px[1] < 80 && px[2] < 80, `logo colour ${[...px.subarray(0, 3)]}`);
  await api('DELETE', `/exports/${out.id}`);
  await api('DELETE', `/edits/${id}`);
});

test('other formats and all transitions render', async () => {
  for (const [aspect, reframe, transition] of [['1:1', 'auto', 'none'], ['16:9', 'center', 'circleopen'], ['9:16', 'fit', 'slideup'], ['9:16', 'manual', 'wipeleft']]) {
    const doc = { aspect, reframe, segments: [{ videoId, start: 0, end: 2, crop: { left: 5 } }, { videoId, start: 3, end: 5, transition }], captions: { enabled: true, style: 'serif', background: true },
      texts: [{ text: 'Hi {x}', start: 0, end: 1 }] };
    await api('PUT', `/edits/${editId}`, { doc });
    await api('POST', `/edits/${editId}/preview`, {});
    await wait(async () => (await api('GET', `/edits/${editId}`)).job);
  }
  await api('PUT', `/edits/${editId}`, { doc: { segments: [{ videoId: 'nope', start: 0, end: 2 }] } }, { expect: 400 });
});

test('YouTube upload needs connection and explicit confirmation', async () => {
  const connect = await api('GET', '/youtube/connect', null, { expect: 302 });
  const state = new URL(connect.headers.get('location')).searchParams.get('state');
  await api('GET', `/youtube/callback?code=c&state=${state}`, null, { expect: 302 });
  assert.equal((await api('GET', '/youtube')).channel, 'Test Channel');
  const body = { exportId, title: 'T', description: 'D', tags: ['a'], privacy: 'private', madeForKids: false };
  await api('POST', '/youtube/upload', body, { expect: 400 });
  assert.equal(seen.youtube, null);
  const thumb = await api('POST', '/thumbnails?name=t', fs.readFileSync(path.join(fixtures, 'face.jpg')), { raw: true, type: 'image/jpeg' });
  await api('POST', '/youtube/upload', { ...body, thumbnailId: thumb.id, confirm: true });
  await wait(async () => (await api('GET', '/jobs')).find(j => j.type === 'youtube'));
  assert.equal(seen.youtube.status.privacyStatus, 'private'); assert.ok(seen.thumb);
  assert.equal((await api('GET', '/youtube')).uploads[0].youtube_id, 'YT123');
});

test('settings keep keys secret; another user sees nothing; delete works', async () => {
  await api('PUT', '/settings/llm', { provider: 'groq', apiKey: 'sk-secret-123' });
  const s = await api('GET', '/settings');
  assert.ok(!JSON.stringify(s).includes('sk-secret-123'));
  assert.equal(s.saved.llm.hasKey, true);
  const mine = cookie;
  cookie = '';
  await api('POST', '/auth/register', { email: 'b@example.com', password: 'password123' });
  assert.deepEqual(await api('GET', '/videos'), []);
  for (const url of [`/videos/${videoId}`, `/clips/${clip.id}/stream`, `/edits/${editId}`, `/exports/${exportId}/download`]) await api('GET', url, null, { expect: 404 });
  cookie = mine;
  await api('DELETE', `/videos/${videoId}`);
  assert.deepEqual(await api('GET', '/videos'), []);
});
