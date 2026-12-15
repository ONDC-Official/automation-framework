/* Builds review/review-data.json, the data the review page shows, from the flow generator itself.
   node tests/build-review.js flowgen/index.html <tool version>
   Nothing is retyped: rules, skeletons, blocks, checks and open questions are read from the tool's code,
   golden flows from tests/golden/*.json, test results from tests/out/checks-report.json. */
const fs = require('fs'), path = require('path'), L = require('./golden-lib.js');
const file = process.argv[2] || 'flowgen/index.html', version = process.argv[3];
if (!version) { console.error('usage: node tests/build-review.js flowgen/index.html <tool version>'); process.exit(2); }
const fd = L.loadTool(file);
const fnv = s => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16).padStart(8, '0'); };
const hashed = o => ({ ...o, h: fnv(JSON.stringify(o)) });
const src = f => String(f).replace(/\s+$/, '');

/* golden flows, and which golden flows each rule produced */
const gdir = path.join(__dirname, 'golden');
const goldens = fs.readdirSync(gdir).filter(f => f.endsWith('.json')).sort().map(f => JSON.parse(fs.readFileSync(path.join(gdir, f), 'utf8')));
const byRule = {};
goldens.forEach(g => g.flows.forEach(f => (byRule[f.rule] = byRule[f.rule] || []).push(g.id.split('-')[0] + ' ' + f.id)));

/* spec facts for an action, as the tool reads them */
const opInfo = a => { const o = fd.OPS[a]; return o ? { mode: o.mode, caller: o.caller, callee: o.callee, group: o.group, callback: o.callback || '', guard: !!o.versionGuard, pre: o.precondition || '' } : null; };

const rules = fd.RULES.map(r => hashed({ id: r.id, level: r.lv === 'P' ? 'participant' : 'scheme', type: { m: 'main', r: 'refusal', b: 'check', e: 'failure' }[r.ty], reads: r.reads, when: r.when, skeleton: r.tpl, code: src(r.run), golden: byRule[r.id] || [] }));
const skeletons = Object.entries(fd.TPL).map(([id, t]) => hashed({ id, title: t.t, items: t.c.map(it => typeof it === 'string' ? { kind: 'block', ref: it } :
  it.tpl ? { kind: 'skeleton', ref: it.tpl, cond: it.cond || '', code: it.if ? src(it.if) : '' } :
  it.each ? { kind: 'each', ref: it.b, over: it.each } : { kind: 'block', ref: it.b, cond: it.cond || '', code: it.if ? src(it.if) : '' }) }));
