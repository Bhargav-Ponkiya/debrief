/**
 * Splits streamed LLM text into speakable chunks. The first chunk is released as early as
 * a natural pause allows (a clause of six or more words), so the agent starts talking before
 * the model finishes; later chunks are whole sentences, which keeps prosody natural.
 */
const SENTENCE_END = /[.!?…]["')\]]?(?=\s|$)/g;
const CLAUSE_END = /[,;:—–](?=\s)/g;
const MIN_FIRST_CLAUSE_WORDS = 6;

/** Removes things that should never be read aloud. */
export function toSpeakable(text: string): string {
  return text
    .replace(/\*\*?|__|`+|^#+\s*|^\s*[-•]\s+/gm, '')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/\s+/g, ' ');
}

export class TextChunker {
  private buffer = '';
  private emittedFirst = false;

  push(delta: string): string[] {
    this.buffer += delta;
    const out: string[] = [];
    for (;;) {
      const cut = this.findCut();
      if (cut < 0) break;
      const chunk = toSpeakable(this.buffer.slice(0, cut)).trim();
      this.buffer = this.buffer.slice(cut);
      if (chunk) {
        out.push(chunk);
        this.emittedFirst = true;
      }
    }
    return out;
  }

  /** Whatever is left once the model has finished. */
  end(): string | null {
    const rest = toSpeakable(this.buffer).trim();
    this.buffer = '';
    return rest || null;
  }

  private findCut(): number {
    const sentence = this.sentenceCut();
    // Before anything has been spoken, take the earliest natural pause, clause or sentence.
    if (!this.emittedFirst) {
      const clause = this.clauseCut();
      if (clause >= 0 && (sentence < 0 || clause < sentence)) return clause;
    }
    return sentence;
  }

  private sentenceCut(): number {
    SENTENCE_END.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = SENTENCE_END.exec(this.buffer))) {
      const end = m.index + m[0].length;
      // Need the following whitespace to know the sentence really ended ("3.5", "Mr." or a list number, mid-stream).
      if (end < this.buffer.length) {
        const before = this.buffer.slice(Math.max(0, m.index - 3), m.index + 1);
        if (/\b(Mr|Mrs|Ms|Dr|St|vs)\.$/i.test(before) || /^\s*\d+\.$/.test(this.buffer.slice(0, m.index + 1))) continue;
        return end;
      }
    }
    return -1;
  }

  private clauseCut(): number {
    CLAUSE_END.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = CLAUSE_END.exec(this.buffer))) {
      const end = m.index + m[0].length;
      if (this.buffer.slice(0, end).trim().split(/\s+/).length >= MIN_FIRST_CLAUSE_WORDS) return end;
    }
    return -1;
  }
}

const BACKCHANNEL = new Set([
  'yeah',
  'yes',
  'yep',
  'yup',
  'ok',
  'okay',
  'uh-huh',
  'uh',
  'huh',
  'um',
  'umm',
  'hmm',
  'mm',
  'mhm',
  'mm-hmm',
  'right',
  'sure',
  'alright',
  'cool',
  'got',
  'it',
  'i',
  'see',
  'oh',
  'ah',
  'great',
  'thanks',
  'fine',
]);

/** Hums and fillers in any spelling: "mhmm", "mm-hmm", "uh-huh", "hmmm", "ahh". */
const HUM = /^(m+h*m*|m+-?h+m+|h+m+|u+h*-?h+u+h+|u+h+|u+m+|a+h+|o+h+)$/;

/** "yeah", "okay got it", "mm-hmm": listener noises that shouldn't interrupt the agent. */
export function isBackchannel(transcript: string): boolean {
  const words = transcript
    .toLowerCase()
    .replace(/[^a-z\s-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  return words.length > 0 && words.length <= 3 && words.every((w) => BACKCHANNEL.has(w) || HUM.test(w));
}

/** Enough real words to treat as the customer taking the floor. */
export function isSubstantive(transcript: string): boolean {
  const words = transcript
    .trim()
    .split(/\s+/)
    .filter((w) => /[a-z0-9]{2,}/i.test(w));
  return words.length >= 1 && !isBackchannel(transcript);
}

export function normalizeForCompare(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
