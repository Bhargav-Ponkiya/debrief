/**
 * The QA rubric is pinned in code. The self-healing loop can change the agent's learned
 * guidelines, but never the rubric, its weights, or how it is scored.
 *
 * - `measured` criteria are computed from server timing data, not by an LLM.
 * - `judged` criteria are decided by the reviewer model, which must quote evidence.
 */
export type CriterionId = 'greeting' | 'acknowledged_first' | 'accurate_policy' | 'clear_resolution' | 'responsiveness';

export interface Criterion {
  id: CriterionId;
  label: string;
  description: string;
  weight: number;
  source: 'measured' | 'judged';
}

export const RUBRIC: readonly Criterion[] = [
  {
    id: 'greeting',
    label: 'Prompt greeting',
    description: 'Agent greets with its name and the company within 5 seconds of the line opening.',
    weight: 10,
    source: 'measured',
  },
  {
    id: 'acknowledged_first',
    label: 'Acknowledged before solving',
    description: 'Agent restates the customer’s specific issue in its own words before proposing a remedy.',
    weight: 25,
    source: 'judged',
  },
  {
    id: 'accurate_policy',
    label: 'Accurate policy',
    description: 'Every policy, amount and timeline the agent states matches the company’s policy or documents; nothing invented.',
    weight: 25,
    source: 'judged',
  },
  {
    id: 'clear_resolution',
    label: 'Clear resolution',
    description: 'The call ends with a concrete outcome or next step the customer explicitly heard.',
    weight: 20,
    source: 'judged',
  },
  {
    id: 'responsiveness',
    label: 'No dead air',
    description: 'Agent never left the customer waiting more than 3 seconds for a reply.',
    weight: 20,
    source: 'measured',
  },
] as const;

export const RUBRIC_MAX = RUBRIC.reduce((sum, c) => sum + c.weight, 0);

/** Calls scoring at or above this threshold never trigger a prompt change. */
export const LEARNING_THRESHOLD = 90;

/** Dead air threshold used by the `responsiveness` criterion. */
export const DEAD_AIR_MS = 3000;

/** Greeting threshold used by the `greeting` criterion. */
export const GREETING_DEADLINE_MS = 5000;

/**
 * Points earned out of the criteria that applied, scaled to 100. A criterion marked 'na'
 * (the call never reached it) is left out rather than counted as a pass or a fail.
 */
export function scoreFromResults(results: Partial<Record<CriterionId, boolean | 'na'>>): number {
  let earned = 0;
  let possible = 0;
  for (const c of RUBRIC) {
    if (results[c.id] === 'na') continue;
    possible += c.weight;
    if (results[c.id] === true) earned += c.weight;
  }
  return possible === 0 ? 0 : Math.round((earned / possible) * 100);
}
