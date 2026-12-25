import { describe, expect, it } from 'vitest';
import { budgetLine } from './budget';

describe('what is left of the test runs', () => {
  const at = { perDay: 4, resetsAt: '2026-12-26T00:00:00.000Z' };
  it('says how many are left, whose limit is used up, and when it resets', () => {
    expect(budgetLine({ ...at, left: 3, reached: null })).toBe('3 of 4 test runs left today.');
    expect(budgetLine({ ...at, left: 0, reached: 'owner' })).toMatch(/^You’ve used today’s 4 test runs\. You get new ones at \d/);
    expect(budgetLine({ ...at, left: 0, reached: 'everyone' })).toMatch(/all visitors share, are used up/);
  });
});
