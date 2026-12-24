import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { REGION_HEADER, SESSION_HEADER, regionVerdict, type RegionClaims, type RegionVerdict } from '@debrief/shared';
import type { Config } from '../config/env';

/** The country in a token signed by client/api/region.ts, or null if it is missing, forged, expired or someone else's. */
export function verifyRegionToken(token: string | undefined, sessionId: string, secret: string, now = Date.now()): string | null {
  const [payload, signature, extra] = (token ?? '').split('.');
  if (!payload || !signature || extra !== undefined) return null;
  const expected = createHmac('sha256', secret).update(payload).digest();
  const got = Buffer.from(signature, 'base64url');
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as RegionClaims;
    if (typeof claims.e !== 'number' || claims.e < now || claims.s !== sessionId.toLowerCase()) return null;
    return claims.c;
  } catch {
    return null;
  }
}

/** Whether this visitor may make a live call. Reads only the signed token, never a plain country header. */
export function regionOf(req: Request, config: Config): RegionVerdict {
  const country = verifyRegionToken(req.header(REGION_HEADER), req.header(SESSION_HEADER) ?? '', config.region.secret);
  const verdict = regionVerdict(country);
  return config.region.gate ? verdict : { ...verdict, live: true, reason: 'allowed' };
}
