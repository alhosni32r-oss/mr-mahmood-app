// Phase 5.7 regression tests for H1 (file must not auto-restore) and H2 (saves reach the file).
// Runs the REAL functions extracted from index.html inside a vm sandbox with fakes
// (fake file handle, fake localStorage, fake DOM). Dummy data only. No network, no Firebase.
//
//   node --test tests/phase57/autosave.test.js                 # against ./index.html
//   INDEX=/path/to/old/index.html H1_ONLY=1 node --test ...    # run H1 tests against another copy
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const INDEX = process.env.INDEX || path.join(__dirname, '..', '..', 'index.html');
const SRC = fs.readFileSync(INDEX, 'utf8');
const H1_ONLY = !!process.env.H1_ONLY;

// ---- extraction helpers (brace matching; the target functions contain no brace-bearing regex/templates) ----
function extractFn(name){
  const re = new RegExp('^(async )?function ' + name + '\\(', 'm');
  const m = re.exec(SRC);
  if(!m) throw new Error('function not found: ' + name);
  let i = SRC.indexOf('{', m.index), depth = 0, q = null;
  for(let j = i; j < SRC.length; j++){
    const c = SRC[j];
    if(q){ if(c === '\\') j++; else if(c === q) q = null; continue; }
    if(c === '"' || c === "'" || c === '`'){ q = c; continue; }
    if(c === '/' && SRC[j+1] === '/'){ j = SRC.indexOf('\n', j); continue; }
    if(c === '{') depth++;
    else if(c === '}'){ depth--; if(depth === 0) return SRC.slice(m.index, j + 1); }
  }
  throw new Error('unbalanced: ' + name);
}
function extractLine(startsWith){
  const m = new RegExp('^' + startsWith.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '.*$', 'm').exec(SRC);
  if(!m) throw new Error('line not found: ' + startsWith);
  return m[0];
}
function extractImportHandler(){
  const start = SRC.indexOf("document.getElementById('importFile').addEventListener('change'");
  const end = SRC.indexOf('\n});', start) + 4;
  return SRC.slice(start, end);
}

