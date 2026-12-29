import { h, api, btn, toast, select, field } from './ui.js';

const W = 1280, H = 720;
const TEMPLATES = {
  impact: { label: 'Impact left', align: 'left', x: 60, y: 420, size: 140, color: '#ffffff', accent: '#8b5cf6', shade: 'left' },
  center: { label: 'Big centre', align: 'center', x: 640, y: 380, size: 160, color: '#fff200', accent: '#000000', shade: 'all' },
  banner: { label: 'Bottom banner', align: 'center', x: 640, y: 620, size: 100, color: '#ffffff', accent: '#2f7bff', shade: 'band' },
  split: { label: 'Right side', align: 'right', x: 1220, y: 330, size: 130, color: '#ffffff', accent: '#ff3d71', shade: 'right' }
};
const load = src => new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => fail(new Error('Could not load image')); i.src = src; });

export async function thumbnails() {
  const canvas = h('canvas.thumb', { width: W, height: H });
  const g = canvas.getContext('2d');
  const s = { template: 'impact', text: 'YOUR TITLE HERE', bg: null, cut: null, c1: '#1a1033', c2: '#0b2a5b', color: null, size: null, x: null, y: null, cutX: 920, cutScale: 1 };
  const t = () => TEMPLATES[s.template];

  function draw() {
    const tp = t();
    const grad = g.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, s.c1); grad.addColorStop(1, s.c2);
    g.fillStyle = grad; g.fillRect(0, 0, W, H);
    if (s.bg) { const k = Math.max(W / s.bg.width, H / s.bg.height); g.drawImage(s.bg, (W - s.bg.width * k) / 2, (H - s.bg.height * k) / 2, s.bg.width * k, s.bg.height * k); }
    if (s.cut) { const k = (H * 0.92 / s.cut.height) * s.cutScale; g.drawImage(s.cut, s.cutX - s.cut.width * k / 2, H - s.cut.height * k, s.cut.width * k, s.cut.height * k); }
    if (tp.shade === 'left' || tp.shade === 'right') {
      const shade = g.createLinearGradient(tp.shade === 'left' ? 0 : W, 0, W / 2, 0);
      shade.addColorStop(0, 'rgba(0,0,0,.8)'); shade.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = shade; g.fillRect(0, 0, W, H);
    } else { g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(0, tp.shade === 'band' ? H - 200 : 0, W, H); }

    const size = s.size || tp.size;
    g.font = `900 ${size}px Impact, "Arial Black", system-ui, sans-serif`;
    g.textAlign = tp.align; g.textBaseline = 'middle'; g.lineJoin = 'round';
    const max = tp.align === 'center' ? 1180 : 720, lines = [];
    for (const para of s.text.toUpperCase().split('\n')) {
      let line = '';
      for (const word of para.split(' ')) {
        const next = line ? line + ' ' + word : word;
        if (line && g.measureText(next).width > max) { lines.push(line); line = word; } else line = next;
      }
      lines.push(line);
    }
    const x = s.x ?? tp.x, lh = size * 1.05;
    let y = (s.y ?? tp.y) - (lines.length - 1) * lh / 2;
    for (const line of lines) {
      g.lineWidth = size * 0.16; g.strokeStyle = '#000'; g.strokeText(line, x, y, max);
      g.fillStyle = s.color || tp.color; g.fillText(line, x, y, max);
      y += lh;
    }
    g.fillStyle = tp.accent;
    g.fillRect(tp.align === 'center' ? x - 110 : tp.align === 'right' ? x - 220 : x, y - lh / 2 + 6, 220, 14);
  }

  // Drag to move the text.
  let drag = false;
  const point = e => { const r = canvas.getBoundingClientRect(); s.x = Math.round((e.clientX - r.left) / r.width * W); s.y = Math.round((e.clientY - r.top) / r.height * H); draw(); };
  canvas.addEventListener('pointerdown', e => { drag = true; canvas.setPointerCapture(e.pointerId); point(e); });
  canvas.addEventListener('pointermove', e => drag && point(e));
  canvas.addEventListener('pointerup', () => { drag = false; });

  const fileInput = set => h('input', { type: 'file', accept: 'image/*', onchange: async e => {
    const f = e.target.files[0];
    if (!f) return;
    const url = URL.createObjectURL(f);
    try { set(await load(url)); draw(); } catch (err) { toast(err.message, true); }
  } });
  const slider = (min, max, value, set) => h('input', { type: 'range', min, max, step: 'any', value: String(value), oninput: e => { set(Number(e.target.value)); draw(); } });
  const colour = (value, set) => h('input', { type: 'color', value, oninput: e => { set(e.target.value); draw(); } });
  const prompt = h('textarea', { rows: 2, placeholder: 'Dramatic neon studio, purple and blue light…' });

  const toBlob = quality => new Promise(r => canvas.toBlob(r, 'image/jpeg', quality));
  async function jpeg() { let q = 0.92, b = await toBlob(q); while (b.size > 2_000_000 && q > 0.4) b = await toBlob(q -= 0.1); return b; }
  const saved = h('div.grid');
  async function list() {
    const items = await api('GET', '/thumbnails');
    saved.replaceChildren(...items.map(x => h('div.card', {}, h('img.media', { src: `/api/thumbnails/${x.id}/file`, alt: x.name }),
      h('div.row', { style: 'margin-top:8px' }, h('a.btn.small', { href: `/api/thumbnails/${x.id}/file`, download: 'thumbnail.jpg' }, 'Download'),
        btn('Delete', async () => { await api('DELETE', `/thumbnails/${x.id}`); await list(); }, '.small.danger')))));
  }
  const videos = (await api('GET', '/videos')).filter(v => v.thumb);
  await list();
  draw();
  return h('div', {}, h('h1', {}, 'Thumbnail studio'), h('p.muted', {}, '1280 × 720. Drag on the picture to move the text.'),
    h('div.editor', {},
      h('div', {}, canvas, h('div.row', { style: 'margin-top:10px' },
        btn('Download JPG', async () => { const a = h('a', { href: URL.createObjectURL(await jpeg()), download: 'thumbnail.jpg' }); a.click(); }, '.primary'),
        btn('Download PNG', () => { canvas.toBlob(b => h('a', { href: URL.createObjectURL(b), download: 'thumbnail.png' }).click()); }),
        btn('Save for YouTube upload', async () => { await api('POST', `/thumbnails?name=${encodeURIComponent(s.text.slice(0, 60))}`, await jpeg(), 'image/jpeg'); toast('Saved'); await list(); }))),
      h('div.card', {},
        field('Template', select(s.template, Object.entries(TEMPLATES).map(([k, v]) => [k, v.label]), v => { Object.assign(s, { template: v, x: null, y: null, size: null, color: null }); draw(); })),
        field('Text', h('textarea', { rows: 2, value: s.text, oninput: e => { s.text = e.target.value; draw(); } })),
        h('div.cols', {}, field('Text colour', colour('#ffffff', v => { s.color = v; })), field('Text size', slider(60, 220, 140, v => { s.size = v; })),
          field('Gradient 1', colour(s.c1, v => { s.c1 = v; s.bg = null; })), field('Gradient 2', colour(s.c2, v => { s.c2 = v; s.bg = null; }))),
        field('Background image', fileInput(i => { s.bg = i; })),
        videos.length > 0 && field('Or a frame from your video', select('', [['', 'Choose…'], ...videos.map(v => [v.id, v.name])], async v => { if (v) { s.bg = await load(`/api/videos/${v}/thumb`); draw(); } })),
        field('Foreground image (person, logo; PNG with transparency is best)', fileInput(i => { s.cut = i; })),
        h('div.cols', {}, field('Image position', slider(0, W, s.cutX, v => { s.cutX = v; })), field('Image size', slider(0.3, 1.8, 1, v => { s.cutScale = v; }))),
        field('AI background', prompt),
        h('p', {}, btn('Generate with AI', async () => {
          const res = await api('POST', '/thumbnails/background', { prompt: prompt.value });
          s.bg = await load(URL.createObjectURL(await res.blob())); draw();
        })))),
    h('h2', {}, 'Saved thumbnails'), saved);
}
