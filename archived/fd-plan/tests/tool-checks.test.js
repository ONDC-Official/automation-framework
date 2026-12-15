// Machine checks for the FD flow generator.
// Usage: node tests/tool-checks.test.js flowgen/index.html [declarations=2000] [seed=1]
// Loads the tool, invents random valid declarations, generates their flows and applies every check to every flow.
// Every check states the spec basis it enforces. Exit code 1 if any check fails.
const {JSDOM,VirtualConsole}=require('jsdom');const fs=require('fs');const path=require('path');
const file=process.argv[2],N=Number(process.argv[3]||2000),SEED=Number(process.argv[4]||1);
let html=fs.readFileSync(file,'utf8');
const HOOK="renderForm();changed();\n}\n</script>";
if(!html.includes(HOOK))throw new Error('hook point not found in the tool');
html=html.replace(HOOK,"renderForm();changed();\nwindow.__fd={CK,gen:d=>{D=JSON.parse(JSON.stringify(d));return generate();},PRE,OPS,BL,TPL,RULES,SPEC,expand,fill,KY,PY,VK,MO,EC,PF,SV,GRP,RES,M,scheme,nowTs,MODE,sideOf};\n}\n</script>");
const errs=[];const vc=new VirtualConsole();vc.on('jsdomError',e=>{if(!/scrollTo/.test(e.message))errs.push(e.message);});
const fd=new JSDOM(html,{runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc}).window.__fd;
const {OPS,SPEC,BL,TPL,RULES}=fd,SCH=SPEC.components.schemas;

/* ---------- spec facts, all read from the embedded spec ---------- */
const enumOf=s=>{if(!s)return null;if(s.enum)return s.enum;if(s.$ref)return enumOf(SCH[s.$ref.split('/').pop()]);if(s.allOf)for(const a of s.allOf){const e=enumOf(a);if(e)return e;}if(s.items)return enumOf(s.items);return null;};
const ENUM={};// label as written in step text -> allowed values
Object.entries(SCH).forEach(([n,s])=>{if(s.enum)ENUM[n]=new Set(s.enum);Object.entries(s.properties||{}).forEach(([p,v])=>{const e=enumOf(v);if(e)ENUM[p]=new Set([...(ENUM[p]||[]),...e]);});});
const RESERVED=new Set();Object.values(SCH).forEach(s=>(s['x-fd-reserved-values']||[]).forEach(v=>RESERVED.add(v)));
const ERRCODES=SCH.Error['x-fd-error-codes']||{};
const REFUND_TRIGGERS=new Set(SCH.RefundTrigger.enum);
const APP_TERMINAL=new Set(['BOOKED','REJECTED','CANCELLED','REFUNDED','ABANDONED']);// ApplicationState table, Terminal column
const JOURNEY={};Object.values(SPEC.paths).forEach(item=>Object.values(item).forEach(o=>{if(o&&o['x-fd-action']){const m=String(o.description||'').match(/Journey step (\d+)/);if(m)JOURNEY[o['x-fd-action']]=Number(m[1]);}}));
const BOOKING_WEBHOOKS=['on_kyc_status','on_action_required','on_application_state_change','on_payment_status','on_refund_status','on_deposit_booked'];
const ACTIVE=list=>list.filter(([v])=>!fd.RES.has(v)).map(([v])=>v);
const AKY=ACTIVE(fd.KY),APY=fd.PY.map(x=>x[0]),AVK=fd.VK.map(x=>x[0]),AMO=fd.MO.map(x=>x[0]),APF=fd.PF.map(x=>x[0]),ASV=ACTIVE(fd.SV),GRPS=fd.GRP.map(g=>g[0]);
const STRFIELDS=[];Object.entries(SCH).forEach(([n,s])=>{if(!/^[A-Z][A-Za-z0-9]*$/.test(n))return;Object.entries(s.properties||{}).forEach(([p,v])=>{if(v.type==='string'&&!v.enum&&/^[a-z][A-Za-z0-9]*$/.test(p))STRFIELDS.push([n+'.'+p,v.maxLength]);});});