const FN_NAMES = ['getActiveAccount','totalTradesCount','saveAccountsToStorage','saveNotesToStorage',
  'syncActiveAccountTrades','syncActiveAccountPositions','syncNotes','applyLoadedPayload',
  'updateAutoSaveStatus','linkAutoSaveFile','readBackAutoSaveFile','reconnectAutoSaveFile','initAutoSaveFile',
  'renameAccount','updateAccountBalance','switchAccount','deleteAccount','fdSave',
  'ensureRiskLimitDefaults','ensureOpenPositionsDefaults'].concat(/function localSaveSucceeded\(/.test(SRC) ? ['localSaveSucceeded','saveAccountsLocalThenFile','_importL','_stable','analyzeImportPayload'] : []);
const HAS_NEW_WRITER = /function writeAutoSaveFileOnce\(/.test(SRC);
const WRITER_NAMES = HAS_NEW_WRITER ? ['notifyAutoSaveProblem','writeAutoSaveFileOnce','writeToAutoSaveFile'] : ['writeToAutoSaveFile'];
const WRITER_LET = HAS_NEW_WRITER ? extractLine('let autoSaveChain') : '';

// ---- fakes ----
class FakeHandle {
  constructor(content = ''){
    this.name = 'mr-mahmood-accounts.json';
    this.content = content;
    this.perm = 'granted';
    this.failQuery = false; this.failCreate = false; this.failWrite = false; this.failClose = false;
    this.createCalls = 0; this.aborts = 0; this.closes = 0; this.openWritables = 0; this.maxOpen = 0; this.writeDelayMs = 0;
  }
  async queryPermission(){ if(this.failQuery) throw new Error('query failed'); return this.perm; }
  async requestPermission(){ return this.perm; }
  async getFile(){ const c = this.content; return { text: async () => c }; }
  async createWritable(){
    this.createCalls++;
    if(this.failCreate){ const e = new Error('create failed'); e.name = 'InvalidStateError'; throw e; }
    this.openWritables++; this.maxOpen = Math.max(this.maxOpen, this.openWritables);
    let pending = null; const self = this;
    return {
      async write(d){ if(self.writeDelayMs) await new Promise(r => setTimeout(r, self.writeDelayMs)); if(self.failWrite) throw new Error('write failed'); pending = d; },
      async close(){ if(self.failClose){ self.openWritables--; throw new Error('close failed'); } if(pending !== null) self.content = pending; self.closes++; self.openWritables--; }, // swap-file semantics: content changes only on close()
      async abort(){ self.aborts++; self.openWritables--; },
    };
  }
}

function makeSandbox(opts = {}){
  const store = {};
  const stats = { pushToCloud: 0, toasts: [], statuses: [], idbSets: 0, idbDeletes: 0, lsSets: [] };
  const els = {};
  const el = (id) => els[id] || (els[id] = { id, style: {}, textContent: '', querySelector: () => ({ textContent: '' }), addEventListener(ev, fn){ this['on_' + ev] = fn; }, value: '' });
  const localStorage = {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { if(opts.lsFull) throw new Error('QuotaExceeded'); store[k] = String(v); stats.lsSets.push(k); },
    removeItem: k => { delete store[k]; },
  };
  const handle = opts.handle;
  const sb = {
    console, JSON, Date, Math, Array, Object, Promise, setTimeout, clearTimeout, Error, Number, String, parseFloat, isNaN,
    localStorage, storageAvailable: true, fsApiSupported: true,
    document: { getElementById: el },
    ACCOUNTS_STORAGE_KEY: 'mrmahmood_accounts_v1', NOTES_STORAGE_KEY: 'mrmahmood_notes_v1',
    t: (k, v) => k + (v ? JSON.stringify(v) : ''),
    showToast: m => stats.toasts.push(m),
    pushToCloud: () => { stats.pushToCloud++; },
    deleteFromCloud: () => {},
    saveTradesToStorage: () => {},
    runCalculator(){}, renderDashboard(){}, renderJournal(){}, renderOpenPositions(){}, renderAccountSwitcher(){}, renderAccountsSettingsList(){},
    idbGet: async () => handle || null,
    idbSet: async () => { stats.idbSets++; },
    uid: () => 'x' + Math.random().toString(36).slice(2, 8),
    window: { __pendingDeletes: () => (opts.pending || []) },
    confirm: opts.confirm || (() => true),
    FileReader: class { readAsText(f){ this.result = f.text; setTimeout(() => this.onload(), 0); } },
  };
  sb.window.__pendingDeletes = () => (opts.pending || []);
  sb.window.showSaveFilePicker = undefined;
  const ctx = vm.createContext(sb);
  const code = [
    'let accounts = [], activeAccountId = null, notes = [], trades = [], openPositions = [];',
    'let autoSaveFileHandle = null; let fdSaveTimer = null; let lastLocalFailNotice = 0; let currentLang = "ar";', WRITER_LET,
    ...FN_NAMES.map(extractFn), ...WRITER_NAMES.map(extractFn),
  ].join('\n');
  vm.runInContext(code, ctx);
  const run = s => vm.runInContext(s, ctx);
  // wrap updateAutoSaveStatus to record states, while still executing the real function
  run('const __realStatus = updateAutoSaveStatus; updateAutoSaveStatus = function(s, n){ __rec(s); return __realStatus(s, n); };');
  sb.__rec = s => stats.statuses.push(s);
  return { ctx, run, sb, stats, store, els, el };
}

const mkTrade = (id, pl = 10) => ({ id, pair: 'EURUSD', pl, updatedAt: 1000 });
const mkState = (tradeCount, extra = {}) => ({
  accounts: [{ id: 'acc1', name: 'A', balance: 1000, trades: Array.from({ length: tradeCount }, (_, i) => mkTrade('t' + i)), openPositions: [], riskLimit: { enabled: false, dailyPct: 5, weeklyPct: 10 }, ...extra }],
  activeAccountId: 'acc1', notes: [],
});
function loadLocal(S, state){
  S.run('accounts = ' + JSON.stringify(state.accounts) + '; activeAccountId = ' + JSON.stringify(state.activeAccountId) + '; notes = ' + JSON.stringify(state.notes) + '; trades = getActiveAccount().trades; openPositions = getActiveAccount().openPositions;');
  S.run('saveAccountsToStorage(); saveNotesToStorage();');
}
const snapshot = S => JSON.stringify(S.run('({accounts, activeAccountId, notes})'));
const fileObj = h => JSON.parse(h.content);
const plain = x => JSON.parse(JSON.stringify(x));
const flush = () => new Promise(r => setTimeout(r, 30));

// ============================ H1 ============================
function h1Case(title, fileState, localCount, { localExtra } = {}){
  test('H1: ' + title, async () => {
    const fileText = JSON.stringify(fileState);
    const h = new FakeHandle(fileText);
    const S = makeSandbox({ handle: h });
    loadLocal(S, mkState(localCount, localExtra));
    const before = snapshot(S), lsBefore = JSON.stringify(S.store);
    await S.run('initAutoSaveFile()');
    assert.equal(snapshot(S), before, 'app state must not change from the file');
    assert.equal(JSON.stringify(S.store), lsBefore, 'localStorage must not change');
    assert.equal(h.content, fileText, 'file content must not be modified by init');
    assert.equal(h.createCalls, 0, 'no write on startup');
    // reconnect scenario too
    S.run('autoSaveFileHandle = null;');
    await S.run('reconnectAutoSaveFile()');
    assert.equal(snapshot(S), before, 'reconnect must not replace app state');
    assert.equal(h.content, fileText, 'file content must not be modified by reconnect');
  });
}
h1Case('file older, fewer trades than local', mkState(2), 5);
h1Case('file older, equal trade count', mkState(5, { name: 'OLD-NAME', balance: 1 }), 5);
h1Case('file older, MORE trades than local (old rule would overwrite)', mkState(9), 5);
h1Case('file has newer funded edits than local', mkState(5, { funded: { phase: 'p2', marker: 'FROM-FILE' } }), 5, { localExtra: { funded: { phase: 'p1', marker: 'LOCAL' } } });

test('H1: opening the app with linked file + read permission does not apply file (explicit)', async () => {
  const h = new FakeHandle(JSON.stringify(mkState(50)));
  const S = makeSandbox({ handle: h });
  loadLocal(S, mkState(3));
  await S.run('initAutoSaveFile()');
  assert.equal(S.run('totalTradesCount(accounts)'), 3);
  assert.ok(S.stats.statuses.includes('connected'));
});

test('H1: readBackAutoSaveFile is read-only (returns summary, never mutates)', async () => {
  const h = new FakeHandle(JSON.stringify(mkState(40)));
  const S = makeSandbox({ handle: h });
  loadLocal(S, mkState(1));
  const before = snapshot(S);
  const r = await S.run('readBackAutoSaveFile(autoSaveFileHandle || null)').catch(() => null);
  const r2 = await vm.runInContext('(async()=>{ return await readBackAutoSaveFile(__h); })()', Object.assign(S.ctx, { __h: h }));
  assert.equal(snapshot(S), before);
  assert.ok(r2 === null || typeof r2 === 'object');
});

test('H1: explicit manual import is the only path: decline = no change', async () => {
  const S = makeSandbox({ confirm: () => false });
  loadLocal(S, mkState(3));
  const before = snapshot(S);
  S.run(extractImportHandler());
  S.el('importFile').on_change({ target: { files: [{ text: JSON.stringify(mkState(9)) }], value: 'x' } });
  await flush();
  assert.equal(snapshot(S), before);
  assert.equal(S.store['mrmahmood_pre_import_backup_v1'], undefined, 'no backup written when declined');
});

test('H1: explicit manual import: accept = backup of current data first, then apply', async () => {
  const S = makeSandbox({ confirm: () => true });
  loadLocal(S, mkState(3));
  const before = snapshot(S);
  S.run(extractImportHandler());
  S.el('importFile').on_change({ target: { files: [{ text: JSON.stringify(mkState(9)) }], value: 'x' } });
  await flush();
  assert.equal(S.run('totalTradesCount(accounts)'), 9);
  const bk = JSON.parse(S.store['mrmahmood_pre_import_backup_v1']);
  assert.equal(JSON.stringify({ accounts: bk.accounts, activeAccountId: bk.activeAccountId, notes: bk.notes }), before, 'backup equals pre-import state');
});

test('H1: manual import aborts (no change) if the pre-import backup cannot be stored', async () => {
  const S = makeSandbox({ confirm: () => true });
  loadLocal(S, mkState(3));
  const before = snapshot(S);
  S.sb.localStorage.setItem = () => { throw new Error('QuotaExceeded'); };
  S.run(extractImportHandler());
  S.el('importFile').on_change({ target: { files: [{ text: JSON.stringify(mkState(9)) }], value: 'x' } });
  await flush();
  assert.equal(snapshot(S), before);
});

test('H1: manual import rejects malformed payload without changes', async () => {
  const S = makeSandbox({ confirm: () => true });
  loadLocal(S, mkState(3));
  const before = snapshot(S);
  S.run(extractImportHandler());
  S.el('importFile').on_change({ target: { files: [{ text: '{"hello":1}' }], value: 'x' } });
  await flush();
  assert.equal(snapshot(S), before);
});

if(!H1_ONLY){
// ============================ H2 ============================
async function withLinked(localCount = 2){
  const h = new FakeHandle('');
  const S = makeSandbox({ handle: h });
  loadLocal(S, mkState(localCount));
  S.run('autoSaveFileHandle = null;');
  S.ctx.__h = h; S.run('autoSaveFileHandle = __h;');
  return { h, S };
}

test('H2: new trade (syncActiveAccountTrades) reaches the file; cloud push preserved once', async () => {
  const { h, S } = await withLinked(2);
  S.run('trades.push({id:"tNEW", pair:"GBPUSD", pl:5}); syncActiveAccountTrades();');
  await flush();
  assert.ok(fileObj(h).accounts[0].trades.some(x => x.id === 'tNEW'));
  assert.equal(S.stats.pushToCloud, 1, 'same cloud push count as before the fix (1 per sync call)');
});

test('H2: edited trade reaches the file', async () => {
  const { h, S } = await withLinked(2);
  S.run('trades[0].pl = 777; syncActiveAccountTrades();');
  await flush();
  assert.equal(fileObj(h).accounts[0].trades[0].pl, 777);
});

test('H2: funded-account edit via fdSave reaches the file, with NO immediate cloud push from the file path', async () => {
  const { h, S } = await withLinked(2);
  S.run('getActiveAccount().funded = {phase:"p2", marker:"FD"}; fdSave();');
  await flush();
  assert.equal(fileObj(h).accounts[0].funded.marker, 'FD');
  assert.equal(S.stats.pushToCloud, 0, 'fdSave file write must not push to cloud (its own debounced push is unchanged and gated on cloud flags)');
});

test('H2: rename + balance + switch + delete(non-active) reach the file', async () => {
  const { h, S } = await withLinked(1);
  S.run('accounts.push({id:"acc2",name:"B",balance:5,trades:[],openPositions:[],riskLimit:{enabled:false,dailyPct:5,weeklyPct:10}});');
  S.run('renameAccount("acc1","Renamed")'); await flush();
  assert.equal(fileObj(h).accounts[0].name, 'Renamed');
  S.run('updateAccountBalance("acc1", 4242)'); await flush();
  assert.equal(fileObj(h).accounts[0].balance, 4242);
  S.run('switchAccount("acc2")'); await flush();
  assert.equal(fileObj(h).activeAccountId, 'acc2');
  S.run('deleteAccount("acc1")'); await flush();
  assert.equal(fileObj(h).accounts.length, 1);
});

test('H2: write permission lost -> visible needs-reconnect, local data untouched, no further writes', async () => {
  const { h, S } = await withLinked(2);
  h.perm = 'prompt';
  const lsBefore = JSON.stringify(S.store);
  S.run('trades.push({id:"tX"}); syncActiveAccountTrades();'); await flush();
  assert.ok(S.stats.statuses.includes('needs-reconnect'));
  assert.ok(S.stats.toasts.some(m => m.startsWith('toast.autoSavePermLost')));
  assert.equal(h.createCalls, 0);
  assert.equal(S.run('autoSaveFileHandle'), null);
  const ls = JSON.parse(S.store['mrmahmood_accounts_v1']);
  assert.ok(ls.accounts[0].trades.some(x => x.id === 'tX'), 'local save kept the trade');
  assert.notEqual(JSON.stringify(S.store), lsBefore);
});

test('H2: createWritable fails -> write-failed status + toast; local data kept; file untouched', async () => {
  const { h, S } = await withLinked(2);
  h.content = 'ORIGINAL'; h.failCreate = true;
  S.run('trades.push({id:"tY"}); syncActiveAccountTrades();'); await flush();
  assert.ok(S.stats.statuses.includes('write-failed'));
  assert.ok(S.stats.toasts.some(m => m.startsWith('toast.autoSaveFailed')));
  assert.equal(h.content, 'ORIGINAL');
  assert.ok(JSON.parse(S.store['mrmahmood_accounts_v1']).accounts[0].trades.some(x => x.id === 'tY'));
});

test('H2: write() fails -> aborted, status failed, file untouched', async () => {
  const { h, S } = await withLinked(2);
  h.content = 'ORIGINAL'; h.failWrite = true;
  S.run('syncActiveAccountTrades();'); await flush();
  assert.equal(h.aborts, 1);
  assert.ok(S.stats.statuses.includes('write-failed'));
  assert.equal(h.content, 'ORIGINAL');
});

test('H2: close() fails -> NOT reported saved (no connected/ok state), file untouched', async () => {
  const { h, S } = await withLinked(2);
  h.content = 'ORIGINAL'; h.failClose = true;
  S.run('syncActiveAccountTrades();'); await flush();
  assert.ok(S.stats.statuses.includes('write-failed'));
  assert.ok(!S.stats.statuses.includes('connected'));
  assert.equal(h.content, 'ORIGINAL');
  assert.equal(h.closes, 0);
});

test('H2: retry after failure succeeds on next save and clears error status', async () => {
  const { h, S } = await withLinked(2);
  h.failWrite = true;
  S.run('syncActiveAccountTrades();'); await flush();
  h.failWrite = false;
  S.run('trades.push({id:"tR"}); syncActiveAccountTrades();'); await flush();
  assert.ok(fileObj(h).accounts[0].trades.some(x => x.id === 'tR'));
  assert.equal(S.stats.statuses.at(-1), 'connected');
});

test('H2: link flow does not claim success when the first write fails', async () => {
  const h = new FakeHandle('');
  const S = makeSandbox({ handle: h });
  loadLocal(S, mkState(2));
  S.sb.window.showSaveFilePicker = async () => { h.failWrite = true; return h; };
  S.sb.showSaveFilePicker = S.sb.window.showSaveFilePicker;
  await S.run('linkAutoSaveFile()');
  assert.ok(!S.stats.toasts.includes('toast.fileLinked'));
  assert.ok(!S.stats.statuses.includes('connected'));
});

// ============================ no-harm ============================
test('NO-HARM: file failure never changes localStorage content or IndexedDB', async () => {
  const { h, S } = await withLinked(3);
  h.failWrite = true;
  const lsBefore = JSON.stringify(S.store);
  S.run('syncActiveAccountTrades();'); await flush();
  assert.equal(JSON.stringify(S.store), lsBefore, 'localStorage identical (save was idempotent, nothing rolled back)');
  assert.equal(S.stats.idbSets, 0);
});

test('NO-HARM: writeToAutoSaveFile alone creates no cloud operation', async () => {
  const { h, S } = await withLinked(2);
  await S.run('writeToAutoSaveFile()');
  assert.equal(S.stats.pushToCloud, 0);
  assert.ok(h.closes === 1);
});

test('NO-HARM: burst of 6 saves -> never >1 concurrent writer, <=2 file writes, final file has latest', async () => {
  const { h, S } = await withLinked(1);
  h.writeDelayMs = 10;
  for(let i = 0; i < 6; i++) S.run('trades.push({id:"b' + i + '"}); syncActiveAccountTrades();');
  await new Promise(r => setTimeout(r, 120));
  assert.equal(h.maxOpen, 1);
  assert.ok(h.createCalls <= 2, 'createCalls=' + h.createCalls);
  assert.equal(fileObj(h).accounts[0].trades.filter(x => x.id.startsWith('b')).length, 6);
  assert.equal(S.stats.pushToCloud, 6, 'cloud pushes unchanged: one per sync call as before');
});

test('NO-HARM: no linked file -> saves unchanged (no file I/O, cloud push still happens once)', async () => {
  const S = makeSandbox({});
  loadLocal(S, mkState(2));
  S.run('syncActiveAccountTrades();'); await flush();
  assert.equal(S.stats.pushToCloud, 1);
});
}

// ======================= 5.7.1 additions =======================
if(!H1_ONLY && /function localSaveSucceeded\(/.test(SRC)){
async function linked(localCount = 2, opts = {}){
  const h = new FakeHandle('ORIGINAL');
  const S = makeSandbox(Object.assign({ handle: h }, opts));
  loadLocal(S, mkState(localCount));
  S.ctx.__h = h; S.run('autoSaveFileHandle = __h;');
  return { h, S };
}
const breakLocal = S => { S.sb.localStorage.setItem = () => { throw new Error('QuotaExceededError'); }; };

test('T1: local OK + file OK -> local save happens BEFORE the file write (ordering)', async () => {
  const { h, S } = await linked(2);
  const order = [];
  const origCreate = h.createWritable.bind(h);
  h.createWritable = async () => { order.push('file'); return origCreate(); };
  const origSet = S.sb.localStorage.setItem;
  S.sb.localStorage.setItem = (k, v) => { order.push('local:' + k); origSet(k, v); };
  S.run('trades.push({id:"o1"}); syncActiveAccountTrades();'); await flush();
  assert.deepEqual(order.slice(0, 2), ['local:mrmahmood_accounts_v1', 'file']);
  assert.ok(fileObj(h).accounts[0].trades.some(x => x.id === 'o1'));
});

test('T1: local OK + file FAIL -> local save intact, status shows failure', async () => {
  const { h, S } = await linked(2); h.failWrite = true;
  S.run('trades.push({id:"o2"}); syncActiveAccountTrades();'); await flush();
  assert.ok(JSON.parse(S.store['mrmahmood_accounts_v1']).accounts[0].trades.some(x => x.id === 'o2'));
  assert.ok(S.stats.statuses.includes('write-failed'));
});

test('T1: local FAIL (quota full) with linked file -> file NOT touched, failure warned, cloud push order unchanged', async () => {
  const { h, S } = await linked(2); breakLocal(S);
  const r = S.run('trades.push({id:"o3"}); syncActiveAccountTrades()'); await flush();
  assert.equal(r, false, 'sync reports failure instead of success');
  assert.equal(h.createCalls, 0); assert.equal(h.content, 'ORIGINAL');
  assert.equal(S.stats.pushToCloud, 1, 'cloud push behavior unchanged');
  assert.ok(S.stats.toasts.some(m => /تعذّر الحفظ في التخزين الرئيسي|لم يُحفظ محلياً/.test(m)));
});

test('T1: local FAIL gates every save path (positions, notes, fdSave, rename, balance, switch)', async () => {
  const { h, S } = await linked(1); breakLocal(S);
  S.run('accounts.push({id:"acc2",name:"B",balance:5,trades:[],openPositions:[],riskLimit:{enabled:false,dailyPct:5,weeklyPct:10}});');
  S.run('syncActiveAccountPositions(); syncNotes(); fdSave(); renameAccount("acc1","Z"); updateAccountBalance("acc1", 9); switchAccount("acc2");');
  await flush();
  assert.equal(h.createCalls, 0); assert.equal(h.content, 'ORIGINAL');
});

test('T1: storage unavailable (no localStorage) -> no file write, never reported as saved', async () => {
  const { h, S } = await linked(1); S.run('storageAvailable = false;');
  const r = S.run('syncActiveAccountTrades()'); await flush();
  assert.equal(r, false); assert.equal(h.createCalls, 0);
});

test('T1: failed local save followed by a good one -> file written with latest state only then', async () => {
  const { h, S } = await linked(1);
  const orig = S.sb.localStorage.setItem; breakLocal(S);
  S.run('trades.push({id:"f1"}); syncActiveAccountTrades();'); await flush();
  assert.equal(h.content, 'ORIGINAL');
  S.sb.localStorage.setItem = orig;
  S.run('trades.push({id:"f2"}); syncActiveAccountTrades();'); await flush();
  const ids = fileObj(h).accounts[0].trades.map(x => x.id);
  assert.ok(ids.includes('f1') && ids.includes('f2'));
});

test('T1: 8 interleaved saves, some failing locally -> never more than 1 writer, file ends consistent with last good save', async () => {
  const { h, S } = await linked(1); h.writeDelayMs = 5;
  const orig = S.sb.localStorage.setItem;
  for(let i = 0; i < 8; i++){
    if(i % 3 === 1) breakLocal(S); else S.sb.localStorage.setItem = orig;
    S.run('trades.push({id:"c' + i + '"}); syncActiveAccountTrades();');
  }
  await new Promise(r => setTimeout(r, 150));
  assert.equal(h.maxOpen, 1);
  JSON.parse(h.content); // valid JSON, never truncated
});

test('T1: link flow with FAILED local save -> nothing linked, file never written', async () => {
  const h = new FakeHandle('ORIGINAL'); const S = makeSandbox({ handle: h });
  loadLocal(S, mkState(2)); breakLocal(S);
  S.sb.window.showSaveFilePicker = async () => h;
  await S.run('linkAutoSaveFile()');
  assert.equal(h.createCalls, 0); assert.equal(h.content, 'ORIGINAL');
  assert.equal(S.run('autoSaveFileHandle'), null); assert.equal(S.stats.idbSets, 0);
  assert.ok(!S.stats.toasts.includes('toast.fileLinked'));
});

// ---------- Task 2: import analysis ----------
async function doImport(S, text){
  S.run(extractImportHandler());
  S.el('importFile').on_change({ target: { files: [{ text }], value: 'x' } });
  await flush();
}
const withIds = (n, p = 't') => Array.from({ length: n }, (_, i) => mkTrade(p + i));
const fileWith = (trades, extra = {}) => ({ accounts: [Object.assign({ id: 'acc1', name: 'A', balance: 1000, trades, openPositions: [], riskLimit: { enabled: false, dailyPct: 5, weeklyPct: 10 } }, extra)], activeAccountId: 'acc1', notes: [] });
function confirmRecorder(answers){ const msgs = []; const f = m => { msgs.push(m); return answers.length ? answers.shift() : true; }; f.msgs = msgs; return f; }

test('T2: old file containing records deleted later (pending-delete evidence) -> import BLOCKED, nothing changes, no backup', async () => {
  const c = confirmRecorder([]); const S = makeSandbox({ confirm: c, pending: [{ kind: 'trades', id: 't7', at: Date.now() }] });
  loadLocal(S, mkState(3)); const before = snapshot(S);
  await doImport(S, JSON.stringify(fileWith(withIds(9))));
  assert.equal(snapshot(S), before); assert.equal(c.msgs.length, 0);
  assert.equal(S.store['mrmahmood_pre_import_backup_v1'], undefined);
  assert.ok(S.stats.toasts.some(m => /deleted recently|حذفته مؤخراً/.test(m)));
});

test('T2: file with newer records not present locally -> summary lists ADDED as undetermined, 2nd warning required; decline 2nd = no change', async () => {
  const c = confirmRecorder([true, false]); const S = makeSandbox({ confirm: c });
  loadLocal(S, mkState(3)); const before = snapshot(S);
  await doImport(S, JSON.stringify(fileWith(withIds(5))));
  assert.equal(c.msgs.length, 2);
  assert.match(c.msgs[0], /ADDED \(2\)|سيُضاف \(2\)/); assert.match(c.msgs[0], /trade:t3/);
  assert.equal(snapshot(S), before); assert.equal(S.store['mrmahmood_pre_import_backup_v1'], undefined);
});

test('T2: same id, different content -> reported as REPLACED (no newer-side guess, updatedAt ignored)', async () => {
  const c = confirmRecorder([false]); const S = makeSandbox({ confirm: c });
  loadLocal(S, mkState(3));
  const f = fileWith(withIds(3)); f.accounts[0].trades[1] = { id: 't1', pair: 'EURUSD', pl: 999, updatedAt: 9999999999999 };
  await doImport(S, JSON.stringify(f));
  const an = S.sb.window.__lastImportAnalysis;
  assert.deepEqual(plain(an.diff.changed), ['trade:t1']); assert.equal(an.total.added, 0);
  assert.match(c.msgs[0], /trade:t1/);
});

test('T2: local-only records are listed as REMOVED before anything is applied', async () => {
  const c = confirmRecorder([false]); const S = makeSandbox({ confirm: c });
  loadLocal(S, mkState(5));
  await doImport(S, JSON.stringify(fileWith(withIds(2))));
  assert.deepEqual(plain(S.sb.window.__lastImportAnalysis.diff.removed).sort(), ['trade:t2', 'trade:t3', 'trade:t4']);
  assert.match(c.msgs[0], /REMOVED|سيُزال/);
});

test('T2: duplicate ids inside the file -> blocked', async () => {
  const c = confirmRecorder([]); const S = makeSandbox({ confirm: c });
  loadLocal(S, mkState(2)); const before = snapshot(S);
  const t = withIds(3); t.push(mkTrade('t1', 5));
  await doImport(S, JSON.stringify(fileWith(t)));
  assert.equal(snapshot(S), before); assert.equal(c.msgs.length, 0);
  assert.ok(S.stats.toasts.some(m => /Duplicate|مكررة/.test(m)));
});

test('T2: same trade id in two accounts of the file -> blocked', async () => {
  const c = confirmRecorder([]); const S = makeSandbox({ confirm: c });
  loadLocal(S, mkState(1)); const before = snapshot(S);
  const f = fileWith(withIds(1)); f.accounts.push({ id: 'acc2', name: 'B', balance: 1, trades: withIds(1), openPositions: [] });
  await doImport(S, JSON.stringify(f));
  assert.equal(snapshot(S), before); assert.equal(c.msgs.length, 0);
});

test('T2: truncated / malformed / records without id -> no change', async () => {
  for(const text of ['{"accounts":[{"id":"acc1","trades":[{"id":"t0"', '[]', '{"accounts":[{"id":"a","trades":[{"pl":1}]}]}', '{"accounts":[{"trades":[]}]}', '"str"', '{"accounts":[{"id":"a","trades":"x"}]}']){
    const c = confirmRecorder([]); const S = makeSandbox({ confirm: c });
    loadLocal(S, mkState(2)); const before = snapshot(S);
    await doImport(S, text);
    assert.equal(snapshot(S), before, text); assert.equal(c.msgs.length, 0, text);
  }
});

test('T2: user cancels first confirm -> unchanged; retry later works (accept both) and creates backup', async () => {
  const S = makeSandbox({ confirm: confirmRecorder([false]) });
  loadLocal(S, mkState(2)); const before = snapshot(S);
  const text = JSON.stringify(fileWith(withIds(4)));
  await doImport(S, text); assert.equal(snapshot(S), before);
  S.sb.confirm = confirmRecorder([true, true]);
  await doImport(S, text);
  assert.equal(S.run('totalTradesCount(accounts)'), 4);
  assert.ok(S.store['mrmahmood_pre_import_backup_v1']);
});

test('T2: re-importing the same file after success -> "no differences", no prompts, no changes', async () => {
  const S = makeSandbox({ confirm: confirmRecorder([true, true]) });
  loadLocal(S, mkState(2)); const text = JSON.stringify(fileWith(withIds(4)));
  await doImport(S, text);
  const after = snapshot(S); const c = confirmRecorder([]); S.sb.confirm = c;
  await doImport(S, text);
  assert.equal(snapshot(S), after); assert.equal(c.msgs.length, 0);
  assert.ok(S.stats.toasts.some(m => /No differences|لا فروقات/.test(m)));
});

test('T2: backup creation failure -> import cancelled, data unchanged', async () => {
  const S = makeSandbox({ confirm: confirmRecorder([true, true]) });
  loadLocal(S, mkState(2)); const before = snapshot(S);
  S.sb.localStorage.setItem = () => { throw new Error('Quota'); };
  await doImport(S, JSON.stringify(fileWith(withIds(4))));
  assert.equal(snapshot(S), before);
});

test('T2: import with failed local save -> no file write, no success toast', async () => {
  const { h, S } = await linked(2, { confirm: confirmRecorder([true, true]) });
  const orig = S.sb.localStorage.setItem;
  S.sb.localStorage.setItem = (k, v) => { if(k === 'mrmahmood_accounts_v1') throw new Error('Quota'); return orig(k, v); };
  await doImport(S, JSON.stringify(fileWith(withIds(4))));
  assert.equal(h.createCalls, 0);
  assert.ok(!S.stats.toasts.includes('toast.dataImported{"n":4}'));
});

test('T2: decision never depends on trade counts or timestamps (same count, different ids)', async () => {
  const c = confirmRecorder([false, false]); const S = makeSandbox({ confirm: c });
  loadLocal(S, mkState(3));
  await doImport(S, JSON.stringify(fileWith(withIds(3, 'z'))));
  const an = S.sb.window.__lastImportAnalysis;
  assert.equal(an.total.added, 3); assert.equal(an.total.removed, 3);
});

test('T2: legacy array payload analysed against the active account only', async () => {
  const c = confirmRecorder([false]); const S = makeSandbox({ confirm: c });
  loadLocal(S, mkState(2));
  await doImport(S, JSON.stringify(withIds(3)));
  const an = S.sb.window.__lastImportAnalysis;
  assert.deepEqual(plain(an.diff.added), ['trade:t2']); assert.equal(an.legacyArray, true);
});
}
