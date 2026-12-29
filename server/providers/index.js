// All AI access goes through here. To add a provider, add an entry to PRESETS
// (if it speaks the OpenAI API) or a new branch in the matching adapter.
import { userSettings } from '../settings.js';
import { makeTranscriber } from './transcription.js';
import { makeLLM } from './llm.js';
import { makeImager } from './image.js';

export const PRESETS = {
  stt: {
    groq: { base: 'https://api.groq.com/openai/v1', model: 'whisper-large-v3-turbo' },
    openai: { base: 'https://api.openai.com/v1', model: 'whisper-1' },
    local: { model: 'small' },
    custom: {}
  },
  llm: {
    groq: { base: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b' },
    openai: { base: 'https://api.openai.com/v1', model: '' },
    gemini: { base: 'https://generativelanguage.googleapis.com/v1beta/openai', model: '' },
    openrouter: { base: 'https://openrouter.ai/api/v1', model: '' },
    anthropic: { base: 'https://api.anthropic.com/v1', model: 'claude-sonnet-5-6' },
    custom: {}
  },
  image: {
    openai: { base: 'https://api.openai.com/v1', model: 'gpt-image-1' },
    cloudflare: { base: 'https://api.cloudflare.com/client/v4', model: '@cf/black-forest-labs/flux-1-schnell' },
    custom: {}
  }
};

// A user's own settings win; otherwise the server's environment variables apply.
export function resolve(userId, kind) {
  const user = userSettings(userId)[kind] || {};
  const P = kind.toUpperCase();
  const fromUser = Boolean(user.provider);
  const src = fromUser ? user : {
    provider: process.env[`${P}_PROVIDER`], apiKey: process.env[`${P}_API_KEY`], model: process.env[`${P}_MODEL`],
    baseUrl: process.env[`${P}_BASE_URL`], accountId: process.env.CLOUDFLARE_ACCOUNT_ID
  };
  const provider = src.provider;
  if (!provider || !PRESETS[kind][provider]) return null;
  const preset = PRESETS[kind][provider];
  const cfg = {
    provider, apiKey: src.apiKey || '', model: src.model || preset.model || '',
    // Custom URLs come only from server environment variables, never from a signed-in user.
    baseUrl: (provider === 'custom' || !fromUser ? (process.env[`${P}_BASE_URL`] || preset.base) : preset.base) || '',
    accountId: src.accountId || '', source: fromUser ? 'your settings' : 'server'
  };
  if (provider === 'local') return cfg;
  if (!cfg.baseUrl || !cfg.model || (!cfg.apiKey && provider !== 'custom')) return null;
  return cfg;
}

export function status(userId) {
  return Object.fromEntries(['stt', 'llm', 'image'].map(k => {
    const c = resolve(userId, k);
    return [k, c ? { ready: true, provider: c.provider, model: c.model, source: c.source } : { ready: false }];
  }));
}

const need = (cfg, what) => {
  if (!cfg) throw new Error(`No ${what} provider is configured. Add one in Settings (API key and model).`);
  return cfg;
};
export const transcriber = userId => makeTranscriber(need(resolve(userId, 'stt'), 'speech-to-text'));
export const llm = userId => makeLLM(need(resolve(userId, 'llm'), 'language model'));
export const imager = userId => makeImager(need(resolve(userId, 'image'), 'image generation'));
