/* Shared by golden.test.js and the review page build: loads the flow generator, holds the golden
   declarations, and measures their coverage (every rule fires; every conditional skeleton item runs
   both ways; every skeleton and block is used). */
const fs = require('fs'), path = require('path'), { JSDOM, VirtualConsole } = require('jsdom');

function loadTool(file) {
  let html = fs.readFileSync(file, 'utf8');
  const HOOK = "renderForm();changed();\n}\n</script>";
  if (!html.includes(HOOK)) throw new Error('hook point not found in ' + file);
  html = html.replace(HOOK, "renderForm();changed();\nwindow.__fd={CK,gen:d=>{D=JSON.parse(JSON.stringify(d));return generate();},PRE,OPS,BL,TPL,RULES,SPEC,scheme,M,CKRUN,GRP,yamlRule,yamlSkel,yamlBlock,blkFile,KY,PY,VK,MO,EC,RES,lb};\n}\n</script>");
  const errors = [];
  const vc = new VirtualConsole(); vc.on('jsdomError', e => errors.push(String(e && e.message || e)));
  const fd = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc }).window.__fd;
  if (!fd) throw new Error('tool did not load: ' + errors.join('; '));
  return fd;
}

/* Fixed dates so the golden flows do not change with the calendar. */
const T0 = '2026-12-01T00:00:00+05:30', FUTURE = '2030-01-01T00:00:00+05:30', END = '2031-12-31T23:59:59+05:30';

/* Each golden declaration: why it exists, and the declaration itself (built with the tool's own helpers). */
function goldens(fd) {
  const S = (id, o) => fd.scheme(id, { effFrom: T0, ...o }), M = fd.M;
  const ALL = fd.GRP.map(g => g[0]);
  return [
    { id: 'G1-issuer-full', title: 'Issuer, every group, two schemes',
      why: 'The reference issuer: video KYC after funding with a waiver on amount and tenure, auto-renewal, nomination, an offer, a holding period; a second plain scheme that allows same-day cancellation. Fires most issuer rules once.',
      decl: { participant: { role: 'DEPOSIT_ISSUER', actionGroups: ALL, capabilities: { etbCheckSupported: true,
          slaCommitments: [{ obligation: 'Video KYC after funding', window: 'P2BD' }, { obligation: 'Grievance resolution', window: 'P30D' }],
          fieldConstraints: [{ field: 'Address.line1', maxLength: 40 }] } },
        schemes: [
          S('S-1', { kyc: ['ISSUER_HOSTED', 'CKYC_LOOKUP'], pay: ['UPI', 'NET_BANKING'], vk: 'AFTER_FUNDING', waiver: { waiverAvailable: true, maxAmount: M(50000), maxTenure: { duration: 365, unit: 'DAY' }, firstDepositExcluded: false, existingRelationshipRequired: false },
            mo: ['AUTO_RENEW_PRINCIPAL', 'CREDIT_TO_LINKED_ACCOUNT'], pf: ['CUMULATIVE', 'QUARTERLY'], nom: true, renew: true, etb: true,
            svc: ['PREMATURE_FULL_WITHDRAWAL', 'NOMINEE_UPDATE', 'MATURITY_INSTRUCTION_UPDATE'], hold: 7, offer: { validFrom: T0, validTo: '2027-01-15T23:59:59+05:30' } }),
          S('S-2', { kyc: ['CKYC_LOOKUP'], pay: ['UPI'], sdc: true })] } },
    { id: 'G2-issuer-restrictive', title: 'Issuer, booking only, a restrictive scheme',
      why: 'The other side of the scheme flags: nomination off (declaration path, R28), video KYC before funding, waiver only for existing customers and not on a first deposit, no same-day cancellation, an effectiveTo and a future effectiveFrom, existing-relationship KYC. Discovery, Servicing, Documents and Grievance left out (R16).',
      decl: { participant: { role: 'DEPOSIT_ISSUER', actionGroups: ['BOOKING'], capabilities: { etbCheckSupported: true } },
        schemes: [
          S('R-1', { kyc: ['ISSUER_HOSTED', 'EXISTING_RELATIONSHIP'], pay: ['UPI', 'IMPS'], vk: 'BEFORE_FUNDING', waiver: { waiverAvailable: true, firstDepositExcluded: true, existingRelationshipRequired: true },
            mo: ['CREDIT_TO_LINKED_ACCOUNT'], pf: ['CUMULATIVE', 'MONTHLY'], nom: false, etb: true, effTo: END }),
          S('R-2', { kyc: ['ISSUER_HOSTED'], pay: ['UPI'], vk: 'EITHER', effFrom: FUTURE, nom: false })] } },
    { id: 'G3-issuer-servicing-only', title: 'Issuer, servicing and documents only',
      why: 'An issuer that services deposits it did not book here: servicing, documents and payout flows start from a sandbox deposit, and BOOKING is refused (R16). Covers the "Booking not declared" branches.',
      decl: { participant: { role: 'DEPOSIT_ISSUER', actionGroups: ['SERVICING', 'DOCUMENTS'], capabilities: { etbCheckSupported: false } },
        schemes: [S('V-1', { kyc: ['ISSUER_HOSTED'], pay: ['UPI'], pf: ['QUARTERLY'], svc: ['PREMATURE_FULL_WITHDRAWAL', 'PAYOUT_ACCOUNT_CHANGE', 'DOCUMENT_REQUEST', 'TAX_DECLARATION_SUBMIT'], hold: 30 })] } },
    { id: 'G4-investor-full', title: 'Investor app, every group',
      why: 'The reference investor app: the mock issuer generates M-1 (video KYC after funding, waiver, field limit), M-2 (before funding) and M-R (restricted). Fires the investor-app sides of the shared rules.',
      decl: { participant: { role: 'INVESTOR_APP', actionGroups: ALL, capabilities: { etbCheckSupported: true, kycMethodsAccepted: ['ISSUER_HOSTED', 'CKYC_LOOKUP'], paymentModesAccepted: ['UPI', 'NET_BANKING'], servicingActionsSupported: ['PREMATURE_FULL_WITHDRAWAL', 'NOMINEE_UPDATE'] } }, schemes: [] } },
    { id: 'G5-investor-booking-only', title: 'Investor app, discovery and booking, one KYC method',
      why: 'A small investor app with no existing-customer shortcut and a non-issuer-hosted KYC method only, so the lost-redirect flow must not appear, and no servicing.',
      decl: { participant: { role: 'INVESTOR_APP', actionGroups: ['DISCOVERY', 'BOOKING'], capabilities: { etbCheckSupported: false, kycMethodsAccepted: ['CKYC_LOOKUP'], paymentModesAccepted: ['UPI'], servicingActionsSupported: [] } }, schemes: [] } },
    { id: 'G6-issuer-every-scheme-nominates', title: 'Issuer, every scheme supports nomination',
      why: 'R39: when no scheme has nomination off, one booking still sends the no-nominee declaration. Also a waiver for existing customers with the existing-customer check on, and one grievance-only group set beside Booking.',
      decl: { participant: { role: 'DEPOSIT_ISSUER', actionGroups: ['BOOKING', 'GRIEVANCE'], capabilities: { etbCheckSupported: true } },
        schemes: [S('N-1', { kyc: ['ISSUER_HOSTED'], pay: ['UPI'], vk: 'AFTER_FUNDING', waiver: { waiverAvailable: true, existingRelationshipRequired: true }, nom: true, etb: true })] } }
  ];
}

