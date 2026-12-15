// Issuer under test: the booked deposit must carry the quoted terms and the amount actually paid.
import type { Rule, Hit } from './types';
import { amount } from './types';

const quote = { quoteId: 'Q-1', interestRate: { value: '7.25', basis: 'ANNUAL' }, tenure: { duration: 12, unit: 'MONTH' } };
const payment = { paymentInstructionId: 'PI-1', amount: { amount: '100000.00', currency: 'INR', minorUnits: 2 }, state: 'REALISED' };
const deposit = { depositId: 'D-1', quoteId: 'Q-1', rate: { value: '7.25', basis: 'ANNUAL' }, tenure: { duration: 12, unit: 'MONTH' }, principal: { amount: '100000.00', currency: 'INR', minorUnits: 2 } };
const now = new Date('2026-12-02T10:00:00+05:30');
const msg = (d: any) => ({ message: { deposit: d } });

export const rule: Rule = {
  id: 'booked-matches-quote',
  finding: 'l2.bookedRate',
  appliesTo: ['on_deposit_booked'],
  runsOn: 'investor-mock',
  source: 'guide: Confirm Application: "the confirmed terms must equal the quote ... quoteId is recorded on the booked deposit"; ours (plan › L2 when an issuer is tested): booked at the quoted rate, principal equals the amount paid',
  check({ body, state }) {
    const d = body?.message?.deposit, q = state.quote, p = state.payment;
    if (!d) return null;
    const hit = (finding: string, fieldPath: string, detail: string): Hit => ({ finding, fieldPath, detail });
    if (q && d.quoteId && d.quoteId !== q.quoteId) return hit('l2.bookedRate', '/message/deposit/quoteId', `booked against ${d.quoteId}, not the confirmed quote ${q.quoteId}`);
    if (q && Number(d.rate?.value) !== Number(q.interestRate?.value)) return hit('l2.bookedRate', '/message/deposit/rate', `booked at ${d.rate?.value}, quoted ${q.interestRate?.value}`);
    if (q && (d.tenure?.duration !== q.tenure?.duration || d.tenure?.unit !== q.tenure?.unit)) return hit('l2.bookedRate', '/message/deposit/tenure', 'tenure differs from the quote');
    if (p && amount(d.principal) !== amount(p.amount)) return hit('l2.bookedAmount', '/message/deposit/principal', `principal ${d.principal?.amount} is not the amount paid ${p.amount?.amount}`);
    return null;
  },
  cases: [
    { name: 'booked as quoted and paid passes', expect: null, ctx: { action: 'on_deposit_booked', body: msg(deposit), state: { quote, payment }, now } },
    { name: 'booked at another rate fails', expect: 'l2.bookedRate', ctx: { action: 'on_deposit_booked', body: msg({ ...deposit, rate: { value: '7.00', basis: 'ANNUAL' } }), state: { quote, payment }, now } },
    { name: 'principal not the amount paid fails', expect: 'l2.bookedAmount', ctx: { action: 'on_deposit_booked', body: msg({ ...deposit, principal: { amount: '90000.00', currency: 'INR', minorUnits: 2 } }), state: { quote, payment }, now } },
  ],
};
