import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const env = process.env;
export const ROOT = path.resolve(import.meta.dirname, '..');
const dataDir = path.resolve(env.DATA_DIR || path.join(ROOT, 'data'));
fs.mkdirSync(dataDir, { recursive: true });

// Encryption key for stored API keys and OAuth tokens. Generated once if not supplied.
function loadSecret() {
  if (env.APP_SECRET) return env.APP_SECRET;
  const file = path.join(dataDir, '.app_secret');
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  return fs.readFileSync(file, 'utf8').trim();
}

export const config = {
  port: Number(env.PORT || 3000),
  baseUrl: (env.BASE_URL || env.RENDER_EXTERNAL_URL || (env.RAILWAY_PUBLIC_DOMAIN && 'https://' + env.RAILWAY_PUBLIC_DOMAIN) || `http://localhost:${env.PORT || 3000}`).replace(/\/$/, ''),
  dataDir,
  secret: loadSecret(),
  allowSignup: env.ALLOW_SIGNUP !== 'false',
  maxUploadBytes: Number(env.MAX_UPLOAD_GB || 8) * 1024 ** 3,
  maxVideoSeconds: Number(env.MAX_VIDEO_HOURS || 4) * 3600,
  chunkBytes: 8 * 1024 * 1024,
  concurrency: Number(env.JOB_CONCURRENCY || 1),
  python: env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
  fontsDir: env.FONTS_DIR || '',
  s3: env.S3_BUCKET ? {
    bucket: env.S3_BUCKET, region: env.S3_REGION || 'auto', endpoint: env.S3_ENDPOINT,
    accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true'
  } : null,
  google: {
    clientId: env.GOOGLE_CLIENT_ID || '', clientSecret: env.GOOGLE_CLIENT_SECRET || '',
    authUrl: env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
    revokeUrl: env.GOOGLE_REVOKE_URL || 'https://oauth2.googleapis.com/revoke',
    apiBase: env.YOUTUBE_API_BASE || 'https://www.googleapis.com'
  }
};
