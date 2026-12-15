// DV: consistent with itself. Values that must agree across the declaration.
import type { DvCheck, DvFinding } from './types';
import { arr, isIssuer, groups, caps, isTs } from './types';

const money = (m: any) => Number(m && m.amount);
const months = (t: any) => !t ? NaN : t.unit === 'YEAR' ? t.duration * 12 : t.unit === 'MONTH' ? t.duration : t.unit === 'DAY' ? t.duration / 30.4375 : NaN;

export const checks: DvCheck[] = [
  { id: 'scheme-ids-unique', source: 'plan › DV: scheme ids are unique',
    run(d) {
      const seen = new Set<string>(), out: DvFinding[] = [];
      for (const s of arr(d.schemes)) {
        if (!s.schemeId) out.push({ level: 'error', scope: 'Scheme (no id)', check: this.id, field: 'schemeId', message: 'schemeId is required' });
        else if (seen.has(s.schemeId)) out.push({ level: 'error', scope: 'Scheme ' + s.schemeId, check: this.id, field: 'schemeId', message: 'duplicate schemeId' });
        seen.add(s.schemeId);
      }
      return out;
    } },

  { id: 'amount-bounds', source: 'plan › DV: minimum amount ≤ maximum (spec AmountBounds)',
    run(d) {
      return arr(d.schemes).flatMap((s: any) => {
        const b = s.amountBounds; if (!b || b.max == null) return [];
        return money(b.min) <= money(b.max) ? [] : [{ level: 'error' as const, scope: 'Scheme ' + s.schemeId, check: this.id, field: 'amountBounds', message: 'amountBounds.min is above amountBounds.max' }];
      });
    } },

  { id: 'rate-card-covers-scheme', source: 'plan › DV: each scheme\'s rate card covers every amount and tenure the scheme allows, with no gaps; every rate card points at a real scheme',
    run(d) {
      const out: DvFinding[] = [], ids = new Set(arr(d.schemes).map((s: any) => s.schemeId));
      for (const rc of arr(d.rateCards)) if (!ids.has(rc.schemeId)) out.push({ level: 'error', scope: 'RateCard ' + rc.rateCardId, check: this.id, field: 'schemeId', message: `rate card points at ${rc.schemeId}, which is not a declared scheme` });
      for (const s of arr(d.schemes)) {
        const cards = arr(d.rateCards).filter((r: any) => r.schemeId === s.schemeId);
        if (!cards.length) { if (groups(d).has('BOOKING')) out.push({ level: 'error', scope: 'Scheme ' + s.schemeId, check: this.id, message: 'no rate card for this scheme' }); continue; }
        const buckets = cards.flatMap((r: any) => arr(r.buckets));
        for (const t of arr(s.tenureOptions)) {
          const m = months(t), hit = buckets.some((b: any) => months(b.tenureFrom) <= m && m <= months(b.tenureTo));
          if (!hit) out.push({ level: 'error', scope: 'Scheme ' + s.schemeId, check: this.id, field: 'tenureOptions', message: `tenure ${t.duration} ${t.unit} has no rate-card bucket` });
        }
      }
      return out;
    } },

  { id: 'waiver-has-effect', source: 'spec: SchemeCapabilities.kycWaiverRule (waives video KYC; meaningless when video KYC is NOT_REQUIRED)',
    run(d) {
      return arr(d.schemes).flatMap((s: any) => {
        const c = s.capabilities || {}, w = c.kycWaiverRule, scope = 'Scheme ' + s.schemeId, out: DvFinding[] = [];
        if (!w || !w.waiverAvailable) return out;
        if (c.vkycSequencing === 'NOT_REQUIRED') out.push({ level: 'warning', scope, check: this.id, field: 'capabilities.kycWaiverRule', message: 'kycWaiverRule has no effect: video KYC is NOT_REQUIRED' });
        if (w.maxAmount && !(money(w.maxAmount) > 0)) out.push({ level: 'error', scope, check: this.id, field: 'capabilities.kycWaiverRule.maxAmount', message: 'maxAmount must be a positive amount' });
        if (w.maxTenure && !(Number(w.maxTenure.duration) > 0)) out.push({ level: 'error', scope, check: this.id, field: 'capabilities.kycWaiverRule.maxTenure', message: 'maxTenure must be a positive duration' });
        if (w.existingRelationshipRequired && !c.etbCheckSupported) out.push({ level: 'warning', scope, check: this.id, field: 'capabilities.etbCheckSupported', message: 'waiver for existing customers only, but etbCheckSupported is false' });
        return out;
      });
    } },

  { id: 'flags-agree', source: 'spec: Scheme and SchemeCapabilities fields that depend on each other',
    run(d) {
      const P = caps(d);
      return arr(d.schemes).flatMap((s: any) => {
        const c = s.capabilities || {}, scope = 'Scheme ' + s.schemeId, out: DvFinding[] = [];
        if (arr(s.maturityOptionsSupported).some((m: string) => m.startsWith('AUTO_RENEW')) && !c.autoRenewalSupported) out.push({ level: 'error', scope, check: this.id, field: 'capabilities.autoRenewalSupported', message: 'auto-renew maturity option without autoRenewalSupported' });
        if (c.etbCheckSupported && !P.etbCheckSupported) out.push({ level: 'error', scope, check: this.id, field: 'capabilities.etbCheckSupported', message: 'etbCheckSupported on the scheme but not at participant level' });
        if (arr(c.servicingActionsSupported).includes('PREMATURE_FULL_WITHDRAWAL') && s.prematureWithdrawal && s.prematureWithdrawal.allowed === false) out.push({ level: 'error', scope, check: this.id, field: 'prematureWithdrawal.allowed', message: 'PREMATURE_FULL_WITHDRAWAL listed, but prematureWithdrawal.allowed is false' });
        if (arr(c.servicingActionsSupported).length && !groups(d).has('SERVICING')) out.push({ level: 'warning', scope, check: this.id, field: 'capabilities.servicingActionsSupported', message: 'servicing actions listed but Servicing is not declared; ignored' });
        return out;
      });
    } },

  { id: 'time-windows', source: 'spec: Timestamp (ISO 8601 with offset); Scheme effectiveFrom/effectiveTo; specialOffer validFrom/validTo',
    run(d) {
      return arr(d.schemes).flatMap((s: any) => {
        const scope = 'Scheme ' + s.schemeId, out: DvFinding[] = [];
        const pair = (from: any, to: any, f: string, t: string) => {
          if (from != null && !isTs(from)) out.push({ level: 'error', scope, check: this.id, field: f, message: `${f} must be an ISO 8601 time with offset` });
          if (to != null && !isTs(to)) out.push({ level: 'error', scope, check: this.id, field: t, message: `${t} must be an ISO 8601 time with offset` });
          if (isTs(from) && isTs(to) && Date.parse(to) <= Date.parse(from)) out.push({ level: 'error', scope, check: this.id, field: t, message: `${t} is not after ${f}` });
        };
        pair(s.effectiveFrom, s.effectiveTo, 'effectiveFrom', 'effectiveTo');
        if (s.specialOffer) pair(s.specialOffer.validFrom, s.specialOffer.validTo, 'specialOffer.validFrom', 'specialOffer.validTo');
        return out;
      });
    } },

  { id: 'field-constraints', source: 'spec: ParticipantCapabilities.fieldConstraints (field written Schema.property; maxLength, minLength, pattern or enumSubset)',
    run(d) {
      return arr(caps(d).fieldConstraints).flatMap((x: any, i: number) => {
        const scope = 'Participant', field = `capabilities.fieldConstraints[${i}]`, out: DvFinding[] = [];
        if (!/^[A-Z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*$/.test(x.field || '')) out.push({ level: 'error', scope, check: this.id, field, message: 'field must be Schema.property, e.g. Address.line1' });
        if (!['maxLength', 'minLength', 'pattern', 'enumSubset'].some(k => x[k] != null)) out.push({ level: 'error', scope, check: this.id, field, message: 'needs maxLength, minLength, pattern or enumSubset' });
        if (x.minLength != null && x.maxLength != null && x.minLength > x.maxLength) out.push({ level: 'error', scope, check: this.id, field, message: 'minLength is above maxLength' });
        if (x.pattern != null) { try { new RegExp(x.pattern); } catch { out.push({ level: 'error', scope, check: this.id, field, message: 'pattern is not a valid regular expression' }); } }
        return out;
      });
    } },
];
