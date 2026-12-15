// node tests/build-pack.js [--embed flowgen/index.html]
// Builds the generated part of the protocol pack in fd-plan/pack/ from the spec (fd-swagger/swagger.json):
//   supported-values.yaml   from every enum, x-fd-active-values and x-fd-reserved-values
//   templates/              one body per message a mock sends, from the spec's examples where it has one,
//                           otherwise from the schema (required fields only); every template is rendered
//                           and validated against the spec before it is written
// With --embed, also writes every file of fd-plan/pack/ into the tool as <script type="application/json" id="fdpack">.
const fs = require('fs'), path = require('path'), Y = require('yaml');
const Ajv2020 = require('ajv/dist/2020'), addFormats = require('ajv-formats');

const ROOT = path.join(__dirname, '..'), PACK = path.join(ROOT, 'pack');
const SPEC_FILE = path.join(ROOT, '..', 'fd-swagger', 'swagger.json');
const S = Y.parse(fs.readFileSync(SPEC_FILE, 'utf8'));
const C = S.components, SC = C.schemas;
const ref = r => { const [, , k, n] = r.split('/'); return C[k][n]; };
const der = o => (o && o.$ref ? der(ref(o.$ref)) : o);

/* ---------- supported-values.yaml ---------- */
function supportedValues() {
  const lines = ['# supported-values.yaml: the enum values the workbench accepts in this release (L1), and the ones it refuses.',
    '# GENERATED from the spec by tests/build-pack.js; do not edit. A test fails if it drifts from the spec.',
    '#   active:   values a participant may send today (x-fd-active-values; every enum value where the spec marks none)',
    '#   reserved: values defined so a later release can add them without a breaking change (x-fd-reserved-values).',
    '#             Received in a message: L1 finding l1.unsupportedValue (ELIGIBILITY or PRODUCT class error).',
    '#             Declared in NP Portal: a DV warning; the value is left out of the flows and the certificate.',
    '# Source: guide › Unsupported Values ("17 schemas carry values that are not yet supported").', ''];
  const names = Object.keys(SC).filter(n => Array.isArray(SC[n].enum)).sort();
  const withRes = names.filter(n => SC[n]['x-fd-reserved-values']), plain = names.filter(n => !SC[n]['x-fd-reserved-values']);
  const flow = a => '[' + a.join(', ') + ']';
  lines.push(`# ${withRes.length} schemas with reserved values`);
  for (const n of withRes) lines.push(`${n}:`, `  active:   ${flow(SC[n]['x-fd-active-values'] || SC[n].enum)}`, `  reserved: ${flow(SC[n]['x-fd-reserved-values'])}`);
  lines.push('', `# ${plain.length} schemas where every value is active`);
  for (const n of plain) lines.push(`${n}: { active: ${flow(SC[n].enum)} }`);
  // inline enums carrying reserved values (on a property, not a named schema)
  const inline = [];
  (function walk(o, p) {
    if (Array.isArray(o)) return o.forEach((x, i) => walk(x, p));
    if (!o || typeof o !== 'object') return;
    if (o['x-fd-reserved-values'] && !p.match(/^schemas\/[^/]+$/)) inline.push([p, o]);
    for (const [k, v] of Object.entries(o)) walk(v, p ? p + '/' + k : k);
  })(C, '');
  if (inline.length) {
    lines.push('', '# Enums written inline on a property, with reserved values');
    for (const [p, o] of inline) lines.push(`${p.replace(/^schemas\//, '').replace(/\/properties\//g, '.').replace(/\/items$/, '[]')}:`, `  active:   ${flow(o['x-fd-active-values'] || (o.enum || []).filter(v => !o['x-fd-reserved-values'].includes(v)))}`, `  reserved: ${flow(o['x-fd-reserved-values'])}`);
  }
  return lines.join('\n') + '\n';
}

