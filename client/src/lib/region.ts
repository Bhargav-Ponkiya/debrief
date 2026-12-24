import { SESSION_HEADER, type RegionResponse } from '@debrief/shared';
import { getSessionId } from './session';

const FRESH_MS = 5 * 60_000;
let cached: { at: number; value: Promise<RegionResponse> } | null = null;

/** One dropped request shouldn't cost a visitor the live call, so it tries again before giving up. */
async function ask(attempts: number): Promise<RegionResponse> {
  try {
    const res = await fetch('/api/region', { headers: { [SESSION_HEADER]: getSessionId() }, signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`region lookup answered ${res.status}`);
    return (await res.json()) as RegionResponse;
  } catch (err) {
    if (attempts <= 1) throw err;
    await new Promise((r) => setTimeout(r, 800));
    return ask(attempts - 1);
  }
}

/**
 * Asks the web host (not the API) which country this visitor is in. The signed answer goes along with API
 * requests, so it is refreshed well before it expires. Any failure counts as an unknown country.
 */
export function getRegion(): Promise<RegionResponse> {
  if (cached && Date.now() - cached.at < FRESH_MS) return cached.value;
  const value = ask(3).catch((): RegionResponse => {
    cached = null; // ask again next time
    return { country: null, token: null };
  });
  cached = { at: Date.now(), value };
  return value;
}
