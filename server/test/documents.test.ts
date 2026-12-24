import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryStore } from '../src/db/store';
import { chunkSections } from '../src/documents/chunk';
import { cleanText, detectKind, extractFile, htmlSections, markdownSections } from '../src/documents/extract';
import { checkUrl, fetchPage, isPublicAddress, type FetchOptions } from '../src/documents/fetchUrl';
import { DocumentService } from '../src/documents/service';
import { ProviderError } from '../src/lib/errors';
import { configureLogger, logger } from '../src/lib/logger';
import { FakeEmbeddings } from './fakes';
import { makePdf } from './pdf';

configureLogger({ level: 'silent' as 'error', pretty: true });

describe('fetching a pasted address', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '255.255.255.255', '224.0.0.1', '198.18.0.1', '192.0.2.1',
    '::1', '::', 'fe80::1', 'fd00::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001::1', '::7f00:1', 'not-an-ip',
  ])('refuses the address %s', (ip) => expect(isPublicAddress(ip)).toBe(false)); // prettier-ignore
  it.each(['93.184.216.34', '8.8.8.8', '2606:4700::1111'])('allows the public address %s', (ip) => expect(isPublicAddress(ip)).toBe(true));

  it.each([
    'file:///etc/passwd', 'ftp://example.com', 'gopher://x', 'https://user:pw@example.com', 'https://example.com:8443/', 'http://example.com:22', 'nonsense', 'javascript:alert(1)',
  ])('refuses %s', (url) => expect(() => checkUrl(url)).toThrow(/URL_BLOCKED/)); // prettier-ignore

  // The URL parser turns these into 127.0.0.1 before the check sees them.
  it.each([
    'http://127.0.0.1/',
    'http://2130706433/',
    'http://0x7f.1/',
    'http://017700000001/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://169.254.169.254/latest/meta-data/',
  ])('refuses the literal address %s', async (url) => expect(fetchPage(url)).rejects.toMatchObject({ code: 'URL_BLOCKED' }));
  it('refuses localhost through real DNS', () => expect(fetchPage('http://localhost/')).rejects.toMatchObject({ code: 'URL_BLOCKED' }));

  const resolveTo = (...ips: string[]) =>
    ((_h: string, _o: object, cb: (e: null, a: Array<{ address: string; family: number }>) => void) =>
      cb(
        null,
        ips.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
      )) as unknown as FetchOptions['resolve'];
  it('refuses a public name that resolves to a private address, even among public ones', async () => {
    await expect(fetchPage('http://intranet.example/', { resolve: resolveTo('10.0.0.5') })).rejects.toMatchObject({ code: 'URL_BLOCKED' });
    await expect(fetchPage('http://mixed.example/', { resolve: resolveTo('93.184.216.34', '127.0.0.1') })).rejects.toMatchObject({ code: 'URL_BLOCKED' });
  });

  let server: Server | null = null;
  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
    server = null;
  });
  /** A local site standing in for a public one: only its own address counts as public. */
  async function site(handler: RequestListener) {
    server = createServer(handler);
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    let first = true;
    const opts: FetchOptions = { allowAnyPort: true, resolve: resolveTo('127.0.0.1'), isAllowedAddress: (ip) => ip === '127.0.0.1' && first };
    return { url: (p = '/') => `http://site.example:${port}${p}`, opts, port, thenPrivate: () => (first = false) };
  }

  it('checks every redirect the same way', async () => {
    for (const location of ['http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'file:///etc/passwd', 'http://u:p@site.example/']) {
      const s = await site((_q, res) => res.writeHead(302, { location }).end());
      await expect(fetchPage(s.url(), s.opts)).rejects.toMatchObject({ code: 'URL_BLOCKED' });
      server?.close();
    }
  });
  it('checks the address again when a name changes its answer between requests', async () => {
    let hits = 0;
    const s = await site((_q, res) => {
      hits++;
      s.thenPrivate();
      res.writeHead(302, { location: '/again' }).end();
    });
    await expect(fetchPage(s.url(), s.opts)).rejects.toMatchObject({ code: 'URL_BLOCKED' });
    expect(hits).toBe(1);
  });
  it('gives up on redirect loops, slow sites, errors, wrong types and big pages', async () => {
    const s = await site((q, res) => {
      if (q.url === '/loop') return res.writeHead(302, { location: '/loop' }).end();
      if (q.url === '/slow') return void res.writeHead(200, { 'content-type': 'text/html' }).write('<p>');
      if (q.url === '/404') return res.writeHead(404).end();
      if (q.url === '/image') return res.writeHead(200, { 'content-type': 'image/png' }).end('x');
      if (q.url === '/bomb') return res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' }).end(gzipSync(Buffer.alloc(30_000_000)));
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(Buffer.alloc(2 * 1024 * 1024 + 1, 'a'));
    });
    const code = (p: string) => fetchPage(s.url(p), { ...s.opts, timeoutMs: 400 }).then(() => 'ok', (e: { code: string }) => e.code); // prettier-ignore
    expect(await Promise.all(['/loop', '/slow', '/404', '/image', '/bomb', '/big'].map(code))).toEqual([
      'URL_FAILED',
      'URL_FAILED',
      'URL_FAILED',
      'FILE_TYPE',
      'FILE_TOO_LARGE',
      'FILE_TOO_LARGE',
    ]);
  });
  it('reads an ordinary page after a redirect', async () => {
    const s = await site((q, res) =>
      q.url === '/' ? res.writeHead(301, { location: '/home' }).end() : res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<h1>Hi</h1>'),
    );
    const page = await fetchPage(s.url(), s.opts);
    expect([page.finalUrl.endsWith('/home'), page.charset, page.body.toString()]).toEqual([true, 'utf-8', '<h1>Hi</h1>']);
  });
});

