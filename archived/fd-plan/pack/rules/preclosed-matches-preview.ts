// Issuer under test: a premature closure pays what the preview promised.
import type { Rule } from './types';
import { amount } from './types';

const preview = { requestType: 'PREMATURE_FULL_WITHDRAWAL', closurePreview: { netPayable: { amount: '99100.00', currency: 'INR', minorUnits: 2 } } };
const ev = (net: string) => ({ message: { event: { eventId: 'E-2', depositId: 'D-1', eventType: 'PRECLOSED', eventDate: '2026-12-01', closure: { closureType: 'PREMATURE', closureDate: '2026-12-01', netAmountCredited: { amount: net, currency: 'INR', minorUnits: 2 } } } } });
const now = new Date('2026-12-01T11:00:00+05:30');

export const rule: Rule = {
  id: 'preclosed-matches-preview',
  finding: 'l2.closureAmount',
  appliesTo: ['on_lifecycle_event'],
  runsOn: 'investor-mock',
  source: 'guide: Preview Servicing Request: the investor is entitled to see the figures first; ours (tool block SVC_PRECLOSED): payout equals the preview',
  check({ body, state }) {
    const e = body?.message?.event;
    if (!e || e.eventType !== 'PRECLOSED') return null;
    const p = state.previews?.[e.depositId]?.closurePreview;
    if (!p || !e.closure) return null;
    return amount(e.closure.netAmountCredited) === amount(p.netPayable) ? null
      : { finding: this.finding, fieldPath: '/message/event/closure/netAmountCredited', detail: `credited ${e.closure.netAmountCredited?.amount}, preview promised ${p.netPayable?.amount}` };
  },
  cases: [
    { name: 'credited as previewed passes', expect: null, ctx: { action: 'on_lifecycle_event', body: ev('99100.00'), state: { previews: { 'D-1': preview } }, now } },
    { name: 'credited less than previewed fails', expect: 'l2.closureAmount', ctx: { action: 'on_lifecycle_event', body: ev('98000.00'), state: { previews: { 'D-1': preview } }, now } },
  ],
};
