import { h, api, btn, toast, view } from './ui.js';
import { dashboard, videoPage, projects } from './library.js';
import { editor } from './editor.js';
import { thumbnails } from './thumbnails.js';
import { youtube, settings } from './account.js';

const root = document.getElementById('app');
const routes = { '': dashboard, video: videoPage, projects, edit: editor, thumbnails, youtube, settings };
// [route, label, title, icon path (24x24 line icon)]
const links = [
  ['', 'Studio', 'Studio', 'M4 11l8-7 8 7v8a1 1 0 01-1 1h-4v-6H9v6H5a1 1 0 01-1-1z'],
  ['projects', 'Projects', 'My Projects', 'M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z'],
  ['thumbnails', 'Thumbs', 'Thumbnails', 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.5 9h.01'],
  ['youtube', 'YouTube', 'YouTube', 'M3 7a3 3 0 013-3h12a3 3 0 013 3v10a3 3 0 01-3 3H6a3 3 0 01-3-3zM10 9l5 3-5 3z'],
  ['settings', 'Settings', 'Settings', 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4']
];
function icon(d) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}
let serial = 0;

async function route(email) {
  const [path, query] = location.hash.replace(/^#\/?/, '').split('?');
  const [page, id] = path.split('/');
  const mine = ++serial;
  view.alive = () => mine === serial;
  const main = h('main', {}, h('p.muted', {}, 'Loading…'));
  // Video and editor screens belong to the Studio tab.
  const active = ['video', 'edit'].includes(page) || !routes[page] ? '' : page;
  const title = page === 'video' ? 'Clips' : page === 'edit' ? 'Editor' : links.find(l => l[0] === active)[2];
  const signOut = async () => { await api('POST', '/auth/logout'); location.href = '/'; };
  root.replaceChildren(h('div.shell', {},
    h('header.topbar', {},
      ['video', 'edit'].includes(page)
        ? h('button.back', { type: 'button', 'aria-label': 'Back', onclick: () => history.length > 1 ? history.back() : (location.hash = '#/') }, icon('M15 5l-7 7 7 7'))
        : h('img.logo', { src: '/icons/icon-192.png', alt: '' }),
      h('div.title', {}, title),
      btn('Sign out', signOut, '.small')),
    h('nav', { 'aria-label': 'Main' }, h('div.brand', {}, 'CLIPMASTER AI'),
      links.map(([p, label, , d]) => h('a', { href: '#/' + p, class: p === active ? 'on' : '', 'aria-current': p === active ? 'page' : null }, icon(d), h('span', {}, label))),
      h('div.spacer'), h('div.muted.who', {}, email), btn('Sign out', signOut, '.link.side-out')),
    main));
  scrollTo(0, 0);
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