/* ---------- random valid declarations (seeded, so any failure can be replayed) ---------- */
let st=SEED>>>0||1;const rnd=()=>{st^=st<<13;st>>>=0;st^=st>>17;st^=st<<5;st>>>=0;return st/4294967296;};
const pick=a=>a[Math.floor(rnd()*a.length)],chance=p=>rnd()<p;
const subset=(a,min=1)=>{let s=a.filter(()=>chance(.5));while(s.length<min)s=[...new Set([...s,pick(a)])];return a.filter(x=>s.includes(x));};
function randomDecl(){const iss=chance(.7);
 let groups=GRPS.filter(g=>g==='BOOKING'?chance(.9):chance(.6));if(!groups.length)groups=['BOOKING'];
 const C={etbCheckSupported:chance(.5)};
 if(!iss){Object.assign(C,{kycMethodsAccepted:subset(AKY),paymentModesAccepted:subset(APY),servicingActionsSupported:groups.includes('SERVICING')?subset(ASV,0):[]});
  return {participant:{role:'INVESTOR_APP',actionGroups:groups,capabilities:C},schemes:[]};}
 if(chance(.6))C.slaCommitments=Array.from({length:1+Math.floor(rnd()*3)},(_,i)=>({obligation:pick(['Video KYC after funding','Refund after a failed application','Grievance resolution','Quote response'])+' '+i,window:pick(['P1D','P2D','PT3S','P1BD','P30D'])}));
 if(chance(.5))C.fieldConstraints=Array.from({length:1+Math.floor(rnd()*3)},()=>{const [f,max]=pick(STRFIELDS);const lim=Math.max(1,Math.min(max||60,10+Math.floor(rnd()*50)));return {field:f,maxLength:lim};}).filter((x,i,a)=>a.findIndex(y=>y.field===x.field)===i);
 const n=1+Math.floor(rnd()*4),schemes=[];
 for(let i=0;i<n;i++){const vk=pick(AVK),mo=subset(AMO),renew=mo.some(m=>m.startsWith('AUTO_RENEW'))||chance(.3),etb=C.etbCheckSupported&&chance(.6);
  const waiver=vk!=='NOT_REQUIRED'&&chance(.5)?{waiverAvailable:true,...(chance(.5)?{maxAmount:fd.M(25000+Math.floor(rnd()*4)*25000)}:{}),...(chance(.5)?{maxTenure:{duration:pick([90,180,365]),unit:'DAY'}}:{}),firstDepositExcluded:chance(.3),existingRelationshipRequired:etb&&chance(.4)}:null;
  const future=chance(.2),effTo=chance(.3)||future?'2028-12-31T23:59:59+05:30':undefined;
  schemes.push(fd.scheme('S-'+(i+1),{kyc:subset(AKY),pay:subset(APY),vk,vkw:pick(['P2BD','P1BD','PT48H','P2D']),...(waiver?{waiver}:{}),mo,pf:subset(APF),nom:chance(.6),renew,etb,sdc:chance(.5),
   svc:groups.includes('SERVICING')?subset(ASV,0):[],hold:chance(.5)?pick([7,15,30]):0,offer:chance(.3)?{validFrom:'2026-12-01T00:00:00+05:30',validTo:'2027-01-15T23:59:59+05:30'}:undefined,effTo,effFrom:future?'2027-06-01T00:00:00+05:30':undefined}));}
 if(groups.includes('BOOKING')&&!schemes.length)schemes.push(fd.scheme('S-1'));
 /* the spec: ISSUER_HOSTED is the only KYC method an issuer must support; usually honour it, sometimes not, so validation is exercised too */
 const sk=schemes[0]&&schemes[0].capabilities.kycMethodsAccepted;if(sk&&chance(.95)&&!sk.includes('ISSUER_HOSTED'))sk.push('ISSUER_HOSTED');
 return {participant:{role:'DEPOSIT_ISSUER',actionGroups:groups,capabilities:C},schemes};}

/* ---------- the checks live in the tool (section 8, the Checks tab): one copy of every rule ---------- */
const CHECKS=fd.CK.FLOW,SET_CHECKS=fd.CK.SET;
const missingQuotes=[...CHECKS,...SET_CHECKS].flatMap(c=>c.quotes.map(q=>[c.id,fd.CK.quote(q)])).filter(([,q])=>q.missing).map(([id,q])=>id+': '+q.text);

