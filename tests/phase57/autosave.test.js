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
  'ensureRiskLimitDefaults','ensureOpenPositionsDefaults'];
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
    window: {},
    confirm: opts.confirm || (() => true),
    FileReader: class { readAsText(f){ this.result = f.text; setTimeout(() => this.onload(), 0); } },
  };
  sb.window = sb;
  const ctx = vm.createContext(sb);
  const code = [
    'let accounts = [], activeAccountId = null, notes = [], trades = [], openPositions = [];',
    'let autoSaveFileHandle = null; let fdSaveTimer = null;', WRITER_LET,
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
const fileObj = h => JSON.parse(h.content);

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
