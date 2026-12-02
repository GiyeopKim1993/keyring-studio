'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { packMask, unpackMask } = require('../rle.js');
const { BatchStore } = require('../batch-store.js');
const { RenderState } = require('../render-state.js');
const { boot, fakeFile } = require('./harness.js');

function mask(pattern) {
  return Uint8Array.from(pattern);
}

// ---------------------------------------------------------------- RLE
test('RLE round-trips a binary mask exactly', () => {
  const original = mask([1, 1, 1, 0, 0, 1, 0, 1, 1, 1, 1, 0]);
  const packed = packMask(original);
  assert.ok(packed.length < original.length + 3);
  assert.deepEqual(Array.from(unpackMask(packed, original.length)), Array.from(original));
});

test('RLE handles long runs beyond 127 and an empty tail', () => {
  const original = new Uint8Array(600);
  original.fill(1, 300, 500);
  const packed = packMask(original);
  const back = unpackMask(packed, original.length);
  assert.deepEqual(Array.from(back), Array.from(original));
});

test('RLE of an all-zero mask returns all zeros', () => {
  const original = new Uint8Array(50);
  assert.deepEqual(Array.from(unpackMask(packMask(original), 50)), Array.from(original));
});

// ------------------------------------------------------- render ownership
test('render state rejects a commit split across an await boundary', async () => {
  // The regression: mask came from item A while white paths came from item B.
  const order = [];
  const store = new FakeStore();
  const state = new RenderState((partial) => store.apply(partial));

  let releaseA;
  const aReady = new Promise((r) => { releaseA = r; });

  const loadA = state.commit(async () => {
    await aReady;
    return { mask: mask([1, 1]), whitePaths: [[[0, 0], [1, 0]]], w: 2, h: 1 };
  });
  // A second commit starts before the first finished.
  const loadB = state.commit(async () => ({ mask: mask([0, 0]), whitePaths: [[[2, 2], [3, 2]]], w: 2, h: 1 }));
  releaseA();
  await Promise.allSettled([loadA, loadB]);

  const applied = store.snapshots;
  for (const snap of applied) {
    // Every applied snapshot must be internally consistent: a mask with
    // foreground pixels always carries the white paths that were built with it.
    if (snap.mask && snap.mask[0] === 1) {
      assert.deepEqual(snap.whitePaths, [[[0, 0], [1, 0]]], 'stale commit must never publish');
    }
  }
  assert.equal(state.version, 2, 'both commits are counted');
  assert.equal(state.staleRejects, 1, 'the older commit was discarded');
});

test('render state applies exactly one atomic update per commit', async () => {
  const applied = [];
  const state = new RenderState((partial) => applied.push(partial));
  await state.commit(async () => ({ mask: mask([1]), whitePaths: [], w: 1, h: 1 }));
  await state.commit(async () => ({ mask: mask([0]), whitePaths: [], w: 1, h: 1 }));
  assert.equal(applied.length, 2, 'one publish per commit, never a partial field write');
  assert.equal(applied[0].mask[0], 1);
  assert.equal(applied[1].mask[0], 0);
});

// ------------------------------------------------------------- batch store
test('batch store writes results to the requested slot, not the active one', () => {
  const store = new BatchStore(3);
  store.setActive(0);
  // Simulate the active tab moving while a save for slot 2 is in flight.
  store.setActive(1);
  store.put(2, { maskRle: 'two' });
  assert.deepEqual(store.get(2), { maskRle: 'two' });
  assert.equal(store.get(0), undefined, 'slot 0 must not receive the write');
  assert.equal(store.get(1), undefined, 'slot 1 must not receive the write');
});

test('batch store ignores writes for out-of-range or unknown slots', () => {
  const store = new BatchStore(2);
  store.put(5, { maskRle: 'x' });
  store.put(-1, { maskRle: 'y' });
  assert.equal(store.completedCount(), 0);
  assert.equal(store.get(5), undefined);
});

test('batch store tracks completion and never mutates stored results', () => {
  const store = new BatchStore(2);
  store.put(0, { maskRle: 'rle', whitePaths: [[[0, 0]]] });
  const snapshot = store.get(0);
  snapshot.whitePaths.push([[9, 9]]);
  assert.equal(store.get(0).whitePaths.length, 1, 'callers get a defensive copy');
  assert.equal(store.completedCount(), 1);
  assert.equal(store.has(0), true);
  assert.equal(store.has(1), false);
});

class FakeStore {
  constructor() { this.snapshots = []; }
  apply(partial) { this.snapshots.push(partial); }
}

