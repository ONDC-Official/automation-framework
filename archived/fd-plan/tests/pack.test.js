// node tests/pack.test.js : the protocol pack in fd-plan/pack/ is right against the spec and runs.
//   supported-values.yaml and templates/ are what the spec generates today (no drift), and every template validates
//   errors.yaml agrees with the spec's error catalogue, classes and reasons
//   journey.yaml names only real states and actions, covers every state, and every transition has a source
//   rules/*.ts and rules/declaration/*.ts type-check, and every rule's own cases pass
//   the declaration checks pass the guide's spec-valid declarations and catch broken ones
//   the tool embeds exactly these files (fdpack)
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process'), Y = require('yaml'), ts = require('typescript');
const B = require('./build-pack.js');
const PACK = B.PACK, S = B.S, SC = S.components.schemas;
let bad = 0; const say = (ok, m) => { console.log((ok ? 'PASS ' : 'FAIL ') + m); if (!ok) bad++; };
const rd = f => fs.readFileSync(path.join(PACK, f), 'utf8');
const OPS = []; for (const it of Object.values(S.paths)) for (const o of Object.values(it)) if (o && o['x-fd-action']) OPS.push(o);
const ACTIONS = new Set(OPS.map(o => o['x-fd-action']));
for (const o of OPS) for (const cn of Object.keys(o.callbacks || {})) ACTIONS.add(cn);

/* 1. generated files have not drifted from the spec */
say(rd('supported-values.yaml') === B.supportedValues(), 'supported-values.yaml is what the spec generates today');
const sv = Y.parse(rd('supported-values.yaml'));
const resvSchemas = Object.keys(sv).filter(k => sv[k].reserved);
say(resvSchemas.length === 17, `17 schemas carry reserved values, as the guide's Unsupported Values page says (${resvSchemas.length})`);
const { files: tpl, bad: tplBad } = B.templates();
const onDisk = {}; (function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else onDisk[path.relative(PACK, p).split(path.sep).join('/')] = fs.readFileSync(p, 'utf8'); } })(path.join(PACK, 'templates'));
say(Object.keys(tpl).length === Object.keys(onDisk).length && Object.entries(tpl).every(([f, t]) => onDisk[f] === t), `templates/ is what the spec generates today (${Object.keys(tpl).length} files)`);
say(!tplBad.length, 'every template, rendered with test values, validates against its spec schema' + (tplBad.length ? ': ' + tplBad.slice(0, 3).join(' | ') : ''));
const withBody = OPS.filter(o => o.requestBody).map(o => o['x-fd-action']);
const tplActions = new Set(Object.keys(tpl).map(f => f.split('/').pop().replace(/\.response\.yaml$|\.yaml$/, '')));
const cbs = OPS.flatMap(o => Object.keys(o.callbacks || {}));
const sync = OPS.filter(o => o['x-fd-mode'] === 'SYNC').map(o => o['x-fd-action']);
say(withBody.every(a => tplActions.has(a)) && cbs.every(c => tplActions.has(c)) && sync.every(a => Object.keys(tpl).some(f => f.endsWith('/' + a + '.response.yaml'))),
  `every request body, callback and SYNC response in the spec has a template (${withBody.length} requests, ${cbs.length} callbacks, ${sync.length} responses)`);

/* 2. errors.yaml */
const E = Y.parse(rd('errors.yaml')), cat = SC.Error['x-fd-error-codes'];
say(JSON.stringify(Object.keys(E.catalogue).sort()) === JSON.stringify(Object.keys(cat).sort()) && Object.entries(E.catalogue).every(([c, v]) => v.class === cat[c].class && v.reason === cat[c].reason && v.retryable === cat[c].retryable),
  `errors.yaml catalogue equals the spec's x-fd-error-codes (${Object.keys(cat).length} codes)`);
const classes = new Set(SC.ErrorClass.enum), reasons = new Set(SC.RejectionReason.enum), errBad = [];
for (const [k, v] of Object.entries(E.findings)) {
  if (!/^l[0-3]\.[a-zA-Z]+$/.test(k)) errBad.push(k + ': name');
  if (!['NACK', 'error', 'replay', 'none'].includes(v.reply)) errBad.push(k + ': reply');
  if (v.class && !classes.has(v.class)) errBad.push(k + ': class ' + v.class);
  if (v.reason && !reasons.has(v.reason)) errBad.push(k + ': reason ' + v.reason);
  if (v.code && (!cat[v.code] || cat[v.code].class !== v.class || (v.reason && cat[v.code].reason !== v.reason))) errBad.push(k + ': code ' + v.code);
  if ((v.reply === 'NACK' || v.reply === 'error') && !('code' in v)) errBad.push(k + ': code missing (write null)');
  if (!v.source) errBad.push(k + ': source');
  if (v.reply === 'error' && v.reason === 'FIELD_CONSTRAINT_VIOLATED' && (v.class !== 'PROTOCOL' || v.retryable !== false)) errBad.push(k + ': FIELD_CONSTRAINT_VIOLATED must be PROTOCOL, not retryable');
}
say(!errBad.length, `errors.yaml: every finding has a reply, a real class and reason, a catalogued or null code, and a source (${Object.keys(E.findings).length} findings)` + (errBad.length ? ': ' + errBad.join(', ') : ''));

