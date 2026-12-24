import { describe, expect, it } from 'vitest';
import { ERROR_CODES, ERROR_INFO, RUBRIC, RUBRIC_MAX, isErrorCode, isUuid, median, percentile, scoreFromResults } from '../src';

describe('rubric', () => {
  it('weights add up to 100', () => expect(RUBRIC_MAX).toBe(100));
  it('scores only passed criteria', () => {
    expect(scoreFromResults({ greeting: true, responsiveness: true })).toBe(30);
    expect(scoreFromResults(Object.fromEntries(RUBRIC.map((c) => [c.id, true])))).toBe(100);
    expect(scoreFromResults({})).toBe(0);
  });
  it('leaves non-applicable criteria out of the total', () => {
    // greeting 10 + responsiveness 20 + acknowledged 25 + policy 25 earned; clear_resolution (20) n/a → 80/80
    expect(scoreFromResults({ greeting: true, responsiveness: true, acknowledged_first: true, accurate_policy: true, clear_resolution: 'na' })).toBe(100);
    expect(scoreFromResults({ greeting: true, responsiveness: true, acknowledged_first: false, accurate_policy: true, clear_resolution: 'na' })).toBe(69);
  });
});

describe('error catalogue', () => {
  it('has human copy and a next step for every code', () => {
    for (const code of ERROR_CODES) {
      expect(ERROR_INFO[code].title.length).toBeGreaterThan(5);
      expect(ERROR_INFO[code].next.length).toBeGreaterThan(5);
    }
  });
  it('recognises codes', () => {
    expect(isErrorCode('LLM_QUOTA')).toBe(true);
    expect(isErrorCode('nope')).toBe(false);
  });
});

describe('stats', () => {
  it('median', () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(3);
  });
  it('nearest-rank percentile', () => {
    const xs = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000];
    expect(percentile(xs, 90)).toBe(900);
    expect(percentile(xs, 50)).toBe(500);
    expect(percentile([], 90)).toBeNull();
  });
  it('uuid check', () => {
    expect(isUuid('3bf93aab-92af-483f-afd0-9f13b4d0d79d')).toBe(true);
    expect(isUuid('../etc/passwd')).toBe(false);
  });
});
