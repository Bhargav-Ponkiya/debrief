/**
 * Fetches a page a visitor pasted, without letting them reach anything the public internet can't.
 *
 * Every hop (the first address and each redirect) is checked the same way: http or https on its normal port,
 * no credentials, and only public IP addresses. The address that was checked is the one connected to, because
 * the check runs inside the socket's own DNS lookup, so a name can't change its answer in between.
 */
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import * as http from 'node:http';
import * as https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import ipaddr from 'ipaddr.js';
import { WORKSPACE_LIMITS } from '@debrief/shared';
import { AppError } from '../lib/errors';

const MAX_REDIRECTS = 4;
const TOTAL_TIMEOUT_MS = 12_000;
const TYPES = ['text/html', 'application/xhtml+xml', 'text/plain', 'text/markdown', 'application/pdf'];

export interface FetchedPage {
  finalUrl: string;
  contentType: string;
  charset: string | null;
  body: Buffer;
}

export interface FetchOptions {
  /** Tests replace these to reach a local server. */
  isAllowedAddress?: (ip: string) => boolean;
  allowAnyPort?: boolean;
  resolve?: typeof dnsLookup;
  timeoutMs?: number;
}

const blocked = (why: string) => new AppError('URL_BLOCKED', why, 400);
const failed = (why: string) => new AppError('URL_FAILED', why, 422);

/** True only for addresses on the public internet. Anything unrecognised is refused. */
export function isPublicAddress(ip: string): boolean {
  if (!ipaddr.isValid(ip)) return false;
  const addr = ipaddr.process(ip); // unwraps ::ffff:a.b.c.d
  if (addr.range() !== 'unicast') return false;
  if (addr.kind() === 'ipv4') return !(addr as ipaddr.IPv4).match(ipaddr.IPv4.parseCIDR('198.18.0.0/15')); // benchmarking range
  // Only the allocated global range; NAT64, 6to4 and Teredo already have their own range names above.
  return (addr as ipaddr.IPv6).match(ipaddr.IPv6.parseCIDR('2000::/3'));
}

export function checkUrl(raw: string, base?: string, allowAnyPort = false): URL {
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    throw blocked('not a valid address');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw blocked('only http and https');
  if (url.username || url.password) throw blocked('addresses with a user name or password');
  if (url.port && !allowAnyPort) throw blocked('only the standard ports');
  url.hash = '';
  return url;
}

export async function fetchPage(raw: string, opts: FetchOptions = {}): Promise<FetchedPage> {
  const deadline = AbortSignal.timeout(opts.timeoutMs ?? TOTAL_TIMEOUT_MS);
  let url = checkUrl(raw, undefined, opts.allowAnyPort);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await request(url, deadline, opts);
    if ('redirect' in res) {
      url = checkUrl(res.redirect, url.href, opts.allowAnyPort);
      continue;
    }
    return { ...res, finalUrl: url.href };
  }
  throw failed('too many redirects');
}

type Hop = { redirect: string } | Omit<FetchedPage, 'finalUrl'>;

function request(url: URL, signal: AbortSignal, opts: FetchOptions): Promise<Hop> {
  const allowed = opts.isAllowedAddress ?? isPublicAddress;
  const resolver = opts.resolve ?? dnsLookup;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // Node skips `lookup` when the host is already an IP address, so check that case here.
  if (isIP(host) && !allowed(host)) return Promise.reject(blocked('private or internal address'));

  const lookup: LookupFunction = (hostname, options, cb) => {
    resolver(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return cb(err, '', 0);
      const list = addresses as LookupAddress[];
      // One private answer is enough to refuse the name.
      if (!list.length || list.some((a) => !allowed(a.address))) return cb(blocked('private or internal address') as unknown as NodeJS.ErrnoException, '', 0);
      if (options.all) (cb as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
      else cb(null, list[0].address, list[0].family);
    });
  };

  return new Promise<Hop>((resolve, reject) => {
    const max = WORKSPACE_LIMITS.maxFileBytes;
    const fail = (err: unknown) => reject(err instanceof AppError ? err : failed(signal.aborted ? 'took too long' : ((err as { code?: string }).code ?? 'connection failed')));
    const req = (url.protocol === 'https:' ? https : http).request(
      url,
      {
        method: 'GET',
        lookup,
        signal,
        agent: false,
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; DebriefReader/1.0)', Accept: 'text/html,text/plain,text/markdown,application/pdf', 'Accept-Encoding': 'identity' },
      },
      (res) => {
        const stop = (err: AppError) => {
          reject(err);
          req.destroy();
        };
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          resolve({ redirect: res.headers.location });
          req.destroy();
          return;
        }
        if (status !== 200) return stop(failed(`HTTP ${status}`));
        const [contentType, ...params] = (res.headers['content-type'] ?? 'text/html').toLowerCase().split(';');
        if (!TYPES.includes(contentType.trim())) return stop(new AppError('FILE_TYPE', contentType.trim().slice(0, 60), 415));
        if (Number(res.headers['content-length'] ?? 0) > max) return stop(new AppError('FILE_TOO_LARGE', undefined, 413));
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > max) return stop(new AppError('FILE_TOO_LARGE', undefined, 413));
          chunks.push(c);
        });
        res.on('error', fail);
        res.on('end', () => {
          try {
            const charset = /charset=["']?([\w-]+)/.exec(params.join(';'))?.[1] ?? null;
            resolve({ contentType: contentType.trim(), charset, body: decompress(Buffer.concat(chunks), res.headers['content-encoding'], max) });
          } catch (err) {
            fail(err);
          }
        });
      },
    );
    req.on('error', fail);
    req.end();
  });
}

/** Some servers compress even when asked not to. The output cap stops a small download from unpacking into a huge one. */
function decompress(body: Buffer, encoding: string | undefined, maxOutputLength: number): Buffer {
  const enc = encoding?.trim().toLowerCase();
  if (!enc || enc === 'identity') return body;
  const unpack = { gzip: gunzipSync, 'x-gzip': gunzipSync, br: brotliDecompressSync, deflate: inflateSync }[enc];
  if (!unpack) throw failed('unknown compression');
  try {
    return unpack(body, { maxOutputLength });
  } catch (err) {
    throw (err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE' ? new AppError('FILE_TOO_LARGE', undefined, 413) : failed('damaged response');
  }
}
