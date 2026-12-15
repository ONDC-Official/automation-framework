// Confirming or paying needs a quote that is still inside validTill.
import type { Rule } from './types';

const quote = { quoteId: 'Q-1', termsDigest: 'sha256:aa11', validTill: '2026-12-01T10:30:00+05:30' };

export const rule: Rule = {
  id: 'quote-not-expired',
  finding: 'l2.quoteExpired',              // FD-PRODUCT-0007 QUOTE_EXPIRED
  appliesTo: ['application.confirm', 'payment.instruct'],
  runsOn: 'issuer-mock',
  source: 'spec: Error.x-fd-error-codes FD-PRODUCT-0007 "the quote is past validTill; re-quote with previousQuoteId; the application is retained"; spec: payment.instruct obliged party A-01 "within quote validity"',
  check({ state, now }) {
    const till = state.quote?.validTill;
    if (!till) return null;
    return now.getTime() <= Date.parse(till) ? null : { finding: this.finding, detail: `quote ${state.quote.quoteId} was valid until ${till}` };
  },
  cases: [
    { name: 'inside validity passes', expect: null,
      ctx: { action: 'application.confirm', body: {}, state: { quote }, now: new Date('2026-12-01T10:29:59+05:30') } },
    { name: 'past validTill fails', expect: 'l2.quoteExpired',
      ctx: { action: 'application.confirm', body: {}, state: { quote }, now: new Date('2026-12-01T10:30:01+05:30') } },
  ],
};
