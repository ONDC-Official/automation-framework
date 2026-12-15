// The echoed quoteDigest must be the termsDigest of the application's current quote.
import type { Rule } from './types';

const quote = { quoteId: 'Q-1', termsDigest: 'sha256:aa11', validTill: '2026-12-01T10:30:00+05:30' };

export const rule: Rule = {
  id: 'confirm-matches-quote',
  finding: 'l2.quoteDigest',               // FD-PRODUCT-0011 QUOTE_DIGEST_MISMATCH
  appliesTo: ['application.confirm', 'payment.instruct'],
  runsOn: 'issuer-mock',
  source: 'guide: Confirm Application › Digest and version: "the digest against the application\'s current quote (FD-PRODUCT-0011)"; spec: payment.instruct message.quoteDigest is required',
  check({ body, state }) {
    const sent = body?.message?.quoteDigest, current = state.quote?.termsDigest;
    if (!current) return null;             // no quote held: the state machine refuses the action first
    return sent === current ? null : { finding: this.finding, fieldPath: '/message/quoteDigest', detail: `digest ${sent} is not the current quote's (${current})` };
  },
  cases: [
    { name: 'current digest passes', expect: null,
      ctx: { action: 'application.confirm', body: { message: { quoteId: 'Q-1', quoteDigest: 'sha256:aa11' } }, state: { quote }, now: new Date('2026-12-01T10:00:00+05:30') } },
    { name: 'digest of other terms fails', expect: 'l2.quoteDigest',
      ctx: { action: 'application.confirm', body: { message: { quoteId: 'Q-1', quoteDigest: 'sha256:ffff' } }, state: { quote }, now: new Date('2026-12-01T10:00:00+05:30') } },
    { name: 'payment.instruct carries the digest too', expect: 'l2.quoteDigest',
      ctx: { action: 'payment.instruct', body: { message: { quoteDigest: 'sha256:0000' } }, state: { quote }, now: new Date('2026-12-01T10:00:00+05:30') } },
  ],
};
