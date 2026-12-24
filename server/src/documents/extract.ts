/** Turns an upload or a fetched page into labelled sections of plain text. */
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { Parser } from 'htmlparser2';
import { WORKSPACE_LIMITS, type DocumentKind } from '@debrief/shared';
import { AppError } from '../lib/errors';

export interface Section {
  /** Heading or page the text sits under. */
  label: string | null;
  text: string;
}

const PDF_TIMEOUT_MS = 25_000;

const unreadable = (detail: string) => new AppError('FILE_UNREADABLE', detail, 422);

/** Decides by content first; the name only separates Markdown from plain text. */
export function detectKind(bytes: Buffer, name: string): Exclude<DocumentKind, 'web'> {
  if (bytes.subarray(0, 1024).includes('%PDF-')) return 'pdf';
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  if (ext === 'md' || ext === 'markdown') return 'markdown';
  if (ext === 'txt' || ext === 'text') return 'text';
  throw new AppError('FILE_TYPE', ext ? `.${ext.slice(0, 10)}` : 'no file extension', 415);
}

export async function extractFile(bytes: Buffer, kind: Exclude<DocumentKind, 'web'>): Promise<Section[]> {
  if (kind === 'pdf') return extractPdf(bytes);
  const text = decodeText(bytes);
  return kind === 'markdown' ? markdownSections(text) : [{ label: null, text }];
}

export function decodeText(bytes: Buffer): string {
  if (bytes.includes(0)) throw unreadable('binary data');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Older Windows files. Every byte is valid here, so a wrong guess shows as odd accents, not a failure.
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

function extractPdf(bytes: Buffer): Promise<Section[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(join(__dirname, 'pdf-worker.mjs'), {
      workerData: { data: bytes, maxPages: WORKSPACE_LIMITS.maxPdfPages, maxChars: WORKSPACE_LIMITS.maxTextChars },
      resourceLimits: { maxOldGenerationSizeMb: 160 },
      // The worker handles untrusted input and needs no secrets.
      env: {},
    });
    const finish = (fn: () => void) => {
      clearTimeout(timer);
      void worker.terminate();
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(unreadable('took too long to read'))), PDF_TIMEOUT_MS);
    worker.once('error', (err) => finish(() => reject(unreadable(`reader failed: ${err.name}`))));
    worker.once('exit', () => finish(() => reject(unreadable('reader stopped'))));
    worker.once('message', (m: { pages?: string[]; error?: string; detail?: string }) =>
      finish(() => {
        if (m.pages) resolve(m.pages.map((text, i) => ({ label: `Page ${i + 1}`, text })));
        else reject(m.error === 'too_long' ? new AppError('DOCUMENT_TOO_LONG', 'too many pages', 413) : unreadable(m.detail ?? 'damaged PDF'));
      }),
    );
  });
}

/** Splits on ATX headings; each section is labelled with its heading path ("Returns › Exceptions"). */
export function markdownSections(md: string): Section[] {
  // A single top heading is the document's title. Repeating it on every passage says nothing.
  const from = (md.match(/^#\s+\S/gm)?.length ?? 0) === 1 ? 1 : 0;
  const out: Section[] = [];
  const path: string[] = [];
  let body: string[] = [];
  let fenced = false;
  const flush = () => {
    const text = body.join('\n').trim();
    if (text) out.push({ label: (path.slice(from).some(Boolean) ? path.slice(from) : path).filter(Boolean).slice(-2).join(' › ') || null, text });
    body = [];
  };
  for (const line of md.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const h = fenced ? null : /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (!h) {
      body.push(line);
      continue;
    }
    flush();
    path.length = h[1].length - 1;
    path[h[1].length - 1] = h[2].replace(/[*_`]/g, '').slice(0, 80);
  }
  flush();
  return out;
}

const SKIP = new Set(['script', 'style', 'noscript', 'template', 'svg', 'nav', 'footer', 'header', 'aside', 'form', 'iframe', 'button', 'select', 'dialog', 'head']);
const BLOCK = new Set(['p', 'div', 'section', 'article', 'main', 'ul', 'ol', 'table', 'blockquote', 'pre', 'dl', 'figure', 'details']);
const LINE: Record<string, string> = { li: '\n- ', tr: '\n', br: '\n', dt: '\n', dd: '\n', summary: '\n', figcaption: '\n' };
const MAX_HTML_DEPTH = 1000;
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/**
 * Main text of a page as sections, with its title. Reads the page as a stream of tags, without building a tree,
 * so that a page made to be slow to parse can't hold up live calls.
 */
export function htmlSections(html: string): { title: string | null; sections: Section[] } {
  let title = '';
  let inTitle = false;
  /** Text of the whole page, and of its <main> or <article> only. */
  const all: string[] = [];
  const main: string[] = [];
  let mainDepth = 0;
  /** Open elements inside a skipped one; 0 means the text is wanted. */
  let skipping = 0;
  let heading: string[] | null = null;
  let depth = 0;

  const emit = (text: string) => {
    if (heading) {
      heading.push(text);
      return;
    }
    all.push(text);
    if (mainDepth) main.push(text);
  };
  const parser = new Parser(
    {
      onopentag(tag, attrs) {
        // The parser searches its list of open tags, so depth is what could make it slow. Real pages stay far below this.
        if (!VOID.has(tag) && ++depth > MAX_HTML_DEPTH) throw unreadable('page nested too deeply');
        if (tag === 'title' && !title) inTitle = true;
        if (skipping) {
          if (!VOID.has(tag)) skipping++;
          return;
        }
        if (SKIP.has(tag) || 'hidden' in attrs || attrs['aria-hidden'] === 'true') {
          if (!VOID.has(tag)) skipping = 1;
          return;
        }
        if (/^h[1-6]$/.test(tag)) heading = [];
        else if (BLOCK.has(tag)) emit('\n\n');
        else if (LINE[tag]) emit(LINE[tag]);
        if (tag === 'main' || tag === 'article') mainDepth++;
      },
      ontext(text) {
        if (inTitle) title += text;
        else if (!skipping) emit(text.replace(/\s+/g, ' '));
      },
      onclosetag(tag) {
        if (tag === 'title') inTitle = false;
        if (VOID.has(tag)) return;
        depth--;
        if (skipping) {
          skipping--;
          return;
        }
        if (/^h[1-6]$/.test(tag) && heading) {
          const text = heading.join('').replace(/\s+/g, ' ').trim();
          heading = null;
          if (text) emit(`\n\n${'#'.repeat(Number(tag[1]))} ${text}\n\n`);
        } else if (BLOCK.has(tag)) emit('\n\n');
        else if (tag === 'td' || tag === 'th') emit(' | ');
        if ((tag === 'main' || tag === 'article') && mainDepth) mainDepth--;
      },
    },
    { decodeEntities: true, lowerCaseTags: true },
  );
  parser.end(html);
  const body = main.join('');
  return { title: title.replace(/\s+/g, ' ').trim().slice(0, 120) || null, sections: markdownSections(body.trim().length > 200 ? body : all.join('')) };
}

/** Removes characters that carry no meaning but can hide text or break prompts, and tidies white space. */
export function cleanText(text: string): string {
  return (
    text
      .normalize('NFKC')
      // Control, zero-width, bidirectional-override and tag characters.
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]|[\u{e0000}-\u{e007f}]/gu, '')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+/g, ' ')
      .replace(/ ?\n ?/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}
