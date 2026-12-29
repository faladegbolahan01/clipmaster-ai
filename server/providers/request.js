// fetch with timeout and retry on rate limits (free tiers hit these often).
export async function request(url, init, { retries = 4, timeout = 180000 } = {}) {
  for (let i = 0; ; i++) {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeout), redirect: 'error' });
    if (res.ok) return res;
    const body = (await res.text()).slice(0, 400);
    const wait = Number(res.headers.get('retry-after')) || 2 ** i * 3;
    if ((res.status === 429 || res.status >= 500) && i < retries && wait <= 90) {
      await new Promise(r => setTimeout(r, wait * 1000));
      continue;
    }
    const hint = res.status === 401 ? 'The API key was rejected.' : res.status === 429 ? 'Rate limit or quota reached; try again later.' : '';
    throw new Error(`AI provider error ${res.status}. ${hint} ${body}`);
  }
}
