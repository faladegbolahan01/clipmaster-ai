// Adapter contract: json(system, user, images?) -> parsed JSON object
import { request } from './request.js';

function parse(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('The language model did not return JSON. Try another model.');
  return JSON.parse(text.slice(start, end + 1));
}

export function makeLLM(cfg) {
  async function once(system, user) {
    if (cfg.provider === 'anthropic') {
      const res = await request(`${cfg.baseUrl}/messages`, {
        method: 'POST',
        headers: { 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model: cfg.model, max_tokens: 8000, system, messages: [{ role: 'user', content: user }] })
      });
      return (await res.json()).content.filter(c => c.type === 'text').map(c => c.text).join('');
    }
    const res = await request(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${cfg.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: cfg.model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] })
    });
    return (await res.json()).choices?.[0]?.message?.content || '';
  }
  return {
    name: `${cfg.provider} ${cfg.model}`,
    async json(system, user) {
      const sys = system + '\nReply with one valid JSON object and nothing else.';
      try { return parse(await once(sys, user)); }
      catch (e) {
        if (!(e instanceof SyntaxError) && !/did not return JSON/.test(e.message)) throw e;
        return parse(await once(sys, user + '\n\nYour last reply was not valid JSON. Return only JSON.'));
      }
    }
  };
}
