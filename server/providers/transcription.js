// Adapter contract: transcribe(audioFile) -> { words:[{w,s,e}], segments:[{text,s,e}] }
import fs from 'node:fs';
import path from 'node:path';
import { request } from './request.js';
import { exec } from '../media/ffmpeg.js';
import { config, ROOT } from '../config.js';

function normalise(data) {
  const segments = (data.segments || []).map(s => ({ text: String(s.text).trim(), s: s.start, e: s.end })).filter(s => s.text);
  let words = (data.words || []).map(w => ({ w: String(w.word).trim(), s: w.start, e: w.end })).filter(w => w.w);
  if (!words.length) { // provider gave no word timings: spread each segment's words across it
    for (const seg of segments) {
      const list = seg.text.split(/\s+/);
      const total = list.reduce((n, w) => n + w.length + 1, 0);
      let t = seg.s;
      for (const w of list) {
        const d = (seg.e - seg.s) * (w.length + 1) / total;
        words.push({ w, s: t, e: t + d });
        t += d;
      }
    }
  }
  return { words, segments };
}

export function makeTranscriber(cfg) {
  if (cfg.provider === 'local') return {
    name: `local whisper (${cfg.model})`,
    async transcribe(file) {
      const { out } = await exec(config.python, [path.join(ROOT, 'server/providers/local_whisper.py'), file, cfg.model]);
      return normalise(JSON.parse(out));
    }
  };
  return {
    name: `${cfg.provider} ${cfg.model}`,
    async transcribe(file) {
      const form = new FormData();
      form.set('file', new Blob([fs.readFileSync(file)], { type: 'audio/mpeg' }), 'audio.mp3');
      form.set('model', cfg.model);
      form.set('response_format', 'verbose_json');
      form.append('timestamp_granularities[]', 'word');
      form.append('timestamp_granularities[]', 'segment');
      const res = await request(`${cfg.baseUrl}/audio/transcriptions`, { method: 'POST', headers: { authorization: `Bearer ${cfg.apiKey}` }, body: form });
      return normalise(await res.json());
    }
  };
}
