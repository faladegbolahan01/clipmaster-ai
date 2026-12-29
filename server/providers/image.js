// Adapter contract: generate(prompt) -> Buffer (PNG or JPEG)
import { request } from './request.js';

export function makeImager(cfg) {
  return {
    async generate(prompt) {
      const headers = { authorization: `Bearer ${cfg.apiKey}`, 'content-type': 'application/json' };
      if (cfg.provider === 'cloudflare') {
        if (!/^[a-f0-9]{32}$/i.test(cfg.accountId)) throw new Error('Cloudflare needs your 32-character account ID in Settings.');
        const res = await request(`${cfg.baseUrl}/accounts/${cfg.accountId}/ai/run/${cfg.model}`, { method: 'POST', headers, body: JSON.stringify({ prompt }) });
        return Buffer.from((await res.json()).result.image, 'base64');
      }
      const res = await request(`${cfg.baseUrl}/images/generations`, {
        method: 'POST', headers, body: JSON.stringify({ model: cfg.model, prompt, size: '1536x1024', n: 1 })
      });
      const item = (await res.json()).data[0];
      if (item.b64_json) return Buffer.from(item.b64_json, 'base64');
      return Buffer.from(await (await request(item.url, {})).arrayBuffer());
    }
  };
}
