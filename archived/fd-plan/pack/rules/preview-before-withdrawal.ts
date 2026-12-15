// A premature full withdrawal needs a preview first, and the preview must not have lapsed.
import type { Rule } from './types';

const preview = { requestType: 'PREMATURE_FULL_WITHDRAWAL', previewApplicable: true, closurePreview: { validUntil: '2026-12-01T12:00:00+05:30', netPayable: { amount: '99100.00', currency: 'INR', minorUnits: 2 } } };
const req = (depositId: string) => ({ message: { servicingRequest: { depositId, requestType: 'PREMATURE_FULL_WITHDRAWAL' } } });

export const rule: Rule = {
  id: 'preview-before-withdrawal',
  finding: 'l2.previewRequired',
  appliesTo: ['servicing.request.create'],
  runsOn: 'issuer-mock',
  source: 'guide: Create Servicing Request: PREMATURE_FULL_WITHDRAWAL "penalty, recomputed interest and net payable must be disclosed before confirmation"; Preview Servicing Request: "confirming after it lapses requires a fresh preview"',
  check({ body, state, now }) {
    const r = body?.message?.servicingRequest;
    if (!r || r.requestType !== 'PREMATURE_FULL_WITHDRAWAL') return null;
    const p = state.previews?.[r.depositId];
    if (!p || p.requestType !== 'PREMATURE_FULL_WITHDRAWAL') return { finding: 'l2.previewRequired', detail: `no preview for ${r.depositId} before the withdrawal` };
    const till = p.closurePreview?.validUntil;
    if (till && now.getTime() > Date.parse(till)) return { finding: 'l2.previewExpired', detail: `the preview lapsed at ${till}` };
    return null;
  },
  cases: [
    { name: 'withdrawal after a live preview passes', expect: null, ctx: { action: 'servicing.request.create', body: req('D-1'), state: { previews: { 'D-1': preview } }, now: new Date('2026-12-01T11:00:00+05:30') } },
    { name: 'withdrawal with no preview fails', expect: 'l2.previewRequired', ctx: { action: 'servicing.request.create', body: req('D-1'), state: {}, now: new Date('2026-12-01T11:00:00+05:30') } },
    { name: 'withdrawal after the preview lapsed fails', expect: 'l2.previewExpired', ctx: { action: 'servicing.request.create', body: req('D-1'), state: { previews: { 'D-1': preview } }, now: new Date('2026-12-01T12:00:01+05:30') } },
    { name: 'other request types are not affected', expect: null, ctx: { action: 'servicing.request.create', body: { message: { servicingRequest: { depositId: 'D-1', requestType: 'NOMINEE_UPDATE' } } }, state: {}, now: new Date('2026-12-01T11:00:00+05:30') } },
  ],
};
