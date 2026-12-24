import { describe, expect, it } from 'vitest';
import type { CallDetailDto } from '@debrief/shared';
import { repliesOf } from '../results/replies';
import { toUrl } from './documents';
import { bestSentence, unwrap } from './excerpt';

const REPAIRS = 'A basic service costs $45 and includes a safety check. A full service costs $120 and adds wheel truing. Most repairs take 3 days.';

describe('bestSentence', () => {
  it('points at the sentence the reply rests on and keeps the rest', () => {
    const hit = bestSentence(REPAIRS, 'A full service is $120, with wheel truing.')!;
    expect(hit.match).toBe('A full service costs $120 and adds wheel truing.');
    expect(hit.before).toContain('A basic service costs $45');
    expect(hit.after).toContain('Most repairs take 3 days.');
  });
  it('does not cut a sentence at a decimal point', () => {
    expect(bestSentence('It weighs 17.4 kg and has 9 gears. It is blue.', 'It weighs 17.4 kg, with 9 gears.')!.match).toBe('It weighs 17.4 kg and has 9 gears.');
  });
  it('points at nothing when no sentence stands out', () => {
    expect(bestSentence(REPAIRS, 'Hello there!')).toBeNull();
  });
});

describe('unwrap', () => {
  it('joins printed lines but keeps paragraphs and lists', () => {
    expect(unwrap('A full service costs\n$120.\n\nWe offer:\n- rentals\n- repairs')).toBe('A full service costs $120.\n\nWe offer:\n- rentals\n- repairs');
  });
});

describe('toUrl', () => {
  it('adds a missing scheme and refuses what is not a web address', () => {
    expect(toUrl('example.com/faq')).toBe('https://example.com/faq');
    expect(toUrl('javascript:alert(1)')).toBeNull();
    expect(toUrl('our returns policy')).toBeNull();
    expect(toUrl('localhost')).toBeNull();
  });
});

describe('repliesOf', () => {
  it('gives each reply its question, timing and what the reviewer flagged', () => {
    const turn = (index: number, speaker: 'agent' | 'customer', text: string) => ({ index, speaker, text, atMs: index * 5000 });
    const metric = { turnIndex: 1, endOfTurnMs: 1, llmMs: 1, ttsMs: 1, totalMs: 3, speculative: false };
    const call = {
      turns: [turn(0, 'agent', 'Hello.'), turn(1, 'customer', 'How much is it?'), turn(2, 'agent', 'It’s $120.')],
      metrics: [metric],
      scorecard: { moments: [{ atMs: 0, severity: 'low', note: 'Too short.', quote: 'It’s $120' }] },
    } as unknown as CallDetailDto;
    const [greeting, answer] = repliesOf(call);
    expect(greeting).toMatchObject({ asked: [], moments: [] });
    expect(answer.asked.map((t) => t.text)).toEqual(['How much is it?']);
    expect(answer.metrics).toBe(metric);
    expect(answer.moments).toHaveLength(1);
  });
});
