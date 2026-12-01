'use strict';
/*
 * Sheet-size comparison.
 *
 * The sheet size was already a free input, but nothing answered "which size
 * wastes less?". The compare button packs the very job against candidate sheets
 * (house default, typed size, each turned the other way) and recommends one: no
 * unplaced pieces, then fewest sheets, then product coverage. Nothing switches
 * by itself - applying a row is an explicit click, which matters more here than
 * on the standi site because a turned candidate changes the page orientation the
 * press receives.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, fakeFile } = require('./harness.js');

const settle = (window, ms = 50) => new Promise((r) => window.setTimeout(r, ms));

async function until(window, fn, ms = 90000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (fn()) return true;
    await settle(window, 50);
  }
  return fn();
}

const SPECS = [
  { name: 'key-a.png', width: 12, height: 12, period: 2, inset: 2 },
  { name: 'key-b.png', width: 10, height: 14, period: 3, inset: 1 },
];

async function runBatch(window, bitmaps, specs) {
  const files = specs.map((spec, i) => {
    const tag = `cmp${i}`;
    bitmaps.set(tag, spec);
    return fakeFile(spec.name, tag);
  });
  const input = window.document.getElementById('fileInput');
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new window.Event('change'));
  await settle(window, 400);
  window.document.getElementById('batchProcessBtn').dispatchEvent(new window.Event('click'));
  const done = await until(window, () => window.__outline.batchStore.completedCount() >= specs.length);
  assert.ok(done, 'the batch finished');
  await settle(window, 200);
  return window;
}

test('the comparison measures the default and its turn, and marks one best', async () => {
  const { window, bitmaps } = boot();
  await runBatch(window, bitmaps, SPECS);
  const doc = window.document;

  assert.equal(doc.getElementById('nestCompareBox').hidden, true, 'no table before asking');
  doc.getElementById('nestCompareBtn').dispatchEvent(new window.Event('click'));
  const shown = await until(window, () => !doc.getElementById('nestCompareBox').hidden);
  assert.ok(shown, 'the table appears');

  // Inputs still hold the house default, so the candidates are 400x300 and the
  // same sheet turned the other way - nothing else, nothing invented.
  const rows = [...doc.querySelectorAll('#nestCompareBox .cmp-row')];
  assert.equal(rows.length, 2);
  assert.match(rows[0].children[0].textContent, /400 × 300/);
  assert.match(rows[1].children[0].textContent, /300 × 400/);
  assert.equal(doc.querySelectorAll('#nestCompareBox .cmp-row-best').length, 1, 'exactly one recommendation');
  for (const r of rows) assert.match(r.children[3].textContent, /%$/, 'coverage is a percentage');
  // The note has to carry the keyring caveat: applying a turned row changes the
  // page orientation the press gets.
  assert.match(doc.querySelector('#nestCompareBox .cmp-note').textContent, /인쇄|회전/);
});

test('ties fall to the unturned house default, never to pack time', () => {
  const { window } = boot();
  const rank = window.OutlineApp.compareRank;
  const row = (over) => Object.assign({ unplaced: 0, sheets: 1, coverage: 0.5, rotated: false, isDefault: false, ms: 100 }, over);
  const lt = (a, b) => {
    const ra = rank(a), rb = rank(b);
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] < rb[i];
    return false;
  };
  // identical measurements: unturned beats turned...
  assert.ok(lt(row({}), row({ rotated: true, ms: 1 })));
  // ...and among turned sheets the house default beats a typed one...
  assert.ok(lt(row({ rotated: true, isDefault: true }), row({ rotated: true, ms: 1 })));
  // ...but a real win always outranks the preference: fewer unplaced, fewer
  // sheets, then higher coverage.
  assert.ok(lt(row({ sheets: 1, coverage: 0.4, rotated: true }), row({ sheets: 2, coverage: 0.9 })));
  assert.ok(lt(row({ coverage: 0.6 }), row({ coverage: 0.5 })));
  assert.ok(lt(row({ unplaced: 0, rotated: true }), row({ unplaced: 1 })));
});

test('a typed size joins the candidates and applying one re-packs', async () => {
  const { window, bitmaps } = boot();
  await runBatch(window, bitmaps, SPECS);
  const doc = window.document;

  doc.getElementById('sheetW').value = '500';
  doc.getElementById('sheetH').value = '350';
  doc.getElementById('sheetW').dispatchEvent(new window.Event('input'));
  await settle(window, 100);

  doc.getElementById('nestCompareBtn').dispatchEvent(new window.Event('click'));
  const four = await until(window, () => doc.querySelectorAll('#nestCompareBox .cmp-row').length === 4);
  assert.ok(four, 'default, typed, and both turns');
  const sizes = [...doc.querySelectorAll('#nestCompareBox .cmp-row')].map((r) => r.children[0].textContent.replace(/\s+/g, ' '));
  assert.ok(sizes.some((t) => t.includes('500 × 350')), `typed size listed: ${sizes.join(' | ')}`);

  // Apply the recommended row: the inputs move and the job is re-packed.
  const best = doc.querySelector('#nestCompareBox .cmp-row-best');
  const want = best.children[0].textContent.match(/(\d+) × (\d+)/);
  doc.getElementById('nestingStatus').textContent = '';
  best.querySelector('.cmp-apply').dispatchEvent(new window.Event('click'));
  const packed = await until(window, () => /행 \d+개|시트 \d+개|실패/.test(doc.getElementById('nestingStatus').textContent));
  assert.ok(packed, 'apply re-runs the pack');
  assert.equal(doc.getElementById('sheetW').value, want[1]);
  assert.equal(doc.getElementById('sheetH').value, want[2]);
  assert.ok(doc.querySelector('#nestCompareBox .cmp-applied'), 'the applied row says so');
});

test('touching the sheet size discards a stale comparison', async () => {
  const { window, bitmaps } = boot();
  await runBatch(window, bitmaps, SPECS);
  const doc = window.document;

  doc.getElementById('nestCompareBtn').dispatchEvent(new window.Event('click'));
  assert.ok(await until(window, () => !doc.getElementById('nestCompareBox').hidden));

  // The measured rows describe one job on one size; a new size invalidates them
  // rather than leaving a recommendation nobody can trust.
  doc.getElementById('sheetH').value = '250';
  doc.getElementById('sheetH').dispatchEvent(new window.Event('input'));
  assert.ok(await until(window, () => doc.getElementById('nestCompareBox').hidden),
    'the table is withdrawn');
  assert.equal(doc.querySelectorAll('#nestCompareBox .cmp-row').length, 0);
});
