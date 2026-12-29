import { h, api, btn, toast, view } from './ui.js';
import { dashboard, videoPage, projects } from './library.js';
import { editor } from './editor.js';
import { thumbnails } from './thumbnails.js';
import { youtube, settings } from './account.js';

const root = document.getElementById('app');
const routes = { '': dashboard, video: videoPage, projects, edit: editor, thumbnails, youtube, settings };
const links = [['', 'Studio'], ['projects', 'My Projects'], ['thumbnails', 'Thumbnails'], ['youtube', 'YouTube'], ['settings', 'Settings']];
let serial = 0;

async function route(email) {
  const [path, query] = location.hash.replace(/^#\/?/, '').split('?');
  const [page, id] = path.split('/');
  const mine = ++serial;
  view.alive = () => mine === serial;
  const main = h('main', {}, h('p.muted', {}, 'Loading…'));
  root.replaceChildren(h('div.shell', {},
    h('nav', {}, h('div.brand', {}, 'CLIPMASTER AI'), links.map(([p, t]) => h('a', { href: '#/' + p, class: p === page ? 'on' : '' }, t)),
      h('div.spacer'), h('div.muted', {}, email), btn('Sign out', async () => { await api('POST', '/auth/logout'); location.href = '/'; }, '.link')), main));
  try {
    const node = await (routes[page] || dashboard)(id, new URLSearchParams(query));
    if (mine === serial) main.replaceChildren(node);
  } catch (e) { main.replaceChildren(h('p.error', {}, e.message)); }
}

function signIn(allowSignup) {
  let mode = 'login';
  const email = h('input', { type: 'email', required: true, autocomplete: 'email' });
  const password = h('input', { type: 'password', required: true, minlength: 8, autocomplete: 'current-password' });
  const title = h('h1', {}, 'Sign in');
  const submit = h('button.primary', { type: 'submit' }, 'Sign in');
  const toggle = h('button.link', { type: 'button', onclick: () => {
    mode = mode === 'login' ? 'register' : 'login';
    title.textContent = submit.textContent = mode === 'login' ? 'Sign in' : 'Create account';
    toggle.textContent = mode === 'login' ? 'Create an account' : 'I already have an account';
  } }, 'Create an account');
  root.replaceChildren(h('div.auth', {}, h('p.brand', {}, 'CLIPMASTER AI'), h('form.card', { onsubmit: async e => {
    e.preventDefault();
    try { await api('POST', '/auth/' + mode, { email: email.value, password: password.value }); start(); }
    catch (err) { toast(err.message, true); }
  } }, title, h('label', {}, 'Email', email), h('label', {}, 'Password', password), h('div.row', { style: 'margin-top:14px' }, submit, allowSignup && toggle))));
}

async function start() {
  const { user, allowSignup } = await api('GET', '/auth/me');
  if (!user) return signIn(allowSignup);
  window.onhashchange = () => route(user.email);
  route(user.email);
}
start().catch(e => toast(e.message, true));
