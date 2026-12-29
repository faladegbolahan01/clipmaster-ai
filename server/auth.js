import crypto from 'node:crypto';
import { promisify } from 'node:util';
import express from 'express';
import { get, run, insert, uid, now } from './db.js';
import { config } from './config.js';
import { HttpError, bad } from './http.js';

const scrypt = promisify(crypto.scrypt);
const COOKIE = 'cm_session';
const TTL = 30 * 864e5;
const sha = s => crypto.createHash('sha256').update(s).digest('hex');

async function hash(password) {
  const salt = crypto.randomBytes(16);
  return salt.toString('hex') + ':' + (await scrypt(password, salt, 64)).toString('hex');
}
async function verify(password, stored) {
  const [salt, key] = stored.split(':');
  return crypto.timingSafeEqual(await scrypt(password, Buffer.from(salt, 'hex'), 64), Buffer.from(key, 'hex'));
}

const attempts = new Map();
function throttle(req) {
  const rec = attempts.get(req.ip) || { n: 0, reset: now() + 15 * 60e3 };
  if (now() > rec.reset) { rec.n = 0; rec.reset = now() + 15 * 60e3; }
  if (++rec.n > 30) throw new HttpError(429, 'Too many attempts. Wait a few minutes.');
  attempts.set(req.ip, rec);
}

function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  insert('sessions', { token: sha(token), user_id: userId, expires: now() + TTL });
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: config.baseUrl.startsWith('https'), maxAge: TTL, path: '/' });
}

export function sessionUser(req) {
  const token = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
  if (!token) return null;
  const s = get('SELECT s.token, u.id, u.email FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>?', sha(token), now());
  return s ? { id: s.id, email: s.email, session: s.token } : null;
}

export function requireUser(req, res, next) {
  req.user = sessionUser(req);
  if (!req.user) return next(new HttpError(401, 'Please sign in'));
  next();
}

export const authRouter = express.Router();
authRouter.post('/register', async (req, res) => {
  throttle(req);
  if (!config.allowSignup) throw new HttpError(403, 'Sign-up is disabled on this server');
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Enter a valid email');
  if (password.length < 8 || password.length > 200) throw bad('Password must be at least 8 characters');
  if (get('SELECT 1 FROM users WHERE email=?', email)) throw bad('That email is already registered');
  const id = uid();
  insert('users', { id, email, pass: await hash(password), created: now() });
  startSession(res, id);
  res.json({ email });
});
authRouter.post('/login', async (req, res) => {
  throttle(req);
  const user = get('SELECT * FROM users WHERE email=?', String(req.body.email || '').trim().toLowerCase());
  if (!user || !(await verify(String(req.body.password || ''), user.pass))) throw new HttpError(401, 'Wrong email or password');
  startSession(res, user.id);
  res.json({ email: user.email });
});
authRouter.post('/logout', requireUser, (req, res) => {
  run('DELETE FROM sessions WHERE token=?', req.user.session);
  res.clearCookie(COOKIE, { path: '/' });
  res.json({});
});
authRouter.get('/me', (req, res) => {
  const u = sessionUser(req);
  res.json({ user: u ? { email: u.email } : null, allowSignup: config.allowSignup });
});
