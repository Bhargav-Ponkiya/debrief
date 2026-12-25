import { WORKSPACE_LIMITS, type DocumentKind, type ErrorCode } from '@debrief/shared';

export const ACCEPT = '.pdf,.md,.markdown,.txt,application/pdf,text/markdown,text/plain';
export const SAMPLE = { company: 'Larkspur Cycles', file: 'larkspur-cycles-handbook.md', path: '/samples/larkspur-cycles-handbook.md' };

/** Questions for the sample handbook: two it answers, one it doesn't. */
export const SAMPLE_QUESTIONS = [
  { ask: 'Can I return a bike I bought two weeks ago?', note: 'in the handbook' },
  { ask: 'How much is a full service?', note: 'in the handbook' },
  { ask: 'Do you price-match other shops?', note: 'not in it, so it should say so' },
];

export const KIND_LABEL: Record<DocumentKind, string> = { pdf: 'PDF', markdown: 'Markdown', text: 'Text', web: 'Web page', answers: 'Written by you' };

/** Catches what the server would refuse anyway, before anything is sent. */
export function fileProblem(file: File): ErrorCode | null {
  if (!/\.(pdf|md|markdown|txt)$/i.test(file.name)) return 'FILE_TYPE';
  if (file.size > WORKSPACE_LIMITS.maxFileBytes) return 'FILE_TOO_LARGE';
  if (file.size === 0) return 'FILE_UNREADABLE';
  return null;
}

/** Accepts an address typed without its scheme. Null when it can't be one. */
export function toUrl(raw: string): string | null {
  const text = raw.trim();
  if (!text || /\s/.test(text)) return null;
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`);
    return /^https?:$/.test(url.protocol) && url.hostname.includes('.') ? url.href : null;
  } catch {
    return null;
  }
}

export async function sampleFile(): Promise<File> {
  const res = await fetch(SAMPLE.path);
  if (!res.ok) throw new Error(`sample answered ${res.status}`);
  return new File([await res.blob()], SAMPLE.file, { type: 'text/markdown' });
}

export function formatSize(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Longer documents: tokens and passages mean nothing to most people, pages do. */
export function formatLength(chars: number): string {
  const pages = chars / 2700;
  return pages < 1.5 ? 'about 1 page of text' : `about ${Math.round(pages)} pages of text`;
}