// ------------------------------------------------------- the await boundaries
// The two rules that used to be policed here by reading app.js as text are
// timing rules: a save must capture its item before it awaits the artwork blob,
// and a restore must publish the item in one step. Neither can be checked in
// the source any more - the batch flow lives in shared/batch-routing.js, so
// app.js does not even contain restoreBatchItem - and neither needs to be.
// Both are reproduced instead, by opening the await and watching what ends up
// stored. That also catches a save which re-reads state through a helper nobody
// thought to grep for, which is exactly what the source check could not do.

const SPECS = [
  { name: 'atom-a.png', width: 12, height: 12, period: 2, inset: 2 },
  { name: 'atom-b.png', width: 10, height: 14, period: 3, inset: 1 },
];

const settle = (window, ms = 50) => new Promise((r) => window.setTimeout(r, ms));

async function until(window, fn, ms = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await settle(window, 50); }
  return fn();
}

// Two files in the batch, both processed, so both slots hold a result.
async function loadTwo(window, bitmaps, tag) {
  const doc = window.document;
  const files = SPECS.map((spec, i) => { const t = `${tag}${i}`; bitmaps.set(t, spec); return fakeFile(spec.name, t); });
  const input = doc.getElementById('fileInput');
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new window.Event('change'));
  await settle(window, 200);
  doc.getElementById('pipelineStatus').textContent = '';
  doc.getElementById('batchProcessBtn').dispatchEvent(new window.Event('click'));
  assert.ok(await until(window, () => /\uc644\ub8cc|\uc2e4\ud328/.test(doc.getElementById('pipelineStatus').textContent)),
    'the batch finished: ' + doc.getElementById('pipelineStatus').textContent);
  await settle(window, 250);
}

