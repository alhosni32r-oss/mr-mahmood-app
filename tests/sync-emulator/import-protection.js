const fs=require('fs'),path=require('path'),http=require('http');
const {chromium}=require('/opt/npm-tools/node_modules/playwright');
const REPO='/home/claude/mr-mahmood-app',PORT=8894,BASE='http://127.0.0.1:'+PORT;
const exp=JSON.parse(fs.readFileSync('/tmp/real/export.json','utf8'));
const srv=http.createServer((q,s)=>{let p=q.url.split('?')[0];if(p==='/')p='/index.html';const f=path.join(REPO,p);if(!fs.existsSync(f)||fs.statSync(f).isDirectory()){s.statusCode=404;return s.end();}s.setHeader('content-type',p.endsWith('.html')?'text/html; charset=utf-8':'application/json');s.end(fs.readFileSync(f));});
async function run(b,mergeAnswer){
 const c=await b.newContext({serviceWorkers:'block'});await c.route('**/*',r=>r.request().url().startsWith(BASE)?r.continue():r.abort());
 const seed=await c.newPage();await seed.goto(BASE+'/firms-rules.json');
 await seed.evaluate(async([a,n])=>{try{localStorage.setItem('mrmahmood_notes_v1',n)}catch(e){}
  await new Promise((res,rej)=>{const r=indexedDB.open('mrmahmood_mirror_v1',1);r.onupgradeneeded=()=>r.result.createObjectStore('state');r.onsuccess=()=>{const tx=r.result.transaction('state','readwrite');tx.objectStore('state').put({savedAt:Date.now(),json:a},'accounts');tx.oncomplete=()=>{r.result.close();res()};tx.onerror=()=>rej(tx.error)}});},[JSON.stringify({accounts:exp.accounts,activeAccountId:exp.activeAccountId}),JSON.stringify(exp.notes)]);
 await seed.close();
 const p=await c.newPage();const dialogs=[];
 p.on('dialog',async d=>{dialogs.push(d.message().slice(0,60));const isMerge=d.message().includes('الاحتفاظ بها ودمجها');await (isMerge&&!mergeAnswer?d.dismiss():d.accept());});
 const toasts=[];await p.exposeFunction('__t',m=>toasts.push(m));
 await p.goto(BASE+'/index.html');await new Promise(r=>setTimeout(r,6000));
 await p.evaluate(()=>{window.__realConfirmed=1;const o=window.showToast;window.showToast=function(m){try{__t(String(m))}catch(e){}return o&&o.apply(this,arguments)};
   trades.push({id:'local-only-1',date:'2026-12-24',pair:'GBPUSD',direction:'sell',lot:0.2,result:'win',pl:7,updatedAt:Date.now()});syncActiveAccountTrades();});
 await new Promise(r=>setTimeout(r,2500));
 await p.setInputFiles('#importFile','/tmp/real/export.json');
 await new Promise(r=>setTimeout(r,6000));
 const res=await p.evaluate(async()=>({n:accounts.flatMap(a=>a.trades).length,hasLocal:accounts.flatMap(a=>a.trades).some(t=>t.id==='local-only-1'),branches:(await window.__sbMirror.branches()).map(b=>({s:b.source,n:b.lost.length}))}));
 await p.reload();await new Promise(r=>setTimeout(r,6000));
 res.afterReload=await p.evaluate(()=>({n:accounts.flatMap(a=>a.trades).length,hasLocal:accounts.flatMap(a=>a.trades).some(t=>t.id==='local-only-1')}));
 res.dialogs=dialogs.length;res.toasts=toasts.map(x=>x.slice(0,70));
 await c.close();return res;}
(async()=>{await new Promise(r=>srv.listen(PORT,'127.0.0.1',r));
 const b=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 console.log('MERGE   ',JSON.stringify(await run(b,true)));
 console.log('REPLACE ',JSON.stringify(await run(b,false)));
 await b.close();srv.close();})();
