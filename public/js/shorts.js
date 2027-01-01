// One-tap Shorts (vertical, face tracking, word subtitles) and sharing from the phone.
import { h, api, btn, toast, progress, running } from './ui.js';
import { TEMPLATES } from './templates.js';

export async function makeShort(clipId, options) {
  const existing = (await api('GET', '/edits')).find(e => e.clipId === clipId);
  const id = existing ? existing.id : (await api('POST', '/edits', { clipId })).id;
  const e = await api('GET', `/edits/${id}`);
  const { template, language, highlight, ...effects } = options;
  const doc = { ...e.doc, ...effects, aspect: '9:16', captions: { ...e.doc.captions, ...TEMPLATES[template].captions, ...(highlight && { highlight }) } };
  if (!language && doc.language) Object.assign(doc, { language: '', words: null }); // back to the original speech
  await api('PUT', `/edits/${id}`, { doc });
  if (language) await api('POST', `/edits/${id}/translate`, { language });
  await api('POST', `/edits/${id}/export`);
}

// Phones only open the share menu straight after a tap, so a slow download may need a second tap.
export function shareButton(x) {
  let file;
  const button = btn('Share', async () => {
    if (!file) {
      button.textContent = 'Preparing…';
      try {
        const res = await fetch(`/api/exports/${x.id}/download`);
        if (!res.ok) throw new Error('Could not load the video');
        const name = x.name.replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 60) || 'clip';
        file = new File([await res.blob()], name + '.mp4', { type: 'video/mp4' });
      } finally { button.textContent = 'Share'; }
    }
    if (!navigator.canShare?.({ files: [file] })) return toast('This browser cannot share videos. Use Download.', true);
    const text = x.metadata ? `${x.metadata.title}\n${x.metadata.hashtags.join(' ')}` : x.name;
    try { await navigator.share({ files: [file], text }); }
    catch (err) {
      if (err.name === 'NotAllowedError') button.textContent = 'Tap again to share';
      else if (err.name !== 'AbortError') throw err;
    }
  }, '.small.primary');
  return button;
}

// Shows a clip's Short: progress while rendering, then play, share and download.
export function shortStatus(box, clipId, edits, exports) {
  const mine = edits.filter(e => e.clipId === clipId);
  const job = mine.map(e => e.job).find(j => j?.type === 'export');
  const x = exports.find(x => mine.some(e => e.id === x.editId));
  const state = JSON.stringify([job && [job.status, job.progress, job.stage], x?.id]);
  if (box.dataset.state === state) return; // do not reload a video that is playing
  box.dataset.state = state;
  box.replaceChildren(...[
    running(job) || job?.status === 'failed' ? progress(job) : null,
    x && h('div', {}, h('p', {}, h('b', {}, 'Your Short is ready')),
      h('video.media', { controls: true, preload: 'none', playsinline: true, poster: `/api/exports/${x.id}/thumb`, src: `/api/exports/${x.id}/stream` }),
      h('div.row', { style: 'margin-top:8px' }, shareButton(x), h('a.btn.small', { href: `/api/exports/${x.id}/download` }, 'Download')))
  ].filter(Boolean));
}
