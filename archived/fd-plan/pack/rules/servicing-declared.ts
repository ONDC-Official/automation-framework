// A servicing request type outside the issuer's declaration is refused.
import type { Rule } from './types';

const now = new Date('2026-12-01T10:00:00+05:30');
const req = (requestType: string) => ({ message: { servicingRequest: { depositId: 'D-1', requestType } } });

export const rule: Rule = {
  id: 'servicing-declared',
  finding: 'l2.servicingUndeclared',       // FD-PARTICIPANT-0003 SERVICING_ACTION_NOT_DECLARED
  appliesTo: ['servicing.request.create', 'servicing.request.preview'],
  runsOn: 'issuer-mock',
  source: 'spec: FD-PARTICIPANT-0003 "the action is outside the callee\'s declared capability"; guide: Capability Declaration › The enforcement rule',
  check({ body, state }) {
    const t = body?.message?.servicingRequest?.requestType ?? body?.message?.requestType;
    const declared = state.declared?.servicingActionsSupported || [];
    return !t || declared.includes(t) ? null : { finding: this.finding, detail: `${t} is not in servicingActionsSupported` };
  },
  cases: [
    { name: 'declared type passes', expect: null, ctx: { action: 'servicing.request.create', body: req('NOMINEE_UPDATE'), state: { declared: { servicingActionsSupported: ['NOMINEE_UPDATE'] } }, now } },
    { name: 'undeclared type fails', expect: 'l2.servicingUndeclared', ctx: { action: 'servicing.request.create', body: req('PREMATURE_FULL_WITHDRAWAL'), state: { declared: { servicingActionsSupported: ['NOMINEE_UPDATE'] } }, now } },
    { name: 'preview of an undeclared type fails', expect: 'l2.servicingUndeclared', ctx: { action: 'servicing.request.preview', body: { message: { requestType: 'PREMATURE_FULL_WITHDRAWAL' } }, state: { declared: { servicingActionsSupported: [] } }, now } },
  ],
};
