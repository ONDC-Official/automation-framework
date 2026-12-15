/* node tests/r20-walkthrough.test.js review/index.html flowgen/index.html [random declarations=3000] [seed=11]
   The review page's "Booking variants" tab explains rule R20 with its own copy of the R20 arithmetic (r20plan).
   1. That copy must give exactly what the generator gives: same flows, same picked values, same coverage rows,
      on the tab's examples and on random declarations (issuers and investor apps, reserved values, EITHER, empty lists).
   2. Every example, scheme and stage renders, the controls work, and what the tab claims is true of the real flows. */
const fs = require('fs'), path = require('path'), { JSDOM, VirtualConsole } = require('jsdom'), L = require('./golden-lib.js');
const page = process.argv[2] || 'review/index.html', tool = process.argv[3] || 'flowgen/index.html', N = +(process.argv[4] || 3000);
let seed = +(process.argv[5] || 11) >>> 0 || 1;
let bad = 0; const say = (ok, m) => { console.log((ok ? 'PASS ' : 'FAIL ') + m); if (!ok) bad++; };
const html = fs.readFileSync(page, 'utf8'), dataTxt = fs.readFileSync(path.join(path.dirname(page), 'review-data.json'), 'utf8'), D = JSON.parse(dataTxt);

/* ---------- 1. the page's arithmetic against the engine ---------- */
const m = /\/\* r20plan:[\s\S]*?\*\/\n([\s\S]*?)\/\* end r20plan \*\//.exec(html);
say(!!m, 'the page has one marked copy of the R20 arithmetic');
const r20plan = new Function(m[1] + '\nreturn r20plan;')();
const fd = L.loadTool(tool), lb = fd.lb;
const rnd = () => { seed ^= seed << 13; seed >>>= 0; seed ^= seed >> 17; seed ^= seed << 5; seed >>>= 0; return seed / 4294967296; };
const pick = a => a[Math.floor(rnd() * a.length)], chance = p => rnd() < p;
const subset = (a, min = 1) => { let s = a.filter(() => chance(.45)); while (s.length < min) s = [...new Set([...s, pick(a)])]; return a.filter(x => s.includes(x)); };
const E = D.r20.enums, all = k => E[k].all;
function randomDecl() {
  const groups = ['DISCOVERY', 'BOOKING', 'SERVICING'].filter(g => g === 'BOOKING' ? chance(.9) : chance(.5));
  if (chance(.3)) return { participant: { role: 'INVESTOR_APP', actionGroups: groups.length ? groups : ['BOOKING'], capabilities: { etbCheckSupported: chance(.5),
    kycMethodsAccepted: subset(all('KYC')), paymentModesAccepted: subset(all('Payment')), ...(chance(.4) ? { entityClassesAccepted: subset(all('Entity'), 0) } : {}), servicingActionsSupported: [] } }, schemes: [] };
  const n = 1 + Math.floor(rnd() * 3), schemes = [];
  for (let i = 0; i < n; i++) {
    const mo = subset(all('Maturity')), vk = pick(all('Video KYC'));
    const s = fd.scheme('S-' + (i + 1), { effFrom: '2026-12-01T00:00:00+05:30', kyc: subset(all('KYC')), pay: subset(all('Payment')), vk, mo, renew: mo.some(x => x.startsWith('AUTO_RENEW')), nom: chance(.5),
      ...(vk !== 'NOT_REQUIRED' && chance(.4) ? { waiver: { waiverAvailable: true, maxAmount: fd.M(50000) } } : {}) });
    if (chance(.4)) s.capabilities.entityClassesAccepted = subset(all('Entity'), 0);
    if (i === 0 && !s.capabilities.kycMethodsAccepted.includes('ISSUER_HOSTED')) s.capabilities.kycMethodsAccepted.unshift('ISSUER_HOSTED');
    schemes.push(s);
  }
  return { participant: { role: 'DEPOSIT_ISSUER', actionGroups: groups.length ? groups : ['BOOKING'], capabilities: { etbCheckSupported: chance(.5) } }, schemes };
}
function compare(decl) {
  const R = fd.gen(decl), B = (decl.participant.actionGroups || []).includes('BOOKING'), diffs = [];
  const skipped = new Set(R.dv.filter(x => x.l === 'e' && x.scope.startsWith('Scheme ')).map(x => x.scope.slice(7)));
  R.SCH.filter(s => !skipped.has(s.id)).forEach(s => {
    const p = r20plan(s, B), eng = R.F.filter(f => f.rule === 'R20' && f.sid === s.id), ec = R.cov.filter(c => eng.some(f => f.id === c[c.length - 1]));
    const mine = p.stop ? [] : p.flows;
    if (mine.length !== eng.length) { diffs.push(`${s.id}: page ${mine.length} flows, engine ${eng.length}`); return; }
    mine.forEach((f, j) => { const e = eng[j];
      if (f.id !== e.id || f.picks.KYC.v !== e.p.kyc || f.picks.Payment.v !== e.p.pay || f.picks['Video KYC'].v !== e.p.vk || e.p.mi !== ', maturityInstruction ' + f.picks.Maturity.v || !e.why.includes(lb(f.picks.Entity.v).toLowerCase()))
        diffs.push(`${e.id}: page ${JSON.stringify(Object.fromEntries(Object.entries(f.picks).map(([k, v]) => [k, v.v])))} engine ${JSON.stringify(e.p)} ${e.why}`); });
    const pc = p.stop ? [] : p.covs;
    if (pc.length !== ec.length || pc.some((r, j) => ec[j][0] !== s.id || ec[j][1] !== r[0] || ec[j][2] !== lb(r[1]) || ec[j][3] !== r[2])) diffs.push(`${s.id}: coverage rows differ`);
  });
  return { diffs, flows: R.F.filter(f => f.rule === 'R20').length };
}
{ let d = [], flows = 0, decls = 0; const shapes = { wrap: 0, either: 0, reserved: 0, emptyDefault: 0, mock: 0, noBooking: 0 };
  const run = decl => { const r = compare(decl); d = d.concat(r.diffs); flows += r.flows; decls++;
    const P = decl.participant, sc = decl.schemes || [];
    if (!(P.actionGroups || []).includes('BOOKING')) shapes.noBooking++;
    if (P.role === 'INVESTOR_APP') shapes.mock++;
    sc.forEach(s => { const c = s.capabilities; if (c.vkycSequencing === 'EITHER') shapes.either++; if ((c.kycMethodsAccepted || []).some(v => E.KYC.reserved.includes(v))) shapes.reserved++; if (!(c.entityClassesAccepted || []).length) shapes.emptyDefault++;
      const ls = [c.kycMethodsAccepted.length, c.paymentModesAccepted.length, (s.maturityOptionsSupported || []).length]; if (new Set(ls).size > 1) shapes.wrap++; }); };
  L.goldens(fd).forEach(g => run(g.decl));
  for (let i = 0; i < N; i++) run(randomDecl());
  say(!d.length, `page arithmetic = engine on ${decls} declarations (6 golden + ${N} random), ${flows} R20 flows${d.length ? ': ' + d.slice(0, 5).join(' | ') : ''}`);
  say(Object.values(shapes).every(n => n > 20), 'the random declarations include every shape the tab explains: ' + JSON.stringify(shapes));
}
/* the engine's R20 rule called directly, so cases a valid declaration never reaches (an empty maturity list) are compared too */
{ const R20 = fd.RULES.find(r => r.id === 'R20'), d = []; let n = 0;
  for (let i = 0; i < 3000; i++) {
    const s = { id: pick(['S-1', 'M-1', 'M-2', 'M-R']), kyc: subset(all('KYC').filter(v => !E.KYC.reserved.includes(v))), pay: subset(all('Payment')), vk: subset(['BEFORE_FUNDING', 'AFTER_FUNDING', 'NOT_REQUIRED']),
      mo: chance(.3) ? [] : subset(all('Maturity')), ec: chance(.5) ? [] : ['INDIVIDUAL_RESIDENT'], gen: chance(.4) ? 1 : 0, restricted: chance(.1) ? 1 : 0, waiver: chance(.3) ? {} : null, nom: true };
    const B = chance(.9), x = { B, log() {}, base: (sc, o) => o }, eng = R20.run(x, s), p = r20plan(s, B), mine = p.stop ? [] : p.flows; n += eng.length;
    if (eng.length !== mine.length || mine.some((f, j) => f.id !== eng[j].id || f.picks.KYC.v !== eng[j].p.kyc || f.picks.Payment.v !== eng[j].p.pay || f.picks['Video KYC'].v !== eng[j].p.vk
      || eng[j].p.mi !== ', maturityInstruction ' + f.picks.Maturity.v || !eng[j].why.includes(lb(f.picks.Entity.v).toLowerCase())
      || JSON.stringify(eng[j].covs) !== JSON.stringify(p.covs.filter(r => r[2] === f.id).map(r => [s.id, r[0], lb(r[1])]))))
      d.push(JSON.stringify(s)); }
  say(!d.length, `page arithmetic = the engine's R20 rule called directly on 3000 crafted schemes (empty lists, mock and restricted schemes), ${n} flows${d.length ? ': ' + d[0] : ''}`); }

