'use strict';
/*
 * P0 static baseline scan (READ-ONLY on index.html).
 * HEURISTIC text scan: it does NOT parse JavaScript. It exists to fix a baseline now and to
 * flag NEW occurrences later. It cannot prove absence of a problem.
 *
 *   S1  non-IndexedDB async work inside an IndexedDB transaction window
 *   S2  "saved / imported / updated" success toasts that are not visibly gated on a save result
 *   S3  writers of the legacy trades key (mrmahmood_trades_v1)
 *   S4  every localStorage write site / raw save call that bypasses the 5.7.1 local-save gate
 *       (a "central save point" does not exist yet; this is the inventory to compare against later)
 *
 * NOT DETECTABLE statically: a mutation of accounts/notes/trades that never calls any save function.
 */
const fs = require('fs');
const path = require('path');

const GATE_FUNCS = new Set(['saveAccountsLocalThenFile', 'syncActiveAccountTrades', 'syncActiveAccountPositions', 'syncNotes']);

function enclosing(lines, i) {
  for (let j = i; j >= 0 && j > i - 700; j--) {
    const m = lines[j].match(/^\s*(?:async\s+)?function\s+([A-Za-z0-9_$]+)/) ||
      lines[j].match(/window\.([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?function/) ||
      lines[j].match(/^\s*(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z0-9_$]+)\s*=>/) ||
      lines[j].match(/^\s*(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?function/);
    if (m) return m[1];
  }
  return '(top-level)';
}

function scan(src) {
  const lines = src.split('\n');
  const out = { S1: [], S2: [], S3: [], S4: [] };
  const key = (fn, text) => fn + ' :: ' + text.trim().replace(/\s+/g, ' ').slice(0, 140);

  // S1 ---------------------------------------------------------------------------------------
  const txnSites = [];
  lines.forEach((l, i) => {
    if (!/\.transaction\(/.test(l)) return;
    txnSites.push(i + 1);
    for (let j = i + 1; j <= Math.min(lines.length - 1, i + 30); j++) {
      const w = lines[j];
      if (/^\s*(?:async\s+)?function\s/.test(w)) break;               // next function starts: window over
      if (/\bawait\b|setTimeout\(|setInterval\(|\bfetch\(|crypto\.subtle/.test(w)) {
        out.S1.push({ line: j + 1, txnLine: i + 1, fn: enclosing(lines, i), text: w.trim().slice(0, 140),
          key: key(enclosing(lines, i), w) });
      }
    }
  });
  out.txnSites = txnSites;

  // S2 ---------------------------------------------------------------------------------------
  const okWord = /(Saved|saved|Updated|updated|Added|added|Imported|imported|Restored|restored|Linked|linked|tradeSaved|tradeUpdated|import\w*Done|\bimported\b)|تم|تمت|استُوردت|حُفظ/;
  lines.forEach((l, i) => {
    if (!/showToast\(/.test(l) || !okWord.test(l)) return;
    if (/storageFull|failed|Failed|error|Error|لم /.test(l)) return;      // failure messages are not success claims
    const ctx = [lines[i - 2] || '', lines[i - 1] || '', l].join(' ');
    const gated = /\bif\s*\(\s*!?\s*[A-Za-z_.]*(?:ok|Ok|saved|Saved|sync\w*|save\w*|localSaveSucceeded|result|success)\b/.test(ctx) ||
      /\bif\s*\(\s*(?:sync\w+|saveAccountsLocalThenFile|localSaveSucceeded)\(/.test(ctx);
    const fn = enclosing(lines, i);
    out.S2.push({ line: i + 1, fn, gated, text: l.trim().slice(0, 140), key: key(fn, l) });
  });

  // S3 ---------------------------------------------------------------------------------------
  lines.forEach((l, i) => {
    if (/function\s+saveTradesToStorage/.test(l)) return;
    if (/\bsaveTradesToStorage\s*\(/.test(l) || /setItem\(\s*STORAGE_KEY\b/.test(l) || /setItem\(\s*'mrmahmood_trades_v1'/.test(l)) {
      const fn = enclosing(lines, i);
      out.S3.push({ line: i + 1, fn, text: l.trim().slice(0, 140), key: key(fn, l) });
    }
  });

  // S4 ---------------------------------------------------------------------------------------
  lines.forEach((l, i) => {
    const fn = enclosing(lines, i);
    const raw = /\bsave(?:Accounts|Notes)ToStorage\s*\(/.test(l) && !/function\s+save(?:Accounts|Notes)ToStorage/.test(l) &&
      !/window\.saveAccountsToStorage\s*=/.test(l) && !/typeof\s+saveAccountsToStorage/.test(l.replace(/else if\(typeof saveAccountsToStorage === 'function'\) /, ''));
    if (raw) {
      const viaGate = GATE_FUNCS.has(fn) || /localSaveSucceeded\(/.test(l);
      out.S4.push({ line: i + 1, fn, kind: 'raw-save-call', gated: viaGate, text: l.trim().slice(0, 140), key: 'call ' + (viaGate ? '[gated] ' : '[RAW] ') + key(fn, l) });
    }
    if (/localStorage\.setItem\(/.test(l)) {
      const km = l.match(/setItem\(\s*([A-Za-z_]+|'[^']+')/);
      out.S4.push({ line: i + 1, fn, kind: 'localStorage-write', gated: false, text: l.trim().slice(0, 140), key: 'ls-write ' + (km ? km[1] : '?') + ' in ' + fn });
    }
  });
  return out;
}

function summarize(res) {
  return {
    S1: { txnSites: res.txnSites.length, flagged: res.S1.length, keys: res.S1.map(x => x.key).sort() },
    S2: { successToasts: res.S2.length, ungated: res.S2.filter(x => !x.gated).length, ungatedKeys: res.S2.filter(x => !x.gated).map(x => x.key).sort() },
    S3: { sites: res.S3.length, keys: res.S3.map(x => x.key).sort() },
    S4: { sites: res.S4.length, rawSaveCallsOutsideGate: res.S4.filter(x => x.kind === 'raw-save-call' && !x.gated).length,
      keys: res.S4.map(x => x.key).sort() },
  };
}

/* compare current summary with baseline: NEW entries = regression, MISSING entries = improvement */
function compare(cur, base) {
  const diffs = {};
  const pairs = [['S1', 'keys'], ['S2', 'ungatedKeys'], ['S3', 'keys'], ['S4', 'keys']];
  for (const [s, f] of pairs) {
    const a = new Set(cur[s][f]), b = new Set(base[s][f]);
    // keys can repeat; compare as multisets
    const count = (arr) => arr.reduce((m, k) => (m.set(k, (m.get(k) || 0) + 1), m), new Map());
    const ca = count(cur[s][f]), cb = count(base[s][f]);
    const added = [], removed = [];
    for (const [k, n] of ca) if ((cb.get(k) || 0) < n) added.push(k);
    for (const [k, n] of cb) if ((ca.get(k) || 0) < n) removed.push(k);
    diffs[s] = { added, removed };
  }
  return diffs;
}

module.exports = { scan, summarize, compare };

if (require.main === module) {
  const file = process.argv[2] || path.join(__dirname, '..', '..', 'index.html');
  const res = scan(fs.readFileSync(file, 'utf8'));
  console.log(JSON.stringify({ summary: summarize(res), details: res }, null, 1));
}
