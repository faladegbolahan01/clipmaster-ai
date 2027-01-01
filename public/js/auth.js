// Sign-in, sign-up, password reset and fingerprint / face unlock.
import { h, api, btn, toast } from './ui.js';

const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const bytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
export const unlockSupported = () => Boolean(window.PublicKeyCredential);

export async function setUpUnlock(password) {
  const o = await api('POST', '/auth/passkey/setup', { password });
  const cred = await navigator.credentials.create({ publicKey: {
    challenge: bytes(o.challenge), rp: { id: o.rpId, name: 'CLIPMASTER AI' },
    user: { id: bytes(o.userId), name: o.email, displayName: o.email },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', userVerification: 'required' }
  } });
  const r = cred.response;
  await api('POST', '/auth/passkey/register', { id: cred.id, publicKey: b64(r.getPublicKey()), clientDataJSON: b64(r.clientDataJSON), authenticatorData: b64(r.getAuthenticatorData()) });
}
async function unlock(signal, verifying) {
  const o = await api('POST', '/auth/passkey/options');
  const cred = await navigator.credentials.get({ signal, publicKey: { challenge: bytes(o.challenge), rpId: o.rpId, userVerification: 'required' } });
  verifying();
  const r = cred.response;
  await api('POST', '/auth/passkey/login', { id: cred.id, clientDataJSON: b64(r.clientDataJSON), authenticatorData: b64(r.authenticatorData), signature: b64(r.signature) });
}

const svg = (viewBox, paths, cls) => {
  const ns = 'http://www.w3.org/2000/svg', el = document.createElementNS(ns, 'svg');
  el.setAttribute('viewBox', viewBox);
  el.setAttribute('aria-hidden', 'true');
  el.setAttribute('class', cls);
  el.setAttribute('preserveAspectRatio', cls === 'waves' ? 'none' : 'xMidYMid meet');
  for (const [d, c] of paths) {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    if (c) p.setAttribute('class', c);
    el.append(p);
  }
  return el;
};
const ICONS = {
  mail: 'M3 6h18v12H3zM3 7l9 6 9-6', lock: 'M6 11h12v9H6zM8 11V8a4 4 0 018 0v3',
  key: 'M14 10a4 4 0 11-1-2.6M13.5 12.5L21 20M18 17l-2 2', eye: 'M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12zM12 14.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5z',
  face: 'M4 8V5a1 1 0 011-1h3M16 4h3a1 1 0 011 1v3M20 16v3a1 1 0 01-1 1h-3M8 20H5a1 1 0 01-1-1v-3M9 10v1M15 10v1M12 10v3h-1M9 16c2 1.3 4 1.3 6 0'
};
const icon = name => svg('0 0 24 24', [[ICONS[name]]], 'ico');

function input(name, label, props) {
  const el = h('input', { placeholder: label, 'aria-label': label, required: true, ...props });
  const eye = props.type === 'password' && h('button.eye', { type: 'button', 'aria-label': 'Show password', onclick: () => { el.type = el.type === 'password' ? 'text' : 'password'; } }, icon('eye'));
  return [h('div.line', {}, icon(name), el, eye), el];
}

const pause = ms => new Promise(r => setTimeout(r, ms));
// The card shown while the phone checks the face or fingerprint. Each step follows what is really happening.
function scanCard(cancel) {
  const state = h('p', { role: 'status' }, 'Scanning');
  const art = h('div.scanart', {},
    svg('0 0 120 120', [
      ['M12 32V20a8 8 0 018-8h12M88 12h12a8 8 0 018 8v12M108 88v12a8 8 0 01-8 8H88M32 108H20a8 8 0 01-8-8V88', 'corners'],
      ['M60 24c20 0 28 14 28 34S76 98 60 98 32 78 32 58s8-34 28-34z', 'mesh'],
      ['M34 48c16 6 36 6 52 0M33 64c18 8 36 8 54 0M40 82c12 8 28 8 40 0M46 27c-8 20-8 48 2 68M74 27c8 20 8 48-2 68M60 24v74', 'mesh thin'],
      ['M43 52h10M67 52h10M60 54v14h-5M49 78c7 5 15 5 22 0', 'features']], 'face'),
    h('div.beam'), h('div.ring'), svg('0 0 120 120', [['M36 62l16 16 32-34', 'tick']], 'check'));
  const node = h('div.scan', {}, h('div.scanbox', {}, art, state, h('button.textlink', { type: 'button', onclick: () => { cancel(); node.remove(); } }, 'Cancel')));
  document.body.append(node);
  return {
    step(name, label) { art.className = 'scanart ' + name; state.textContent = label; },
    close: () => node.remove()
  };
}

// Swirl into the logo screen, which stays until the person opens the studio or logs out.
function splash(done) {
  const quick = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const node = h('div.splash' + (quick ? '.quick' : ''), {},
    !quick && svg('0 0 200 300', [['M100 0C185 70 175 200 100 205C48 208 40 140 88 132C125 127 135 172 104 178C86 180 80 160 96 155', 'swirl']], 'swirlbox'),
    h('div.splashlogo', {}, h('img', { src: '/icons/icon-192.png', alt: '' }), h('b', {}, 'CLIPMASTER AI')),
    h('div.splashfoot', {},
      h('button.open', { type: 'button', onclick: () => { node.remove(); done(); } }, 'Open studio'),
      h('button.textlink', { type: 'button', onclick: async () => { await api('POST', '/auth/logout'); location.href = '/'; } }, 'Log out')));
  document.body.append(node);
}

