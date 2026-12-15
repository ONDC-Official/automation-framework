/* node tests/guide-examples.test.js components/index.html
   Every click-to-open example in the component guide: JSON examples must parse, and those that carry
   data-schema must validate against the FD swagger (fd-swagger/swagger.json, OpenAPI 3.1 = JSON Schema 2020-12). */
const fs = require('fs'), path = require('path'), { JSDOM } = require('jsdom');
const Ajv2020 = require('ajv/dist/2020').default, addFormats = require('ajv-formats');
const file = process.argv[2] || 'components/index.html';
const specFile = path.join(__dirname, '..', '..', 'fd-swagger', 'swagger.json');
let bad = 0; const say = (ok, m) => { console.log((ok ? 'PASS ' : 'FAIL ') + m); if (!ok) bad++; };

/* the swagger is YAML despite its name: use the parsed copy the tool embeds, or parse it here */
function loadSpec() {
  const txt = fs.readFileSync(specFile, 'utf8');
  try { return JSON.parse(txt); } catch (e) {}
  const html = fs.readFileSync(path.join(__dirname, '..', 'flowgen', 'index.html'), 'utf8');
  const m = html.match(/<script type="application\/json" id="fdspec">([\s\S]*?)<\/script>/);
  if (!m) throw new Error('no parsed spec: swagger.json is YAML and the tool has no #fdspec block');
  return JSON.parse(m[1]);
}
const spec = loadSpec();
const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: true });
addFormats(ajv);
ajv.addSchema({ ...spec, $id: 'fd' });
const V = {}; const v = ref => V[ref] || (V[ref] = ajv.compile({ $ref: 'fd#' + ref }));
const body = n => '/components/requestBodies/' + n + '/content/application~1json/schema';
const check = (o, kind) => {
  const runs = [];
  if (kind === 'decl' || kind === 'snapshot') {
    runs.push(['Participant', o.participant, '/components/schemas/Participant']);
    (o.schemes || []).forEach((s, i) => runs.push([`schemes[${i}]`, s, '/components/schemas/Scheme']));
    (o.rateCards || []).forEach((r, i) => runs.push([`rateCards[${i}]`, r, '/components/schemas/RateCard']));
  } else if (kind.startsWith('schema:')) runs.push([kind.slice(7), o, '/components/schemas/' + kind.slice(7)]);
  else if (kind.startsWith('body:')) runs.push([kind.slice(5), o, body(kind.slice(5))]);
  else throw new Error('unknown data-schema ' + kind);
  return runs.map(([name, data, ref]) => { const f = v(ref); return f(data) ? null : `${name}: ` + f.errors.slice(0, 3).map(e => `${e.instancePath || '/'} ${e.message}`).join('; '); }).filter(Boolean);
};

const doc = new JSDOM(fs.readFileSync(file, 'utf8')).window.document;
const ex = [...doc.querySelectorAll('details.ex')];
say(ex.length >= 40, `${ex.length} click-to-open examples`);
say(ex.every(d => d.querySelector('summary') && d.querySelector('pre code') && d.querySelector('summary').textContent.trim()), 'each has a summary line and a body');
say(ex.every(d => !d.open), 'all start closed (open on click)');
let parsed = 0, schemaOk = 0, schemaN = 0;
for (const d of ex) {
  const title = d.closest('section').id + ' › ' + d.querySelector('summary').textContent.trim();
  const txt = d.querySelector('pre code').textContent;
  if (d.dataset.lang === 'json') {
    let o; try { o = JSON.parse(txt); parsed++; } catch (e) { say(false, `${title}: JSON does not parse (${e.message})`); continue; }
    if (d.dataset.schema) { schemaN++; const errs = check(o, d.dataset.schema); if (errs.length) say(false, `${title}: against the swagger: ${errs.join(' | ')}`); else schemaOk++; }
  }
}
say(true, `${parsed} JSON examples parse`);
say(schemaOk === schemaN && schemaN >= 5, `${schemaOk} of ${schemaN} spec-shaped examples validate against the swagger (Participant, Scheme, RateCard, ApplicationCallback…)`);
/* every error code shown anywhere in the guide is in the spec's catalogue */
const find = o => { if (o && typeof o === 'object') { if (o['x-fd-error-codes']) return o['x-fd-error-codes']; for (const x of Object.values(o)) { const r = find(x); if (r) return r; } } };
const cat = find(spec), codes = new Set(Array.isArray(cat) ? cat.map(c => c.code) : Object.keys(cat));
const used = [...new Set((doc.body.textContent.match(/FD-[A-Z]+-\d{4}/g) || []))];
say(used.every(c => codes.has(c)), `every error code in the guide is catalogued: ${used.join(', ')}`);
console.log(bad ? `\n${bad} failing` : '\nAll passing'); process.exit(bad ? 1 : 0);