/* 3. journey.yaml */
const J = Y.parse(rd('journey.yaml')), jBad = [];
const machines = { application: 'ApplicationState', payment: 'PaymentState', refund: 'RefundState', deposit: 'DepositState', servicingRequest: 'ServicingRequestState', grievance: 'GrievanceState', consent: 'ConsentState' };
for (const [m, en] of Object.entries(machines)) {
  const keys = Object.keys(J[m] || {}), want = SC[en].enum;
  keys.filter(k => !want.includes(k)).forEach(k => jBad.push(`${m}.${k} is not a ${en} value`));
  want.filter(v => !keys.includes(v)).forEach(v => jBad.push(`${en} ${v} has no entry in ${m}`));
}
const appStates = new Set(SC.ApplicationState.enum), EVENTS = new Set(['resolved', 'window_lapsed', 'deposit_creation_failed', 'valueDate_reached', 'provider_accepted']);
const isAction = k => ACTIONS.has(k) || ACTIONS.has(k.split('.')[0]) || (k.startsWith('vkyc.'));
for (const [st, v] of Object.entries(J.application)) {
  for (const a of v.allow || []) if (!ACTIONS.has(a)) jBad.push(`${st}.allow: ${a} is not a spec action`);
  for (const [k, t] of Object.entries(v.on || {})) {
    if (!isAction(k) && !EVENTS.has(k)) jBad.push(`${st}.on: ${k} is neither a spec action nor a named event`);
    if (t.to !== 'previous' && !appStates.has(t.to)) jBad.push(`${st}.on.${k}: ${t.to} is not an ApplicationState`);
    if (!t.src) jBad.push(`${st}.on.${k}: no src`);
  }
}
for (const a of [...J.anyState.application, ...J.start.allow]) if (!ACTIONS.has(a)) jBad.push(`${a} is not a spec action`);
for (const s of [...J.cancel.from, ...J.quoteExpiry.from]) if (!appStates.has(s)) jBad.push(`cancel/expiry from ${s}`);
// terminal states agree with the spec's ApplicationState table
const table = SC.ApplicationState.description.split('\n').filter(l => /^\| `/.test(l)).map(l => l.split('|').map(x => x.trim()));
for (const r of table) { const st = r[1].replace(/`/g, ''), term = r[2] === '✔'; if (!!(J.application[st] || {}).terminal !== term) jBad.push(`${st}: terminal is ${term} in the spec`); }
// every action in a transition is allowed in that state
for (const [st, v] of Object.entries(J.application)) for (const k of Object.keys(v.on || {})) if (ACTIONS.has(k) && !(v.allow || []).includes(k)) jBad.push(`${st}: ${k} leads somewhere but is not allowed`);
say(!jBad.length, `journey.yaml: ${Object.keys(machines).length} state machines cover every spec state, name only spec actions, agree on terminal states, and every transition has a source` + (jBad.length ? ': ' + jBad.slice(0, 6).join('; ') : ''));
const inferred = Object.values(J.application).flatMap(v => Object.values(v.on || {})).filter(t => /^order|ASSUMPTION/.test(t.src)).length;
console.log(`     (${inferred} application transitions are inferred from the step order or marked ASSUMPTION: the ones to confirm with the spec owners)`);

