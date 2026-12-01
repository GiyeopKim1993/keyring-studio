'use strict';
/*
 * The restore window race.
 *
 * processBatch ends by restoring the first result onto the canvas. The restore
 * flips `batchStore.active` to that slot and THEN awaits an async decode, so for
 * the length of the commit the active slot points at a design the canvas state
 * does not belong to (it still carries the last item of the loop). Any "save the
 * active slot" call in that window stamped the last design into the slot being
 * restored: on the standi site about a third of real batch runs came back with
 * slot 0 holding design 06, and nestings silently packed two copies of one item.
 *
 * The state now carries the slot its mask was produced for (`maskSlot`), and
 * saving the active slot requires the two to agree. This test stretches the
 * commit window so the collect-inside-the-window path is deterministic.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, fakeFile } = require('./harness.js');

const settle = (window, ms = 50) => new Promise((r) => window.setTimeout(r, ms));

test('collecting inside the restore window cannot overwrite slot 0', async () => {
  const { window, bitmaps } = boot();
  const specs = [
    { name: 'a.png', width: 10, height: 10, period: 2, inset: 2 },
    { name: 'b.png', width: 12, height: 12, period: 3, inset: 1 },
    { name: 'c.png', width: 9, height: 9, period: 4, inset: 1 },
  ];
  const files = specs.map((spec, i) => {
    const tag = `race${i}`;
    bitmaps.set(tag, spec);
    return fakeFile(spec.name, tag);
  });
  const input = window.document.getElementById('fileInput');
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new window.Event('change'));
  await settle(window, 300);

  // Stretch the restore commit so the window is wide open when we collect.
  const rs = window.__outline.renderState;
  const origCommit = rs.commit.bind(rs);
  rs.commit = (fn) => new Promise((res, rej) => window.setTimeout(() => origCommit(fn).then(res, rej), 150));

  window.document.getElementById('batchProcessBtn').dispatchEvent(new window.Event('click'));
  const t0 = Date.now();
  let done = false;
  while (Date.now() - t0 < 60000) {
    const m = (window.document.getElementById('batchQueueBar').textContent || '').match(/(\d+)\/(\d+)\s*처리 완료/);
    if (m && m[1] === m[2] && Number(m[2]) > 1) { done = true; break; }
    await settle(window, 25);
  }
  assert.ok(done, 'the batch finished');

  // Collect while the restore decode is still in flight.
  const items = await window.OutlineApp.collectNestingItems();
  const names = items.map((i) => i.name);
  assert.equal(names[0], 'a', `slot 0 keeps its own design, got: ${names.join(',')}`);
  assert.equal(names.slice().sort().join(','), 'a,b,c');

  const slot0 = window.__outline.batchStore.ref(0);
  assert.equal(slot0.name, 'a.png');
  assert.equal(slot0.outputName, 'a');
});
