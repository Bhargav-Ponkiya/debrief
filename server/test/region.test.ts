import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { LIVE_COUNTRIES, PAID_ONLY_COUNTRIES, regionVerdict } from '@debrief/shared';
import { DEV_REGION_KEYS, REGION_PUBLIC_KEY } from '@debrief/shared/region-keys';
import { GET, attestRegion } from '../../client/api/region';
import { verifyRegionToken } from '../src/http/region';

const { private: secret, public: pub } = DEV_REGION_KEYS;
const stranger = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
const session = '11111111-2222-4333-8444-555555555555';
const other = '99999999-2222-4333-8444-555555555555';
const now = Date.UTC(2026, 11, 24);
const sign = (country: string, sid = session, key: string | undefined = secret) =>
  attestRegion(new Headers({ 'x-vercel-ip-country': country, 'x-debrief-session': sid }), key, now).token ?? undefined;

describe('region policy', () => {
  it('allows live calls where the free plan may be used', () => {
    for (const c of ['US', 'IN', 'CA', 'AU', 'BR', 'us']) expect(regionVerdict(c)).toMatchObject({ live: true, reason: 'allowed' });
  });

  it('restricts all 30 EEA countries, Switzerland and the UK', () => {
    const list = 'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO CH GB'.split(' ');
    expect(list).toHaveLength(32);
    for (const c of list) expect(regionVerdict(c)).toEqual({ country: c, live: false, reason: 'paid_only' });
  });

  it('restricts countries where Google does not offer the service, and any it has not listed', () => {
    for (const c of ['CN', 'RU', 'HK', 'IR', 'ZZ']) expect(regionVerdict(c)).toMatchObject({ live: false, reason: 'unavailable' });
  });

  it('treats an unknown country as restricted', () => {
    for (const c of [null, undefined, '', 'XX', 'T1', 'USA', '??']) expect(regionVerdict(c)).toEqual({ country: null, live: false, reason: 'unknown' });
  });

  it('never lists a country as both allowed and restricted', () => {
    expect([...PAID_ONLY_COUNTRIES].filter((c) => LIVE_COUNTRIES.has(c))).toEqual([]);
  });
});

describe('region token', () => {
  it('carries the country from the web host to the API', () => {
    expect(verifyRegionToken(sign('US'), session, pub, now)).toBe('US');
    expect(verifyRegionToken(sign('DE'), session, pub, now)).toBe('DE');
  });

  it('is rejected when forged, altered, expired or issued to another browser', () => {
    const real = sign('DE')!;
    const altered = `${Buffer.from(JSON.stringify({ c: 'US', s: session, e: now + 1000 })).toString('base64url')}.${real.split('.')[1]}`;
    expect(verifyRegionToken(altered, session, pub, now)).toBeNull();
    expect(verifyRegionToken(sign('US', session, stranger), session, pub, now)).toBeNull();
    expect(verifyRegionToken(sign('US'), session, pub, now + 11 * 60_000)).toBeNull();
    expect(verifyRegionToken(sign('US'), other, pub, now)).toBeNull();
    for (const junk of [undefined, '', '.', 'US', 'a.b', 'a.b.c']) expect(verifyRegionToken(junk, session, pub, now)).toBeNull();
  });

  it('does not accept development tokens with the production key', () => {
    expect(verifyRegionToken(sign('US'), session, REGION_PUBLIC_KEY, now)).toBeNull();
  });

  it('is not issued without a country, a session or a secret', () => {
    expect(sign('')).toBeUndefined();
    expect(sign('US', 'nope')).toBeUndefined();
    expect(attestRegion(new Headers({ 'x-vercel-ip-country': 'US', 'x-debrief-session': session }), undefined)).toEqual({ country: 'US', token: null });
  });

  it('is never cached by the web host', () => {
    process.env.REGION_PRIVATE_KEY = secret;
    const res = GET(new Request('https://debrief.example/api/region', { headers: { 'x-vercel-ip-country': 'IN', 'x-debrief-session': session } }));
    delete process.env.REGION_PRIVATE_KEY;
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