/* 4. TypeScript: type-check everything, then run every rule's cases */
const tsFiles = []; (function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (f.endsWith('.ts')) tsFiles.push(p); } })(path.join(PACK, 'rules'));
const opts = { strict: true, noImplicitAny: false, noEmit: true, target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, lib: ['lib.es2020.d.ts'], skipLibCheck: true, types: [] };
const prog = ts.createProgram(tsFiles, opts), diags = ts.getPreEmitDiagnostics(prog);
say(!diags.length, `rules: ${tsFiles.length} TypeScript files type-check (strict)` + (diags.length ? ': ' + diags.slice(0, 3).map(d => (d.file ? path.basename(d.file.fileName) + ': ' : '') + ts.flattenDiagnosticMessageText(d.messageText, ' ')).join(' | ') : ''));
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'fdpack-'));
for (const f of tsFiles) { const rel = path.relative(path.join(PACK, 'rules'), f).replace(/\.ts$/, '.js'), dst = path.join(out, rel); fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, ts.transpileModule(fs.readFileSync(f, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText); }
const ruleFiles = fs.readdirSync(path.join(PACK, 'rules')).filter(f => f.endsWith('.ts') && f !== 'types.ts');
let cases = 0; const caseBad = [], ruleBad = [];
for (const f of ruleFiles) {
  const { rule } = require(path.join(out, f.replace(/\.ts$/, '.js')));
  if (!rule || rule.id !== f.replace(/\.ts$/, '')) { ruleBad.push(f + ': id must equal the file name'); continue; }
  if (!E.findings[rule.finding]) ruleBad.push(f + ': finding ' + rule.finding + ' not in errors.yaml');
  rule.appliesTo.filter(a => !ACTIONS.has(a)).forEach(a => ruleBad.push(f + ': ' + a + ' is not a spec action'));
  if (!rule.source) ruleBad.push(f + ': no source');
  if (!rule.cases.some(c => c.expect === null) || !rule.cases.some(c => c.expect)) ruleBad.push(f + ': needs a passing and a failing case');
  for (const c of rule.cases) { cases++; const h = rule.check.call(rule, c.ctx), got = h ? h.finding : null;
    if (got !== c.expect) caseBad.push(`${rule.id} › ${c.name}: expected ${c.expect}, got ${got}`);
    if (h && !E.findings[h.finding]) caseBad.push(`${rule.id} › ${c.name}: finding ${h.finding} not in errors.yaml`);
    if (h && E.findings[h.finding].fieldPath === 'required' && !h.fieldPath) caseBad.push(`${rule.id} › ${c.name}: ${h.finding} needs fieldPath`); }
}
say(!ruleBad.length, `rules: ${ruleFiles.length} L2 rules each name a real finding, spec actions, a source, and both kinds of case` + (ruleBad.length ? ': ' + ruleBad.join('; ') : ''));
say(!caseBad.length, `rules: all ${cases} rule cases pass` + (caseBad.length ? ': ' + caseBad.join('; ') : ''));
// preconditions.ts holds exactly the spec's x-fd-precondition texts
const { PRECONDITIONS } = require(path.join(out, 'preconditions.js'));
const specPre = Object.fromEntries(OPS.filter(o => o['x-fd-precondition']).map(o => [o['x-fd-action'], o['x-fd-precondition']]));
say(JSON.stringify(Object.keys(PRECONDITIONS).sort()) === JSON.stringify(Object.keys(specPre).sort()) && Object.entries(PRECONDITIONS).every(([a, p]) => p.text === specPre[a] && p.purposes.every(x => SC.ConsentPurpose.enum.includes(x))),
  `preconditions.ts encodes exactly the spec's ${Object.keys(specPre).length} x-fd-precondition texts, with real consent purposes`);

/* 5. declaration checks on the guide's spec-valid declarations, and on broken ones */
const py = `import json,re\nsrc=open(${JSON.stringify(path.join(__dirname, 'guide-examples.py'))},encoding='utf-8').read()\na=src.index('M = lambda');b=src.index('\\nparty = ')\nexec(src[a:b])\nprint(json.dumps({'ip':issuer_participant,'scheme':scheme,'rc':ratecard,'inv':investor_participant}))`;
const FX = JSON.parse(cp.execFileSync('python3', ['-c', py], { encoding: 'utf8' }));
const reserved = new Set(Object.values(sv).flatMap(v => v.reserved || []));
const dv = ['completeness', 'consistency', 'supported'].flatMap(n => require(path.join(out, 'declaration', n + '.js')).checks);
const runDv = d => dv.flatMap(c => c.run(d, { reserved }));
const clone = o => JSON.parse(JSON.stringify(o));
const issuer = () => ({ participant: clone(FX.ip), schemes: [clone(FX.scheme)], rateCards: [clone(FX.rc)] });
const investor = () => ({ participant: { ...clone(FX.inv), capabilities: { ...clone(FX.inv.capabilities), webhooksSupported: [...FX.inv.capabilities.webhooksSupported] } } });
const errs = d => runDv(d).filter(f => f.level === 'error');
say(!errs(issuer()).length, 'DV: the guide\'s issuer declaration (participant, scheme, rate card) passes with no error' + (errs(issuer()).length ? ': ' + errs(issuer()).map(f => f.message).join('; ') : ''));
say(!errs(investor()).length, 'DV: the guide\'s investor app declaration passes with no error' + (errs(investor()).length ? ': ' + errs(investor()).map(f => f.message).join('; ') : ''));
const broken = [
  ['no scheme accepts ISSUER_HOSTED', () => { const d = issuer(); d.schemes[0].capabilities.kycMethodsAccepted = ['CKYC_LOOKUP']; return d; }, 'issuer-hosted-kyc'],
  ['vkycWindow of 3 business days', () => { const d = issuer(); d.schemes[0].capabilities.vkycWindow = 'P3BD'; return d; }, 'vkyc-window'],
  ['a tenure the rate card does not cover', () => { const d = issuer(); d.schemes[0].tenureOptions.push({ duration: 60, unit: 'MONTH' }); return d; }, 'rate-card-covers-scheme'],
  ['a rate card for an unknown scheme', () => { const d = issuer(); d.rateCards[0].schemeId = 'SCH-NONE'; return d; }, 'rate-card-covers-scheme'],
  ['min above max', () => { const d = issuer(); d.schemes[0].amountBounds.min.amount = '2000000.00'; return d; }, 'amount-bounds'],
  ['duplicate scheme ids', () => { const d = issuer(); d.schemes.push(clone(d.schemes[0])); return d; }, 'scheme-ids-unique'],
  ['auto-renew without autoRenewalSupported', () => { const d = issuer(); d.schemes[0].capabilities.autoRenewalSupported = false; return d; }, 'flags-agree'],
  ['effectiveTo before effectiveFrom', () => { const d = issuer(); d.schemes[0].effectiveTo = '2026-01-01T00:00:00+05:30'; return d; }, 'time-windows'],
  ['investor app missing a Booking webhook', () => { const d = investor(); d.participant.capabilities.webhooksSupported = d.participant.capabilities.webhooksSupported.filter(w => w !== 'on_refund_status'); return d; }, 'webhooks-for-groups'],
  ['investor app with Booking and no payment mode', () => { const d = investor(); d.participant.capabilities.paymentModesAccepted = []; return d; }, 'investor-booking-lists'],
  ['no action group', () => { const d = investor(); d.participant.actionGroups = []; return d; }, 'groups-declared'],
];
const missed = broken.filter(([, mk, id]) => !errs(mk()).some(f => f.check === id)).map(([n]) => n);
say(!missed.length, `DV: ${broken.length} broken declarations are each caught by the right check` + (missed.length ? ': missed ' + missed.join('; ') : ''));
const warn = runDv((() => { const d = issuer(); d.schemes[0].capabilities.kycMethodsAccepted.push('AA_MEDIATED'); return d; })()).filter(f => f.level === 'warning' && f.check === 'no-reserved-values');
say(warn.length === 1 && /AA_MEDIATED/.test(warn[0].message), 'DV: a reserved value is a warning, not an error, and is named');

/* 6. the spec copy, the Flow Builder files and pack.lock */
say(fs.readFileSync(path.join(PACK, 'openapi.yaml')).equals(fs.readFileSync(B.SPEC_FILE)), 'openapi.yaml is the published spec, byte for byte');
const fb = B.flowBuilderFiles(path.join(__dirname, '..', 'flowgen', 'index.html'));
const fbDisk = Object.keys(B.listPack()).filter(f => f === 'capability-map.yaml' || f === 'skeletons.yaml' || f.startsWith('blocks/'));
say(fbDisk.length === Object.keys(fb).length && Object.entries(fb).every(([f, t]) => rd(f) === t), `capability-map.yaml, skeletons.yaml and blocks/ are what the tool exports today (${Object.keys(fb).length} files)`);
say(rd('pack.lock') === B.packLock(), 'pack.lock holds the current hash of every pack file and of the spec');

/* 7. the tool embeds exactly these files */
const tool = fs.readFileSync(path.join(__dirname, '..', 'flowgen', 'index.html'), 'utf8'), m = tool.match(/<script type="application\/json" id="fdpack">([\s\S]*?)<\/script>/);
const all = {}; for (const [f, p] of Object.entries(B.listPack())) if (!B.NOT_EMBEDDED(f)) all[f] = fs.readFileSync(p, 'utf8');
const emb = m ? JSON.parse(m[1]) : {};
say(!!m && JSON.stringify(emb) === JSON.stringify(all), `the tool embeds the pack as it is on disk (${Object.keys(all).length} files; the spec and Flow Builder files it shows live)` + (m ? '' : ': no fdpack block; run node tests/build-pack.js --embed flowgen/index.html'));

fs.rmSync(out, { recursive: true, force: true });
console.log(bad ? `\n${bad} failing` : '\nAll passing'); process.exitCode = bad ? 1 : 0;
