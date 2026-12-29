import { h, api, btn, toast, clock, parseClock, size, select, field, progress, running, metadataView, poll } from './ui.js';
import { uploadPanel } from './upload.js';

const makeEdit = async body => { const { id } = await api('POST', '/edits', body); location.hash = '#/edit/' + id; };
const statusTag = s => h('span.tag' + (s === 'failed' ? '.bad' : s === 'ready' ? '.good' : ''), {}, s);

function videoCard(v, refresh) {
  return h('div.card', {},
    v.thumb ? h('img.media', { src: `/api/videos/${v.id}/thumb`, alt: '' }) : h('div.media'),
    h('h3', { style: 'margin-top:10px;overflow-wrap:anywhere' }, v.name),
    h('div.muted', {}, v.duration ? `${clock(v.duration)} · ` : '', v.size ? size(v.size) : '', ' ', statusTag(v.status)),
    running(v.job) || v.job?.status === 'failed' ? progress(v.job) : null,
    v.status === 'failed' && h('p.error', {}, v.error),
    h('div.row', { style: 'margin-top:10px' },
      v.status === 'ready' && h('a.btn.primary.small', { href: '#/video/' + v.id }, 'Open'),
      v.status === 'failed' && btn('Retry', async () => { await api('POST', `/videos/${v.id}/retry`); refresh(); }, '.small'),
      btn('Delete', async () => { if (confirm(`Delete “${v.name}” and its clips?`)) { await api('DELETE', `/videos/${v.id}`); refresh(); } }, '.small.danger')));
}

export async function dashboard() {
  const grid = h('div.grid'), stats = h('div.stats'), warn = h('div');
  let last = '';
  async function refresh() {
    const [videos, clips, exports, edits] = await Promise.all(['/videos', '/clips', '/exports', '/edits'].map(u => api('GET', u)));
    const busy = videos.filter(v => running(v.job)).length;
    const next = JSON.stringify([videos, clips.length, exports.length, edits.length]);
    if (next !== last) {
      last = next;
      stats.replaceChildren(...[['Videos', videos.length], ['Clips', clips.length], ['Edits', edits.length], ['Exports', exports.length], ['Processing', busy]]
        .map(([n, c]) => h('div.card', {}, h('b', {}, c), h('span.muted', {}, n))));
      grid.replaceChildren(...(videos.length ? videos.map(v => videoCard(v, refresh)) : [h('p.muted', {}, 'No videos yet. Upload one above.')]));
    }
    return busy;
  }
  const { status } = await api('GET', '/settings');
  if (!status.stt.ready || !status.llm.ready)
    warn.append(h('div.notice', {}, 'AI is not set up yet. Uploading and editing work, but automatic clipping and subtitles need API keys. ', h('a', { href: '#/settings' }, h('u', {}, 'Open Settings'))));
  await refresh();
  poll(async () => { await refresh(); }, 2000);
  return h('div', {}, h('h1', {}, 'Studio'), h('p.muted', {}, 'Turn a long video into short clips.'), warn, uploadPanel(refresh), h('h2', {}, 'Overview'), stats, h('h2', {}, 'Your videos'), grid);
}