/* ---------- engine unit tests: the assembly code, independent of any declaration ---------- */
function engineTests(){const T=[],ok=(name,c,info='')=>T.push({name,pass:!!c,info});
 const ctx=()=>({missing:new Set(),used:{},INV:'Mock investor app',ISS:'You',TST:'Your sandbox',iss:true});
 const base={scheme:'S-1',kyc:'CKYC_LOOKUP',pay:'UPI',payL:'UPI',vk:'NOT_REQUIRED',nom:true,amt:'',mi:'',payx:'',forcer:'x'};
 const blocks=(tpl,p)=>[...new Set(fd.expand(tpl,{...base,...p},ctx()).map(s=>s.block))];
 ok('fill replaces placeholders',fd.fill('a {x} b',{x:1})==='a 1 b');
 ok('fill leaves no text for a missing value',fd.fill('a {y} b',{})==='a  b');
 let b=blocks('to_confirm',{nom:true});ok('nomination on: NOMINEE, not NO_NOMINEE',b.includes('NOMINEE')&&!b.includes('NO_NOMINEE'),b.join(' '));
 b=blocks('to_confirm',{nom:false});ok('nomination off: NO_NOMINEE, not NOMINEE',b.includes('NO_NOMINEE')&&!b.includes('NOMINEE'),b.join(' '));
 b=blocks('booking',{vk:'BEFORE_FUNDING'});ok('video KYC before funding: VKYC before PAY',b.indexOf('VKYC')>-1&&b.indexOf('VKYC')<b.indexOf('PAY'),b.join(' '));
 b=blocks('booking',{vk:'AFTER_FUNDING'});ok('video KYC after funding: VKYC after PAY',b.indexOf('VKYC')>b.indexOf('PAY'),b.join(' '));
 b=blocks('booking',{vk:'NOT_REQUIRED'});ok('no video KYC: no VKYC block',!b.includes('VKYC'),b.join(' '));
 b=blocks('booking',{kyc:'ISSUER_HOSTED'});ok('KYC_{kyc} resolves to the method\'s block',b.includes('KYC_ISSUER_HOSTED'),b.join(' '));
 b=blocks('booking',{});ok('an inlined skeleton keeps its order (head, then account, then confirm)',b.indexOf('QUOTE')<b.indexOf('ACCOUNT')&&b.indexOf('ACCOUNT')<b.indexOf('CONFIRM')&&b.indexOf('CONFIRM')<b.indexOf('BOOKED'),b.join(' '));
 const sl=fd.expand('sla',{sla:[{obligation:'a',window:'P1D'},{obligation:'b',window:'P2D'},{obligation:'c',window:'P3D'}]},ctx());ok('each: one SLA_ITEM per commitment',sl.filter(s=>s.block==='SLA_ITEM').length>=3,String(sl.length));
 const c=ctx();fd.expand('booking',{...base,kyc:'NO_SUCH_METHOD'},c);ok('a missing block is reported, not skipped',[...c.missing].some(m=>/KYC_NO_SUCH_METHOD/.test(m)),[...c.missing].join(','));
 const conf=fd.expand('booking',base,ctx()).find(s=>s.action==='application.confirm');ok('async step text is "ACK, then <callback>"',conf&&conf.exp.startsWith('ACK, then on_application_confirm'),conf&&conf.exp);
 ok('sender comes from the spec caller',conf&&conf.who==='Mock investor app');
 const r1=JSON.stringify(fd.gen(fd.PRE.issuer2).F),r2=JSON.stringify(fd.gen(fd.PRE.issuer2).F);ok('same declaration gives identical flows (deterministic)',r1===r2);
 return T;}

/* ---------- run ---------- */
const res=Object.fromEntries([...CHECKS,...SET_CHECKS].map(c=>[c.id,{id:c.id,name:c.name,spec:c.basis,src:c.src,decls:0,flows:0,fails:0,examples:[]}]));
let valid=0,invalid=0,flows=0;const invalidMsgs={};
const decls=[...Object.entries(fd.PRE).map(([k,d])=>['preset '+k,d])];
for(let i=0;i<N;i++){const seedNow=st;decls.push(['random #'+i+' (state '+seedNow+')',randomDecl()]);}
for(const [label,d] of decls){const g=fd.gen(d);const e=(g.dv||[]).filter(x=>x.l==='e');if(e.length){invalid++;e.forEach(x=>invalidMsgs[x.msg]=(invalidMsgs[x.msg]||0)+1);continue;}valid++;flows+=g.F.length;
 for(const c of CHECKS){const r=res[c.id];r.decls++;for(const f of g.F){r.flows++;const v=c.run(g,f);if(v.length){r.fails+=v.length;if(r.examples.length<3)r.examples.push({declaration:label,flow:f.id,problem:v[0],decl:r.examples.length?undefined:d});}}}
 for(const c of SET_CHECKS){const r=res[c.id];r.decls++;r.flows+=g.F.length;const v=c.run(g);if(v.length){r.fails+=v.length;if(r.examples.length<3)r.examples.push({declaration:label,problem:v[0],decl:r.examples.length?undefined:d});}}}
const eng=engineTests();eng.push({name:'every spec quote a check rests on is found in the spec',pass:!missingQuotes.length,info:missingQuotes.join(' | ')});
console.log(`Declarations: ${decls.length} (${Object.keys(fd.PRE).length} presets + ${N} random, seed ${SEED}); valid ${valid}, rejected by validation ${invalid}; flows checked ${flows}`);
if(invalid)console.log('  rejected because:',Object.entries(invalidMsgs).sort((a,b)=>b[1]-a[1]).slice(0,5).map(([m,n])=>`${n}× ${m}`).join(' | '));
let failed=0;
for(const r of Object.values(res)){const pass=r.fails===0;if(!pass)failed++;console.log(`${pass?'PASS':'FAIL'} ${r.id} ${r.name} [${r.spec}] — ${r.flows} flows${pass?'':`, ${r.fails} violations`}`);r.examples.forEach(x=>console.log(`       e.g. ${x.declaration}${x.flow?' / '+x.flow:''}: ${x.problem}`));}
console.log('\nEngine unit tests:');eng.forEach(t=>{if(!t.pass)failed++;console.log(`${t.pass?'PASS':'FAIL'} ${t.name}${t.pass?'':' — '+t.info}`);});
fs.mkdirSync(path.join(__dirname,'out'),{recursive:true});
fs.writeFileSync(path.join(__dirname,'out','checks-report.json'),JSON.stringify({seed:SEED,declarations:decls.length,valid,invalid,flows,checks:Object.values(res),engine:eng},null,1));
console.log(`\n${failed?failed+' failing':'All passing'}; report in tests/out/checks-report.json; page errors: ${errs.length?errs.join(' | '):'none'}`);
process.exit(failed?1:0);
