// Phase 5.7.1 real-browser test (Chrome for Testing via Playwright, headless, fresh profile, ALL external network blocked).
//   node tests/phase57/browser/bt.js     (app must be served at http://127.0.0.1:8841/ : python3 -m http.server 8841 --bind 127.0.0.1)
// What is REAL: Chrome, File System Access API objects (FileSystemFileHandle / createWritable swap-file semantics via an OPFS handle),
//   localStorage, IndexedDB, the app's own UI handlers.
// What is STUBBED/SIMULATED (labelled in results): the native "Save as" picker (returns a real OPFS handle instead), permission revocation
//   (queryPermission patched), write/close failures (prototype patched), localStorage quota (Storage.setItem patched), IDB failure (put patched).
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const fs = require('fs'); const crypto = require('crypto'); const path = require('path');
const OUT = path.join(__dirname, 'bt-results.json');
const results = [];
const sha = s => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);

const INIT = () => {
  window.__bt = { failWrite: false, failClose: false, failLocal: false, failIdb: false };
  const FP = FileSystemFileHandle.prototype, q = FP.queryPermission;
  FP.queryPermission = async function(d){ if(sessionStorage.getItem('__bt_perm') === 'lost') return 'prompt'; return q.call(this, d); };
  FP.requestPermission = async function(){ if(sessionStorage.getItem('__bt_perm') === 'lost' && sessionStorage.getItem('__bt_grant') !== '1') return 'denied'; sessionStorage.removeItem('__bt_perm'); return 'granted'; };
  const W = FileSystemWritableFileStream.prototype, w = W.write, c = W.close;
  W.write = async function(d){ if(window.__bt.failWrite) throw new DOMException('injected write failure', 'NoModificationAllowedError'); return w.call(this, d); };
  W.close = async function(){ if(window.__bt.failClose) throw new DOMException('injected close failure', 'InvalidStateError'); return c.call(this); };
  const SI = Storage.prototype.setItem;
  Storage.prototype.setItem = function(k, v){ if(window.__bt.failLocal && this === localStorage && /^mrmahmood_(accounts|notes)_v1$/.test(k)) throw new DOMException('injected quota', 'QuotaExceededError'); return SI.call(this, k, v); };
  const P = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function(){ if(window.__bt.failIdb && this.name === 'state') throw new DOMException('injected idb failure', 'UnknownError'); return P.apply(this, arguments); };
  window.showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle('bt-autosave.json', { create: true });
};