// Opens the await inside a save: encoding the artwork blob takes its time.
function slowBlobs(window, ms) {
  const real = window.HTMLCanvasElement.prototype.toBlob;
  window.HTMLCanvasElement.prototype.toBlob = function (cb) {
    window.setTimeout(() => cb(new window.Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' })), ms);
  };
  return () => { window.HTMLCanvasElement.prototype.toBlob = real; };
}

// The part of the editor state that belongs to one item.
const itemOf = (state) => ({
  mask: state.geometry.mask, autoMask: state.geometry.autoMask, whitePaths: state.geometry.whitePaths,
  whiteAreaMm2: state.geometry.whiteAreaMm2, metrics: state.geometry.metrics,
  w: state.art.w, h: state.art.h, ppm: state.art.ppm,
});

test('a save captures its whole item before it awaits, so a switch mid-save cannot mix two', async () => {
  const { window, bitmaps } = boot();
  const A = window.__outline, dbg = window.__outlineDebug;
  await loadTwo(window, bitmaps, 'save');

  // Take both items in hand: switch to the second, note it, switch back.
  await dbg.selectBatchItem(1);
  assert.ok(await until(window, () => A.batchStore.active === 1 && !!A.state.geometry.mask), 'item 2 is loaded');
  const other = itemOf(A.state);
  await dbg.selectBatchItem(0);
  assert.ok(await until(window, () => A.batchStore.active === 0 && !!A.state.geometry.mask), 'item 1 is loaded again');
  const mine = itemOf(A.state);
  assert.ok(mine.mask && other.mask, 'both items have a mask');
  assert.notDeepEqual(Array.from(mine.mask), Array.from(other.mask), 'the two items really are different');

  // What slot 0 stores when nothing interferes is the baseline.
  await dbg.saveBatchInto(0);
  const clean = A.batchStore.get(0);
  assert.ok(clean && clean.maskRle, 'the undisturbed save stored a mask');

  const close = slowBlobs(window, 300);
  try {
    const saving = dbg.saveBatchInto(0);
    await settle(window, 100);        // the artwork blob is still encoding
    Object.assign(A.state, other);    // and the operator switches tab meanwhile
    await saving;
  } finally { close(); }
  Object.assign(A.state, mine);

  // Every field the save derives from the item is compared, whichever ones this
  // site happens to store - the standi site measures a blank, the keyring site
  // does not. A re-read after the await therefore shows up somewhere regardless,
  // and no list of field names here has to be kept in step with the app.
  const derived = (rec) => ({
    name: rec.name, sourceName: rec.sourceName, w: rec.w, h: rec.h, ppm: rec.ppm,
    maskRle: Array.from(rec.maskRle || []), autoRle: Array.from(rec.autoRle || []),
    whiteAreaMm2: rec.whiteAreaMm2, whitePaths: rec.whitePaths, metrics: rec.metrics,
    cutBoxMm: rec.cutBoxMm || null, settingsKey: rec.settingsKey,
  });
  const rec = A.batchStore.get(0);
  assert.ok(rec, 'the save still stored a record');
  assert.equal(rec.name, SPECS[0].name, 'slot 0 keeps its own name');
  assert.deepEqual(derived(rec), derived(clean),
    'the record describes the item that was on screen, not the one switched to mid-save');
});

test('a restore that fails to decode leaves the item on screen untouched', async () => {
  const { window, bitmaps } = boot();
  const A = window.__outline, dbg = window.__outlineDebug;
  await loadTwo(window, bitmaps, 'fail');
  assert.ok(A.batchStore.has(0) && A.batchStore.has(1), 'both slots hold a result');

  await dbg.selectBatchItem(1);
  assert.ok(await until(window, () => A.batchStore.active === 1 && !!A.state.geometry.mask), 'item 2 is on screen');
  const shown = itemOf(A.state);

  const realDecode = window.createImageBitmap;
  window.createImageBitmap = async () => { throw new Error('decode failed'); };
  let threw = null;
  try { await dbg.restoreBatchItem(0); } catch (err) { threw = err; } finally { window.createImageBitmap = realDecode; }
  assert.ok(threw, 'a failed decode surfaces instead of publishing half an item');

  assert.equal(A.state.geometry.mask, shown.mask, 'the mask still belongs to the item on screen');
  assert.equal(A.state.geometry.whiteAreaMm2, shown.whiteAreaMm2, 'and so does its white area');
  assert.equal(A.state.job.sourceName, 'atom-b.png', 'the file name was not switched either');
});

test('a restore overtaken by a newer one never publishes over it', async () => {
  const { window, bitmaps } = boot();
  const A = window.__outline, dbg = window.__outlineDebug;
  await loadTwo(window, bitmaps, 'race');

  await dbg.selectBatchItem(1);
  assert.ok(await until(window, () => A.batchStore.active === 1 && !!A.state.geometry.mask), 'item 2 is on screen');
  const second = itemOf(A.state);
  await dbg.selectBatchItem(0);
  assert.ok(await until(window, () => A.batchStore.active === 0 && !!A.state.geometry.mask), 'item 1 is on screen');
  const first = itemOf(A.state);

  // The first decode is slow, the one started after it is not: the operator
  // clicks twice and the second click is the one that should win.
  const realDecode = window.createImageBitmap;
  let calls = 0;
  window.createImageBitmap = async (blob) => { calls += 1; if (calls === 1) await settle(window, 300); return realDecode(blob); };
  try {
    const slow = dbg.restoreBatchItem(1);
    await settle(window, 80);
    await dbg.restoreBatchItem(0);
    await slow;
  } finally { window.createImageBitmap = realDecode; }

  assert.equal(A.batchStore.active, 0, 'the newer click is the selected one');
  assert.deepEqual(Array.from(A.state.geometry.mask), Array.from(first.mask), 'the older restore did not publish its mask over it');
  assert.equal(A.state.geometry.whiteAreaMm2, first.whiteAreaMm2, 'nor its white area');
  assert.notDeepEqual(Array.from(second.mask), Array.from(first.mask), '(the two items are distinguishable)');
});

test('the editor lock serialises entry points, so a click cannot land mid-run', async () => {
  const { window } = boot();
  const dbg = window.__outlineDebug;
  const order = [];
  const first = dbg.withEditor(async () => { order.push('first-in'); await settle(window, 150); order.push('first-out'); });
  const second = dbg.withEditor(async () => { order.push('second-in'); await settle(window, 10); order.push('second-out'); });
  await Promise.all([first, second]);
  assert.deepEqual(order, ['first-in', 'first-out', 'second-in', 'second-out'],
    'the second entry point waits for the first to finish instead of interleaving');
});

// ---------------------------------------------------------------- per-item white tint
test('BatchStore.update merges per-item fields such as whiteTint', () => {
  const s = new BatchStore(2);
  assert.equal(s.update(0, { whiteTint: 40 }), false, 'empty slot rejects updates');
  s.put(0, { name: 'a', maskRle: 'x' });
  assert.equal(s.update(0, { whiteTint: 40 }), true);
  assert.equal(s.get(0).whiteTint, 40);
  assert.equal(s.get(0).name, 'a', 'other fields survive');
  assert.equal(s.ref(0).whiteTint, 40);
  assert.equal(s.ref(7), undefined);
  const patched = s.get(0);
  patched.whiteTint = 1;
  assert.equal(s.ref(0).whiteTint, 40, 'get() copies stay defensive');
});
