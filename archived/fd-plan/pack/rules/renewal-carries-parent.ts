// Issuer under test: a RENEWED event must name the new deposit and point back to the matured one.
import type { Rule } from './types';

const now = new Date('2027-12-01T10:00:00+05:30');
const ev = (renewal: any) => ({ message: { event: { eventId: 'E-1', depositId: 'D-1', eventType: 'RENEWED', eventDate: '2027-12-01', renewal } } });

export const rule: Rule = {
  id: 'renewal-carries-parent',
  finding: 'l2.renewalParent',
  appliesTo: ['on_lifecycle_event'],
  runsOn: 'investor-mock',
  source: 'guide: On Lifecycle Event: "RENEWED must state ... the new depositId with parentDepositId set to the matured deposit"',
  check({ body }) {
    const e = body?.message?.event;
    if (!e || e.eventType !== 'RENEWED') return null;
    const r = e.renewal || {};
    if (!r.newDepositId) return { finding: this.finding, fieldPath: '/message/event/renewal/newDepositId', detail: 'RENEWED without the new depositId' };
    if (r.parentDepositId !== e.depositId) return { finding: this.finding, fieldPath: '/message/event/renewal/parentDepositId', detail: `parentDepositId ${r.parentDepositId} is not the matured deposit ${e.depositId}` };
    return null;
  },
  cases: [
    { name: 'renewal naming both deposits passes', expect: null, ctx: { action: 'on_lifecycle_event', body: ev({ newDepositId: 'D-2', parentDepositId: 'D-1' }), state: {}, now } },
    { name: 'renewal without the parent fails', expect: 'l2.renewalParent', ctx: { action: 'on_lifecycle_event', body: ev({ newDepositId: 'D-2' }), state: {}, now } },
    { name: 'renewal without a new deposit fails', expect: 'l2.renewalParent', ctx: { action: 'on_lifecycle_event', body: ev({ parentDepositId: 'D-1' }), state: {}, now } },
  ],
};