const NOTES = {
  'link-first': 'Log in with your password first, then connect Google in Settings.', closed: 'New registrations are off on this app.',
  cancelled: 'Google sign-in was cancelled.', failed: 'Google sign-in did not work. Try again.', used: 'That Google account is linked to another user.', linked: 'Google connected.'
};
// Google sends the person back with ?signin=…
export function returnedFromGoogle(done) {
  const result = new URLSearchParams(location.search).get('signin');
  if (!result) return false;
  history.replaceState(null, '', '/' + location.hash);
  if (result === 'google') { splash(done); return true; }
  if (NOTES[result]) toast(NOTES[result], result !== 'linked');
  return false;
}

export function signIn(root, allowSignup, google, done) {
  const enter = () => splash(done);
  const screen = (title, subtitle, ...body) => {
    root.replaceChildren(h('div.login', {},
      h('div.hero-wave', {},
        svg('0 0 400 300', [
          ['M0 0H400V235C310 215 240 295 150 260S40 215 0 240Z', 'w3'],
          ['M0 0H400V180C320 150 260 250 170 205S50 130 0 180Z', 'w2'],
          ['M0 0H400V120C330 90 270 190 190 150S60 60 0 110Z', 'w1']], 'waves'),
        h('div.logo-row', {}, h('img', { src: '/icons/icon-192.png', alt: '' }), h('b', {}, 'CLIPMASTER AI')),
        h('div.greet', {}, h('h1', {}, title), h('p', {}, subtitle))),
      h('div.sheet', {}, body)));
  };
  const form = (label, action, ...fields) => h('form', { onsubmit: async e => {
    e.preventDefault();
    const b = e.target.querySelector('.go');
    b.disabled = true;
    try { await action(); } catch (err) { toast(err.message, true); }
    b.disabled = false;
  } }, fields, h('button.go', { type: 'submit' }, label));

  // Shown once after sign-up or a reset.
  const recovery = code => screen('Save this code', 'It is the only way back in if you forget your password.',
    h('p.code', {}, code),
    h('p.small-note', {}, 'Keep it somewhere private, like your notes app. It is not shown again.'),
    h('button.alt', { type: 'button', onclick: async () => { await navigator.clipboard.writeText(code); toast('Copied'); } }, 'Copy code'),
    h('button.go', { type: 'button', onclick: enter }, 'I saved it'));

  function login() {
    const [emailRow, email] = input('mail', 'Email', { type: 'email', autocomplete: 'username' });
    const [passRow, password] = input('lock', 'Password', { type: 'password', autocomplete: 'current-password' });
    screen('Welcome Back', 'Pick up right where you left off.',
      form('Log in', async () => { await api('POST', '/auth/login', { email: email.value, password: password.value }); enter(); },
        emailRow, passRow, h('div.right', {}, h('button.textlink', { type: 'button', onclick: forgot }, 'Forgot password?'))),
      unlockSupported() && btn([icon('face'), ' Unlock with face or fingerprint'], async () => {
        const abort = new AbortController();
        const card = scanCard(() => abort.abort());
        try {
          await unlock(abort.signal, () => card.step('processing', 'Processing'));
          await pause(500);
          card.step('done', 'Unlocked');
          await pause(800);
          card.close(); enter();
        } catch (e) {
          card.close();
          if (!['NotAllowedError', 'AbortError'].includes(e.name)) throw e;
        }
      }, '.alt'),
      google && h('a.gbtn', { href: '/api/auth/google' }, 'Continue with Google'),
      allowSignup && h('p.foot', {}, 'New here? ', h('button.textlink', { type: 'button', onclick: register }, 'Sign up')));
  }
  function register() {
    const [emailRow, email] = input('mail', 'Email', { type: 'email', autocomplete: 'username' });
    const [passRow, password] = input('lock', 'Password (8+ characters)', { type: 'password', minlength: 8, autocomplete: 'new-password' });
    screen('Create Account', 'Your clips, saved to your own studio.',
      form('Sign up', async () => recovery((await api('POST', '/auth/register', { email: email.value, password: password.value })).recovery), emailRow, passRow),
      google && allowSignup && h('a.gbtn', { href: '/api/auth/google' }, 'Continue with Google'),
      h('p.foot', {}, 'Have an account? ', h('button.textlink', { type: 'button', onclick: login }, 'Log in')));
  }
  function forgot() {
    const [emailRow, email] = input('mail', 'Email', { type: 'email', autocomplete: 'username' });
    const [codeRow, code] = input('key', 'Recovery code', { autocomplete: 'off', autocapitalize: 'characters' });
    const [passRow, password] = input('lock', 'New password', { type: 'password', minlength: 8, autocomplete: 'new-password' });
    screen('Reset Password', 'Use the recovery code you saved.',
      form('Set new password', async () => recovery((await api('POST', '/auth/reset', { email: email.value, code: code.value, password: password.value })).recovery), emailRow, codeRow, passRow),
      h('p.foot', {}, h('button.textlink', { type: 'button', onclick: login }, 'Back to log in')));
  }
  login();
}
