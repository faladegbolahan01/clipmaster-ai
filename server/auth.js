import crypto from 'node:crypto';
import { promisify } from 'node:util';
import express from 'express';
import { get, all, run, insert, uid, now } from './db.js';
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

const email_ = req => String(req.body.email || '').trim().toLowerCase();
function validPassword(value) {
  const password = String(value || '');
  if (password.length < 8 || password.length > 200) throw bad('Password must be at least 8 characters');
  return password;
}
// There is no email service, so a one-time recovery code resets a forgotten password.
const codeHash = code => sha(String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
function newRecovery(userId) {
  const code = crypto.randomBytes(10).toString('hex').toUpperCase().match(/.{4}/g).join('-');
  run('UPDATE users SET recovery=? WHERE id=?', codeHash(code), userId);
  return code;
}
async function checkPassword(userId, password) {
  const u = get('SELECT pass FROM users WHERE id=?', userId);
  if (!(await verify(String(password || ''), u.pass))) throw new HttpError(403, 'Wrong password');
}

// Passkeys (fingerprint or face unlock). The phone keeps the private key; only the public key is stored.
const site = () => new URL(config.baseUrl);
const challenges = new Map();
function challenge(userId = null) {
  for (const [k, v] of challenges) if (v.expires < now()) challenges.delete(k);
  if (challenges.size > 1000) challenges.clear();
  const c = crypto.randomBytes(32).toString('base64url');
  challenges.set(c, { userId, expires: now() + 5 * 60e3 });
  return c;
}
// Checks what the browser signed: the right challenge, this site, and that the person was verified.
function checkAssertion(body, type, userId) {
  const clientData = Buffer.from(String(body.clientDataJSON || ''), 'base64url');
  const authData = Buffer.from(String(body.authenticatorData || ''), 'base64url');
  let c;
  try { c = JSON.parse(clientData.toString('utf8')); } catch { throw bad('Unreadable sign-in data'); }
  const issued = challenges.get(c.challenge);
  challenges.delete(c.challenge);
  if (!issued || issued.expires < now() || issued.userId !== userId) throw bad('That request expired. Try again.');
  if (c.type !== type || c.origin !== site().origin) throw bad('Sign-in data is for another site');
  const rp = crypto.createHash('sha256').update(site().hostname).digest();
  if (authData.length < 37 || !authData.subarray(0, 32).equals(rp) || (authData[32] & 5) !== 5) throw bad('Your phone did not verify you');
  return { clientData, authData };
}
const publicKey = b64 => crypto.createPublicKey({ key: Buffer.from(String(b64 || ''), 'base64url'), format: 'der', type: 'spki' });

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
  res.json({ email, recovery: newRecovery(id) });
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
authRouter.post('/reset', async (req, res) => {
  throttle(req);
  const password = validPassword(req.body.password);
  const user = get('SELECT * FROM users WHERE email=?', email_(req));
  if (!user?.recovery || user.recovery !== codeHash(req.body.code)) throw new HttpError(401, 'Wrong email or recovery code');
  run('UPDATE users SET pass=? WHERE id=?', await hash(password), user.id);
  run('DELETE FROM sessions WHERE user_id=?', user.id);
  run('DELETE FROM passkeys WHERE user_id=?', user.id);
  run('UPDATE users SET google_id=NULL WHERE id=?', user.id);
  startSession(res, user.id);
  res.json({ email: user.email, recovery: newRecovery(user.id) });
});
authRouter.get('/security', requireUser, (req, res) => res.json({
  passkeys: all('SELECT id, created FROM passkeys WHERE user_id=?', req.user.id).length,
  recovery: Boolean(get('SELECT recovery FROM users WHERE id=?', req.user.id).recovery),
  google: Boolean(config.google.clientId), googleLinked: Boolean(get('SELECT google_id FROM users WHERE id=?', req.user.id).google_id),
  redirectUri: redirectUri()
}));
authRouter.post('/recovery', requireUser, async (req, res) => {
  throttle(req);
  await checkPassword(req.user.id, req.body.password);
  res.json({ recovery: newRecovery(req.user.id) });
});
authRouter.post('/password', requireUser, async (req, res) => {
  throttle(req);
  await checkPassword(req.user.id, req.body.current);
  run('UPDATE users SET pass=? WHERE id=?', await hash(validPassword(req.body.password)), req.user.id);
  run('DELETE FROM sessions WHERE user_id=? AND token<>?', req.user.id, req.user.session);
  res.json({});
});
authRouter.post('/passkey/setup', requireUser, async (req, res) => {
  throttle(req);
  await checkPassword(req.user.id, req.body.password);
  res.json({ challenge: challenge(req.user.id), rpId: site().hostname, userId: Buffer.from(req.user.id).toString('base64url'), email: req.user.email });
});
authRouter.post('/passkey/register', requireUser, (req, res) => {
  checkAssertion(req.body, 'webauthn.create', req.user.id);
  const id = String(req.body.id || '').slice(0, 1000);
  try { publicKey(req.body.publicKey); } catch { throw bad('This phone’s key type is not supported'); }
  if (!id || get('SELECT 1 FROM passkeys WHERE id=?', id)) throw bad('That unlock is already set up');
  insert('passkeys', { id, user_id: req.user.id, public_key: req.body.publicKey, created: now() });
  res.json({});
});
authRouter.post('/passkey/remove', requireUser, (req, res) => {
  run('DELETE FROM passkeys WHERE user_id=?', req.user.id);
  res.json({});
});
authRouter.post('/passkey/options', (req, res) => {
  throttle(req);
  res.json({ challenge: challenge(), rpId: site().hostname });
});
authRouter.post('/passkey/login', (req, res) => {
  throttle(req);
  const key = get('SELECT p.*, u.email FROM passkeys p JOIN users u ON u.id=p.user_id WHERE p.id=?', String(req.body.id || ''));
  if (!key) throw new HttpError(401, 'This unlock is not set up here. Sign in with your password.');
  const { clientData, authData } = checkAssertion(req.body, 'webauthn.get', null);
  const signed = Buffer.concat([authData, crypto.createHash('sha256').update(clientData).digest()]);
  if (!crypto.verify('sha256', signed, publicKey(key.public_key), Buffer.from(String(req.body.signature || ''), 'base64url'))) throw new HttpError(401, 'Unlock failed');
  startSession(res, key.user_id);
  res.json({ email: key.email });
});
// "Continue with Google". An existing password account must be linked from Settings first, so that
// someone who registered with another person's email can never receive that person's Google sign-in.
const OAUTH = 'cm_oauth';
const redirectUri = () => config.baseUrl + '/api/auth/google/callback';
const cookieValue = (req, name) => (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(name + '='))?.slice(name.length + 1);
authRouter.get('/google', (req, res) => {
  const g = config.google;
  if (!g.clientId) throw new HttpError(404, 'Google sign-in is not set up');
  const state = crypto.randomBytes(24).toString('base64url');
  const link = req.query.link === '1' && sessionUser(req) ? 'link' : 'login';
  res.cookie(OAUTH, `${link}.${state}`, { httpOnly: true, sameSite: 'lax', secure: config.baseUrl.startsWith('https'), maxAge: 10 * 60e3, path: '/api/auth' });
  res.redirect(g.authUrl + '?' + new URLSearchParams({ client_id: g.clientId, redirect_uri: redirectUri(), response_type: 'code', scope: 'openid email', state, prompt: 'select_account' }));
});
authRouter.get('/google/callback', async (req, res) => {
  throttle(req);
  const g = config.google;
  const [mode, state] = String(cookieValue(req, OAUTH) || '').split('.');
  res.clearCookie(OAUTH, { path: '/api/auth' });
  const fail = why => res.redirect('/?signin=' + why);
  if (!state || req.query.state !== state || !req.query.code) return fail('cancelled');
  const reply = await fetch(g.tokenUrl, { method: 'POST', body: new URLSearchParams({ client_id: g.clientId, client_secret: g.clientSecret, code: String(req.query.code), redirect_uri: redirectUri(), grant_type: 'authorization_code' }) });
  if (!reply.ok) return fail('failed');
  // The ID token comes straight from Google over TLS in exchange for our secret.
  let claims;
  try { claims = JSON.parse(Buffer.from((await reply.json()).id_token.split('.')[1], 'base64url')); } catch { return fail('failed'); }
  const email = String(claims.email || '').toLowerCase();
  if (claims.aud !== g.clientId || !['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss) || !claims.sub || !email || claims.email_verified !== true || claims.exp * 1000 < now()) return fail('failed');
  const linked = get('SELECT id FROM users WHERE google_id=?', claims.sub);
  if (mode === 'link') {
    const me = sessionUser(req);
    if (!me) return fail('failed');
    if (linked && linked.id !== me.id) return fail('used');
    run('UPDATE users SET google_id=? WHERE id=?', claims.sub, me.id);
    return res.redirect('/?signin=linked#/settings');
  }
  let id = linked?.id;
  if (!id) {
    if (get('SELECT 1 FROM users WHERE email=?', email)) return fail('link-first');
    if (!config.allowSignup) return fail('closed');
    id = uid();
    insert('users', { id, email, pass: await hash(crypto.randomBytes(32).toString('base64')), created: now(), google_id: claims.sub });
  }
  startSession(res, id);
  res.redirect('/?signin=google');
});
authRouter.get('/me', (req, res) => {
  const u = sessionUser(req);
  res.json({ user: u ? { email: u.email } : null, allowSignup: config.allowSignup, google: Boolean(config.google.clientId) });
});
