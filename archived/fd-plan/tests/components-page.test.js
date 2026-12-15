// node tests/components-page.test.js components/index.html : every tab opens alone; hash opens its tab
const {JSDOM,VirtualConsole}=require('jsdom');const fs=require('fs');
const errs=[];const vc=new VirtualConsole();vc.on('jsdomError',e=>{if(!/scrollTo/.test(e.message))errs.push(e.message)});
const d=new JSDOM(fs.readFileSync(process.argv[2],'utf8'),{runScripts:'dangerously',url:'https://x/#edge',virtualConsole:vc,beforeParse(w){w.scrollTo=()=>{};}});
const doc=d.window.document,vis=()=>[...doc.querySelectorAll('section.tab')].filter(s=>!s.hidden).map(s=>s.id);
setTimeout(()=>{
 if(vis().join()!=='edge')errs.push('hash #edge opened '+vis());
 const bs=[...doc.querySelectorAll('.tabs button')];
 bs.forEach(b=>{b.click();if(vis().join()!==b.dataset.t)errs.push('tab '+b.dataset.t)});
 const html=fs.readFileSync(process.argv[2],'utf8');
 for(const bad of [/\bSUCCESS\b/,/VIDEO_KYC/,/Redis queue/,/Recorder \+ Jaeger/])if(bad.test(html))errs.push('stale: '+bad);  // SUCCESSFUL is a real StageStatusValue
 console.log('tabs',bs.length,'errors',errs);
},200);
