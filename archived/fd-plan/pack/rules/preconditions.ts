// The two x-fd-precondition texts in the spec, written as code. The spec states them only in words:
//   eligibility.check: "A GRANTED Consent with purpose ELIGIBILITY_CHECK naming this issuer."
//   kyc.status.read:   "A GRANTED Consent with purpose KYC or ELIGIBILITY_CHECK naming this issuer."
// A self-check fails if the spec gains, loses or rewords an x-fd-precondition.
import type { Rule } from './types';

export const PRECONDITIONS: Record<string, { text: string; purposes: string[] }> = {
  'eligibility.check': { text: 'A GRANTED Consent with purpose ELIGIBILITY_CHECK naming this issuer.', purposes: ['ELIGIBILITY_CHECK'] },
  'kyc.status.read':   { text: 'A GRANTED Consent with purpose KYC or ELIGIBILITY_CHECK naming this issuer.', purposes: ['KYC', 'ELIGIBILITY_CHECK'] },
};

const granted = (purpose: string) => ({ consentId: 'C-1', grantedTo: 'mock-issuer.fd.workbench.example', purpose, state: 'GRANTED', validUntil: '2027-01-01T00:00:00+05:30' });
const now = new Date('2026-12-01T10:00:00+05:30'), self = 'mock-issuer.fd.workbench.example';

export const rule: Rule = {
  id: 'preconditions',
  finding: 'l2.precondition',              // class CONSENT, reason CONSENT_ABSENT_OR_EXPIRED
  appliesTo: Object.keys(PRECONDITIONS),
  runsOn: 'issuer-mock',
  source: 'spec: x-fd-precondition on eligibility.check and kyc.status.read; guide: Errors and Action Required › CONSENT: absent, expired, withdrawn, insufficient scope',
  check({ action, state, now }) {
    const p = PRECONDITIONS[action];
    const ok = (state.consents || []).some((c: any) => c.state === 'GRANTED' && c.grantedTo === state.self && p.purposes.includes(c.purpose)
      && (!c.validUntil || Date.parse(c.validUntil) >= now.getTime()));
    return ok ? null : { finding: this.finding, detail: `${action} needs: ${p.text}` };
  },
  cases: [
    { name: 'eligibility with ELIGIBILITY_CHECK consent passes', expect: null, ctx: { action: 'eligibility.check', body: {}, state: { self, consents: [granted('ELIGIBILITY_CHECK')] }, now } },
    { name: 'eligibility with only a DEPOSIT_BOOKING consent fails', expect: 'l2.precondition', ctx: { action: 'eligibility.check', body: {}, state: { self, consents: [granted('DEPOSIT_BOOKING')] }, now } },
    { name: 'eligibility after withdrawal fails', expect: 'l2.precondition', ctx: { action: 'eligibility.check', body: {}, state: { self, consents: [{ ...granted('ELIGIBILITY_CHECK'), state: 'WITHDRAWN' }] }, now } },
    { name: 'consent naming another issuer fails', expect: 'l2.precondition', ctx: { action: 'kyc.status.read', body: {}, state: { self, consents: [{ ...granted('KYC'), grantedTo: 'other-bank.example' }] }, now } },
    { name: 'kyc.status.read with a KYC consent passes', expect: null, ctx: { action: 'kyc.status.read', body: {}, state: { self, consents: [granted('KYC')] }, now } },
    { name: 'kyc.status.read with an ELIGIBILITY_CHECK consent passes', expect: null, ctx: { action: 'kyc.status.read', body: {}, state: { self, consents: [granted('ELIGIBILITY_CHECK')] }, now } },
    { name: 'an expired consent fails', expect: 'l2.precondition', ctx: { action: 'kyc.status.read', body: {}, state: { self, consents: [{ ...granted('KYC'), validUntil: '2026-11-30T00:00:00+05:30' }] }, now } },
  ],
};