/* the stored examples are the engine's output today */
{ const ex = D.r20.examples; let ok = true, why = '';
  ex.forEach(e => e.schemes.forEach(s => { if (!s.s) return; const p = r20plan(s.s, e.B), fl = p.stop ? [] : p.flows;
    if (fl.length !== s.flows.length || fl.some((f, j) => f.id !== s.flows[j].id)) { ok = false; why += ` ${e.id}/${s.id}`; } }));
  say(ok, 'every stored example agrees with the page arithmetic' + why);
  const shown = ex.flatMap(e => e.schemes.map(s => ({ e, s, p: s.s ? r20plan(s.s, e.B) : { stop: 'invalid' } })));
  say(shown.some(x => x.p.stop === 'booking') && shown.some(x => x.p.stop === 'restricted') && shown.some(x => x.p.one) && shown.some(x => x.p.flows && x.p.flows.some(f => Object.values(f.picks).some(q => q.wrap)))
    && shown.some(x => x.s.raw.vkycSequencing === 'EITHER') && shown.some(x => x.s.dropped.length), 'the examples show both stops, the extra mock scheme, wrap-around, EITHER and a dropped reserved value');
}

/* ---------- 2. the tab itself ---------- */
(async () => {
  const errors = [], vc = new VirtualConsole(); vc.on('jsdomError', e => errors.push(String(e && (e.stack || e.message) || e)));
  const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc, url: 'https://example.test/review/',
    beforeParse(w) { w.scrollTo = () => {}; w.Element.prototype.scrollIntoView = function () {}; w.fetch = async () => ({ ok: true, body: null, text: async () => dataTxt }); } });
  const w = dom.window, doc = w.document, sleep = ms => new Promise(r => setTimeout(r, ms)), $ = s => doc.querySelector(s), $$ = s => [...doc.querySelectorAll(s)];
  const click = el => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  const change = (el, v) => { el.value = v; el.dispatchEvent(new w.Event('change', { bubbles: true })); };
  await sleep(80); w.location.hash = 'variants'; await sleep(30);
  say(/Booking variants/.test($('#tabs').textContent) && $('#tabs a[aria-current=page]').textContent === 'Booking variants', 'the tab is listed and opens');
  say($$('.vpipe [data-vs]').length === 8, 'eight stages');
  const stage = i => { click($(`[data-vs="${i}"]`)); return $('.hwstage').textContent; };
  /* every example, scheme and stage renders */
  let renders = 0, codeMissing = [], sameRows = [], stops = [];
  const ex = D.r20.examples;
  for (let x = 0; x < ex.length; x++) {
    change($('#vwX'), String(x));
    for (let s = 0; s < ex[x].schemes.length; s++) {
      change($('#vwS'), String(s)); const sc = ex[x].schemes[s];
      for (let i = 0; i < 8; i++) { const t = stage(i); renders++;
        if (!t || /undefined|NaN|\[object/.test(t)) errors.push(`render ${ex[x].id}/${sc.id} stage ${i + 1}: ${t.slice(0, 120)}`);
        const stopped = /R20 stops here/.test(t);
        if (!sc.flows.length && i > 0 && !stopped) errors.push(`${ex[x].id}/${sc.id} has no flows but stage ${i + 1} does not stop`);
        if (sc.flows.length && [0, 1, 2, 3, 4, 6].includes(i) && !$('.hwstage .vcode pre')) codeMissing.push(`${ex[x].id}/${sc.id} stage ${i + 1}`);
        if (sc.flows.length && i === 4 && !/identical to the ones the generator wrote/.test(t)) sameRows.push(`${ex[x].id}/${sc.id}`);
        if (stopped && i === 1) stops.push(`${ex[x].id}/${sc.id}`);
      }
    }
  }
  say(!errors.length, `${renders} stage renders (every example, scheme and stage) without errors${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
  say(!codeMissing.length, 'stages 1–5 and 7 show the matching part of R20\'s code' + (codeMissing.length ? ': missing ' + codeMissing.slice(0, 4).join(', ') : ''));
  say(!sameRows.length, 'stage 5 confirms the coverage rows equal the generator\'s for every scheme with flows' + (sameRows.length ? ': not for ' + sameRows.join(', ') : ''));
  say(stops.join(',') === 'G4/M-R,I3/M-R,G3/V-1', 'R20 stops exactly for M-R (restricted) and G3 (no BOOKING): ' + stops.join(','));
  /* stage 3 on W-1: three flows, wrap on Video KYC, the step buttons and play */
  change($('#vwX'), String(ex.findIndex(e => e.id === 'W'))); stage(3);
  say(/Flow A/.test($('.vnow').textContent) && $$('.vgrid td.later').length > 0, 'build stage starts at flow A with later flows still empty');
  click($('[data-vi="1"]')); click($('[data-vi="1"]'));
  const t3 = $('.hwstage').textContent;
  say(/Flow C/.test($('.vnow').textContent) && /2 mod 2 = 0/.test(t3) && /wrapped/.test(t3) && $('[data-vi="1"]').disabled, 'stepping to flow C shows "2 mod 2 = 0", the wrap mark, and Next stops at the last flow');
  say(/Values used so far: 12 of 12/.test(t3), 'after the last flow every value of W-1 is used (12 of 12)');
  click($('[data-vi="-1"]')); click($('[data-vi="-1"]'));
  click($('[data-vplay]')); await sleep(3000);
  say(/Flow C/.test($('.vnow').textContent) && /Play all/.test($('[data-vplay]').textContent), 'Play steps through every flow and stops at the end');
  /* stage 6: the matrix */
  stage(5); const hits = $$('.vmx td.hit').length, cells = $$('.vmx td').length;
  say(hits === 3 && cells === 9, `W-1 KYC × Payment: 3 of 9 pairs run together (${hits}/${cells})`);
  change($('#vwA2'), 'Video KYC');
  say($$('.vmx td').length === 6, 'the matrix follows the chosen lists (KYC × Video KYC: 6 cells)');
  /* stage 7: the claim "values only change their own blocks" holds for every pair of flows in every example */
  let claim = [];
  ex.forEach(e => e.schemes.forEach(sc => { const fl = sc.flows; for (let a = 0; a < fl.length; a++) for (let b = a + 1; b < fl.length; b++) {
    const ka = fl[a].steps.map(s => s.block + '|' + s.msg + '|' + s.exp), kb = fl[b].steps.map(s => s.block + '|' + s.msg + '|' + s.exp);
    const only = [...ka.filter(k => !kb.includes(k)), ...kb.filter(k => !ka.includes(k))].map(k => k.split('|')[0]);
    const other = only.filter(bk => !/^KYC_|^PAY$|^VKYC$|^APP_CREATE$/.test(bk));
    if (other.length) claim.push(`${fl[a].id} vs ${fl[b].id}: ${[...new Set(other)].join(',')}`); } }));
  say(!claim.length, 'in every example, two booking flows differ only in the KYC, PAY, VKYC and APP_CREATE blocks' + (claim.length ? ': ' + claim.slice(0, 3).join(' | ') : ''));
  change($('#vwX'), String(ex.findIndex(e => e.id === 'W'))); stage(6);
  const t7 = $('.hwstage').textContent;
  say(/VKYC before PAY/.test(t7) && $$('.vdiff tr.same').length > 0 && $$('.vdiff tr.dc, .vdiff tr.da, .vdiff tr.db').length > 0, 'steps stage: W-1/A places VKYC before PAY; the side-by-side shows identical and changed steps');
  change($('#vwFb'), '1'); const nd = /(\d+) of (\d+) steps are identical; the differences are all in ([A-Z_, ]+)/.exec($('.hwstage').textContent);
  say(nd && nd[3].split(', ').every(b => /^KYC_|^PAY$|^VKYC$|^APP_CREATE$/.test(b)), 'the side-by-side names only those blocks: ' + (nd ? nd[0] : 'no summary'));
  say($$('.vdiff tr.dc').some(r => [...r.cells].every(c => /APP_CREATE/.test(c.textContent))), 'a step changed in place (application.create with another maturityInstruction) shows as one row, left and right');
  /* your own lists */
  change($('#vwX'), '-1'); stage(2);
  say(/n = max\(3, 2, 2, 2, 1\) = 3/.test($('.hwstage').textContent), 'own lists start at 3 KYC, 2 payment, EITHER, 2 maturity: n = 3');
  stage(1); click($('[data-vt="Payment|IMPS"]')); click($('[data-vt="KYC|AA_MEDIATED"]'));
  const t1 = $('.hwstage').textContent;
  say(/reserved in 0\.1\.2/.test(t1) && $$('.vread .vc.res').length >= 1, 'adding a reserved KYC value shows it dropped');
  stage(2); say(/n = max\(3, 3, 2, 2, 1\) = 3/.test($('.hwstage').textContent) && /3 × 3 × 2 × 2 × 1/.test($('.hwstage').textContent), 'adding IMPS: 3 payment modes, 36 combinations, still 3 flows');
  stage(1); click($('[data-vt="Payment|UPI"]')); click($('[data-vt="Payment|IMPS"]')); click($('[data-vt="Payment|NET_BANKING"]'));
  say($$('.vread [data-vt^="Payment|"][aria-pressed=true]').length === 1, 'the last payment mode cannot be removed');
  stage(0); const cb = $('[data-vo="B"]'); cb.checked = false; cb.dispatchEvent(new w.Event('change', { bubbles: true }));
  say(/no booking flows/.test($('.hwstage').textContent) && /R20 stops here/.test(stage(3)), 'turning BOOKING off stops R20 at the gate');
  say(/Needs a real example|R20 stops here/.test(stage(6)), 'own lists: the steps stage asks for a real example');
  /* links in and keys */
  w.location.hash = 'rules/R20'; await sleep(30);
  say(!!$('#detail a[href="#variants"]'), 'rule R20 links to the tab');
  w.location.hash = 'overview'; await sleep(30); say(!!$('#main a[href="#variants"]'), 'the overview links to the tab');
  w.location.hash = 'variants'; await sleep(30); const before = w.location.hash;
  doc.body.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'j', bubbles: true })); await sleep(20);
  say(w.location.hash === before, 'list keys do nothing on the tab');
  say(!errors.length, 'no script errors' + (errors.length ? ': ' + errors.slice(0, 2).join(' | ') : ''));
  console.log(bad ? `\n${bad} FAILED` : '\nALL PASS'); process.exit(bad ? 1 : 0);
})();
