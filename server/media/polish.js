// Finishing effects on the joined video: cutting pauses and filler words, and punch-in zooms.
const FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'uhm', 'erm', 'hmm', 'mm', 'mmm']);
export const isFiller = w => FILLERS.has(String(w).toLowerCase().replace(/[^a-z]/g, ''));

// Stretches of speech to keep between `from` and `to`. Everything outside that range is kept whole.
export function speechRanges(words, from, to, total, maxGap = 0.45, pad = 0.12) {
  const speech = words.filter(w => !isFiller(w.w) && w.e > from && w.s < to);
  if (!speech.length) return [[0, total]];
  const fillers = words.filter(w => isFiller(w.w));
  const ranges = from > 0 ? [[0, from]] : [];
  for (const w of speech) {
    let a = Math.max(from, w.s - pad), b = Math.min(to, w.e + pad);
    for (const f of fillers) { // padding must not bring a filler back
      if (f.e <= w.s + 0.01) a = Math.max(a, f.e);
      if (f.s >= w.e - 0.01) b = Math.min(b, f.s);
    }
    const last = ranges.at(-1);
    const fillerBetween = last && fillers.some(f => f.s >= last[1] - 0.05 && f.e <= a + 0.05);
    if (last && a - last[1] <= (fillerBetween ? 0.02 : maxGap)) last[1] = Math.max(last[1], b);
    else ranges.push([a, b]);
  }
  if (total > to) ranges.push([to, total]);
  // FFmpeg expressions have a practical size limit: join the closest ranges if there are too many.
  while (ranges.length > 150) {
    let best = 1;
    for (let i = 2; i < ranges.length; i++) if (ranges[i][0] - ranges[i - 1][1] < ranges[best][0] - ranges[best - 1][1]) best = i;
    ranges.splice(best - 1, 2, [ranges[best - 1][0], ranges[best][1]]);
  }
  return ranges;
}
export const keptLength = ranges => ranges.reduce((n, [a, b]) => n + b - a, 0);
export function remap(t, ranges) { // time before cutting -> time after cutting
  let out = 0;
  for (const [a, b] of ranges) {
    if (t < a) return out;
    if (t <= b) return out + t - a;
    out += b - a;
  }
  return out;
}
export const between = ranges => ranges.map(([a, b]) => `between(t,${a.toFixed(3)},${b.toFixed(3)})`).join('+');

// Every other stretch of speech (changing at sentence ends, at least 2.5s apart) is zoomed in.
export function zoomRanges(words, total) {
  const marks = [0];
  for (let i = 0; i < words.length - 1; i++)
    if (/[.!?,]$/.test(words[i].w) && words[i + 1].s - marks.at(-1) >= 2.5) marks.push(words[i + 1].s);
  if (marks.length === 1) for (let t = 3.5; t < total - 1.5; t += 3.5) marks.push(t);
  marks.push(total);
  const out = [];
  for (let i = 1; i < marks.length - 1; i += 2) out.push([marks[i], marks[i + 1] - 0.02]);
  return out.slice(0, 100);
}
