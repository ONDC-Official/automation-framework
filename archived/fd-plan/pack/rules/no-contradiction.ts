// A value already established in the application must not be contradicted later.
// Two places the journey establishes values: the quote (terms), and the completed KYC (the party).
import type { Rule, Ctx, Hit } from './types';
import { amount } from './types';

const IDENTITY_FIELDS = ['name', 'dateOfBirth'];          // what a completed KYC covers about a party

function termsVsQuote({ body, state }: Ctx): Hit | null {
  const m = body?.message, q = state.quote, t = m?.depositTerms;
  if (!m || !q) return null;
  if (m.quoteId && m.quoteId !== q.quoteId) return { finding: 'l2.contradiction', fieldPath: '/message/quoteId', detail: `quoteId ${m.quoteId} is not the application's quote ${q.quoteId}` };
  if (!t) return null;
  if (t.principal && amount(t.principal) !== amount(q.requestedAmount)) return { finding: 'l2.contradiction', fieldPath: '/message/depositTerms/principal', detail: 'principal differs from the quoted amount' };
  if (t.tenure && (t.tenure.duration !== q.tenure?.duration || t.tenure.unit !== q.tenure?.unit)) return { finding: 'l2.contradiction', fieldPath: '/message/depositTerms/tenure', detail: 'tenure differs from the quote' };
  if (t.payoutFrequency && t.payoutFrequency !== q.payoutFrequency) return { finding: 'l2.contradiction', fieldPath: '/message/depositTerms/payoutFrequency', detail: 'payout frequency differs from the quote' };
  return null;
}
function partyVsKyc({ body, state }: Ctx): Hit | null {
  const parties = body?.message?.parties || [], covered = state.kycCovered || [];
  for (let i = 0; i < parties.length; i++) {
    const was = covered.find((p: any) => p.partyId === parties[i].partyId);
    if (!was) continue;
    for (const f of IDENTITY_FIELDS) if (parties[i][f] !== undefined && was[f] !== undefined && parties[i][f] !== was[f])
      return { finding: 'l2.contradiction', fieldPath: `/message/parties/${i}/${f}`, detail: `${f} differs from the value the completed KYC covers` };
  }
  return null;
}

const quote = { quoteId: 'Q-1', requestedAmount: { amount: '100000.00', currency: 'INR', minorUnits: 2 }, tenure: { duration: 12, unit: 'MONTH' }, payoutFrequency: 'CUMULATIVE' };
const terms = { principal: { amount: '100000.00', currency: 'INR', minorUnits: 2 }, tenure: { duration: 12, unit: 'MONTH' }, payoutFrequency: 'CUMULATIVE' };
const now = new Date('2026-12-01T10:00:00+05:30');

export const rule: Rule = {
  id: 'no-contradiction',
  finding: 'l2.contradiction',             // FD-PROTOCOL-0012 DATA_MISMATCH_WITHIN_APPLICATION
  appliesTo: ['application.confirm', 'party.submit'],
  runsOn: 'issuer-mock',
  source: 'spec: FD-PROTOCOL-0012 "a supplied value contradicts a value already established earlier in the same application; fieldPath names it"; guide: Confirm Application: "then depositTerms field by field"',
  check(c) { return c.action === 'party.submit' ? partyVsKyc(c) : termsVsQuote(c); },
  cases: [
    { name: 'confirm with the quoted terms passes', expect: null, ctx: { action: 'application.confirm', body: { message: { quoteId: 'Q-1', depositTerms: terms } }, state: { quote }, now } },
    { name: 'confirm with another tenure fails', expect: 'l2.contradiction', ctx: { action: 'application.confirm', body: { message: { quoteId: 'Q-1', depositTerms: { ...terms, tenure: { duration: 24, unit: 'MONTH' } } } }, state: { quote }, now } },
    { name: 'confirm naming another quote fails', expect: 'l2.contradiction', ctx: { action: 'application.confirm', body: { message: { quoteId: 'Q-9', depositTerms: terms } }, state: { quote }, now } },
    { name: 'party re-sent with the KYC values passes', expect: null, ctx: { action: 'party.submit', body: { message: { parties: [{ partyId: 'P-1', name: 'Asha Rao', dateOfBirth: '1990-04-01' }] } }, state: { kycCovered: [{ partyId: 'P-1', name: 'Asha Rao', dateOfBirth: '1990-04-01' }] }, now } },
    { name: 'party with another dateOfBirth fails', expect: 'l2.contradiction', ctx: { action: 'party.submit', body: { message: { parties: [{ partyId: 'P-1', name: 'Asha Rao', dateOfBirth: '1991-04-01' }] } }, state: { kycCovered: [{ partyId: 'P-1', name: 'Asha Rao', dateOfBirth: '1990-04-01' }] }, now } },
  ],
};
