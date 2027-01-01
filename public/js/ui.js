// Tiny DOM helpers. Text is always inserted as text, never as HTML.
export function h(tag, props = {}, ...kids) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.dataset.value = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(3).filter(k => k !== null && k !== undefined && k !== false));
  if (el.dataset.value !== undefined) el.value = el.dataset.value;
  return el;
}
export function toast(message, bad) {
  const t = h('div' + (bad ? '.bad' : ''), {}, message);
  document.getElementById('toasts').append(t);
  setTimeout(() => t.remove(), bad ? 8000 : 3000);
}
export async function api(method, url, body, raw) {
  const res = await fetch('/api' + url, {
    method, headers: { 'x-requested-with': 'clipmaster', ...(body && { 'content-type': raw || 'application/json' }) },
    body: body && (raw ? body : JSON.stringify(body))
  });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : res;
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/auth')) location.reload();
    throw Object.assign(new Error(data.error || res.statusText), { status: res.status, data });
  }
  return data;
}
// Button that disables itself while working and reports errors.
export function btn(label, action, cls = '') {
  return h('button' + cls, {
    type: 'button', onclick: async e => {
      const b = e.currentTarget;
      b.disabled = true;
      try { await action(); } catch (err) { toast(err.message, true); }
      b.disabled = false;
    }
  }, ...[label].flat());
}
export const clock = s => {
  s = Math.max(0, Number(s) || 0);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, Math.floor(s % 60)].map(n => String(n).padStart(2, '0')).join(':');
};
export const parseClock = v => String(v).trim().split(':').reduce((t, p) => t * 60 + Number(p), 0);
export const size = b => b > 1e9 ? (b / 1e9).toFixed(2) + ' GB' : (b / 1e6).toFixed(1) + ' MB';
export const field = (label, control) => h('div', {}, h('label', {}, label, control));
export const select = (value, options, onchange) => h('select', { value: String(value), onchange: e => onchange?.(e.target.value) },
  options.map(o => Array.isArray(o) ? h('option', { value: o[0] }, o[1]) : h('option', { value: o }, o)));
export function progress(job) {
  if (!job) return null;
  if (job.status === 'failed') return h('p.error', {}, job.error);
  if (job.status === 'done') return null;
  const pct = Math.round((job.progress || 0) * 100);
  return h('div', {}, h('div.bar', { role: 'progressbar', 'aria-valuenow': pct }, h('i', { style: `width:${pct}%` })), h('div.muted', {}, `${job.stage || 'Waiting'} · ${pct}%`));
}
export const running = job => job && (job.status === 'queued' || job.status === 'running');
export function copyRow(label, text) {
  return h('div.copy', {}, h('div', {}, h('label', {}, label), text), btn('Copy', async () => { await navigator.clipboard.writeText(text); toast('Copied'); }, '.small'));
}
export function metadataView(m) {
  if (!m) return null;
  const all = [m.title, m.description, m.hashtags.join(' '), 'Keywords: ' + m.keywords.join(', '), 'Thumbnail text: ' + m.thumbnailText, ...m.pinnedComments].join('\n\n');
  return h('div', {}, copyRow('Title', m.title), copyRow('Description', m.description), copyRow('Hashtags', m.hashtags.join(' ')),
    copyRow('Keywords', m.keywords.join(', ')), copyRow('Thumbnail text', m.thumbnailText), m.pinnedComments.map((c, i) => copyRow(`Pinned comment idea ${i + 1}`, c)),
    btn('Copy everything', async () => { await navigator.clipboard.writeText(all); toast('Copied'); }));
}
export const view = { alive: () => false }; // set by the router so polling stops on navigation
export function poll(fn, ms = 1500) {
  const alive = view.alive;
  const tick = async () => {
    if (!alive()) return;
    try { if (await fn() === false) return; } catch (e) { if (e.status === 404) return; }
    setTimeout(tick, ms);
  };
  setTimeout(tick, ms);
}
