// rules/declaration/types.ts: the shape of a declaration validation (DV) check.
// Capability Intake runs these once per snapshot, before any flow. The generic parts live in the
// library (src/validation/dv): shape (each record against its spec schema) and registry match.
// The checks here are the FD-specific ones the spec and guide state in words.
// An error blocks the session and names the field to fix in NP Portal; a warning leaves that option
// out of the flows and the certificate.

export interface Declaration { participant: any; schemes?: any[]; rateCards?: any[] }
export interface DvFinding { level: 'error' | 'warning'; scope: string; check: string; field?: string; message: string }
export interface DvCheck {
  id: string;
  source: string;
  run(d: Declaration, sv: SupportedValues): DvFinding[];
}
export interface SupportedValues { reserved: Set<string> }   // built from supported-values.yaml

export const arr = (v: any): any[] => (Array.isArray(v) ? v : []);
export const isIssuer = (d: Declaration) => d.participant?.role === 'DEPOSIT_ISSUER';
export const groups = (d: Declaration) => new Set<string>(arr(d.participant?.actionGroups));
export const caps = (d: Declaration) => d.participant?.capabilities || {};
export const isTs = (v: any) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(v);
/** Business days in a window: P2BD → 2; P2D → 2 (calendar); PT48H → 2 (calendar); P1W → 5. */
export function bdays(v: string): { n: number; calendar?: boolean } | null {
  let m: RegExpExecArray | null;
  if ((m = /^P(\d+)BD$/.exec(v))) return { n: +m[1] };
  if ((m = /^P(\d+)D$/.exec(v))) return { n: +m[1], calendar: +m[1] > 2 };
  if ((m = /^PT(\d+)H$/.exec(v))) return { n: +m[1] / 24, calendar: +m[1] > 48 };
  if ((m = /^P(\d+)W$/.exec(v))) return { n: +m[1] * 5 };
  return null;
}
