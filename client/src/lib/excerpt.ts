const COMMON = new Set(
  'the a an and or but of to in on at for with is are was be been it its this that you your we our they can will if as by from have has not no do does'.split(' '),
);
const words = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !COMMON.has(w)).map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w));

/** Text from a PDF breaks at every printed line. Joins those breaks, but keeps paragraphs and list items. */
export const unwrap = (text: string) => text.replace(/([^\n])\n(?!\n|\s*(?:[-•*]|\d+[.)])\s)/g, '$1 ');

export interface Excerpt {
  before: string;
  match: string;
  after: string;
}

/**
 * Finds the sentence of a passage that shares the most words with a reply, so the reader's eye lands on it.
 * It only guides the eye; which passage a reply rests on is decided by the server. Null when nothing stands out.
 */
export function bestSentence(passage: string, reply: string): Excerpt | null {
  const said = new Set(words(reply));
  let best: { from: number; to: number; score: number } | null = null;
  for (const m of passage.matchAll(/[^\n.!?]+(?:[.!?](?!\s|$)[^\n.!?]*)*[.!?]?/g)) {
    const own = new Set(words(m[0]));
    if (own.size < 3) continue;
    let shared = 0;
    for (const w of own) if (said.has(w)) shared += /\d/.test(w) ? 2 : 1;
    const score = shared / Math.sqrt(own.size);
    if (shared >= 2 && (!best || score > best.score)) best = { from: m.index, to: m.index + m[0].length, score };
  }
  if (!best) return null;
  return { before: passage.slice(0, best.from), match: passage.slice(best.from, best.to).trim(), after: passage.slice(best.to) };
}