/* Walk a flow's skeleton with its parameters and record every conditional item's outcome. */
function branches(fd, tplId, p, out = new Map()) {
  (function walk(id) {
    fd.TPL[id].c.forEach((it, i) => {
      if (typeof it === 'string') return;
      const key = `${id}#${i}`;
      if (it.tpl) { if (it.if) { const v = !!it.if(p); add(out, key, v, it.cond); if (v) walk(it.tpl); } else walk(it.tpl); return; }
      if (it.each) return;
      if (it.if) add(out, key, !!it.if(p), it.cond);
    });
  })(tplId);
  return out;
}
const add = (m, k, v, cond) => { const e = m.get(k) || { t: false, f: false, cond }; e[v ? 't' : 'f'] = true; m.set(k, e); };

function allConditionals(fd) {
  const keys = [];
  Object.entries(fd.TPL).forEach(([id, t]) => t.c.forEach((it, i) => { if (typeof it !== 'string' && it.if) keys.push({ key: `${id}#${i}`, tpl: id, item: it.b || it.tpl, cond: it.cond || '' }); }));
  return keys;
}

function coverage(fd, results) {
  const fired = new Set(), tpls = new Set(), blocks = new Set(), br = new Map();
  results.forEach(({ g }) => g.F.forEach(f => { fired.add(f.rule); tpls.add(f.tpl); f.blocks.forEach(b => blocks.add(b)); branches(fd, f.tpl, f.p, br); }));
  /* skeletons reached by inlining count as used */
  const used = new Set(tpls); let grew = true;
  while (grew) { grew = false; for (const id of [...used]) fd.TPL[id].c.forEach(it => { if (it && it.tpl && !used.has(it.tpl)) { used.add(it.tpl); grew = true; } }); }
  const conds = allConditionals(fd).map(c => ({ ...c, ...(br.get(c.key) || { t: false, f: false }) }));
  return {
    rulesNotFired: fd.RULES.map(r => r.id).filter(id => !fired.has(id)),
    skeletonsUnused: Object.keys(fd.TPL).filter(id => !used.has(id)),
    blocksUnused: Object.keys(fd.BL).filter(id => !blocks.has(id)),
    branchesOneWay: conds.filter(c => !(c.t && c.f)),
    conds, fired: [...fired]
  };
}

/* What is stored per flow: everything a reviewer reads, nothing that changes with the clock. */
const flowRecord = f => ({ id: f.id, type: f.type, rule: f.rule, tpl: f.tpl, group: f.group, name: f.name, why: f.why, blocks: f.blocks,
  steps: f.steps.map(s => ({ who: s.who, msg: s.msg, mode: s.mode, exp: s.exp, block: s.block })) });

function runGoldens(fd) {
  return goldens(fd).map(G => { const g = fd.gen(G.decl); return { G, g }; });
}

module.exports = { loadTool, goldens, runGoldens, coverage, flowRecord, branches, allConditionals };
