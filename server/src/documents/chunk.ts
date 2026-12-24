/** Splits sections into passages small enough to show next to a reply and precise enough to cite. */
import { cleanText, type Section } from './extract';

export interface Chunk {
  label: string | null;
  text: string;
}

const TARGET = 700;
const MAX = 1000;

/** Longest pieces first by paragraph, then line, then sentence, then a hard cut. */
function pieces(text: string): string[] {
  if (text.length <= MAX) return [text];
  for (const splitter of [/\n\n+/, /\n/, /(?<=[.!?])\s+/]) {
    const parts = text.split(splitter).filter((p) => p.trim());
    if (parts.length > 1) return parts.flatMap(pieces);
  }
  const out: string[] = [];
  for (let rest = text; rest;) {
    const space = rest.length > MAX ? rest.lastIndexOf(' ', MAX) : -1;
    const cut = rest.length <= MAX ? rest.length : space > TARGET / 2 ? space : MAX;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  return out;
}

export function chunkSections(sections: Section[]): Chunk[] {
  const out: Chunk[] = [];
  for (const s of sections) {
    const label = s.label ? cleanText(s.label) : null;
    let current = '';
    const flush = () => {
      if (/[\p{L}\p{N}]/u.test(current)) out.push({ label, text: current.trim() });
      current = '';
    };
    for (const piece of pieces(cleanText(s.text)).flatMap((p) => (p.length > TARGET ? [p] : p.split(/\n\n+/)))) {
      if (current && current.length + piece.length + 2 > TARGET) flush();
      current += (current ? '\n\n' : '') + piece;
    }
    flush();
  }
  return out;
}
