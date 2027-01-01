import { h, api, btn, toast, clock, parseClock, select, field, progress, running, poll } from './ui.js';
import { filePicker } from './upload.js';
import { TEMPLATES, TEMPLATE_OPTIONS, LANGUAGE_OPTIONS } from './templates.js';

const TRANSITIONS = [['none', 'Cut'], ['fade', 'Cross fade'], ['fadeblack', 'Fade through black'], ['dissolve', 'Dissolve'], ['wipeleft', 'Wipe'], ['slideleft', 'Slide left'], ['slideup', 'Slide up'], ['circleopen', 'Circle']];

export async function editor(id) {
  const data = await api('GET', `/edits/${id}`);
  let doc = data.doc, autoWords = data.autoWords, name = data.name, sel = 0, tab = 'Clip', dirty = false, saving = null, version = 0;
  const videos = (await api('GET', '/videos')).filter(v => v.status === 'ready');
  let assets = await api('GET', '/assets');
  const brand = await api('GET', '/brand');

  const player = h('video', { playsinline: true, controls: true, preload: 'auto' });
  const tl = h('div.tl'), panel = h('div.card'), tabs = h('div.tabs'), result = h('div'), saveState = h('span.muted', {}, 'Saved');

  async function save() {
    clearTimeout(save.timer);
    if (saving) await saving;
    if (!dirty) return;
    dirty = false;
    const sent = version;
    saving = api('PUT', `/edits/${id}`, { doc, name }).then(r => {
      autoWords = r.autoWords;
      if (sent === version) saveState.textContent = 'Saved';
    }).catch(e => { dirty = true; saveState.textContent = 'Not saved'; throw e; }).finally(() => { saving = null; });
    await saving;
  }
  function changed(redraw) {
    dirty = true; version++;
    saveState.textContent = 'Saving…';
    clearTimeout(save.timer);
    save.timer = setTimeout(() => save().catch(e => toast(e.message, true)), 700);
    if (redraw) draw();
  }
  // Edits to the cut list change the timing, so hand-edited words are rebuilt from the transcript.
  function cutChanged(redraw = true) {
    if (doc.words && !confirm('Changing the cuts resets your manual subtitle corrections. Continue?')) return false;
    doc.words = null;
    changed(redraw);
    return true;
  }
  const seg = () => doc.segments[sel];
  const load = () => {
    const src = `/api/videos/${seg().videoId}/stream`;
    if (!player.src.endsWith(src)) player.src = src;
    const go = () => { player.currentTime = seg().start; player.playbackRate = seg().speed || 1; };
    player.readyState >= 1 ? go() : player.addEventListener('loadedmetadata', go, { once: true });
  };
  // Live timeline playback: play each segment in turn.
  player.addEventListener('timeupdate', () => {
    if (player.paused || player.currentTime < seg().end) return;
    if (sel + 1 < doc.segments.length) { sel++; draw(); load(); player.play(); }
    else player.pause();
  });
  player.addEventListener('play', () => {
    if (player.currentTime >= seg().end - 0.05 || player.currentTime < seg().start - 0.3) player.currentTime = seg().start;
    player.playbackRate = seg().speed || 1;
    player.volume = Math.min(1, seg().volume ?? 1);
  });

  const range = (value, min, max, step, set, unit = '') => {
    const out = h('span.muted', {}, value + unit);
    return h('div.row', { style: 'flex-wrap:nowrap' }, h('input', { type: 'range', min, max, step, value: String(value), oninput: e => { out.textContent = e.target.value + unit; set(Number(e.target.value)); changed(); } }), out);
  };
  const check = (label, value, set) => h('label.check', {}, h('input', { type: 'checkbox', checked: value, onchange: e => { set(e.target.checked); changed(); } }), label);
  const color = (value, set) => h('input', { type: 'color', value, oninput: e => { set(e.target.value); changed(); } });
  const assetSelect = (value, kinds, set) => select(value || '', [['', 'None'], ...assets.filter(a => kinds.includes(a.kind)).map(a => [a.id, a.name])], v => { set(v); changed(true); });
  const added = async () => { assets = await api('GET', '/assets'); draw(); };
  const relative = () => Math.min(seg().end, Math.max(seg().start, player.currentTime));

  const panels = {
    Clip() {
      const s = seg();
      const time = key => h('input', { value: clock(s[key]) + '.' + Math.floor((s[key] % 1) * 10), onchange: e => {
        const t = parseClock(e.target.value), old = s[key];
        s[key] = t;
        if (!(s.end - s.start >= 0.2) || t < 0 || !cutChanged()) { s[key] = old; draw(); } else load();
      } });
      const move = d => { const j = sel + d; if (j < 0 || j >= doc.segments.length) return; [doc.segments[sel], doc.segments[j]] = [doc.segments[j], doc.segments[sel]]; if (cutChanged(false)) sel = j; else [doc.segments[sel], doc.segments[j]] = [doc.segments[j], doc.segments[sel]]; draw(); };
      let addVideo = videos[0]?.id;
      return [
        h('div.cols', {}, field('Trim start', time('start')), field('Trim end', time('end'))),
        h('div.row', { style: 'margin-top:8px' },
          btn('Start here', () => { const t = relative(); if (s.end - t > 0.2) { const o = s.start; s.start = t; if (!cutChanged()) s.start = o; } }, '.small'),
          btn('End here', () => { const t = relative(); if (t - s.start > 0.2) { const o = s.end; s.end = t; if (!cutChanged()) s.end = o; } }, '.small'),
          btn('Split here', () => {
            const t = player.currentTime;
            if (!(t > s.start + 0.2 && t < s.end - 0.2)) return toast('Move the player inside this segment first', true);
            const copy = structuredClone(doc.segments);
            doc.segments.splice(sel, 1, { ...s, end: t }, { ...structuredClone(s), start: t, transition: 'none' });
            if (!cutChanged()) doc.segments = copy;
          }, '.small'),
          btn('◀ Move', () => move(-1), '.small'), btn('Move ▶', () => move(1), '.small'),
          btn('Remove', () => { if (doc.segments.length < 2) return toast('The timeline needs one segment', true); const copy = [...doc.segments]; doc.segments.splice(sel, 1); sel = Math.max(0, sel - 1); if (!cutChanged()) doc.segments = copy; load(); }, '.small.danger')),
        field('Speed', select(s.speed || 1, [0.5, 0.75, 1, 1.25, 1.5, 2].map(x => [String(x), x + '×']), v => { const o = s.speed; s.speed = Number(v); if (!cutChanged()) { s.speed = o; draw(); } })),
        field('Volume', range(s.volume ?? 1, 0, 2, 0.05, v => { s.volume = v; player.volume = Math.min(1, v); })),
        sel > 0 && field('Transition into this segment', select(s.transition || 'none', TRANSITIONS, v => { const o = s.transition; s.transition = v; if (!cutChanged()) { s.transition = o; draw(); } })),
        h('label', {}, 'Crop edges (%)'),
        h('div.cols', {}, ['left', 'right', 'top', 'bottom'].map(k => field(k, range(s.crop?.[k] || 0, 0, 40, 1, v => { s.crop = { ...s.crop, [k]: v }; })))),
        h('label', {}, 'Merge another clip (adds it to the end)'),
        h('div.row', { style: 'flex-wrap:nowrap' }, select(addVideo, videos.map(v => [v.id, v.name]), v => { addVideo = v; }),
          btn('Add', () => { const v = videos.find(x => x.id === addVideo); const copy = [...doc.segments]; doc.segments.push({ videoId: v.id, start: 0, end: Math.min(v.duration, 600), speed: 1, volume: 1, transition: 'fade' }); sel = doc.segments.length - 1; if (!cutChanged()) { doc.segments = copy; sel = 0; } load(); draw(); }, '.small'))
      ];
    },
    Frame() {
      return [
        field('Format', select(doc.aspect, [['9:16', '9:16 — YouTube Shorts'], ['16:9', '16:9 — YouTube'], ['1:1', '1:1 — Square']], v => { doc.aspect = v; changed(); })),
        field('Reframing', select(doc.reframe, [['auto', 'Automatic subject tracking'], ['fit', 'Fit whole picture (blurred edges)'], ['center', 'Centre crop'], ['manual', 'Manual position']], v => { doc.reframe = v; changed(true); })),
        doc.reframe === 'manual' && field('Horizontal position of this segment', range(seg().focusX ?? 50, 0, 100, 1, v => { seg().focusX = v; }, '%')),
        h('p.muted', {}, 'Tracking finds faces on each segment and follows the person who appears to be talking. If no face is found, the whole picture is kept so nothing is cut off. Render a preview to check it.')
      ];
    },
    Subtitles() {
      const c = doc.captions;
      const words = doc.words || autoWords;
      const keywords = h('input', { value: (c.keywords || []).join(', '), placeholder: 'money, secret, never', onchange: e => { c.keywords = e.target.value.split(',').map(x => x.trim()).filter(Boolean); changed(); } });
      return [
        check('Show subtitles', c.enabled, v => { c.enabled = v; }),
        !words.length && h('p', {}, btn('Transcribe speech with AI', async () => { await save(); await api('POST', `/edits/${id}/transcribe`); watch(); }, '.primary')),
        field('Template', select('', [['', 'Choose a look…'], ...TEMPLATE_OPTIONS], v => { if (v) { Object.assign(c, TEMPLATES[v].captions); changed(true); } })),
        words.length > 0 && field('Translate subtitles', select(doc.language || '', LANGUAGE_OPTIONS, async v => {
          try {
            await save();
            if (!v) { doc.language = ''; doc.words = null; changed(true); return; }
            toast('Translating…');
            doc = (await api('POST', `/edits/${id}/translate`, { language: v })).doc; draw(); toast('Subtitles translated');
          } catch (e) { toast(e.message, true); draw(); }
        })),
        h('div.cols', {},
          field('Style', select(c.style, [['bold', 'Bold pop'], ['karaoke', 'Karaoke'], ['oneword', 'One word'], ['clean', 'Clean'], ['serif', 'Serif slide']], v => { c.style = v; changed(); })),
          field('Words per line', select(c.wordsPerLine || 0, [['0', 'Style default'], '1', '2', '3', '4', '6', '8'], v => { c.wordsPerLine = Number(v); changed(); })),
          field('Text', color(c.color, v => { c.color = v; })), field('Highlight', color(c.highlight, v => { c.highlight = v; })),
          field('Outline', color(c.outlineColor, v => { c.outlineColor = v; })), field('Box colour', color(c.backgroundColor, v => { c.backgroundColor = v; }))),
        field('Font size', range(c.size, 32, 160, 2, v => { c.size = v; })),
        field('Position from top', range(c.position, 5, 95, 1, v => { c.position = v; }, '%')),
        check('Background box', c.background, v => { c.background = v; }),
        check('Animate', c.animate, v => { c.animate = v; }),
        check('Highlight word by word', c.wordHighlight, v => { c.wordHighlight = v; }),
        field('Highlighted keywords', keywords),
        words.length > 0 && btn('Suggest keywords with AI', async () => { await save(); c.keywords = (await api('POST', `/edits/${id}/keywords`)).keywords; changed(true); }, '.small'),
        words.length > 0 && h('div', {}, h('label', {}, 'Fix wrong words (clear a box to remove the word)'),
          h('div.words', {}, words.map((w, i) => h('input', { value: w.w, size: Math.max(3, w.w.length), title: clock(w.s), 'aria-label': 'Word at ' + clock(w.s), onchange: e => { doc.words ||= structuredClone(autoWords); doc.words[i].w = e.target.value; changed(); } }))),
          doc.words && btn('Reset to transcript', () => { doc.words = null; changed(true); }, '.small'))
      ];
    },
    Effects() {
      return [
        check('Cut pauses and “um”s', doc.tighten, v => { doc.tighten = v; }),
        check('Zoom cuts', doc.zoom, v => { doc.zoom = v; }),
        check('Progress bar', doc.progressBar, v => { doc.progressBar = v; }),
        field('Your @handle on the video', h('input', { value: doc.handle || '', maxlength: 40, placeholder: '@yourname', onchange: e => { doc.handle = e.target.value; changed(); } })),
        brand.logoId ? check('Show my brand logo', Boolean(doc.logoId), v => { doc.logoId = v ? brand.logoId : null; }) : h('p.muted', {}, 'Add a logo under Settings → Brand kit.'),
        h('p.muted', {}, 'These appear in the rendered preview and the export. Cutting pauses needs subtitles (speech to text).')
      ];
    },
    Text() {
      return [
        btn('Add text overlay', () => { const t = 0; doc.texts.push({ text: 'Your text', start: t, end: t + 3, x: 50, y: 20, size: 64, color: '#ffffff' }); changed(true); }, '.small'),
        doc.texts.map((t, i) => h('div.card', { style: 'margin-top:10px' },
          h('input', { value: t.text, 'aria-label': 'Overlay text', oninput: e => { t.text = e.target.value; changed(); } }),
          h('div.cols', {}, ['start', 'end'].map(k => field(k + ' (seconds)', h('input', { type: 'number', step: 0.5, min: 0, value: String(t[k]), onchange: e => { t[k] = Number(e.target.value); changed(); } }))),
            field('Size', range(t.size, 24, 160, 2, v => { t.size = v; })), field('Colour', color(t.color, v => { t.color = v; })),
            field('Across', range(t.x, 0, 100, 1, v => { t.x = v; }, '%')), field('Down', range(t.y, 0, 100, 1, v => { t.y = v; }, '%'))),
          btn('Remove', () => { doc.texts.splice(i, 1); changed(true); }, '.small.danger')))
      ];
    },
    Audio() {
      const m = doc.music;
      return [
        field('Background music', assetSelect(m?.assetId, ['audio'], v => { doc.music = v ? { assetId: v, volume: 0.2, duck: true } : null; })),
        h('p', {}, filePicker('Upload music', 'audio/*', 'audio', async aid => { doc.music = { assetId: aid, volume: 0.2, duck: true }; changed(); await added(); })),
        m && field('Music volume', range(m.volume, 0, 1, 0.05, v => { m.volume = v; })),
        m && check('Lower music while someone speaks', m.duck, v => { m.duck = v; })
      ];
    },
    'Intro/Outro'() {
      return ['intro', 'outro'].map(key => {
        const c = doc[key];
        const set = patch => { const n = { text: '', assetId: null, duration: 2.5, ...doc[key], ...patch }; doc[key] = n.text || n.assetId ? n : null; };
        return h('div.card', { style: 'margin-bottom:10px' }, h('h3', {}, key === 'intro' ? 'Intro' : 'Outro'),
          field('Title card text', h('input', { value: c?.text || '', onchange: e => { set({ text: e.target.value }); changed(true); } })),
          field('…or a video / image', assetSelect(c?.assetId, ['video', 'image'], v => set({ assetId: v || null }))),
          h('div.row', { style: 'margin-top:6px' }, filePicker('Upload video', '.mp4,.mov', 'introvideo', async aid => { set({ assetId: aid }); changed(); await added(); }),
            filePicker('Upload image', 'image/png,image/jpeg,image/webp', 'image', async aid => { set({ assetId: aid }); changed(); await added(); })),
          c && field('Seconds (cards and images)', h('input', { type: 'number', min: 1, max: 15, step: 0.5, value: String(c.duration), onchange: e => { set({ duration: Number(e.target.value) }); changed(); } })));
      });
    }
  };

  function draw() {
    sel = Math.min(sel, doc.segments.length - 1);
    const total = doc.segments.reduce((n, s) => n + (s.end - s.start) / (s.speed || 1), 0);
    tl.replaceChildren(...doc.segments.map((s, i) => h('button.seg' + (i === sel ? '.on' : ''), {
      type: 'button', style: `flex:${(s.end - s.start) / (s.speed || 1)} 0 auto;width:${Math.max(8, 100 * (s.end - s.start) / (s.speed || 1) / total)}%`,
      onclick: () => { sel = i; draw(); load(); }
    }, `${i + 1}. ${clock(s.start)}–${clock(s.end)}${s.speed && s.speed !== 1 ? ` ${s.speed}×` : ''}`)));
    tabs.replaceChildren(...Object.keys(panels).map(t => h('button' + (t === tab ? '.on' : ''), { type: 'button', onclick: () => { tab = t; draw(); } }, t)));
    panel.replaceChildren(...panels[tab]().flat(3).filter(Boolean));
  }

  let watching = false, shown = null;
  function showJob(e) {
    const job = e.job;
    if (running(job)) { result.replaceChildren(h('div.card', {}, progress(job))); shown = 'busy'; return; }
    if (job?.status === 'failed') { result.replaceChildren(h('p.error', {}, job.error)); return; }
    if (job?.type === 'export' && shown === 'busy') result.replaceChildren(h('div.notice', {}, 'Export finished. ', h('a', { href: '#/projects' }, h('u', {}, 'Open My Projects to download it'))));
    else if (e.hasPreview && (job?.type === 'preview' || !job)) result.replaceChildren(h('div.card', {}, h('h3', {}, 'Rendered preview (low resolution)'), h('video', { controls: true, playsinline: true, style: 'max-height:60vh;display:block;margin:auto', src: `/api/edits/${id}/preview?${Date.now()}` })));
    else result.replaceChildren();
  }
  function watch() {
    if (watching) return;
    watching = true;
    result.replaceChildren(h('div.card', {}, h('span.muted', {}, 'Queued…')));
    shown = 'busy';
    poll(async () => {
      const e = await api('GET', `/edits/${id}`);
      showJob(e);
      if (running(e.job)) return;
      watching = false;
      if (e.job?.type === 'transcribe' && e.job.status === 'done') { doc = e.doc; autoWords = e.autoWords; draw(); toast('Subtitles ready'); }
      return false;
    }, 1200);
  }
  const start = action => async () => { await save(); await api('POST', `/edits/${id}/${action}`); watch(); };

  draw(); load(); showJob(data);
  if (running(data.job)) watch();
  return h('div', {},
    h('div.row', {}, h('input', { value: name, style: 'flex:1;min-width:180px;font-weight:600', 'aria-label': 'Project name', onchange: e => { name = e.target.value; changed(); } }), saveState,
      btn('Render preview', start('preview')), btn('Export video', start('export'), '.primary')),
    h('div.editor', { style: 'margin-top:14px' },
      h('div', {}, h('div.stage', {}, player), h('div.muted', {}, 'The player shows your cuts and speed. Captions, framing and effects appear in the rendered preview.'), tl, result),
      h('div', {}, tabs, panel)));
}
