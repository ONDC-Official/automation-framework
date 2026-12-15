// DV: supported today. A declared value the spec reserves for a later release is left out, with a warning.
// The reserved values come from supported-values.yaml (built from the spec's x-fd-reserved-values).
import type { DvCheck, DvFinding } from './types';
import { arr, caps } from './types';

const LISTS: [string, (d: any) => [string, string[]][]][] = [
  ['kycMethodsAccepted', d => [['Participant', arr(caps(d).kycMethodsAccepted)], ...arr(d.schemes).map((s: any) => ['Scheme ' + s.schemeId, arr(s.capabilities?.kycMethodsAccepted)] as [string, string[]])]],
  ['servicingActionsSupported', d => [['Participant', arr(caps(d).servicingActionsSupported)], ...arr(d.schemes).map((s: any) => ['Scheme ' + s.schemeId, arr(s.capabilities?.servicingActionsSupported)] as [string, string[]])]],
  ['entityClassesAccepted', d => [['Participant', arr(caps(d).entityClassesAccepted)]]],
  ['supportedProductClasses', d => [['Participant', arr(caps(d).supportedProductClasses)]]],
];

export const checks: DvCheck[] = [
  { id: 'no-reserved-values', source: 'guide: Unsupported Values: values defined in the schema but not yet accepted; spec x-fd-reserved-values',
    run(d, sv) {
      const out: DvFinding[] = [];
      for (const [field, get] of LISTS) for (const [scope, vals] of get(d)) for (const v of vals)
        if (sv.reserved.has(v)) out.push({ level: 'warning', scope, check: this.id, field, message: `${v} is reserved in this release; left out of the flows and the certificate` });
      return out;
    } },
  { id: 'loan-against-deposit', source: 'guide: Unsupported Values: LOAN_AGAINST_DEPOSIT and LIEN_MARK are not yet supported',
    run(d) {
      return arr(d.schemes).filter((s: any) => s.capabilities?.loanAgainstDepositSupported)
        .map((s: any) => ({ level: 'warning' as const, scope: 'Scheme ' + s.schemeId, check: this.id, field: 'capabilities.loanAgainstDepositSupported', message: 'needs LOAN_AGAINST_DEPOSIT and LIEN_MARK, reserved in this release; not tested' }));
    } },
];
