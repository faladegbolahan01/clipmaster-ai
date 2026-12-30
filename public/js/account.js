import { h, api, btn, toast, select, field, progress, running, poll, size } from './ui.js';

export async function youtube(_id, query) {
  const [info, exports, thumbs] = await Promise.all([api('GET', '/youtube'), api('GET', '/exports'), api('GET', '/thumbnails')]);
  const reload = () => dispatchEvent(new HashChangeEvent('hashchange'));
  if (query.get('error')) toast('YouTube connection was not completed', true);
  const head = [h('h1', {}, 'YouTube')];
  if (!info.configured) return h('div', {}, head, h('div.notice', {}, h('p', {}, 'Google sign-in is not set up on this server. The server owner needs to:'),
    h('ol', {}, h('li', {}, 'Create a project in Google Cloud Console and enable “YouTube Data API v3”.'), h('li', {}, 'Create an OAuth client of type “Web application”.'),
      h('li', {}, 'Add this redirect URI: ', h('code', {}, info.redirectUri)), h('li', {}, 'Put GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env and restart.'))));
  if (!info.channel) return h('div', {}, head, h('p', {}, 'Connect your channel with Google. CLIPMASTER never sees your password.'), h('a.btn.primary', { href: '/api/youtube/connect' }, 'Connect YouTube'));

  const form = { exportId: query.get('export') || exports[0]?.id, thumbnailId: '', privacy: 'private' };
  const title = h('input', { maxlength: 100 }), description = h('textarea', { rows: 5, maxlength: 5000 }), tags = h('input', { placeholder: 'tag one, tag two' });
  const kids = select('', [['', 'Choose…'], ['no', 'No, not made for kids'], ['yes', 'Yes, made for kids']]);
  function fill() {
    const x = exports.find(e => e.id === form.exportId);
    if (!x) return;
    title.value = x.metadata?.title || x.name.slice(0, 100);
    description.value = x.metadata ? `${x.metadata.description}\n\n${x.metadata.hashtags.join(' ')}` : '';
    tags.value = x.metadata?.keywords.join(', ') || '';
  }
  fill();
  const dialog = h('dialog');
  function review() {
    const x = exports.find(e => e.id === form.exportId);
    if (!x) return toast('Export a video first', true);
    if (!title.value.trim()) return toast('Add a title', true);
    if (!kids.value) return toast('Say whether the video is made for kids', true);
    dialog.replaceChildren(h('h3', {}, 'Send this to YouTube?'),
      h('p', {}, h('b', {}, title.value)), h('p.muted', {}, `Channel: ${info.channel} · Visibility: ${form.privacy} · File: ${x.name} (${size(x.size)})`),
      form.privacy === 'public' && h('p.error', {}, 'This will be visible to everyone.'),
      h('div.row', {}, h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'), btn(form.privacy === 'public' ? 'Yes, publish publicly' : 'Yes, upload', async () => {
        await api('POST', '/youtube/upload', { ...form, thumbnailId: form.thumbnailId || null, title: title.value, description: description.value, tags: tags.value.split(','), madeForKids: kids.value === 'yes', confirm: true });
        dialog.close(); reload();
      }, '.primary')));
    dialog.showModal();
  }
  const status = h('div');
  const showStatus = list => status.replaceChildren(...(list.length ? list.map(u => h('div.card', { style: 'margin-bottom:8px' }, h('b', {}, u.title), ' ', h('span.tag' + (u.status === 'failed' ? '.bad' : u.status === 'uploaded' ? '.good' : ''), {}, u.status),
    h('div.muted', {}, `${u.privacy} · ${new Date(u.created).toLocaleString()}`), u.note && h('div.muted', {}, u.note),
    u.youtube_id && h('a', { href: `https://studio.youtube.com/video/${u.youtube_id}/edit`, target: '_blank', rel: 'noopener' }, h('u', {}, 'Open in YouTube Studio')))) : [h('p.muted', {}, 'No uploads yet.')]));
  showStatus(info.uploads);
  if (info.uploads.some(u => ['queued', 'uploading'].includes(u.status)))
    poll(async () => { const n = await api('GET', '/youtube'); showStatus(n.uploads); return n.uploads.some(u => ['queued', 'uploading'].includes(u.status)); }, 2000);

  return h('div', {}, head,
    h('div.row', {}, h('span', {}, 'Connected: ', h('b', {}, info.channel)), btn('Disconnect', async () => { await api('POST', '/youtube/disconnect'); reload(); }, '.small')),
    h('div.notice', {}, '“Private” is the safe draft choice. YouTube may force uploads from Google projects that have not passed its API audit to stay private. The status below shows what YouTube actually applied.'),
    exports.length ? h('div.card', {},
      field('Video', select(form.exportId, exports.map(x => [x.id, x.name]), v => { form.exportId = v; fill(); })),
      field('Title', title), field('Description', description), field('Tags', tags),
      h('div.cols', {}, field('Visibility', select('private', [['private', 'Private (draft)'], ['unlisted', 'Unlisted'], ['public', 'Public']], v => { form.privacy = v; })), field('Made for kids?', kids),
        field('Thumbnail', select('', [['', 'None'], ...thumbs.map(t => [t.id, t.name])], v => { form.thumbnailId = v; }))),
      h('p', {}, h('button.primary', { type: 'button', onclick: review }, 'Review and upload'))) : h('p.muted', {}, 'Export a video from the editor first.'),
    dialog, h('h2', {}, 'Upload status'), status);
}

