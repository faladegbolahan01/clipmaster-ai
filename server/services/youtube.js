// Official Google OAuth + YouTube Data API v3. Uploads only happen from an explicit, confirmed request.
import fs from 'node:fs';
import { get, run, update } from '../db.js';
import { config } from '../config.js';
import { storage } from '../storage.js';
import { encrypt, decrypt } from '../settings.js';

const g = config.google;
export const configured = () => Boolean(g.clientId && g.clientSecret);
export const redirectUri = () => `${config.baseUrl}/api/youtube/callback`;
export const authUrl = state => g.authUrl + '?' + new URLSearchParams({
  client_id: g.clientId, redirect_uri: redirectUri(), response_type: 'code', access_type: 'offline', prompt: 'consent', state,
  scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly'
});

async function token(params) {
  const res = await fetch(g.tokenUrl, { method: 'POST', body: new URLSearchParams({ client_id: g.clientId, client_secret: g.clientSecret, ...params }) });
  const data = await res.json();
  if (!res.ok) throw new Error('Google sign-in failed: ' + (data.error_description || data.error));
  return data;
}

export async function connect(userId, code) {
  const t = await token({ code, grant_type: 'authorization_code', redirect_uri: redirectUri() });
  const res = await fetch(`${g.apiBase}/youtube/v3/channels?part=snippet&mine=true`, { headers: { authorization: `Bearer ${t.access_token}` } });
  const channel = (await res.json()).items?.[0]?.snippet?.title || 'Connected account';
  const tokens = encrypt({ refresh: t.refresh_token, access: t.access_token, expires: Date.now() + t.expires_in * 1000 });
  run('INSERT INTO yt_accounts(user_id,tokens,channel) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET tokens=excluded.tokens, channel=excluded.channel', userId, tokens, channel);
}

async function accessToken(userId) {
  const row = get('SELECT * FROM yt_accounts WHERE user_id=?', userId);
  if (!row) throw new Error('Connect your YouTube account first.');
  const t = decrypt(row.tokens);
  if (t.expires > Date.now() + 60000) return t.access;
  const fresh = await token({ grant_type: 'refresh_token', refresh_token: t.refresh });
  run('UPDATE yt_accounts SET tokens=? WHERE user_id=?', encrypt({ ...t, access: fresh.access_token, expires: Date.now() + fresh.expires_in * 1000 }), userId);
  return fresh.access_token;
}

export async function disconnect(userId) {
  const row = get('SELECT * FROM yt_accounts WHERE user_id=?', userId);
  if (row) await fetch(g.revokeUrl, { method: 'POST', body: new URLSearchParams({ token: decrypt(row.tokens).refresh || '' }) }).catch(() => {});
  run('DELETE FROM yt_accounts WHERE user_id=?', userId);
}

const apiError = async res => {
  const body = await res.json().catch(() => ({}));
  return new Error(`YouTube ${res.status}: ${body.error?.message || res.statusText}`);
};

export async function uploadJob(job, p, progress) {
  const record = get('SELECT * FROM yt_uploads WHERE id=?', job.target);
  const exp = get('SELECT * FROM exports WHERE id=? AND user_id=?', record.export_id, job.user_id);
  if (!exp) throw new Error('The export no longer exists.');
  const file = await storage.ensure(exp.key);
  const size = fs.statSync(file).size;
  const auth = await accessToken(job.user_id);
  update('yt_uploads', record.id, { status: 'uploading' });
  const start = await fetch(`${g.apiBase}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`, {
    method: 'POST',
    headers: { authorization: `Bearer ${auth}`, 'content-type': 'application/json', 'x-upload-content-length': String(size), 'x-upload-content-type': 'video/mp4' },
    body: JSON.stringify({
      snippet: { title: p.title, description: p.description, tags: p.tags, categoryId: '22' },
      status: { privacyStatus: p.privacy, selfDeclaredMadeForKids: p.madeForKids }
    })
  });
  if (!start.ok) throw await apiError(start);
  const session = start.headers.get('location');
  const fd = await fs.promises.open(file, 'r');
  let video;
  try {
    for (let offset = 0; offset < size && !video;) {
      const buf = Buffer.alloc(Math.min(8 * 1024 * 1024, size - offset));
      await fd.read(buf, 0, buf.length, offset);
      const res = await fetch(session, {
        method: 'PUT', redirect: 'manual',
        headers: { authorization: `Bearer ${await accessToken(job.user_id)}`, 'content-range': `bytes ${offset}-${offset + buf.length - 1}/${size}` }, body: buf
      });
      if (res.status === 308) {
        const range = res.headers.get('range');
        offset = range ? Number(range.split('-')[1]) + 1 : 0;
      } else if (res.ok) video = await res.json();
      else throw await apiError(res);
      progress(Math.min(0.95, offset / size), 'Uploading to YouTube');
    }
  } finally { await fd.close(); }
  if (!video?.id) throw new Error('YouTube did not confirm the upload. Check YouTube Studio before retrying.');

  const actual = video.status?.privacyStatus || p.privacy;
  let note = actual !== p.privacy ? `YouTube set visibility to "${actual}" instead of "${p.privacy}".` : '';
  if (p.thumbnailKey) {
    progress(0.97, 'Setting thumbnail');
    const res = await fetch(`${g.apiBase}/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(video.id)}&uploadType=media`, {
      method: 'POST', headers: { authorization: `Bearer ${await accessToken(job.user_id)}`, 'content-type': 'image/jpeg' },
      body: fs.readFileSync(await storage.ensure(p.thumbnailKey))
    });
    if (!res.ok) note += ` Video uploaded, but the thumbnail was refused (${(await apiError(res)).message}). Custom thumbnails need a verified channel.`;
  }
  update('yt_uploads', record.id, { status: 'uploaded', youtube_id: video.id, privacy: actual, note: note.trim() });
  return { youtubeId: video.id };
}
export function uploadFailed(job, message) {
  update('yt_uploads', job.target, { status: 'failed', note: message });
}
