import crypto from 'node:crypto';
import { get, run } from './db.js';
import { config } from './config.js';

const key = crypto.createHash('sha256').update(config.secret).digest();
export function encrypt(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
}
export function decrypt(text) {
  const b = Buffer.from(text, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
}
export function userSettings(userId) {
  const row = get('SELECT data FROM settings WHERE user_id=?', userId);
  try { return row ? decrypt(row.data) : {}; } catch { return {}; }
}
export function saveSettings(userId, data) {
  run('INSERT INTO settings(user_id,data) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data', userId, encrypt(data));
}