const secretInput = placeholder => h('input.secret', { type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder, 'aria-label': 'API key' });
const HELP = {
  stt: ['Speech to text', 'Needed for AI clipping and subtitles. Groq and OpenAI work; “local” runs Whisper on the server with no key (install it first).'],
  llm: ['Language model', 'Chooses highlights and writes titles and descriptions.'],
  image: ['Image generation (optional)', 'Only used for AI thumbnail backgrounds.']
};
export async function settings() {
  const data = await api('GET', '/settings');
  // One key sets up both AI services. Masked text field, so the browser does not offer to save it as a password.
  const quick = secretInput('Paste your Groq key (gsk_…)');
  const ready = data.status.stt.ready && data.status.llm.ready;
  const quickCard = h('div.card.hero', {}, h('h3', {}, ready ? 'AI is ready ✓' : 'Quick setup'),
    h('p.muted', {}, 'One free Groq key turns on AI clipping, subtitles and YouTube text. Get it at console.groq.com/keys.'),
    quick, h('p', {}, btn(ready ? 'Replace key' : 'Turn on AI', async () => {
      const apiKey = quick.value.trim();
      if (!apiKey.startsWith('gsk_')) return toast('A Groq key starts with gsk_', true);
      for (const kind of ['stt', 'llm']) await api('PUT', `/settings/${kind}`, { provider: 'groq', apiKey, model: '' });
      quick.value = '';
      toast('AI is ready');
      dispatchEvent(new HashChangeEvent('hashchange'));
    }, '.primary.wide')));
  return h('div', {}, h('h1', {}, 'Settings'), h('p.muted', {}, 'API keys are encrypted on the server and never sent back to the browser. Providers may charge you or limit free use.'),
    quickCard, h('h2', {}, 'Advanced'),
    h('div.grid', {}, Object.entries(HELP).map(([kind, [label, help]]) => {
      const saved = data.saved[kind] || {}, st = data.status[kind];
      const badge = h('span.tag'), show = s => { badge.textContent = s.ready ? `Ready: ${s.provider} (${s.source})` : 'Not set up'; badge.className = 'tag ' + (s.ready ? 'good' : 'bad'); };
      show(st);
      const model = h('input', { value: saved.model || '', placeholder: data.presets[kind][saved.provider] || 'Model name' });
      const provider = select(saved.provider || '', [['', 'Use server default'], ...Object.keys(data.presets[kind]).filter(p => p !== 'custom')], v => { model.placeholder = data.presets[kind][v] || 'Model name (required)'; model.value = ''; });
      const key = secretInput(saved.hasKey ? 'Saved — leave empty to keep' : 'API key');
      const account = h('input', { value: saved.accountId || '' });
      return h('div.card', {}, h('h3', {}, label), badge, h('p.muted', {}, help), field('Provider', provider), field('API key', key), field('Model (empty uses the default shown)', model),
        kind === 'image' && field('Cloudflare account ID (Cloudflare only)', account),
        h('p', {}, btn('Save', async () => { const r = await api('PUT', `/settings/${kind}`, { provider: provider.value, apiKey: key.value, model: model.value, accountId: account.value }); key.value = ''; show(r.status[kind]); toast(r.status[kind].ready ? 'Saved' : 'Saved, but something is still missing (key or model)'); }, '.primary')));
    })));
}