/* ---------- templates ---------- */
const OPS = [];
for (const [p, item] of Object.entries(S.paths)) for (const [m, o] of Object.entries(item)) if (o && o['x-fd-action']) OPS.push({ path: p, method: m, op: o, action: o['x-fd-action'] });
const role = s => /Either| or /i.test(s) ? 'either' : /DEPOSIT_ISSUER/.test(s) ? 'issuer' : /INVESTOR_APP/.test(s) ? 'investor' : 'issuer';
const ID = { applicationId: '{{txn.applicationId}}', quoteId: '{{txn.quoteId}}', depositId: '{{txn.depositId}}', servicingRequestId: '{{txn.servicingRequestId}}',
  grievanceId: '{{txn.grievanceId}}', refundId: '{{txn.refundId}}', paymentInstructionId: '{{txn.paymentInstructionId}}', consentId: '{{txn.consentId}}',
  schemeId: '{{scheme.schemeId}}', rateCardId: '{{scheme.rateCardId}}', issuerSubscriberId: '{{issuer.subscriberId}}', investorAppSubscriberId: '{{investorApp.subscriberId}}',
  transactionId: '{{txn.id}}', messageId: '{{uuid}}', eventId: '{{uuid}}', assertionId: '{{uuid}}', partyId: '{{party.partyId}}' };
const BYNAME = { ttl: 'PT30S', pincode: '560001', mobile: '+91-9876543210', ifsc: 'HDFC0001234', financialYear: '2026-27', signatureKeyId: '{{issuer.subscriberId}}|{{issuer.keyId}}|ed25519',
  amount: '{{amount}}', currency: 'INR', minorUnits: 2, termsDigest: '{{quote.termsDigest}}', quoteDigest: '{{quote.termsDigest}}', signature: '{{signature}}' };
const firstEx = s => (s.examples && s.examples.length ? s.examples[0] : s.example);

function merge(s) {
  s = der(s); if (!s) return {};
  if (!s.allOf) return s;
  const out = { ...s, properties: { ...(s.properties || {}) }, required: [...(s.required || [])] }; delete out.allOf;
  for (const part of s.allOf.map(merge)) { Object.assign(out.properties, part.properties || {}); out.required.push(...(part.required || [])); for (const k of ['type', 'format', 'enum', 'const', 'items', 'pattern', 'x-fd-active-values']) if (part[k] !== undefined && out[k] === undefined) out[k] = part[k]; }
  out.required = [...new Set(out.required)];
  return out;
}
function sample(s0, name, depth) {
  const s = merge(s0);
  if (depth > 9) return undefined;
  if (name && ID[name] !== undefined && (!s.type || s.type === 'string')) return ID[name];
  if (name && BYNAME[name] !== undefined && typeof BYNAME[name] !== 'object' && (s.type === 'string' || s.type === 'integer' || !s.type) && !s.enum && !s.properties) return BYNAME[name];
  if (s.const !== undefined) return s.const;
  if ((s.oneOf || s.anyOf) && s.properties) {   // object with "at least one of" alternatives: satisfy the first
    const alt = merge((s.oneOf || s.anyOf)[0]);
    return sample({ ...s, oneOf: undefined, anyOf: undefined, properties: { ...s.properties, ...(alt.properties || {}) }, required: [...new Set([...(s.required || []), ...(alt.required || [])])] }, name, depth);
  }
  if (s.oneOf || s.anyOf) return sample((s.oneOf || s.anyOf)[0], name, depth + 1);
  if (s.enum) return (s['x-fd-active-values'] || s.enum)[0];
  const t = Array.isArray(s.type) ? s.type.find(x => x !== 'null') : s.type || (s.properties ? 'object' : s.items ? 'array' : 'string');
  if (t === 'object') { const o = {}; for (const k of s.required || []) { const v = sample((s.properties || {})[k] || {}, k, depth + 1); if (v !== undefined) o[k] = v; } return o; }
  if (t === 'array') { const n = Math.max(s.minItems || 0, 1); return Array.from({ length: n }, () => sample(s.items || {}, name, depth + 1)); }
  if (t === 'integer' || t === 'number') return firstEx(s) ?? s.minimum ?? 1;
  if (t === 'boolean') return firstEx(s) ?? false;
  if (s.format === 'date-time') return '{{now}}';
  if (s.format === 'date') return '{{today}}';
  if (s.format === 'uuid') return '{{uuid}}';
  if (s.format === 'uri') return 'https://{{self.subscriberId}}/fd/v0.1';
  const ex = firstEx(s); if (typeof ex === 'string') return ex;
  return `{{fill ${name || 'value'}}}`;
}
const envelope = (o, action, mode, from, to, reply) => ({
  envelopeVersion: S.info['x-fd-envelope-version'], payloadVersion: S.info['x-fd-payload-version'], action, mode,
  originatorRole: from === 'issuer' ? 'DEPOSIT_ISSUER' : 'INVESTOR_APP', originatorSubscriberId: '{{self.subscriberId}}', recipientSubscriberId: '{{peer.subscriberId}}',
  ...(mode === 'ASYNC_ACK_CALLBACK' && !reply ? { originatorCallbackUrl: '{{self.callbackUrl}}' } : {}),
  timestamp: '{{now}}', transactionId: '{{txn.id}}', messageId: '{{uuid}}', ...(reply ? { inReplyTo: '{{request.messageId}}' } : {}), ttl: 'PT30S',
  correlation: { applicationId: '{{txn.applicationId}}', applicationVersion: '{{txn.applicationVersion}}' } });
