// rules/types.ts: the shape of every L2 cross-message rule in this folder.
// The validation library (src/validation/l2/rules.ts) imports every rule file, runs the rules whose
// appliesTo names the incoming action, and maps a hit through errors.yaml (finding → code, class, reason).
// The rules hold only what the spec states in words; everything the spec states as data
// (schemas, x-fd-version-guard, x-fd-caller, enums) is checked by the library straight from openapi.yaml.

export interface MockState {
  application?: any;                       // the Application as the mock holds it
  quote?: any;                             // the application's current Quote
  consents?: any[];                        // Consent objects granted in this session
  kycCovered?: any[];                      // parties as the completed KYC covers them
  previews?: Record<string, any>;          // depositId → last servicing.request.preview answer
  payment?: any;                           // the realised PaymentInstruction
  deposits?: Record<string, any>;          // depositId → Deposit
  declared?: { servicingActionsSupported?: string[] };   // the mock scheme's declaration
  self?: string;                           // the mock's own subscriber id
}
export interface Ctx { action: string; body: any; state: MockState; now: Date }
export interface Hit { finding: string; fieldPath?: string; detail: string }
export interface Case { name: string; ctx: Ctx; expect: string | null }   // expect: the finding, or null for a pass
export interface Rule {
  id: string;
  finding: string;                         // key in errors.yaml
  appliesTo: string[];                     // spec actions (x-fd-action) this rule reads
  runsOn: 'issuer-mock' | 'investor-mock'; // which mock runs it: the issuer mock judges an investor app's requests; the investor mock judges an issuer's answers
  source: string;                          // where the spec or guide states it
  check(c: Ctx): Hit | null;
  cases: Case[];                           // unit tests, run by the pack self-check
}
export const amount = (m: any): number => Number(m && m.amount);
