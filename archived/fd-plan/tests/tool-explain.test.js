// node tests/tool-explain.test.js flowgen/index.html : Explain view and Code view render for every flow of every preset
const {JSDOM,VirtualConsole}=require('jsdom');const fs=require('fs');
const errs=[];const vc=new VirtualConsole();vc.on('jsdomError',e=>errs.push(e.message));
const d=new JSDOM(fs.readFileSync(process.argv[2],'utf8'),{runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){w.matchMedia=()=>({matches:true});w.scrollTo=()=>{};}});
const w=d.window,doc=w.document,$=id=>doc.getElementById(id);
setTimeout(()=>{
 let flows=0;
 for(const pre of ['issuer2','issuer1','inv','invBook']){
  $('preset').value=pre;$('preset').dispatchEvent(new w.Event('change'));
  doc.querySelector('[data-v=vBuild]').click();
  const opts=[...$('exSel').options].map(o=>o.value);
  for(const id of opts){$('exSel').value=id;$('exSel').dispatchEvent(new w.Event('change'));flows++;
   const cards=doc.querySelectorAll('#vBuild .xcard').length;if(cards!==5)errs.push(pre+' '+id+': '+cards+' cards');
   const blocks=doc.querySelectorAll('#vBuild .xb').length;if(!blocks)errs.push(pre+' '+id+': no blocks');
   if(doc.querySelectorAll('#vBuild ol.trace li').length===0)errs.push(pre+' '+id+': no skeleton trace');}
 }
 doc.querySelector('[data-v=vCode]').click();
 const files=doc.querySelectorAll('#vCode [data-file]');files.forEach(b=>{b.click();if(!doc.querySelector('#vCode pre.code'))errs.push('no code for '+b.dataset.file);});
 const blk=doc.querySelector('[data-file^="blocks/confirm"]');blk&&blk.click();
 /* folders: every folder says what it holds; clicking one opens its panel; the pack panel says where validations live */
 doc.querySelector('#vCode [data-dir=""]').click();
 const pk=doc.querySelector('#vCode .dirp');if(!pk||!/Where each validation comes from/.test(pk.textContent)||!/rules\/\*\.ts/.test(pk.textContent))errs.push('pack panel missing the validation table');
 const seen=new Set();let dirs=0;
 for(let guard=0;guard<200;guard++){const sm=[...doc.querySelectorAll('#vCode details.fold>summary')].find(x=>!seen.has(x.parentNode.dataset.p));if(!sm)break;const p=sm.parentNode.dataset.p;seen.add(p);dirs++;
  if(!sm.querySelector('.fdesc'))errs.push('folder without a description: '+p);
  sm.click();const dp=doc.querySelector('#vCode .dirp');
  if(!dp||!dp.querySelector('.codeh')||dp.querySelector('.codeh').textContent!==p||!/Read by:/.test(dp.textContent)||!dp.querySelector('[data-file]'))errs.push('folder panel incomplete: '+p);
  if(!doc.querySelector(`#vCode details.fold[data-p="${p}"]`).open)errs.push('folder did not open: '+p);}
 if(dirs<12)errs.push('only '+dirs+' folders found');
 console.log('folders explained',dirs);
 /* every embedded pack file opens with its own text */
 const PKf=JSON.parse(doc.getElementById('fdpack').textContent);let pkBad=0;
 for(const f of Object.keys(PKf)){const t=doc.querySelector('[data-v=vCode]');t.click();const qi=doc.getElementById('cq');qi.value=f.split('/').pop();qi.dispatchEvent(new w.Event('input'));
  const b=[...doc.querySelectorAll('#vCode [data-file]')].find(x=>x.dataset.file===f);if(!b){pkBad++;errs.push('pack file not listed: '+f);continue;}b.click();
  const pre=doc.querySelector('#vCode pre.code');if(!pre||pre.textContent.trim()!==PKf[f].trim()){pkBad++;errs.push('pack file does not show its text: '+f);}}
 doc.getElementById('cq').value='';doc.getElementById('cq').dispatchEvent(new w.Event('input'));
 for(const f of ['journey.yaml','errors.yaml','supported-values.yaml','pack.lock'])if(!doc.querySelector(`#vCode [data-file="${f}"]`))errs.push('root pack file missing from the tree: '+f);
 console.log('pack files shown',Object.keys(PKf).length-pkBad,'of',Object.keys(PKf).length);
 console.log('flows explained',flows,'code files',files.length);
 console.log('sample block code:\n'+(doc.querySelector('#vCode pre.code')||{}).textContent);
 console.log('errors',errs.slice(0,10));
},400);