export async function videoPage(id) {
  const player = h('video.media', { controls: true, preload: 'metadata', playsinline: true, src: `/api/videos/${id}/stream` });
  const jobBox = h('div'), clipsBox = h('div.grid'), head = h('div'), script = h('div.card', { style: 'max-height:260px;overflow:auto' });
  let v, lastClips = '';
  const settings = { length: 30, count: 5 };

  async function refresh() {
    v = await api('GET', `/videos/${id}`);
    jobBox.replaceChildren(...[progress(v.job?.type === 'analyze' ? v.job : null)].filter(Boolean));
    analyseBtn.disabled = running(v.job);
    head.replaceChildren(h('h1', { style: 'overflow-wrap:anywhere' }, v.name), h('p.muted', {}, `${clock(v.duration)} · ${size(v.size)} · ${v.width}×${v.height}${v.hasAudio ? '' : ' · no audio'}`));
    const next = JSON.stringify(v.clips);
    if (next !== lastClips) {
      lastClips = next;
      clipsBox.replaceChildren(...(v.clips.length ? v.clips.map(clipCard) : [h('p.muted', {}, 'No clips yet.')]));
      script.replaceChildren(...(v.transcript ? v.transcript.segments.map(s => h('div', { style: 'cursor:pointer;padding:3px 0', onclick: () => { player.currentTime = s.s; player.play(); } }, h('span.muted', {}, clock(s.s) + '  '), s.text))
        : [h('span.muted', {}, 'The transcript appears after analysis.')]));
    }
  }
  function clipCard(c) {
    const meta = h('div', {}, metadataView(c.metadata));
    return h('div.card', {},
      h('video.media', { controls: true, preload: 'none', playsinline: true, poster: `/api/clips/${c.id}/thumb`, src: `/api/clips/${c.id}/stream` }),
      h('h3', { style: 'margin-top:10px' }, c.title),
      h('div.muted', {}, `${clock(c.start)} – ${clock(c.end)} (${Math.round(c.end - c.start)}s) `, c.category && h('span.tag', {}, c.category)),
      c.score !== null && c.score !== undefined && h('div.muted', { title: 'An AI estimate. It does not predict views.' }, `Engagement potential: ${c.score}/100 (AI estimate)`),
      c.description && h('p', {}, c.description),
      c.hook && h('p', {}, h('b', {}, 'Hook: '), c.hook),
      c.reason && h('p.muted', {}, c.reason),
      h('label.check', {}, h('input', { type: 'checkbox', checked: c.kept, onchange: async e => { try { await api('PATCH', `/clips/${c.id}`, { kept: e.target.checked }); } catch (err) { toast(err.message, true); } } }), 'Keep this clip'),
      h('div.row', { style: 'margin-top:8px' },
        btn('Edit & caption', () => makeEdit({ clipId: c.id }), '.small.primary'),
        h('a.btn.small', { href: `/api/clips/${c.id}/stream?download` }, 'Download'),
        btn('YouTube text', async () => { meta.replaceChildren(h('p.muted', {}, 'Writing…')); try { meta.replaceChildren(metadataView(await api('POST', `/clips/${c.id}/metadata`))); } catch (e) { meta.replaceChildren(); throw e; } }, '.small'),
        btn('Delete', async () => { await api('DELETE', `/clips/${c.id}`); await refresh(); }, '.small.danger')),
      meta);
  }

  const custom = h('input', { type: 'number', min: 5, max: 180, value: '75', hidden: true, 'aria-label': 'Custom seconds', oninput: e => { settings.length = Number(e.target.value); } });
  const lengthPick = select(30, [['15', '15 seconds'], ['30', '30 seconds'], ['45', '45 seconds'], ['60', '60 seconds'], ['90', '90 seconds'], ['custom', 'Custom…']],
    val => { custom.hidden = val !== 'custom'; settings.length = Number(val === 'custom' ? custom.value : val); });
  const count = h('input', { type: 'number', min: 1, max: 20, value: '5', oninput: e => { settings.count = Number(e.target.value); } });
  const focus = h('input', { placeholder: 'e.g. funny moments, advice (optional)' });
  const analyseBtn = btn('Find clips with AI', async () => { await api('POST', `/videos/${id}/analyze`, { ...settings, focus: focus.value }); await refresh(); watch(); }, '.primary');
  const from = h('input', { placeholder: '00:02:15', inputmode: 'numeric' }), to = h('input', { placeholder: '00:03:00', inputmode: 'numeric' });
  const now = input => btn('Use player time', () => { input.value = clock(player.currentTime); }, '.small');
  let watching = false;
  function watch() {
    if (watching) return;
    watching = true;
    poll(async () => { await refresh(); if (!running(v.job)) { watching = false; return false; } });
  }
  await refresh();
  if (running(v.job)) watch();
  return h('div', {}, head,
    h('div.editor', {}, h('div', {}, player, h('div.row', { style: 'margin-top:8px' }, btn('Edit full video', () => makeEdit({ videoId: id, aspect: '16:9' })))),
      h('div', {},
        h('div.card', {}, h('h3', {}, 'AI clipping'), h('div.cols', {}, field('Clip length', h('div', {}, lengthPick, custom)), field('How many', count)), field('Focus', focus), h('p', {}, analyseBtn), jobBox),
        h('div.card', { style: 'margin-top:14px' }, h('h3', {}, 'Cut a clip yourself'), h('div.cols', {}, h('div', {}, field('Start', from), now(from)), h('div', {}, field('End', to), now(to))),
          h('p', {}, btn('Extract clip', async () => { await api('POST', `/videos/${id}/clips`, { start: parseClock(from.value), end: parseClock(to.value) }); toast('Clip extracted'); await refresh(); }))))),
    h('h2', {}, 'Clips'), clipsBox, h('h2', {}, 'Transcript'), script);
}

