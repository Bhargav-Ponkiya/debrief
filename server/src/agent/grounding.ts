/**
 * Keeps replies tied to the documents. The model must start every reply by saying where it comes from, and
 * code decides what may be spoken:
 *   [3] or [3,5]  answered from those passages   → spoken, with the passages shown next to it
 *   [none]        the passages don't answer it   → the model's words are dropped and a fixed line is spoken
 *   [chat]        greeting or small talk         → spoken, as long as it states no figures
 * Figures are checked too: a number that is in neither the passages nor the caller's own words is not spoken.
 */
import type { Grounding, SourceRef } from '@debrief/shared';
import type { NumberedPassage } from './knowledge';

export const UNKNOWN_LINES = [
  "I can't find that in the documents I have, so I won't guess. You can send your question to the team with the message form on your screen.",
  "That isn't covered in the documents I've been given. If you'd like an answer from a person, use the message form on your screen.",
  "I don't have that information, and I'd rather not guess. The message form on your screen goes straight to the team.",
];
/** Spoken when a later sentence turns out to contain an unsupported figure. */
export const UNSURE_LINE = "I'm not certain about the exact figure, so I won't quote one.";

const MAX_TAG = 40;

/** Starts the heading of an answer the owner wrote. What follows are a caller's words, so they show the topic but prove nothing. */
export const ASKED = 'A caller asked: ';

/** The part of a passage that can back a claim. */
export const evidenceOf = (p: { documentName: string; label: string | null; text: string }) =>
  p.label?.startsWith(ASKED) ? p.text : `${p.documentName} ${p.label ?? ''} ${p.text}`;

export interface TagEvent {
  /** Text cleared of tags. */
  text: string;
  /** Passage numbers cited in this piece. */
  cited: number[];
}

/** Separates `[…]` tags from a streamed reply, even when a tag is split across deltas. */
export class TagReader {
  private buffer = '';
  /** Decided by the first tag; null until it has arrived. */
  kind: Grounding | null = null;
  private started = false;

  push(delta: string): TagEvent {
    this.buffer += delta;
    let text = '';
    const cited: number[] = [];
    while (this.buffer) {
      if (!this.started) {
        this.buffer = this.buffer.trimStart();
        if (!this.buffer) break;
        // No tag at all: the model skipped the rule, so nothing vouches for this reply.
        if (this.buffer[0] !== '[') this.kind = 'unknown';
        this.started = true;
      }
      const open = this.buffer.indexOf('[');
      if (open < 0) {
        text += this.buffer;
        this.buffer = '';
        break;
      }
      text += this.buffer.slice(0, open);
      this.buffer = this.buffer.slice(open);
      const close = this.buffer.indexOf(']');
      if (close < 0) {
        if (this.buffer.length <= MAX_TAG) break; // wait for the rest
        this.buffer = this.buffer.slice(1);
        this.kind ??= 'unknown';
        continue;
      }
      const tag = this.buffer.slice(1, close).toLowerCase();
      this.buffer = this.buffer.slice(close + 1);
      const numbers = /^[\s\d,;&]+$/.test(tag) ? (tag.match(/\d+/g) ?? []).map(Number) : [];
      cited.push(...numbers);
      this.kind ??= numbers.length ? 'sourced' : tag.trim() === 'chat' ? 'chat' : 'unknown';
    }
    return { text, cited };
  }
}

const UNITS: Record<string, number> = Object.fromEntries(
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ').map((w, i) => [w, i]),
);
const TENS: Record<string, number> = Object.fromEntries('twenty thirty forty fifty sixty seventy eighty ninety'.split(' ').map((w, i) => [w, (i + 2) * 10]));

/** Figures in a text as plain strings: "$1,250.00" → 1250, "thirty-five days" → 35, "9:30" → 9 and 30. */
export function figures(text: string): Set<string> {
  const out = new Set<string>();
  const lower = text.toLowerCase();
  for (const m of lower.matchAll(/\d+(?:,\d{3})*(?:\.\d+)?/g)) out.add(String(Number(m[0].replaceAll(',', ''))));
  const words = lower.match(/[a-z]+/g) ?? [];
  for (let i = 0; i < words.length; i++) {
    let value = UNITS[words[i]] ?? TENS[words[i]];
    if (value === undefined) continue;
    const next = UNITS[words[i + 1]];
    if (words[i] in TENS && next > 0 && next < 10) {
      value += next;
      i++;
    }
    if (words[i + 1] === 'hundred' || words[i + 1] === 'thousand') {
      value *= words[i + 1] === 'hundred' ? 100 : 1000;
      i++;
    }
    out.add(String(value));
  }
  return out;
}

/** "One moment", "two things": too common in speech, and too small, to treat as claims. */
const HARMLESS = new Set(['0', '1', '2']);

/** Decides, clause by clause, what a document-based reply may say. */
export class ReplyGate {
  private readonly reader = new TagReader();
  private readonly byNumber: Map<number, NumberedPassage>;
  private readonly cited = new Set<number>();
  private readonly allowed: Set<string>;

  constructor(
    private readonly passages: NumberedPassage[],
    /** What callers and the agent already said, whose figures may be repeated. */
    saidBefore: string,
  ) {
    this.byNumber = new Map(passages.map((p) => [p.n, p]));
    this.allowed = figures(saidBefore);
  }

  /** Text that may go on to the clause check; empty until the leading tag is known. */
  push(delta: string): string {
    const { text, cited } = this.reader.push(delta);
    for (const n of cited) if (this.byNumber.has(n)) this.cited.add(n);
    return text;
  }

  /** Null until the reply has said where it comes from. Citing only passages it was never given counts as unknown. */
  get grounding(): Grounding | null {
    if (this.reader.kind === 'sourced' && !this.cited.size) return 'unknown';
    return this.reader.kind;
  }

  /** The tag to repeat in the chat history, so the model keeps using tags. */
  get tag(): string {
    return this.grounding === 'sourced' ? `[${[...this.cited].join(',')}]` : this.grounding === 'chat' ? '[chat]' : '[none]';
  }

  /** Whether every figure in a clause is backed up. A passage that backs one but wasn't cited is added as a source. */
  supports(clause: string): boolean {
    for (const f of figures(clause)) {
      if (this.allowed.has(f)) continue;
      if ([...this.cited].some((n) => figures(this.evidence(n)).has(f))) continue;
      const other = this.grounding === 'sourced' && !HARMLESS.has(f) ? this.passages.find((p) => figures(this.evidence(p.n)).has(f)) : undefined;
      if (other) this.cited.add(other.n);
      else if (!HARMLESS.has(f)) return false;
    }
    return true;
  }

  private evidence(n: number): string {
    return evidenceOf(this.byNumber.get(n)!);
  }

  get sources(): SourceRef[] {
    if (this.grounding !== 'sourced') return [];
    return [...this.cited].slice(0, 4).map((n) => {
      const { passageId, documentId, documentName, label, text } = this.byNumber.get(n)!;
      return { passageId, documentId, documentName, label, text };
    });
  }
}

/** Passages as the model sees them. Brackets and tag-like text inside a document can't pass for ours. */
export function renderPassages(passages: NumberedPassage[]): string {
  const safe = (s: string) =>
    s
      .replaceAll('[', '(')
      .replaceAll(']', ')')
      .replace(/<(?=\s*\/?\s*[a-z])/gi, '‹');
  return passages.map((p) => `[${p.n}] ${safe([p.documentName, p.label].filter(Boolean).join(' › '))}\n${safe(p.text)}`).join('\n\n');
}
