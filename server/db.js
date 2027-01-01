import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

const db = new DatabaseSync(path.join(config.dataDir, 'clipmaster.db'));
db.exec(`
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, pass TEXT NOT NULL, created INTEGER);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER, oauth_state TEXT);
CREATE TABLE IF NOT EXISTS settings(user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, data TEXT);
CREATE TABLE IF NOT EXISTS uploads(id TEXT PRIMARY KEY, user_id TEXT, name TEXT, size INTEGER, received INTEGER DEFAULT 0, kind TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS videos(id TEXT PRIMARY KEY, user_id TEXT, name TEXT, status TEXT, error TEXT, size INTEGER, duration REAL, width INTEGER, height INTEGER, has_audio INTEGER, key TEXT, proxy_key TEXT, thumb_key TEXT, transcript TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS clips(id TEXT PRIMARY KEY, video_id TEXT REFERENCES videos(id) ON DELETE CASCADE, user_id TEXT, start REAL, end REAL, title TEXT, description TEXT, hook TEXT, category TEXT, score INTEGER, reason TEXT, kept INTEGER DEFAULT 0, source TEXT, key TEXT, thumb_key TEXT, metadata TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS edits(id TEXT PRIMARY KEY, user_id TEXT, name TEXT, doc TEXT, clip_id TEXT, preview_key TEXT, updated INTEGER, created INTEGER);
CREATE TABLE IF NOT EXISTS exports(id TEXT PRIMARY KEY, user_id TEXT, edit_id TEXT, name TEXT, key TEXT, thumb_key TEXT, duration REAL, size INTEGER, aspect TEXT, metadata TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY, user_id TEXT, kind TEXT, name TEXT, key TEXT, duration REAL, created INTEGER);
CREATE TABLE IF NOT EXISTS thumbnails(id TEXT PRIMARY KEY, user_id TEXT, name TEXT, key TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, user_id TEXT, type TEXT, target TEXT, status TEXT, progress REAL DEFAULT 0, stage TEXT, error TEXT, payload TEXT, result TEXT, created INTEGER, updated INTEGER);
CREATE TABLE IF NOT EXISTS downloads(id TEXT PRIMARY KEY, user_id TEXT, export_id TEXT, name TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS yt_accounts(user_id TEXT PRIMARY KEY, tokens TEXT, channel TEXT);
CREATE TABLE IF NOT EXISTS yt_uploads(id TEXT PRIMARY KEY, user_id TEXT, export_id TEXT, title TEXT, status TEXT, youtube_id TEXT, privacy TEXT, note TEXT, created INTEGER);
CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status, created);
`);

db.exec('CREATE TABLE IF NOT EXISTS passkeys(id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, public_key TEXT, created INTEGER)');
if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'recovery')) db.exec('ALTER TABLE users ADD COLUMN recovery TEXT');

if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'google_id')) db.exec('ALTER TABLE users ADD COLUMN google_id TEXT');

export const uid = () => crypto.randomBytes(12).toString('base64url');
export const now = () => Date.now();
export const get = (sql, ...a) => db.prepare(sql).get(...a);
export const all = (sql, ...a) => db.prepare(sql).all(...a);
export const run = (sql, ...a) => db.prepare(sql).run(...a);
export function insert(table, row) {
  const keys = Object.keys(row);
  run(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`, ...keys.map(k => row[k] ?? null));
  return row;
}
export function update(table, id, patch) {
  const keys = Object.keys(patch);
  run(`UPDATE ${table} SET ${keys.map(k => k + '=?').join(',')} WHERE id=?`, ...keys.map(k => patch[k] ?? null), id);
}
