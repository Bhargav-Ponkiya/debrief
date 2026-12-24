/**
 * Vercel Function: GET /api/region → { country, token }.
 *
 * Vercel puts the visitor's country in `x-vercel-ip-country`. Render, where the API runs, documents no such
 * header, and a country sent by the browser could be forged. So this function signs what Vercel saw, and the
 * API trusts only the signature. The token is short-lived and tied to one browser session.
 *
 * It only states the country. Which countries may call is decided by the API (shared/src/region.ts).
 * Kept free of workspace imports so Vercel can bundle it on its own.
 */
import { createHmac } from 'node:crypto';

const TTL_MS = 10 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function attestRegion(headers: Headers, secret: string | undefined, now = Date.now()): { country: string | null; token: string | null } {
  const raw = headers.get('x-vercel-ip-country')?.toUpperCase() ?? '';
  const country = /^[A-Z]{2}$/.test(raw) ? raw : null;
  const session = headers.get('x-debrief-session') ?? '';
  if (!country || !secret || !UUID.test(session)) return { country, token: null };
  const payload = Buffer.from(JSON.stringify({ c: country, s: session.toLowerCase(), e: now + TTL_MS })).toString('base64url');
  return { country, token: `${payload}.${createHmac('sha256', secret).update(payload).digest('base64url')}` };
}

export function GET(request: Request): Response {
  const secret = process.env.REGION_SECRET;
  if (!secret) console.error('REGION_SECRET is not set, so nobody can start a live call');
  return Response.json(attestRegion(request.headers, secret), { headers: { 'Cache-Control': 'no-store' } });
}
