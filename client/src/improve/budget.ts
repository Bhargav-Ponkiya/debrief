import type { ReplayBudget } from '@debrief/shared';

export function budgetLine(b: ReplayBudget): string {
  const at = new Date(b.resetsAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (b.reached === 'owner') return `You’ve used today’s ${b.perDay} test runs. You get new ones at ${at}.`;
  if (b.reached === 'everyone') return `Today’s test runs, which all visitors share, are used up. There are new ones at ${at}.`;
  return `${b.left} of ${b.perDay} test runs left today.`;
}
