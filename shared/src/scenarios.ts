/**
 * Demo scenarios. The suggested lines on the landing page and the fictional account
 * facts in the agent's prompt come from this one file, so they can never disagree.
 */
export interface Scenario {
  id: 'billing_dispute' | 'plan_change' | 'late_fee';
  title: string;
  summary: string;
  lines: string[];
}

export const SCENARIOS: readonly Scenario[] = [
  {
    id: 'billing_dispute',
    title: 'Billing dispute',
    summary: 'You were charged twice this month.',
    lines: ['Hi, I was charged $47.99 twice this month.', 'Both charges were on the 15th. My account number is 12345.', 'Great, thanks — that’s everything.'],
  },
  {
    id: 'plan_change',
    title: 'Plan change',
    summary: 'Your bill is too high; you want something cheaper.',
    lines: [
      'My bill is too expensive. Can I switch to a cheaper plan?',
      'I mostly make calls and do a little browsing. My account number is 24680.',
      'Okay, let’s do the $25 plan.',
    ],
  },
  {
    id: 'late_fee',
    title: 'Late-fee refund',
    summary: 'You want a $15 late fee refunded.',
    lines: ['I got a $15 late fee and I’d like it refunded.', 'I’ve never paid late before. Account 55512.', 'Perfect, thank you. Bye!'],
  },
] as const;

/** Fictional account data the agent may "look up". Kept tiny and deterministic. */
export const DEMO_ACCOUNTS = [
  {
    accountNumber: '12345',
    name: 'Jordan Lee',
    plan: 'Unlimited Plus, $65/month',
    note: 'Two identical charges of $47.99 on the 15th of this month (one is a duplicate). Clean payment history.',
  },
  {
    accountNumber: '55512',
    name: 'Sam Patel',
    plan: 'Essentials, $40/month',
    note: 'One $15 late fee this month. No other late payments in the last 12 months.',
  },
  {
    accountNumber: '24680',
    name: 'Alex Kim',
    plan: 'Family Share, $90/month',
    note: 'Two late payments in the last 12 months. Paid in full this month.',
  },
] as const;

export const PLANS = [
  { name: 'Basic Talk', price: 25, description: 'Unlimited calls and texts, 5 GB data' },
  { name: 'Essentials', price: 40, description: 'Unlimited calls and texts, 25 GB data' },
  { name: 'Unlimited Plus', price: 65, description: 'Unlimited everything, hotspot included' },
  { name: 'Family Share', price: 90, description: 'Up to four lines, 100 GB shared' },
] as const;