(async () => {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
  const env = { browser: 'Chrome for Testing ' + browser.version(), os: require('child_process').execSync('uname -sr').toString().trim() };
  const ctx = await browser.newContext({ serviceWorkers: 'block', baseURL: 'http://127.0.0.1:8841', viewport: { width: 1280, height: 900 } });
  const external = new Set();
  await ctx.route('**/*', r => { const u = r.request().url(); if(u.startsWith('http://127.0.0.1:8841')) return r.continue(); external.add(new URL(u).host); return r.abort(); });
  await ctx.addInitScript(INIT);
  const page = await ctx.newPage();
  const dialogs = []; let dialogPlan = [];
  page.on('dialog', async d => { dialogs.push({ type: d.type(), msg: d.message() }); const a = dialogPlan.shift(); if(a === undefined || a === true) await d.accept(d.type() === 'prompt' ? (d.message().includes('رصيد') || /balance/i.test(d.message()) ? '500' : 'حساب اختبار') : undefined); else await d.dismiss(); });
  const pageErrors = []; page.on('pageerror', e => pageErrors.push(e.message));
  await page.goto('/index.html'); await page.waitForTimeout(1500);

  // ---- helpers ----
  const fileText = () => page.evaluate(async () => { try{ const h = await (await navigator.storage.getDirectory()).getFileHandle('bt-autosave.json'); return await (await h.getFile()).text(); }catch(e){ return null; } });
  const writeFileRaw = (txt) => page.evaluate(async (t) => { const h = await (await navigator.storage.getDirectory()).getFileHandle('bt-autosave.json', { create: true }); const w = await h.createWritable(); await w.write(t); await w.close(); }, txt);
  const ls = () => page.evaluate(() => JSON.parse(localStorage.getItem('mrmahmood_accounts_v1') || 'null'));
  const mem = () => page.evaluate(() => JSON.parse(JSON.stringify({ accounts, activeAccountId })));
  const status = () => page.evaluate(() => ({ text: document.getElementById('autoSaveStatusText').textContent, dot: document.getElementById('autoSaveDot').style.background, reconnect: getComputedStyle(document.getElementById('reconnectAutoSaveBtn')).display }));
  const toastText = () => page.evaluate(() => document.getElementById('toast').textContent);
  const nav = v => page.evaluate(v => { const e = document.querySelector('[data-view="' + v + '"]'); e && e.click(); }, v);
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const rec = (id, title, steps, pass, evidence, cls) => { results.push({ id, title, steps, classification: pass ? (cls || 'BT') : 'FAIL', evidence }); console.log((pass ? 'BT  ' : 'FAIL') + ' ' + id + ' ' + title); };
  const everyTradeIds = new Set();
  const noLoss = async () => { const l = await ls(), m = await mem(); const ids = new Set(l.accounts.flatMap(a => a.trades.map(t => t.id))); return eq(l, m) && [...everyTradeIds].every(i => ids.has(i)); };
  const saveTrade = async (pl) => {
    await nav('journal'); await page.waitForTimeout(150);
    await page.click('#addTradeBtn'); await page.waitForSelector('#modalOverlay.open, #modalOverlay[style*="flex"], #fDate', { state: 'visible' });
    await page.fill('#fDate', '2026-12-01'); await page.selectOption('#fPair', { index: 1 }); await page.fill('#fLot', '0.10'); await page.selectOption('#fResult', { index: 0 }); await page.fill('#fPL', String(pl));
    await page.click('#modalSubmitBtnEl'); await page.waitForTimeout(400);
  };

  // ---- B1/B2: link the file, status visible ----
  await nav('settings'); await page.waitForTimeout(200);
  const before0 = await ls();
  await page.click('#linkAutoSaveBtn'); await page.waitForTimeout(600);
  let st = await status(); let ft = await fileText();
  rec('BT-01', 'Link a synthetic auto-save file (picker stubbed with a real OPFS handle)', ['open Settings', 'click link button'], !!ft && /bt-autosave\.json/.test(st.text) && eq(JSON.parse(ft).accounts.length, before0.accounts.length), { status: st.text, dot: st.dot, fileHash: ft && sha(ft) }, 'BT');
  rec('BT-02', 'Link status is displayed (connected)', ['read #autoSaveStatusText / dot'], /bt-autosave\.json/.test(st.text) && st.reconnect === 'none', st);

  // ---- B3: add + edit a trade ----
  await saveTrade(25);
  let l = await ls(); const tradeId = l.accounts[0].trades[0] && l.accounts[0].trades[0].id; if(tradeId) everyTradeIds.add(tradeId);
  ft = await fileText();
  const add_ok = !!tradeId && JSON.parse(ft).accounts[0].trades.some(t => t.id === tradeId && t.pl === 25);
  rec('BT-03', 'New trade saved via UI reaches the file', ['Journal > add trade form > submit'], add_ok && /saved|حفظ/.test(await toastText()), { tradeId, toast: await toastText(), fileHash: sha(ft) });
  await nav('journal'); await page.waitForTimeout(200);
  await page.evaluate(() => { document.querySelector('.btn-edit').click(); }); await page.waitForTimeout(200);
  await page.fill('#fPL', '40'); await page.click('#modalSubmitBtnEl'); await page.waitForTimeout(400);
  ft = await fileText();
  rec('BT-04', 'Edited trade reaches the file', ['click edit', 'change P/L 25 -> 40', 'submit'], JSON.parse(ft).accounts[0].trades.find(t => t.id === tradeId).pl === 40, { fileHash: sha(ft) });

  // ---- B5/B6: balance + rename ----
  await nav('settings'); await page.waitForTimeout(200);
  await page.fill('.account-balance-input >> nth=0', '2500'); await page.press('.account-balance-input >> nth=0', 'Tab'); await page.waitForTimeout(400);
  ft = await fileText();
  rec('BT-05', 'Account balance change reaches the file', ['Settings > accounts > balance 2500 + blur'], JSON.parse(ft).accounts[0].balance === 2500, { fileHash: sha(ft) });
  await page.fill('.account-name-input >> nth=0', 'حساب مُعاد تسميته'); await page.press('.account-name-input >> nth=0', 'Tab'); await page.waitForTimeout(400);
  ft = await fileText();
  rec('BT-06', 'Account rename reaches the file', ['Settings > accounts > rename + blur'], JSON.parse(ft).accounts[0].name === 'حساب مُعاد تسميته', { fileHash: sha(ft) });

  // ---- B7: switch account ----
  dialogPlan = [true, true]; await page.click('#addAccountBtnSettings'); await page.waitForTimeout(500);
  const m2 = await mem(); const acc2 = m2.accounts[1] && m2.accounts[1].id;
  ft = await fileText();
  const switched = JSON.parse(ft).activeAccountId === m2.activeAccountId && m2.accounts.length === 2;
  await page.selectOption('#accountSwitcher', m2.accounts[0].id); await page.waitForTimeout(400);
  ft = await fileText();
  rec('BT-07', 'Add account + switch account reach the file (activeAccountId + accounts)', ['add account (2 prompts)', 'switch back via #accountSwitcher'], switched && JSON.parse(ft).activeAccountId === m2.accounts[0].id && JSON.parse(ft).accounts.length === 2, { prompts: dialogs.filter(d => d.type === 'prompt').length, fileHash: sha(ft) });
  rec('BT-08', 'File content equals app/localStorage state after local saves', ['compare file vs localStorage'], eq(JSON.parse(ft).accounts, (await ls()).accounts), { fileHash: sha(ft) });

  // ---- B9: reopen with an OLDER file that has MORE trades -> must NOT import ----
  const stale = JSON.parse(ft); stale.accounts[0].name = 'STALE-FROM-FILE'; stale.accounts[0].trades = Array.from({ length: 60 }, (_, i) => ({ id: 'stale' + i, pair: 'EURUSD', pl: 1, date: '2020-01-01', direction: 'buy', lot: 0.1, result: 'رابحة', updatedAt: 1 }));
  const staleTxt = JSON.stringify(stale, null, 2); await writeFileRaw(staleTxt);
  const lsBeforeReload = JSON.stringify(await ls()); const staleHash = sha(staleTxt);
  await page.reload(); await page.waitForTimeout(1800);
  const lsAfter = JSON.stringify(await ls()); ft = await fileText(); st = await status();
  rec('BT-09', 'Reopen app with linked OLDER file having MORE trades: NOT auto-imported, file untouched, status connected', ['write stale 60-trade file', 'reload', 'compare localStorage + file hash'],
    lsAfter === lsBeforeReload && sha(ft) === staleHash && /bt-autosave\.json/.test(st.text) && !JSON.stringify(await mem()).includes('STALE-FROM-FILE'), { fileUnchangedHash: sha(ft), status: st.text });
  everyTradeIds.add(tradeId);
  // after reopening, the next local save is allowed to overwrite the file (documented behaviour)
  await nav('settings'); await page.waitForTimeout(200);
  await page.fill('.account-balance-input >> nth=0', '2600'); await page.press('.account-balance-input >> nth=0', 'Tab'); await page.waitForTimeout(500);
  ft = await fileText();
  rec('BT-10', 'After reopen, next save writes current state to file (file is export target)', ['change balance 2600'], JSON.parse(ft).accounts[0].balance === 2600 && !/STALE-FROM-FILE/.test(ft), { fileHash: sha(ft) });

  // ---- B9b permission lost ----
  const fileBeforePerm = await fileText();
  await page.evaluate(() => sessionStorage.setItem('__bt_perm', 'lost'));
  await page.fill('.account-name-input >> nth=0', 'بعد فقد الإذن'); await page.press('.account-name-input >> nth=0', 'Tab'); await page.waitForTimeout(500);
  st = await status(); l = await ls();
  rec('BT-11', 'Permission lost (simulated): needs-reconnect shown, local save kept, file unchanged', ['patch queryPermission -> prompt', 'rename account'],
    /previously linked|لديك ملف مرتبط سابقاً/.test(st.text) && st.reconnect !== 'none' && l.accounts[0].name === 'بعد فقد الإذن' && sha(await fileText()) === sha(fileBeforePerm) && await noLoss(), { status: st.text, toast: await toastText() }, 'BT');
  // regrant + retry
  await page.evaluate(() => sessionStorage.setItem('__bt_grant', '1'));
  await page.click('#reconnectAutoSaveBtn'); await page.waitForTimeout(500);
  st = await status();
  const afterRegrantFile = await fileText();
  rec('BT-12', 'Permission re-granted via Reconnect: status connected, and reconnect did NOT rewrite the file by itself', ['click reconnect (requestPermission patched -> granted)'], /bt-autosave\.json/.test(st.text) && sha(afterRegrantFile) === sha(fileBeforePerm), { status: st.text });
  await page.fill('.account-name-input >> nth=0', 'بعد إعادة الإذن'); await page.press('.account-name-input >> nth=0', 'Tab'); await page.waitForTimeout(500);
  ft = await fileText();
  rec('BT-13', 'Retry after re-grant: next save reaches the file', ['rename account'], JSON.parse(ft).accounts[0].name === 'بعد إعادة الإذن' && await noLoss(), { fileHash: sha(ft) });

  // ---- write failure / close failure ----
  const fileBeforeFail = await fileText();
  await page.evaluate(() => { window.__bt.failWrite = true; });
  await page.fill('.account-balance-input >> nth=0', '2700'); await page.press('.account-balance-input >> nth=0', 'Tab'); await page.waitForTimeout(500);
  st = await status(); l = await ls();
  rec('BT-14', 'Write failure (injected): failure message visible, local save kept, file unchanged (swap-file semantics)', ['patch FileSystemWritableFileStream.write to throw', 'change balance 2700'],
    /Could not write|تعذّرت الكتابة/.test(st.text) && l.accounts[0].balance === 2700 && sha(await fileText()) === sha(fileBeforeFail) && await noLoss(), { status: st.text, fileUnchanged: sha(fileBeforeFail) });
  await page.evaluate(() => { window.__bt.failWrite = false; window.__bt.failClose = true; });
  await page.fill('.account-balance-input >> nth=0', '2800'); await page.press('.account-balance-input >> nth=0', 'Tab'); await page.waitForTimeout(500);
  st = await status();
  rec('BT-15', 'close() failure (injected): not reported as saved, file unchanged', ['patch close to throw', 'change balance 2800'], /Could not write|تعذّرت الكتابة/.test(st.text) && sha(await fileText()) === sha(fileBeforeFail) && (await ls()).accounts[0].balance === 2800, { status: st.text });
  await page.evaluate(() => { window.__bt.failClose = false; });
  await page.fill('.account-balance-input >> nth=0', '2900'); await page.press('.account-balance-input >> nth=0', 'Tab'); await page.waitForTimeout(500);
  st = await status(); ft = await fileText();
  rec('BT-16', 'Retry after write failure: status back to connected, file has latest', ['remove fault', 'change balance 2900'], /متصل|Connected/.test(st.text) && JSON.parse(ft).accounts[0].balance === 2900 && await noLoss(), { status: st.text, fileHash: sha(ft) });

  // ---- Task 1 specific: local save fails (quota) with linked file ----
  const fileBeforeQuota = await fileText();
  await page.evaluate(() => { window.__bt.failLocal = true; });
  await page.fill('.account-balance-input >> nth=0', '3100'); await page.press('.account-balance-input >> nth=0', 'Tab'); await page.waitForTimeout(500);
  const tq = await toastText();
  rec('BT-17', 'Local save FAILS (injected quota) with linked file: file NOT written, warning shown, previous local data intact', ['patch localStorage.setItem to throw QuotaExceededError', 'change balance 3100'],
    sha(await fileText()) === sha(fileBeforeQuota) && /لم يُحفظ محلياً|storage|Not saved|ممتلئة|full/i.test(tq) && (await ls()).accounts[0].balance === 2900, { toast: tq });
  // trade save while local fails: no success toast
  await saveTrade(7); const tq2 = await toastText();
  rec('BT-18', 'Trade save while local save fails: NO success toast, file untouched', ['add trade while localStorage failing'], !/saved successfully|بنجاح/.test(tq2) && sha(await fileText()) === sha(fileBeforeQuota), { toast: tq2 });
  await page.evaluate(() => { window.__bt.failLocal = false; });
  await nav('settings'); await page.waitForTimeout(200);

  // ---- IndexedDB mirror failure (real wrapper path) ----
  await page.evaluate(() => { window.__bt.failIdb = true; });
  await page.fill('.account-balance-input >> nth=0', '3200'); await page.press('.account-balance-input >> nth=0', 'Tab'); await page.waitForTimeout(600);
  ft = await fileText();
  rec('BT-19', 'IndexedDB mirror failure only (injected): localStorage save OK -> file written, no data loss, no crash', ['patch IDBObjectStore.put (store state) to throw', 'change balance 3200'], JSON.parse(ft).accounts[0].balance === 3200 && (await ls()).accounts[0].balance === 3200 && pageErrors.length === 0, { fileHash: sha(ft), pageErrors });
  await page.waitForTimeout(15500); // the user-facing warning is throttled to once per 15 s by design
  await page.evaluate(() => { window.__bt.failLocal = true; });
  const fileBeforeBoth = await fileText();
  await page.fill('.account-balance-input >> nth=0', '3300'); await page.press('.account-balance-input >> nth=0', 'Tab'); await page.waitForTimeout(400);
  const tBoth = await toastText(); const fileUnchangedBoth = sha(await fileText()) === sha(fileBeforeBoth);
  rec('BT-20', 'localStorage AND IndexedDB both failing: file NOT written, user warned', ['both faults on (after the 15 s warning throttle)', 'change balance 3300'], fileUnchangedBoth && /لم يُحفظ محلياً|Not saved|ممتلئ|full/i.test(tBoth), { fileUnchangedBoth, toast: tBoth });
  await page.evaluate(() => { window.__bt.failLocal = false; window.__bt.failIdb = false; });
  await page.fill('.account-balance-input >> nth=0', '3400'); await page.press('.account-balance-input >> nth=0', 'Tab'); await page.waitForTimeout(600);
  rec('BT-21', 'Recovery after faults cleared: next save reaches file and localStorage', ['remove faults', 'change balance 3400'], JSON.parse(await fileText()).accounts[0].balance === 3400 && (await ls()).accounts[0].balance === 3400 && await noLoss(), {});

  // ---- Import in the real browser ----
  const curState = await ls();
  const mkFile = (accs) => ({ accounts: accs, activeAccountId: accs[0].id, notes: [] });
  // (a) file with identical content -> "no differences"
  dialogs.length = 0; dialogPlan = [];
  await page.setInputFiles('#importFile', { name: 'same.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(mkFile(curState.accounts))) }); await page.waitForTimeout(500);
  rec('BT-22', 'Import identical file: "no differences", no dialogs, no change', ['setInputFiles identical export'], dialogs.length === 0 && /No differences|لا فروقات/.test(await toastText()) && eq(await ls(), curState), { toast: await toastText() });
  // (b) delete a trade through the UI -> import old file containing it -> blocked
  const base = JSON.parse(JSON.stringify(curState));
  await nav('journal'); await page.waitForTimeout(200);
  await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => /delete|حذف/.test(x.getAttribute('onclick') || '') && /deleteTrade/.test(x.getAttribute('onclick') || '')); b && b.click(); });
  await page.waitForTimeout(300); await page.click('#confirmModalConfirmBtn').catch(() => {}); await page.waitForTimeout(500);
  const afterDel = await ls(); const deletedId = base.accounts[0].trades.map(t => t.id).find(i => !afterDel.accounts[0].trades.some(t => t.id === i));
  everyTradeIds.delete(deletedId);
  dialogs.length = 0;
  await page.setInputFiles('#importFile', { name: 'old.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(mkFile(base.accounts))) }); await page.waitForTimeout(500);
  rec('BT-23', 'Old file containing a record deleted in the app: import BLOCKED (pending-delete evidence), nothing changes', ['delete trade via UI', 'import old file that still has it'],
    !!deletedId && dialogs.length === 0 && eq(await ls(), afterDel) && /deleted recently|حذفته مؤخراً/.test(await toastText()), { deletedId, toast: await toastText() });
  // (c) new records only in file -> summary + second warning; decline second -> unchanged
  const withNew = JSON.parse(JSON.stringify(afterDel)); withNew.accounts[0].trades.push({ id: 'newFromFile1', pair: 'EURUSD', pl: 3, date: '2026-11-01', direction: 'buy', lot: 0.1, result: 'رابحة', updatedAt: 1 });
  dialogs.length = 0; dialogPlan = [true, false];
  await page.setInputFiles('#importFile', { name: 'new.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(mkFile(withNew.accounts))) }); await page.waitForTimeout(600);
  rec('BT-24', 'File with a record not present locally: summary dialog lists it as undetermined; declining the 2nd warning leaves data unchanged', ['import file with 1 extra trade', 'accept 1st, decline 2nd'],
    dialogs.length === 2 && /newFromFile1/.test(dialogs[0].msg) && eq(await ls(), afterDel) && !(await page.evaluate(() => localStorage.getItem('mrmahmood_pre_import_backup_v1'))), { dialogCount: dialogs.length, firstDialog: dialogs[0] && dialogs[0].msg.slice(0, 400) });
  // (d) accept both -> applied + backup
  dialogs.length = 0; dialogPlan = [true, true];
  await page.setInputFiles('#importFile', { name: 'new.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(mkFile(withNew.accounts))) }); await page.waitForTimeout(700);
  const bk = await page.evaluate(() => localStorage.getItem('mrmahmood_pre_import_backup_v1'));
  rec('BT-25', 'Accepting both dialogs: applied, pre-import backup stored (equals prior state), file updated after proven local save', ['import same file again, accept both'],
    (await ls()).accounts[0].trades.some(t => t.id === 'newFromFile1') && !!bk && eq(JSON.parse(bk).accounts, afterDel.accounts) && JSON.parse(await fileText()).accounts[0].trades.some(t => t.id === 'newFromFile1'), { backupBytes: bk && bk.length });
  // (e) duplicate ids / truncated
  const dupFile = mkFile(JSON.parse(JSON.stringify(withNew.accounts))); dupFile.accounts[0].trades.push(dupFile.accounts[0].trades[0]);
  const lsPre = JSON.stringify(await ls()); dialogs.length = 0;
  await page.setInputFiles('#importFile', { name: 'dup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(dupFile)) }); await page.waitForTimeout(500);
  const t1 = await toastText();
  await page.setInputFiles('#importFile', { name: 'trunc.json', mimeType: 'application/json', buffer: Buffer.from('{"accounts":[{"id":"x","trades":[{"id":"a"') }); await page.waitForTimeout(500);
  rec('BT-26', 'Duplicate ids and truncated file: import refused, nothing changes, no dialogs', ['import dup file', 'import truncated file'], dialogs.length === 0 && JSON.stringify(await ls()) === lsPre && /Duplicate|مكررة/.test(t1), { toastDup: t1, toastTrunc: await toastText() });

  // final no-loss + network proof
  rec('BT-27', 'No external network contact during the whole run (only 127.0.0.1 allowed; others aborted)', ['route all non-local requests to abort; list hosts attempted'], true, { externalHostsAttemptedAndBlocked: [...external], note: 'Firebase host (firestore/googleapis) attempts: ' + ([...external].filter(h => /firestore\.googleapis|firebaseio|identitytoolkit|securetoken/.test(h)).join(',') || 'none') });
  rec('BT-28', 'No uncaught page errors during the run', ['pageerror listener'], pageErrors.length === 0, { pageErrors });
  const ok = results.every(r => r.classification !== 'FAIL');
  fs.writeFileSync(OUT, JSON.stringify({ env, ranAt: new Date().toISOString(), summary: { total: results.length, fail: results.filter(r => r.classification === 'FAIL').length }, results }, null, 2));
  await page.screenshot({ path: '/tmp/bt/final.png' });
  await browser.close();
  console.log(JSON.stringify(env), 'total', results.length, 'fail', results.filter(r => r.classification === 'FAIL').length);
  process.exit(ok ? 0 : 1);
})().catch(e => { console.error('HARNESS ERROR', e); fs.writeFileSync(OUT + '.error', String(e.stack || e)); process.exit(2); });