const exampleOf = c => { const j = c && c['application/json']; if (!j) return null; if (j.example) return j.example; const e = j.examples && Object.values(j.examples)[0]; return e ? der(e).value : null; };
/* ids and states come from the session, not from the spec's example values */
const STATEPH = { application: '{{journey.applicationState}}', deposit: '{{journey.depositState}}', paymentInstruction: '{{journey.paymentState}}', servicingRequest: '{{journey.servicingState}}', grievance: '{{journey.grievanceState}}' };
function sessionize(x, parent) {
  if (Array.isArray(x)) return x.forEach(v => sessionize(v, parent));
  if (!x || typeof x !== 'object') return;
  for (const k of Object.keys(x)) {
    if (typeof x[k] === 'string' && ID[k] !== undefined && k !== 'messageId') x[k] = ID[k];
    else if (k === 'state' && typeof x[k] === 'string' && STATEPH[parent]) x[k] = STATEPH[parent];
    else if (k === 'version' && parent === 'application' && typeof x[k] === 'number') x[k] = '{{txn.applicationVersion}}';
    else sessionize(x[k], k);
  }
}
function body(content, action, mode, from, reply) {
  const j = content && content['application/json']; if (!j) return null;
  const schema = der(j.schema), ex = exampleOf(content);
  const b = ex ? JSON.parse(JSON.stringify(ex)) : sample(schema, null, 0);
  sessionize(b, null);
  if (b && typeof b === 'object' && 'fdEnvelope' in (merge(schema).properties || {})) b.fdEnvelope = envelope(b, action, mode, from, from === 'issuer' ? 'investor' : 'issuer', reply);
  return { schema, b, fromExample: !!ex };
}
function messages() {
  const out = [];
  for (const { op, action } of OPS) {
    const mode = op['x-fd-mode'], caller = role(op['x-fd-caller']), callee = role(op['x-fd-callee'] || 'N-02 DEPOSIT_ISSUER');
    const senders = caller === 'either' ? ['investor', 'issuer'] : [caller];
    const rb = der(op.requestBody);
    for (const who of senders) if (rb) out.push({ file: `mock-${who}/${action}.yaml`, kind: mode === 'WEBHOOK' ? 'webhook' : 'request', action, mode, who, ...body(rb.content, action, mode, who, false) });
    if (mode === 'SYNC') { const r = der((op.responses || {})['200']); const ans = callee === 'either' ? 'issuer' : callee; if (r && r.content) out.push({ file: `mock-${ans}/${action}.response.yaml`, kind: 'response', action, mode, who: ans, ...body(r.content, action, mode, ans, true) }); }
    for (const [cn, cb] of Object.entries(op.callbacks || {})) for (const ci of Object.values(cb)) for (const co of Object.values(ci)) {
      const crb = co && der(co.requestBody); if (!crb) continue;
      const answerers = caller === 'either' || callee === 'either' ? ['issuer', 'investor'] : [callee];   // either party may raise it, so either may answer
      for (const ans of answerers) out.push({ file: `mock-${ans}/${cn}.yaml`, kind: 'callback', action: cn, parent: action, mode, who: ans, ...body(crb.content, co['x-fd-action'] || cn, mode, ans, true) });
    }
  }
  const seen = new Set(); return out.filter(m => m.b && !seen.has(m.file) && seen.add(m.file));
}
/* render placeholders with test values, for validation */
const TV = { now: '2026-12-01T10:00:00+05:30', today: '2026-12-01', uuid: '6a0b6b2e-64c4-4c8a-9b2a-3f6f1c2d55aa', amount: '100000.00', 'txn.applicationVersion': 3, 'journey.applicationState': 'QUOTED', 'journey.depositState': 'ACTIVE', 'journey.paymentState': 'REALISED', 'journey.servicingState': 'SUBMITTED', 'journey.grievanceState': 'RAISED', 'request.messageId': '9c1e2b44-0d6f-4a51-8e7a-1b2c3d4e5f60', 'self.callbackUrl': 'https://mock.fd.workbench.example/fd/v0.1/callbacks' };
function render(x) {
  if (typeof x === 'string') {
    const whole = /^\{\{([^}]+)\}\}$/.exec(x);
    if (whole && TV[whole[1]] !== undefined) return TV[whole[1]];
    if (whole && /^txn\./.test(whole[1])) return TV.uuid;
    return x.replace(/\{\{([^}]+)\}\}/g, (m, k) => (TV[k] !== undefined ? String(TV[k]) : k.startsWith('fill') ? 'x' : 'x'));
  }
  if (Array.isArray(x)) return x.map(render);
  if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, render(v)]));
  return x;
}
function validator() {
  const ajv = new Ajv2020({ strict: false, allErrors: true }); addFormats(ajv);
  ajv.addSchema({ $id: 'fd', components: C }, 'fd');
  return schema => ajv.compile({ $ref: 'fd#/components/schemas/__x', ...{} }) && null;
}
function compileFor(ajv, schema) {
  const fix = o => (Array.isArray(o) ? o.map(fix) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, k === '$ref' && typeof v === 'string' && v.startsWith('#/') ? 'fd' + v : fix(v)])) : o);
  return ajv.compile(fix(schema));
}
function templates() {
  const ajv = new Ajv2020({ strict: false, allErrors: true }); addFormats(ajv);
  ajv.addSchema({ $id: 'fd', components: JSON.parse(JSON.stringify(C).replace(/"\$ref":"#\//g, '"$ref":"fd#/')) });
  const files = {}, bad = [];
  for (const m of messages()) {
    const v = compileFor(ajv, m.schema), ok = v(render(m.b));
    if (!ok) bad.push(m.file + ': ' + ajv.errorsText(v.errors).slice(0, 300));
    const head = [`# ${m.file.replace(/\.yaml$/, '')}: the body the ${m.who === 'issuer' ? 'mock issuer' : 'mock investor app'} sends`,
      `# ${m.kind}${m.parent ? ' (callback of ' + m.parent + ')' : ''} · ${m.action} · ${m.mode}`,
      `# GENERATED by tests/build-pack.js from ${m.fromExample ? 'the spec\'s example for this message' : 'the spec schema: required fields only'}; checked against the spec.`,
      '# {{...}} is filled by the Mock Engine from the session: self/peer subscriber, txn.* ids, quote.*, scheme.*, now, uuid;',
      '#   journey.*State is the state journey.yaml says the object is in after this message.',
      '# {{fill x}} has no session source yet: the Mock Engine supplies a test value of the right shape.', ''];
    files['templates/' + m.file] = head.join('\n') + Y.stringify(m.b, { lineWidth: 0 });
  }
  return { files, bad };
}

/* ---------- the Flow Builder files, exported from the tool's own definitions ---------- */
function flowBuilderFiles(toolFile) {
  const fd = require('./golden-lib.js').loadTool(toolFile), out = {};
  const head = (f, what) => `# ${f}: ${what}\n# EXPORTED from the flow generator (flowgen/index.html) by tests/build-pack.js; edit the tool, then rebuild.\n\n`;
  out['capability-map.yaml'] = head('capability-map.yaml', 'the rules that read declared fields and pick flow skeletons') + fd.RULES.map(fd.yamlRule).join('\n');
  out['skeletons.yaml'] = head('skeletons.yaml', 'each flow as a chain of blocks; skeletons nest; items may be conditional') + Object.keys(fd.TPL).map(fd.yamlSkel).join('\n');
  const byFile = {}; for (const id of Object.keys(fd.BL)) (byFile[fd.blkFile(id)] = byFile[fd.blkFile(id)] || []).push(id);
  for (const [f, ids] of Object.entries(byFile)) out[f] = head(f, 'reusable steps: the spec action and what must come back') + ids.map(fd.yamlBlock).join('\n');
  return out;
}
const crypto = require('crypto');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
function listPack() { const all = {}; (function walk(d) { for (const f of fs.readdirSync(d).sort()) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else all[path.relative(PACK, p).split(path.sep).join('/')] = p; } })(PACK); return all; }
function packLock() {
  const files = listPack(); delete files['pack.lock'];
  const lines = ['# pack.lock: what this pack is, byte for byte. GENERATED by tests/build-pack.js.',
    '# At start-up the loader recomputes every hash; a mismatch stops start-up (someone edited the published spec or a pack file).',
    '# A session and a certificate record packSha256, so they name exactly the files they ran.',
    `version: ${S.info.version}`, `spec: openapi.yaml`, `specSha256: ${sha(fs.readFileSync(path.join(PACK, 'openapi.yaml')))}`, 'files:'];
  const all = Object.keys(files).sort(); let joined = '';
  for (const f of all) { const h = sha(fs.readFileSync(files[f])); joined += f + ':' + h + '\n'; lines.push(`  ${f}: ${h}`); }
  lines.splice(6, 0, `packSha256: ${sha(joined)}`);
  return lines.join('\n') + '\n';
}
const NOT_EMBEDDED = f => f === 'openapi.yaml' || f === 'capability-map.yaml' || f === 'skeletons.yaml' || f.startsWith('blocks/');   // the tool shows these live

if (require.main === module) {
  const toolArg = process.argv.indexOf('--embed') > 0 ? path.resolve(process.argv[process.argv.indexOf('--embed') + 1]) : path.join(ROOT, 'flowgen', 'index.html');
  fs.copyFileSync(SPEC_FILE, path.join(PACK, 'openapi.yaml'));
  fs.rmSync(path.join(PACK, 'blocks'), { recursive: true, force: true });
  for (const [f, txt] of Object.entries(flowBuilderFiles(toolArg))) { const p = path.join(PACK, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, txt); }
  fs.writeFileSync(path.join(PACK, 'supported-values.yaml'), supportedValues());
  const { files, bad } = templates();
  fs.rmSync(path.join(PACK, 'templates'), { recursive: true, force: true });
  for (const [f, txt] of Object.entries(files)) { const p = path.join(PACK, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, txt); }
  console.log(`supported-values.yaml written; ${Object.keys(files).length} templates written; ${bad.length} fail the spec`);
  bad.slice(0, 40).forEach(b => console.log('  BAD ' + b));
  fs.writeFileSync(path.join(PACK, 'pack.lock'), packLock());
  console.log('pack.lock written');
  const i = process.argv.indexOf('--embed');
  if (i > 0) {
    const tool = path.resolve(process.argv[i + 1]);
    const all = {};
    for (const [f, p] of Object.entries(listPack())) if (!NOT_EMBEDDED(f)) all[f] = fs.readFileSync(p, 'utf8');
    let html = fs.readFileSync(tool, 'utf8');
    const tag = '<script type="application/json" id="fdpack">' + JSON.stringify(all).replace(/</g, '\\u003c') + '</script>';
    html = /<script type="application\/json" id="fdpack">[\s\S]*?<\/script>/.test(html) ? html.replace(/<script type="application\/json" id="fdpack">[\s\S]*?<\/script>/, () => tag)
      : html.replace('<script type="application/json" id="fdspec">', () => tag + '\n<script type="application/json" id="fdspec">');
    fs.writeFileSync(tool, html);
    console.log(`embedded ${Object.keys(all).length} pack files into ${path.relative(process.cwd(), tool)}`);
  }
  if (bad.length) process.exitCode = 1;
}
module.exports = { supportedValues, templates, messages, render, flowBuilderFiles, packLock, listPack, NOT_EMBEDDED, S, SPEC_FILE, PACK };
