// Builds an ASS subtitle file (rendered by libass): captions and text overlays.
export const STYLES = {
  bold:     { font: 'DejaVu Sans', bold: 1, outline: 5, shadow: 1, upper: true,  anim: 'pop',  words: 3 },
  clean:    { font: 'DejaVu Sans', bold: 0, outline: 2, shadow: 1, upper: false, anim: 'fade', words: 6 },
  karaoke:  { font: 'DejaVu Sans', bold: 1, outline: 4, shadow: 0, upper: false, anim: 'none', words: 5 },
  oneword:  { font: 'DejaVu Sans', bold: 1, outline: 6, shadow: 2, upper: true,  anim: 'pop',  words: 1 },
  serif:    { font: 'DejaVu Serif', bold: 1, outline: 3, shadow: 2, upper: false, anim: 'slide', words: 4 }
};

const color = (hex, alpha = 0) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '') || [0, 'ffffff'];
  const [r, g, b] = [0, 2, 4].map(i => m[1].slice(i, i + 2));
  return `&H${alpha.toString(16).padStart(2, '0')}${b}${g}${r}`.toUpperCase();
};
const time = s => {
  const cs = Math.max(0, Math.round(s * 100));
  return `${Math.floor(cs / 360000)}:${String(Math.floor(cs / 6000) % 60).padStart(2, '0')}:${String(Math.floor(cs / 100) % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};
const esc = t => String(t).replace(/\\/g, '/').replace(/[{}]/g, '').replace(/\r?\n/g, '\\N');
const bare = w => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export function group(words, max) {
  const groups = [];
  let g = [];
  for (const w of words) {
    const prev = g[g.length - 1];
    if (prev && (g.length >= max || w.s - prev.e > 0.6 || /[.!?]$/.test(prev.w))) { groups.push(g); g = []; }
    g.push(w);
  }
  if (g.length) groups.push(g);
  return groups;
}

export function buildASS({ width, height, captions, words = [], texts = [] }) {
  const style = STYLES[captions?.style] || STYLES.bold;
  const unit = Math.min(width, height) / 1080;
  const size = Math.round((captions?.size || 72) * unit);
  const boxed = captions?.background === true;
  const styleLine = (name, fontSize, primary, border, outline) =>
    `Style: ${name},${style.font},${fontSize},${primary},${primary},${border},&H80000000,${style.bold ? -1 : 0},0,0,0,100,100,0,0,${boxed && name === 'Cap' ? 3 : 1},${outline},${style.shadow},5,60,60,60,1`;
  let out = `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
${styleLine('Cap', size, color(captions?.color), boxed ? color(captions?.backgroundColor || '#000000', 0x40) : color(captions?.outlineColor || '#000000'), Math.max(1, Math.round((boxed ? 10 : style.outline) * unit)))}
${styleLine('Text', size, color('#ffffff'), color('#000000'), Math.max(1, Math.round(4 * unit)))}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  const line = (start, end, name, text, layer = 0) => { out += `Dialogue: ${layer},${time(start)},${time(end)},${name},,0,0,0,,${text}\n`; };

  if (captions?.enabled && words.length) {
    const x = Math.round(width / 2);
    const y = Math.round(height * Math.min(0.92, Math.max(0.08, (captions.position ?? 72) / 100)));
    const keywords = new Set((captions.keywords || []).map(bare).filter(Boolean));
    const hi = color(captions.highlight || '#a855f7').replace('&H00', '&H') + '&';
    const base = color(captions.color).replace('&H00', '&H') + '&';
    const groups = group(words, captions.wordsPerLine || style.words);
    for (let gi = 0; gi < groups.length; gi++) {
      const g = groups[gi];
      const groupEnd = Math.min(g[g.length - 1].e + 0.3, groups[gi + 1]?.[0].s ?? Infinity);
      for (let i = 0; i < g.length; i++) {
        const start = g[i].s, end = i + 1 < g.length ? g[i + 1].s : groupEnd;
        if (end <= start) continue;
        const text = g.map((w, j) => {
          const t = esc(style.upper ? w.w.toUpperCase() : w.w);
          if (j === i && captions.wordHighlight !== false) return `{\\1c${hi}${style.anim === 'pop' ? '\\fscx110\\fscy110' : ''}}${t}{\\1c${base}\\fscx100\\fscy100}`;
          return keywords.has(bare(w.w)) ? `{\\1c${hi}}${t}{\\1c${base}}` : t;
        }).join(' ');
        let tags = `\\an5\\pos(${x},${y})`;
        if (i === 0 && captions.animate !== false) {
          if (style.anim === 'pop') tags += '\\fscx80\\fscy80\\t(0,120,\\fscx100\\fscy100)';
          if (style.anim === 'fade') tags += '\\fad(150,0)';
          if (style.anim === 'slide') tags = `\\an5\\move(${x},${y + Math.round(40 * unit)},${x},${y},0,160)\\fad(120,0)`;
        }
        line(start, end, 'Cap', `{${tags}}${text}`);
      }
    }
  }
  for (const t of texts) {
    if (!t.text || !(t.end > t.start)) continue;
    const x = Math.round(width * (t.x ?? 50) / 100), y = Math.round(height * (t.y ?? 15) / 100);
    line(t.start, t.end, 'Text', `{\\an5\\pos(${x},${y})\\fs${Math.round((t.size || 64) * unit)}\\1c${color(t.color).replace('&H00', '&H')}&\\fad(150,150)}${esc(t.text)}`, 1);
  }
  return out;
}
