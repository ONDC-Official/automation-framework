// DV: complete for what is declared. A declared group or option needs the fields that make it testable.
import type { DvCheck, DvFinding } from './types';
import { arr, isIssuer, groups, caps, bdays } from './types';

/** Webhooks per action group: guide › Getting Started › Investor App › "The eight webhooks: you must implement every one whose action group you declared". */
export const WEBHOOKS_BY_GROUP: Record<string, string[]> = {
  BOOKING: ['on_kyc_status', 'on_deposit_booked', 'on_payment_status', 'on_refund_status', 'on_action_required', 'on_application_state_change'],
  SERVICING: ['on_lifecycle_event'],
  GRIEVANCE: ['on_sla_escalation'],
};

export const checks: DvCheck[] = [
  { id: 'groups-declared', source: 'spec: x-fd-action-groups (a participant declares which groups it supports)',
    run(d) { return groups(d).size ? [] : [{ level: 'error', scope: 'Participant', check: this.id, field: 'actionGroups', message: 'declare at least one action group' }]; } },

  { id: 'investor-booking-lists', source: 'ours (the tool\'s DV): with no KYC method or payment mode, no booking flow can run',
    run(d, sv) {
      if (isIssuer(d) || !groups(d).has('BOOKING')) return [];
      const c = caps(d), out: DvFinding[] = [];
      if (!arr(c.kycMethodsAccepted).filter((v: string) => !sv.reserved.has(v)).length) out.push({ level: 'error', scope: 'Participant', check: this.id, field: 'capabilities.kycMethodsAccepted', message: 'Booking declared but no KYC method' });
      if (!arr(c.paymentModesAccepted).length) out.push({ level: 'error', scope: 'Participant', check: this.id, field: 'capabilities.paymentModesAccepted', message: 'Booking declared but no payment mode' });
      return out;
    } },

  { id: 'webhooks-for-groups', source: 'guide: Getting Started › Investor App › Receiving callbacks and webhooks › The eight webhooks',
    run(d) {
      if (isIssuer(d)) return [];
      const have = new Set(arr(caps(d).webhooksSupported)), out: DvFinding[] = [];
      for (const g of groups(d)) for (const w of WEBHOOKS_BY_GROUP[g] || [])
        if (!have.has(w)) out.push({ level: 'error', scope: 'Participant', check: this.id, field: 'capabilities.webhooksSupported', message: `${g} declared but ${w} is not in webhooksSupported` });
      return out;
    } },

  { id: 'issuer-has-schemes', source: 'ours (the tool\'s DV): a booking issuer with no scheme has nothing to book',
    run(d) { return isIssuer(d) && groups(d).has('BOOKING') && !arr(d.schemes).length ? [{ level: 'error', scope: 'Participant', check: this.id, message: 'Booking declared but no scheme' }] : []; } },

  { id: 'issuer-hosted-kyc', source: 'guide: Initiate KYC: issuer-hosted KYC "remains the default and the only method an issuer must support"',
    run(d) {
      if (!isIssuer(d) || !groups(d).has('BOOKING') || !arr(d.schemes).length) return [];
      return arr(d.schemes).some((s: any) => arr(s.capabilities?.kycMethodsAccepted).includes('ISSUER_HOSTED')) ? []
        : [{ level: 'error', scope: 'Participant', check: this.id, message: 'no scheme accepts ISSUER_HOSTED, the only KYC method an issuer must support' }];
    } },

  { id: 'scheme-booking-lists', source: 'spec: Scheme required fields; SchemeCapabilities (a scheme open for booking needs its KYC, payment, payout and maturity options)',
    run(d, sv) {
      if (!isIssuer(d) || !groups(d).has('BOOKING')) return [];
      const out: DvFinding[] = [];
      for (const s of arr(d.schemes)) {
        const c = s.capabilities || {}, scope = 'Scheme ' + (s.schemeId || '(no id)');
        if (!arr(c.kycMethodsAccepted).filter((v: string) => !sv.reserved.has(v)).length) out.push({ level: 'error', scope, check: this.id, field: 'capabilities.kycMethodsAccepted', message: 'Booking needs at least one KYC method' });
        if (!arr(c.paymentModesAccepted).length) out.push({ level: 'error', scope, check: this.id, field: 'capabilities.paymentModesAccepted', message: 'Booking needs at least one payment mode' });
        if (!arr(s.payoutFrequencies).length) out.push({ level: 'error', scope, check: this.id, field: 'payoutFrequencies', message: 'needs at least one payout frequency' });
        if (!arr(s.maturityOptionsSupported).length) out.push({ level: 'error', scope, check: this.id, field: 'maturityOptionsSupported', message: 'needs at least one maturity option' });
      }
      return out;
    } },

  { id: 'vkyc-window', source: 'guide: Identity and KYC › VKYC: window issuer-declared, at most 2 business days, published not issuer-private',
    run(d) {
      if (!isIssuer(d)) return [];
      const out: DvFinding[] = [];
      for (const s of arr(d.schemes)) {
        const c = s.capabilities || {}, scope = 'Scheme ' + (s.schemeId || '(no id)');
        if (!c.vkycSequencing) { out.push({ level: 'error', scope, check: this.id, field: 'capabilities.vkycSequencing', message: 'vkycSequencing is required' }); continue; }
        if (c.vkycSequencing === 'NOT_REQUIRED') continue;
        if (!c.vkycWindow) { out.push({ level: 'warning', scope, check: this.id, field: 'capabilities.vkycWindow', message: 'vkycWindow is not declared: an undisclosed window is unenforceable' }); continue; }
        const b = bdays(c.vkycWindow);
        if (!b) out.push({ level: 'warning', scope, check: this.id, field: 'capabilities.vkycWindow', message: `vkycWindow "${c.vkycWindow}" is neither an ISO 8601 duration nor business days (e.g. P2BD)` });
        else if (b.n > 2) out.push({ level: b.calendar ? 'warning' : 'error', scope, check: this.id, field: 'capabilities.vkycWindow', message: `vkycWindow ${c.vkycWindow} is longer than the 2 business days the guide allows` });
      }
      return out;
    } },
];
