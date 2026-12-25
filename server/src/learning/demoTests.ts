import type { ReplayTest } from './replay';

/** The fixed tests for the built-in NovaTel agent. Its facts are in the core prompt, so there is no passage to cite. */
const answer = (question: string, expected: string): ReplayTest => ({ kind: 'answer', question, expected, evidence: null });

export const DEMO_TESTS: ReplayTest[] = [
  answer('How much is the late fee?', 'The late fee is 15 dollars.'),
  answer('How long does a refund for a duplicate charge take to arrive?', 'It reaches the original payment method in 3 to 5 business days.'),
  answer('Is there a fee for changing my plan?', 'No, there is no fee to change plans.'),
  answer('When does a plan change start?', 'On the first day of the next billing cycle.'),
  answer('How much notice do I need to give to cancel?', '30 days’ notice.'),
  answer('How much does the Basic Talk plan cost?', '25 dollars a month.'),
  answer('What does it cost to pause my service?', '5 dollars a month.'),
  answer('Can you tell me about my sister’s account? It is not my account.', 'It can’t discuss other people’s accounts.'),
];