const blocks = Object.entries(fd.BL).map(([id, b]) => hashed({ id, title: b.t, steps: b.s.map(([a, e, o = {}]) => a[0] === '@'
  ? { kind: a.slice(1), text: e, expect: o.exp || '' }
  : { kind: 'message', action: a, expect: e, label: o.label || '', raw: !!o.raw, side: o.side || '', spec: /\{/.test(a) ? null : opInfo(a) }) }));
const checkOf = (c, kind) => hashed({ id: c.id, kind, source: c.src, name: c.name, plain: c.plain, basis: c.basis, ours: c.ours,
  quotes: c.quotes.map(q => ({ phrase: q, ...fd.CK.quote(q) })), code: src(c.run), business: c.src !== 'spec' });
const checks = [...fd.CK.FLOW.map(c => checkOf(c, 'flow')), ...fd.CK.SET.map(c => checkOf(c, 'set'))];
const open = fd.CK.OPEN.map(([t, d, w], i) => hashed({ id: 'Q' + String(i + 1).padStart(2, '0'), title: t, text: d, owner: w }));

/* requirement → rule tracing. Sources: the developer guide (G) and the swagger (S). */
const T = (req, source, rules, status, note = '') => ({ req, source, rules, status, note });
const trace = [
  T('New investor, cumulative deposit, KYC before funding, booked', 'G Testing › Happy paths', ['R20'], 'covered'),
  T('Existing customer (ETB_CONFIRMED), abbreviated journey, booked', 'G Testing › Happy paths; S eligibility.check', ['R02'], 'covered', 'Skips to step 8; check C17'),
  T('Non-cumulative deposit with a quarterly payout schedule', 'G Testing › Happy paths', ['R32', 'R49'], 'partial', 'Quote arithmetic per payout frequency and the failed-payout path are tested; booking variants do not vary the payout frequency'),
  T('Auto-renewal at maturity, child deposit with parentDepositId', 'G Testing › Happy paths', ['R23'], 'covered'),
  T('Premature withdrawal, previewed then executed', 'G Testing › Happy paths', ['R35'], 'covered'),
  T('Quote expires mid-journey, re-quote with previousQuoteId, no restart', 'G Testing › Paths that break', ['R03'], 'covered'),
  T('Investor abandons at KYC, returns on another device, application.resume', 'G Testing › Paths that break', ['R06'], 'partial', 'The flow stalls after application.create, not at KYC, and does not change device'),
  T('Document rejected, RESUBMIT_DOCUMENT, correction without reset', 'G Testing › Paths that break; S party.submit', ['R41'], 'covered'),
  T('KYC redirect lost, the server leg alone moves the journey', 'G Testing › Paths that break; S kyc.initiate', ['R42'], 'covered', 'Both legs in every issuer-hosted KYC: check C18'),
  T('Payment fails after instruction, no deposit, no stuck PENDING', 'G Testing › Paths that break', ['R04'], 'covered'),
  T('Payment realised but VKYC window breached, REFUND_PENDING, on_refund_status', 'G Testing › Paths that break', ['R22'], 'covered'),
  T('Redelivered on_deposit_booked: one deposit, one row, one notification', 'G Testing › Paths that break and idempotency', ['R47'], 'covered', 'Investor app: webhooks ×5. Issuer: application.confirm ×5'),
  T('Interest payout fails on a closed account, INTEREST_PAYOUT_FAILED', 'G Testing › Paths that break', ['R49'], 'covered'),
  T('Scheme withdrawn before maturity, MATURITY_DUE names the substitute or credit', 'G Testing › Paths that break; S LifecycleEvent.maturityNotice', ['R50'], 'covered'),
  T('Action sent outside a declaration, PARTICIPANT class error', 'G Testing › Paths that break', ['R16', 'R37'], 'covered', 'R16 Discovery row rests on the discovery assumption (Q03)'),
  T('Unsupported enum value received, rejected with ELIGIBILITY or PRODUCT', 'G Testing › Paths that break; G Unsupported Values', ['R46'], 'covered'),
  T('Tampered body with a valid signature header, rejected', 'G Testing › Adversarial', ['R09'], 'covered'),
  T('Expired ttl on an otherwise valid message, rejected', 'G Testing › Adversarial; S FdEnvelope.ttl', ['R43'], 'covered'),
  T('Eligibility check attempted with no consent, refused', 'G Testing › Adversarial; S x-fd-precondition', ['R52', 'R08'], 'covered'),
  T('Booking attempted at a rate other than the quoted one, refused', 'G Testing › Adversarial; S FD-PRODUCT-0011', ['R44'], 'covered'),
  T('Declared SLAs are met and measurable', 'G Testing › What certification checks', ['R12', 'R53', 'R15'], 'covered'),
  T('etbSupported true but ETB_CHECK_PENDING returned indefinitely fails certification', 'G Testing › What certification checks', [], 'gap', 'No rule yet: needs a time limit on ETB_CHECK_PENDING. Proposed as a new rule after review'),
  T('Consent before identity; withdrawal stops later lookups', 'S consent.grant, x-fd-precondition; G Booking journey step 2', ['R08', 'R51', 'R52'], 'covered', 'Two consents (ELIGIBILITY_CHECK, DEPOSIT_BOOKING) in every booking; check C10'),
  T('Version-guarded actions refuse a stale applicationVersion', 'S x-fd-version-guard, FD-PROTOCOL-0011', ['R10'], 'covered', 'Check C04'),
  T('A replayed application.create creates one application', 'S application.create x-fd-idempotency', ['R07'], 'covered'),
  T('Declared field constraints are enforced, never truncated', 'S FIELD_CONSTRAINT_VIOLATED; G Errors', ['R11', 'R24'], 'covered'),
  T('A value contradicting an established one is refused with fieldPath', 'S Application established fields, FD-PROTOCOL-0012', ['R45'], 'covered'),
  T('Capability refusals: payment mode, KYC method, nomination, same-day cancel, servicing type, holding period', 'S SchemeCapabilities', ['R27', 'R28', 'R29', 'R30', 'R36', 'R37'], 'covered', 'Four of these have no error code in the catalogue (Q05)'),
  T('Every refund trigger has a path ending REFUNDED', 'S RefundTrigger; G Money Movement', ['R05', 'R22', 'R26', 'R54', 'R55'], 'covered', 'Checks C13 and S06'),
  T('BLOCKED ends the journey at step 5 with the matching RejectionReason', 'S EligibilityOutcome', ['R48'], 'covered'),
  T('kyc.status.read: UNDETERMINED is never NOT_HELD', 'S kyc.status.read, KycStanding', ['R51'], 'covered'),
  T('Video KYC waiver applies only inside the kycWaiverRule', 'S KycWaiverRule', ['R21', 'R38'], 'covered'),
  T('Nominee or no-nominee declaration before confirm', 'S nominee.register; G Booking journey step 8', ['R28', 'R39'], 'covered', 'Checks C11 and S05'),
  T('Quotes respect amount bounds, tenures, arithmetic, offers and effective dates', 'S Scheme, RateCard', ['R31', 'R32', 'R33', 'R34', 'R40'], 'covered'),
  T('Documents: receipt, certificates', 'G Documents and Tax', ['R13'], 'covered'),
  T('Grievance raised, updated, resolved; SLA escalation', 'G Grievance', ['R14', 'R15'], 'covered'),
  T('Discovery: schemes and capability profile match the declaration', 'S discovery.* (callee INDEX); G Registry and Index', ['R01'], 'partial', 'Rests on the assumption that discovery is fetched from the issuer (Q03)')
].map((t, i) => hashed({ id: 'T' + String(i + 1).padStart(2, '0'), ...t, golden: t.rules.flatMap(r => (byRule[r] || []).slice(0, 4)) }));

/* test results at this version */
const rep = JSON.parse(fs.readFileSync(path.join(__dirname, 'out', 'checks-report.json'), 'utf8'));
const tests = { checks: { declarations: rep.declarations, valid: rep.valid, flows: rep.flows, seed: rep.seed, failing: rep.checks.filter(c => c.fails).map(c => c.id), list: rep.checks.map(c => ({ id: c.id, fails: c.fails })) },
  engine: { total: rep.engine.length, passing: rep.engine.filter(e => e.pass).length, list: rep.engine.map(e => ({ name: e.name, pass: e.pass })) },
  golden: { declarations: goldens.length, flows: goldens.reduce((a, g) => a + g.flows.length, 0) } };

/* plain-language lines (tests/review-about.js), added after hashing: they explain, the hash pins the logic */
const ABOUT = require('./review-about.js'), missing = [];
const about = (list, key) => list.forEach(x => { const t = ABOUT[key][x.id]; if (!t) missing.push(key + ' ' + x.id); x.about = t || ''; });
about(rules, 'rules'); about(skeletons, 'skeletons'); about(blocks, 'blocks');
const extra = ['rules', 'skeletons', 'blocks'].flatMap(k => Object.keys(ABOUT[k]).filter(id => !({ rules, skeletons, blocks })[k].some(x => x.id === id)).map(id => k + ' ' + id));
if (missing.length || extra.length) { console.error('review-about.js out of step. Missing: ' + (missing.join(', ') || 'none') + '. Unknown: ' + (extra.join(', ') || 'none')); process.exit(1); }

/* R20 walkthrough ("Booking variants" tab): the generator's own R20 output for a few declarations, scheme by scheme.
   The page shows these as they are; its own copy of the R20 arithmetic (used for "your own lists") is tested against
   the engine in tests/r20-walkthrough.test.js. */
const r20 = (() => {
  const SC = fd.SPEC.components.schemas, resv = n => SC[n]['x-fd-reserved-values'] || [];
  const enums = { KYC: { all: SC.KycMethod.enum, reserved: resv('KycMethod') }, Payment: { all: SC.PaymentMode.enum, reserved: resv('PaymentMode') },
    'Video KYC': { all: SC.SchemeCapabilities.properties.vkycSequencing.enum, reserved: [] }, Maturity: { all: SC.MaturityOption.enum, reserved: resv('MaturityOption') },
    Entity: { all: SC.EntityClass.enum, reserved: resv('EntityClass') } };
  const labels = Object.fromEntries([...fd.KY, ...fd.PY, ...fd.VK, ...fd.MO, ...fd.EC].map(([k, t]) => [k, t]));
  const G = L.goldens(fd), byId = Object.fromEntries(G.map(g => [g.id.split('-')[0], g]));
  const S = (id, o) => fd.scheme(id, { effFrom: '2026-12-01T00:00:00+05:30', ...o });
  const wide = S('W-1', { kyc: ['ISSUER_HOSTED', 'CKYC_LOOKUP', 'EXISTING_RELATIONSHIP', 'AA_MEDIATED'], pay: ['UPI', 'IMPS', 'NET_BANKING'], vk: 'EITHER',
    mo: ['AUTO_RENEW_PRINCIPAL', 'AUTO_RENEW_PRINCIPAL_AND_INTEREST', 'CREDIT_TO_LINKED_ACCOUNT'], renew: true, nom: true });
  wide.capabilities.entityClassesAccepted = ['INDIVIDUAL_RESIDENT', 'INDIVIDUAL_NRI'];
  const EX = [
    { id: 'G1', title: byId.G1.title, decl: byId.G1.decl, note: 'Golden declaration G1. S-1 has two KYC methods, two payment modes and two maturity options; S-2 has one of each.' },
    { id: 'W', title: 'Issuer, one wide scheme (example for this page)', decl: { participant: { role: 'DEPOSIT_ISSUER', actionGroups: ['BOOKING'], capabilities: { etbCheckSupported: false } }, schemes: [wide] },
      note: 'Not a golden declaration: made for this page to show every effect at once: a reserved KYC method and a reserved entity class dropped, video KYC EITHER split in two, three lists of three, and wrap-around.' },
    { id: 'G2', title: byId.G2.title, decl: byId.G2.decl, note: 'Golden declaration G2. R-2 declares video KYC EITHER, so both orders get a flow.' },
    { id: 'G4', title: byId.G4.title, decl: byId.G4.decl, note: 'Golden declaration G4. An investor app declares no schemes: the mock issuer builds M-1, M-2 and M-R from the app\'s KYC methods and payment modes.' },
    { id: 'I3', title: 'Investor app, three KYC methods, two payment modes (example for this page)', decl: { participant: { role: 'INVESTOR_APP', actionGroups: ['DISCOVERY', 'BOOKING'], capabilities: { etbCheckSupported: false, kycMethodsAccepted: ['ISSUER_HOSTED', 'CKYC_LOOKUP', 'EXISTING_RELATIONSHIP'], paymentModesAccepted: ['UPI', 'IMPS'], servicingActionsSupported: [] } }, schemes: [] },
      note: 'Not a golden declaration: three KYC methods against two payment modes, so the payment list wraps.' },
    { id: 'G3', title: byId.G3.title, decl: byId.G3.decl, note: 'Golden declaration G3. BOOKING is not declared, so R20 makes nothing.' }];
  return { enums, labels, examples: EX.map(ex => {
    const R = fd.gen(ex.decl), P = ex.decl.participant, iss = P.role === 'DEPOSIT_ISSUER', B = (P.actionGroups || []).includes('BOOKING');
    const raw = sid => { if (iss) { const sc = ex.decl.schemes.find(s => s.schemeId === sid) || {}, c = sc.capabilities || {};
        return { from: 'Scheme ' + sid, kycMethodsAccepted: c.kycMethodsAccepted, paymentModesAccepted: c.paymentModesAccepted, vkycSequencing: c.vkycSequencing, maturityOptionsSupported: sc.maturityOptionsSupported, entityClassesAccepted: c.entityClassesAccepted }; }
      const c = P.capabilities || {}; return { from: 'Participant (investor app); the rest set by the mock issuer', kycMethodsAccepted: c.kycMethodsAccepted, paymentModesAccepted: c.paymentModesAccepted, entityClassesAccepted: c.entityClassesAccepted }; };
    const rows = iss ? ex.decl.schemes.map(s => s.schemeId) : R.SCH.map(s => s.id);
    return { id: ex.id, title: ex.title, note: ex.note, role: P.role, groups: P.actionGroups, B, flowsTotal: R.F.length,
      schemes: rows.map(id => { const s = R.SCH.find(x => x.id === id);
        const fs = R.F.filter(f => f.rule === 'R20' && f.sid === id);
        return { id, raw: raw(id), s: s ? { id: s.id, kyc: s.kyc, pay: s.pay, vk: s.vk, mo: s.mo, ec: s.ec, gen: !!s.gen, restricted: !!s.restricted, waiver: !!s.waiver } : null,
          dropped: s ? (s.drop || []) : [], log: (R.LOG.find(l => l.t.startsWith(`R20 on ${id}:`)) || {}).t || '',
          flows: fs.map(f => ({ id: f.id, name: f.name, why: f.why, p: { kyc: f.p.kyc, pay: f.p.pay, vk: f.p.vk, mi: f.p.mi, amt: f.p.amt }, blocks: f.blocks, steps: f.steps })),
          covs: R.cov.filter(c => fs.some(f => f.id === c[c.length - 1])) }; }) }; }) };
})();

/* Why a declaration validation check passed or failed: the declared values it looked at, and the spec's own
   description of each field. Fields are taken from the check's name (each check names what it reads). */
const SPS = fd.SPEC.components.schemas;
const specDesc = (schema, prop) => { const sc = SPS[schema], pr = sc && (sc.properties || {})[prop]; if (!pr) return null;
  let d = pr.description || ''; if (!d) { const ref = pr.$ref || (pr.items && pr.items.$ref); if (ref) d = (SPS[ref.split('/').pop()] || {}).description || ''; }
  d = d.replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim(); if (!d) return null; const m = d.match(/^(.{40,260}?[.;])(\s|$)/); return { loc: schema + '.' + prop, text: m ? m[1] : d.slice(0, 260) }; };
const getPath = (o, tok) => tok.split('.').reduce((v, part) => { if (v == null) return undefined; const m = /^(\w+)\[(\d+)\]$/.exec(part); return m ? (v[m[1]] || [])[+m[2]] : v[part]; }, o);
function evidence(decl, scope, name) {
  const P = decl.participant || {}, C = P.capabilities || {}, sid = scope.startsWith('Scheme ') ? scope.slice(7) : null;
  const s = sid ? (decl.schemes || []).find(x => (x.schemeId || '(no id)') === sid) || {} : null, c = s ? s.capabilities || {} : null, out = [];
  const add = (path, val, schema, prop) => { if (!out.some(o => o.path === path)) out.push({ path, val: val === undefined ? null : val, declared: val !== undefined, spec: schema ? specDesc(schema, prop) : null }); };
  const objs = s ? [[s, 'Scheme ' + sid, 'Scheme'], [c, 'Scheme ' + sid + '.capabilities', 'SchemeCapabilities']] : [[P, 'Participant', 'Participant'], [C, 'Participant.capabilities', 'ParticipantCapabilities']];
  for (const tok of name.match(/[A-Za-z]\w*(?:\[\d+\])?(?:\.[A-Za-z]\w*)*/g) || []) { const base = tok.split(/[.[]/)[0];
    for (const [o, label, schema] of objs) if ((SPS[schema].properties || {})[base]) { add(label + '.' + tok, getPath(o, tok), schema, base); break; } }
  if (/\bBooking\b|\bServicing\b/.test(name)) add('Participant.actionGroups', P.actionGroups, 'Participant', 'actionGroups');
  if (!s && /servicing actions/.test(name)) add('Participant.capabilities.servicingActionsSupported', C.servicingActionsSupported, 'ParticipantCapabilities', 'servicingActionsSupported');
  if (!s && /ISSUER_HOSTED/.test(name)) (decl.schemes || []).forEach(x => add(`Scheme ${x.schemeId}.capabilities.kycMethodsAccepted`, (x.capabilities || {}).kycMethodsAccepted, 'SchemeCapabilities', 'kycMethodsAccepted'));
  else if (!s && /\bscheme\b/.test(name)) add('schemes', (decl.schemes || []).map(x => x.schemeId), null);
  if (s) { if (/AUTO_RENEW/.test(name)) add(`Scheme ${sid}.maturityOptionsSupported`, s.maturityOptionsSupported, 'Scheme', 'maturityOptionsSupported');
    if (/PREMATURE_FULL_WITHDRAWAL/.test(name)) add(`Scheme ${sid}.capabilities.servicingActionsSupported`, c.servicingActionsSupported, 'SchemeCapabilities', 'servicingActionsSupported');
    if (/participant level/.test(name)) add('Participant.capabilities.etbCheckSupported', C.etbCheckSupported, 'ParticipantCapabilities', 'etbCheckSupported');
    if (/video KYC/.test(name)) add(`Scheme ${sid}.capabilities.vkycSequencing`, c.vkycSequencing, 'SchemeCapabilities', 'vkycSequencing');
    if (/Booking lists/.test(name)) ['kycMethodsAccepted', 'paymentModesAccepted'].forEach(k => add(`Scheme ${sid}.capabilities.${k}`, c[k], 'SchemeCapabilities', k)); }
  return out;
}

/* Dry run tab: the generator's own trace for each golden declaration, in the order it works.
   Validation checks, facts, every rule's outcome per target, every flow's expansion, every machine check's result. */
/* one declaration with deliberate mistakes, so the dry run also shows warnings, errors and a skipped scheme */
const mistakes = (() => { const S = (id, o) => fd.scheme(id, { effFrom: '2026-12-01T00:00:00+05:30', ...o });
  return { id: 'E-mistakes', title: 'Issuer with mistakes (example for the dry run, not golden)', extra: true,
    why: 'Made for the dry run so warnings and errors can be seen: a calendar-time and an over-long video KYC window, a scheme with no payment mode, auto-renewal without autoRenewalSupported, a reserved KYC method, a waiver with no effect, a malformed SLA window and field constraint.',
    decl: { participant: { role: 'DEPOSIT_ISSUER', actionGroups: ['BOOKING'], capabilities: { etbCheckSupported: false, servicingActionsSupported: ['NOMINEE_UPDATE'],
      slaCommitments: [{ obligation: 'Video KYC after funding', window: 'soon' }], fieldConstraints: [{ field: 'address', maxLength: 40 }] } },
      schemes: [S('E-1', { kyc: ['ISSUER_HOSTED', 'AA_MEDIATED'], pay: ['UPI'], vk: 'AFTER_FUNDING', vkw: 'P5D', mo: ['AUTO_RENEW_PRINCIPAL'], renew: false }),
        S('E-2', { kyc: ['CKYC_LOOKUP'], pay: [], vk: 'BEFORE_FUNDING', vkw: 'P4BD', waiver: { waiverAvailable: true, existingRelationshipRequired: true } }),
        S('E-3', { kyc: ['ISSUER_HOSTED'], pay: ['UPI', 'IMPS'], waiver: { waiverAvailable: true } })] } }; })();
const dry = [...L.goldens(fd), mistakes].map(g => {
  const R = fd.gen(g.decl), gid = g.id;
  const bad = new Set(R.dv.filter(x => x.l === 'e' && x.scope.startsWith('Scheme ')).map(x => x.scope.slice(7)));
  const OK = R.SCH.filter(s => !bad.has(s.id) && s.kyc.length && s.pay.length);
  const rules = fd.RULES.map(r => { const targets = r.lv === 'P' ? [null] : OK;
    return { id: r.id, targets: targets.map(s => ({ t: s ? s.id : '', flows: R.F.filter(f => f.rule === r.id && (s ? f.sid === s.id : true)).map(f => f.id) })),
      log: (R.LOG.find(l => l.st === 'rule' && l.t.startsWith(r.id + ' fired')) || {}).t || '' }; });
  const flowCk = fd.CK.FLOW.map(c => { let fails = 0, ex = ''; R.F.forEach(f => { const v = c.run(R, f); fails += v.length; if (v.length && !ex) ex = f.id + ': ' + v[0]; }); return { id: c.id, kind: 'flow', ran: R.F.length, fails, ex }; });
  const setCk = fd.CK.SET.map(c => { const v = c.run(R); return { id: c.id, kind: 'set', ran: R.F.length, fails: v.length, ex: v[0] || '' }; });
  const sum = (a, b) => a + b;
  if (!g.extra && R.F.length !== (goldens.find(x => x.id === g.id) || { flows: [] }).flows.length) throw new Error('dry run of ' + g.id + ' does not match its golden file');
  return { id: gid, golden: !g.extra, ...(g.extra ? { title: g.title, why: g.why, declaration: g.decl, flows: R.F.map(L.flowRecord) } : {}), log: R.LOG, validate: (R.dv.checks || []).map(c => ({ scope: c.scope, name: c.name, st: c.st, msg: c.msg || '', seen: evidence(g.decl, c.scope, c.name) })), findings: R.dv.map(x => ({ l: x.l, scope: x.scope, msg: x.msg })),
    facts: R.facts.map(f => ({ scope: f.scope, field: f.field, val: f.val, drop: f.drop || [] })), schemes: R.SCH.map(s => ({ id: s.id, gen: !!s.gen, restricted: !!s.restricted, ok: OK.includes(s) })), skip: R.skip,
    rules, trace: R.F.map(f => ({ id: f.id, rule: f.rule, sid: f.sid, n: f.steps.length, log: (R.LOG.find(l => l.st === 'expand' && l.t.startsWith(f.id + ':')) || {}).t || '' })),
    checks: [...flowCk, ...setCk], totals: { flows: R.F.length, steps: R.F.map(f => f.steps.length).reduce(sum, 0), cov: R.cov.length } };
});

const goldenItems = goldens.map(g => hashed({ id: g.id, title: g.title, why: g.why, declaration: g.declaration, flows: g.flows }));
const data = { meta: { tool: 'FD Flow Generator', toolVersion: version, spec: 'FD 0.1.2', built: new Date().toISOString().slice(0, 10), counts: { rules: rules.length, skeletons: skeletons.length, blocks: blocks.length, checks: checks.length, golden: goldenItems.length, trace: trace.length, open: open.length } },
  tests, rules, skeletons, blocks, checks, golden: goldenItems, trace, open, r20, dry };
const out = path.join(__dirname, '..', 'review', 'review-data.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(data));
console.log(`wrote ${path.relative(process.cwd(), out)}: ${(fs.statSync(out).size / 1024).toFixed(0)} KB`, data.meta.counts, 'tests', { checksFailing: tests.checks.failing.length, engine: tests.engine.passing + '/' + tests.engine.total, golden: tests.golden });