export async function projects() {
  const [videos, clips, edits, exports, downloads, jobs] = await Promise.all(['/videos', '/clips', '/edits', '/exports', '/downloads', '/jobs'].map(u => api('GET', u)));
  const reload = () => dispatchEvent(new HashChangeEvent('hashchange'));
  const empty = t => h('p.muted', {}, t);
  const table = (head, rows) => rows.length ? h('div.card', { style: 'overflow-x:auto' }, h('table', {}, h('tr', {}, head.map(x => h('th', {}, x))), rows.map(r => h('tr', {}, r.map(c => h('td', {}, c)))))) : empty('Nothing here yet.');
  const when = t => new Date(t).toLocaleString();
  const active = jobs.filter(j => running(j));
  return h('div', {}, h('h1', {}, 'My Projects'),
    h('h2', {}, 'Processing'), active.length ? active.map(j => h('div.card', {}, h('b', {}, j.type), progress(j))) : empty('Nothing is processing.'),
    h('h2', {}, 'Saved edits'), edits.length ? h('div.grid', {}, edits.map(e => h('div.card', {}, h('h3', {}, e.name), h('div.muted', {}, when(e.updated) + ' · ' + e.doc.aspect),
      h('div.row', { style: 'margin-top:8px' }, h('a.btn.small.primary', { href: '#/edit/' + e.id }, 'Reopen'), btn('Delete', async () => { if (confirm('Delete this edit?')) { await api('DELETE', `/edits/${e.id}`); reload(); } }, '.small.danger'))))) : empty('No edits yet.'),
    h('h2', {}, 'Completed exports'), exports.length ? h('div.grid', {}, exports.map(x => {
      const meta = h('div', {}, metadataView(x.metadata)), notes = h('input', { placeholder: 'Note for AI (if no transcript)' });
      return h('div.card', {}, h('video.media', { controls: true, preload: 'none', playsinline: true, poster: `/api/exports/${x.id}/thumb`, src: `/api/exports/${x.id}/stream` }),
        h('h3', {}, x.name), h('div.muted', {}, `${clock(x.duration)} · ${size(x.size)} · ${x.aspect}`),
        h('div.row', { style: 'margin:8px 0' }, h('a.btn.small.primary', { href: `/api/exports/${x.id}/download` }, 'Download'),
          h('a.btn.small', { href: '#/youtube?export=' + x.id }, 'To YouTube'),
          btn('YouTube text', async () => { meta.replaceChildren(metadataView(await api('POST', `/exports/${x.id}/metadata`, { notes: notes.value }))); }, '.small'),
          btn('Delete', async () => { if (confirm('Delete this export?')) { await api('DELETE', `/exports/${x.id}`); reload(); } }, '.small.danger')),
        notes, meta);
    })) : empty('Export an edit and it appears here.'),
    h('h2', {}, 'Uploaded videos'), table(['Name', 'Length', 'Size', 'Status'], videos.map(v => [h('a', { href: v.status === 'ready' ? '#/video/' + v.id : '#/' }, h('u', {}, v.name)), v.duration ? clock(v.duration) : '-', size(v.size), v.status])),
    h('h2', {}, 'Generated clips'), table(['Title', 'Range', 'Source', 'Kept'], clips.map(c => [h('a', { href: '#/video/' + c.videoId }, h('u', {}, c.title)), `${clock(c.start)} – ${clock(c.end)}`, c.source === 'ai' ? 'AI' : 'Manual', c.kept ? 'Yes' : ''])),
    h('h2', {}, 'Download history'), table(['File', 'When'], downloads.map(d => [d.name, when(d.created)])));
}