describe('reading documents', () => {
  it('goes by content, not by name', () => {
    expect(detectKind(makePdf([['x']]), 'notes.txt')).toBe('pdf');
    expect(detectKind(Buffer.from('# hi'), 'A.MD')).toBe('markdown');
    expect(() => detectKind(Buffer.from('PK..'), 'a.docx')).toThrow(/FILE_TYPE/);
    expect(() => detectKind(Buffer.from('plain'), 'noextension')).toThrow(/FILE_TYPE/);
  });
  it('reads a PDF page by page', async () => {
    const sections = await extractFile(makePdf([['Returns', 'within 30 days.'], ['Repairs cost $45.']]), 'pdf');
    expect(sections.map((s) => s.label)).toEqual(['Page 1', 'Page 2']);
    expect(cleanText(sections[0].text)).toBe('Returns\nwithin 30 days.');
    expect(sections[1].text).toContain('$45');
  });
  it('reports a damaged PDF and binary text as unreadable', async () => {
    await expect(extractFile(Buffer.from('%PDF-1.4 broken'), 'pdf')).rejects.toMatchObject({ code: 'FILE_UNREADABLE' });
    await expect(extractFile(Buffer.from([1, 0, 2]), 'text')).rejects.toMatchObject({ code: 'FILE_UNREADABLE' });
  });
  it('labels Markdown with its heading path and leaves code comments alone', () => {
    expect(markdownSections('intro\n# Shop\n## Returns\n30 days\n```\n# not a heading\n```\n# Hours\n9 to 5')).toEqual([
      { label: null, text: 'intro' },
      { label: 'Shop › Returns', text: '30 days\n```\n# not a heading\n```' },
      { label: 'Hours', text: '9 to 5' },
    ]);
    expect(markdownSections('# Handbook\nhello\n## Returns\n30 days').map((s) => s.label)).toEqual(['Handbook', 'Returns']);
  });
  it('keeps a page’s main text and drops navigation, scripts and hidden parts', () => {
    const { title, sections } = htmlSections(
      '<title>Fees &amp; plans</title><nav>Menu</nav><main><h2>Fees</h2><p>Late fee: <b>$5</b></p><ul><li>One</li><li>Two</li></ul><table><tr><td>Basic</td><td>$9</td></tr></table><p hidden>secret</p><script>evil()</script></main>',
    );
    expect(title).toBe('Fees & plans');
    expect(sections[0].label).toBe('Fees');
    expect(cleanText(sections[0].text)).toMatch(/Late fee: \$5[\s\S]*- One\n- Two[\s\S]*Basic \| \$9/);
    expect(JSON.stringify(sections)).not.toMatch(/Menu|secret|evil/);
  });
  it('is not slowed down by pages built to be slow', () => {
    const started = Date.now();
    for (const nested of ['<div>'.repeat(400_000), '<p><i '.repeat(300_000), '<p><i>'.repeat(300_000)]) {
      try {
        htmlSections(nested);
      } catch (err) {
        expect(err).toMatchObject({ code: 'FILE_UNREADABLE' });
      }
    }
    htmlSections(`${'<b>'.repeat(900)}${'</x>'.repeat(450_000)}`);
    expect(Date.now() - started).toBeLessThan(5000);
  });
  it('strips invisible characters that could hide instructions', () => expect(cleanText('a\u200bb\u202ec\u{e0041}d\u0000')).toBe('abcd'));
  it('makes passages of a citable size without losing text', () => {
    const text = Array.from({ length: 200 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
    const chunks = chunkSections([{ label: 'L', text }, { label: 'Wall', text: 'x'.repeat(2500) }]); // prettier-ignore
    expect(Math.max(...chunks.map((c) => c.text.length))).toBeLessThanOrEqual(1000);
    for (let i = 0; i < 200; i++) expect(chunks.some((c) => c.text.includes(`number ${i} is`))).toBe(true);
    expect(chunks.filter((c) => c.label === 'Wall').reduce((n, c) => n + c.text.length, 0)).toBe(2500);
  });
});

describe('DocumentService', () => {
  const long = (topic: string) => Buffer.from(Array.from({ length: 700 }, (_, i) => `The ${topic} rule ${i} explains details for customers.`).join('\n\n'));
  async function setup() {
    const store = new MemoryStore();
    const embeddings = new FakeEmbeddings();
    const service = new DocumentService(store, embeddings, logger, async (url) => ({ finalUrl: url, contentType: 'text/html', charset: null, body: Buffer.from('<title>Our fees</title><p>The late fee is five dollars.</p>') }), 5); // prettier-ignore
    await store.createWorkspace({ workspaceId: 'w', name: 'W', keyHash: '', ipHash: '', createdAt: new Date(), expiresAt: new Date(Date.now() + 1e6), vectors: 'none' });
    return { store, embeddings, service };
  }

  it('leaves a small set unembedded, and embeds everything once it outgrows the prompt', async () => {
    const { store, service } = await setup();
    await service.addFile('w', 'a.txt', Buffer.from('The shop opens at nine in the morning.'));
    await service.idle();
    expect(store.passages.every((p) => !p.vector)).toBe(true);
    await service.addFile('w', 'b.txt', long('warranty'));
    await service.idle();
    expect(store.passages.length).toBeGreaterThan(20);
    expect(store.passages.every((p) => p.vector)).toBe(true);
    expect((await store.getWorkspace('w'))?.vectors).toBe('ready');
  });
  it('falls back to keyword search when embeddings are out of quota', async () => {
    const { store, embeddings, service } = await setup();
    embeddings.failWith = new ProviderError('gemini', 429, 'quota');
    await service.addFile('w', 'b.txt', long('warranty'));
    await service.idle();
    expect((await store.listDocuments('w'))[0].status).toBe('ready');
    expect((await store.getWorkspace('w'))?.vectors).toBe('unavailable');
  });
  it('does not let one workspace hold up another', async () => {
    const { store, embeddings, service } = await setup();
    await store.createWorkspace({ workspaceId: 'other', name: 'O', keyHash: '', ipHash: '', createdAt: new Date(), expiresAt: new Date(Date.now() + 1e6), vectors: 'none' });
    let release = () => {};
    embeddings.embedPassages = () => new Promise((_, fail) => (release = () => fail(new ProviderError('gemini', 400, 'stop'))));
    await service.addFile('w', 'slow.txt', long('warranty'));
    await service.addFile('other', 'quick.txt', Buffer.from('The shop opens at nine in the morning.'));
    await vi.waitFor(async () => expect((await store.listDocuments('other'))[0].status).toBe('ready'));
    expect((await store.listDocuments('w'))[0].status).toBe('processing');
    release();
    await service.idle();
  });
  it('keeps to the limit when many files arrive at once, and still reads the ones it took', async () => {
    const { store, service } = await setup();
    const results = await Promise.allSettled(Array.from({ length: 14 }, (_, i) => service.addFile('w', `${i}.txt`, Buffer.from(`Rule number ${i} is explained in this file.`))));
    await service.idle();
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(10);
    expect((await store.listDocuments('w')).map((d) => d.status)).toEqual(Array(10).fill('ready'));
  });
  it('names a web page by its title and explains failures', async () => {
    const { store, service } = await setup();
    await service.addUrl('w', 'example.com/fees');
    await service.addFile('w', 'empty.txt', Buffer.from('   \n  '));
    await service.idle();
    expect(await store.listDocuments('w')).toMatchObject([
      { name: 'Our fees', url: 'https://example.com/fees', status: 'ready' },
      { status: 'failed', error: { code: 'FILE_UNREADABLE' } },
    ]);
    expect(() => service.addUrl('w', 'http://localhost:3001')).toThrow(/URL_BLOCKED/);
  });
  it('leaves nothing behind when a document is deleted while it is being read', async () => {
    const { store, service } = await setup();
    const { documentId } = await service.addFile('w', 'b.txt', long('warranty'));
    expect(await service.remove('w', documentId)).toBe(true);
    await service.idle();
    expect([store.documents, store.passages]).toEqual([[], []]);
  });
  it('refuses more text than a workspace may hold', async () => {
    const { store, service } = await setup();
    await service.addFile('w', 'huge.txt', Buffer.from('word '.repeat(90_000)));
    await service.idle();
    expect((await store.listDocuments('w'))[0].error?.code).toBe('DOCUMENT_TOO_LONG');
  });
});
