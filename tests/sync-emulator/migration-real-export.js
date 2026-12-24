// Migration test on a COPY of the user's real export, in an isolated local browser (no network, no production).
const fs=require('fs'),path=require('path'),http=require('http'),crypto=require('crypto');
const {chromium}=require('/opt/npm-tools/node_modules/playwright');
const REPO='/home/claude/mr-mahmood-app', PORT=8893, BASE='http://127.0.0.1:'+PORT;
const exp=JSON.parse(fs.readFileSync('/tmp/real/export.json','utf8'));
const h=o=>crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0,12);
const wantTrades=Object.fromEntries(exp.accounts.flatMap(a=>a.trades).map(t=>[t.id,h(t)]));
const wantNotes=Object.fromEntries(exp.notes.map(n=>[n.id,h(n)]));
const srv=http.createServer((q,s)=>{let p=q.url.split('?')[0];if(p==='/')p='/index.html';const f=path.join(REPO,p);if(!fs.existsSync(f)||fs.statSync(f).isDirectory()){s.statusCode=404;return s.end();}s.setHeader('content-type',p.endsWith('.html')?'text/html; charset=utf-8':p.endsWith('.json')?'application/json':'text/plain');s.end(fs.readFileSync(f));});
const blocked=new Set();
async function ctxNew(b){const c=await b.newContext({serviceWorkers:'block'});await c.route('**/*',r=>{const u=r.request().url();if(u.startsWith(BASE))return r.continue();blocked.add(new URL(u).host);return r.abort();});return c;}
async function state(p){return p.evaluate(()=>({accs:accounts.map(a=>({id:a.id,name:a.name,n:(a.trades||[]).length})),trades:accounts.flatMap(a=>a.trades||[]),notes}));}
(async()=>{
 await new Promise(r=>srv.listen(PORT,'127.0.0.1',r));
 const b=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 const c=await ctxNew(b);
 // seed like the user's real situation: the old app kept the full accounts only in the IndexedDB mirror (too big for localStorage), notes in localStorage
 const seed=await c.newPage();await seed.goto(BASE+'/firms-rules.json');
 const out={};
 out.seed=await seed.evaluate(async([accountsJson,notesJson])=>{
   let lsAcc='no';try{localStorage.setItem('mrmahmood_accounts_v1',accountsJson);lsAcc='fits';}catch(e){lsAcc='QUOTA';}
   localStorage.setItem('mrmahmood_notes_v1',notesJson);localStorage.setItem('mrmahmood_ls_savedAt_v1','1000');
   await new Promise((res,rej)=>{const r=indexedDB.open('mrmahmood_mirror_v1',1);r.onupgradeneeded=()=>r.result.createObjectStore('state');r.onsuccess=()=>{const tx=r.result.transaction('state','readwrite');tx.objectStore('state').put({savedAt:Date.now(),json:accountsJson},'accounts');tx.oncomplete=()=>{r.result.close();res();};tx.onerror=()=>rej(tx.error);};});
   return {lsAccountsWrite:lsAcc};
 },[JSON.stringify({accounts:exp.accounts,activeAccountId:exp.activeAccountId}),JSON.stringify(exp.notes)]);
 await seed.close();
 const check=async(label,p)=>{const s=await state(p);const got=Object.fromEntries(s.trades.map(t=>[t.id,h(t)]));const gn=Object.fromEntries(s.notes.map(n=>[n.id,h(n)]));
   out[label]={accounts:s.accs.map(a=>a.n),tradesTotal:s.trades.length,missing:Object.keys(wantTrades).filter(k=>!got[k]).length,altered:Object.keys(wantTrades).filter(k=>got[k]&&got[k]!==wantTrades[k]).length,extra:Object.keys(got).filter(k=>!wantTrades[k]).length,notes:s.notes.length,notesMissing:Object.keys(wantNotes).filter(k=>!gn[k]).length,notesAltered:Object.keys(wantNotes).filter(k=>gn[k]&&gn[k]!==wantNotes[k]).length};};
 const p=await c.newPage();p.on('pageerror',e=>(out.errors=out.errors||[]).push(e.message.slice(0,120)));
 await p.goto(BASE+'/index.html');await new Promise(r=>setTimeout(r,6000));await check('firstOpen',p);
 // use it: add a trade, edit one, restart
 out.addTrade=await p.evaluate(()=>{trades.push({id:'new-after-migration',date:'2026-12-23',pair:'EURUSD',direction:'buy',lot:0.1,result:'win',pl:5,updatedAt:Date.now()});return syncActiveAccountTrades();});
 await new Promise(r=>setTimeout(r,2500));
 await p.reload();await new Promise(r=>setTimeout(r,6000));await check('afterRestart',p);
 out.newTradeSurvived=(await state(p)).trades.some(t=>t.id==='new-after-migration');
 out.legacyKeepsOriginal=await p.evaluate(()=>new Promise(res=>{const r=indexedDB.open('mrmahmood_mirror_v1');r.onsuccess=()=>{const g=r.result.transaction('state').objectStore('state').get('accounts');g.onsuccess=()=>res(!!g.result);};}));
 out.blockedHosts=[...blocked];
 console.log(JSON.stringify(out,null,1));
 await b.close();srv.close();
})().catch(e=>{console.log('ERR',e.message);process.exit(1)});
