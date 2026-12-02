'use strict';
/*
 * A saved batch result is only reusable while the pipeline settings are
 * unchanged. The original defect was one line - `if (batchStore.has(i)) continue;`
 * - which reused every cached item forever, so changing the mirror, the offset
 * or the final size and re-running the batch silently kept the old results.
 *
 * What used to be here read app.js as text: it sliced the source between
 * `async function saveBatchInto` and `function escapeHtml` and looked for the
 * spelling `settingsKey:settingsKey()` inside, then did the same for
 * processBatch. That is a statement about where two functions sit in one file.
 * It broke the day the batch flow moved into shared/batch-routing.js - a move
 * that changed no behaviour - and it would equally have passed on a cache check
 * comparing the wrong two values, as long as the characters matched.
 *
 * The contract is observable, so it is measured by running the batch:
 *   every setting the page has is part of the signature;
 *   a stored result carries the signature it was made with;
 *   re-running with the same settings writes nothing, and changing one setting
 *   rebuilds every slot with a different result.
 *
 * The settings are not listed here. The app publishes the ids it reads, so this
 * test walks whatever this site actually has - the keyring site has six, the
 * standi and mixed sites ten - and a new setting that is left out of the
 * signature is caught without anybody updating a list in two places.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, fakeFile } = require('./harness.js');

const settle = (window, ms = 50) => new Promise((r) => window.setTimeout(r, ms));

async function until(window, fn, ms = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await settle(window, 50); }
  return fn();
}

const SPECS = [
  { name: 'sig-a.png', width: 12, height: 12, period: 2, inset: 2 },
  { name: 'sig-b.png', width: 10, height: 14, period: 3, inset: 1 },
];

async function loadBatch(window, bitmaps, tag) {
  const files = SPECS.map((spec, i) => { const t = `${tag}${i}`; bitmaps.set(t, spec); return fakeFile(spec.name, t); });
  const input = window.document.getElementById('fileInput');
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new window.Event('change'));
  await settle(window, 200);
}

// A re-run cannot be waited for by watching the queue bar: it already reads
// "2/2 처리 완료" from the run before, so the wait would pass instantly and the
// assertion would measure a batch that is still going. The status line is
// cleared first and the run is over when the app has written it again.
const runBatchOnce = async (window, doc) => {
  doc.getElementById('pipelineStatus').textContent = '';
  doc.getElementById('batchProcessBtn').dispatchEvent(new window.Event('click'));
  const done = await until(window, () => /배치 완료|실패/.test(doc.getElementById('pipelineStatus').textContent));
  assert.ok(done, 'a batch run finished: ' + doc.getElementById('pipelineStatus').textContent);
  await settle(window, 250);
};

test('the signature names every setting the page has, including the mirror', () => {
  const { window } = boot();
  const doc = window.document;
  const dbg = window.__outlineDebug;
  const key = () => dbg.settingsKey();
  const ids = dbg.settingIds();
  assert.ok(ids.length >= 6, `this site reads settings: ${ids.join(', ')}`);

  const base = key();
  assert.ok(base.startsWith('{'), 'the signature is a serialised object');
  // Every value the pipeline reads is in it, so nothing can change invisibly.
  for (const field of Object.keys(dbg.settings())) {
    assert.ok(base.includes(`"${field}"`), `settings().${field} is part of the signature`);
  }

  for (const id of ids) {
    const el = doc.getElementById(id);
    assert.ok(el, `the page has #${id}`);
    const was = el.value;
    el.value = String(Number(was) + 1.5);          // always different from the default
    assert.notEqual(key(), base, `#${id} is part of what a stored result depends on`);
    el.value = was;
    assert.equal(key(), base, `restoring #${id} restores the signature`);
  }

  // The mirror is not read off the checkbox: settings() takes state.job.flipX, and
  // the change listener is what writes it. So the test fires the event the
  // operator fires, rather than poking a property the app never looks at.
  const flip = doc.getElementById('flipX');
  if (flip) {
    const was = flip.checked;
    flip.checked = !was;
    flip.dispatchEvent(new window.Event('change'));
    assert.notEqual(key(), base, 'the mirror is part of the signature');
    flip.checked = was;
    flip.dispatchEvent(new window.Event('change'));
    assert.equal(key(), base, 'and unmirroring restores it');
  }
});

test('a stored result carries the signature it was made with', async () => {
  const { window, bitmaps } = boot();
  const doc = window.document;
  await loadBatch(window, bitmaps, 'carry');
  await runBatchOnce(window, doc);

  const store = window.__outline.batchStore;
  for (const i of [0, 1]) {
    const rec = store.get(i);
    assert.ok(rec, `slot ${i} holds a result`);
    assert.equal(typeof rec.settingsKey, 'string', `slot ${i} records its settings`);
    assert.equal(rec.settingsKey, window.__outlineDebug.settingsKey(),
      `slot ${i} names the settings that are still in force`);
  }
  assert.equal(store.get(0).settingsKey, store.get(1).settingsKey,
    'one batch shares one set of settings, so both records name the same ones');
});

test('the same settings reuse a stored result; a changed setting rebuilds every slot', async () => {
  const { window, bitmaps } = boot();
  const doc = window.document;
  const store = window.__outline.batchStore;
  await loadBatch(window, bitmaps, 'reuse');
  await runBatchOnce(window, doc);

  // Counting writes to the store is the observation: a slot that is written was
  // recomputed, a slot that is not written was reused. Nothing about the source
  // of processBatch has to be assumed.
  const origPut = store.put.bind(store);
  let written = [];
  store.put = (slot, rec) => { written.push(slot); return origPut(slot, rec); };
  const run = async () => {
    written = [];
    await runBatchOnce(window, doc);
    return written.slice().sort((a, b) => a - b);
  };

  const whitesBefore = [0, 1].map((i) => store.get(i).whiteAreaMm2);
  assert.ok(whitesBefore.every((w) => w > 0), 'both slots hold a white area');

  const reused = await run();
  assert.ok(!reused.includes(1), `slot 1 is reused when nothing changed; writes were ${reused}`);

  doc.getElementById('offsetInput').value = '10';
  doc.getElementById('offsetInput').dispatchEvent(new window.Event('input'));
  await settle(window, 150);

  const rebuilt = await run();
  assert.deepEqual(rebuilt, [0, 1], 'a changed setting rebuilds every slot');
  assert.match(store.get(1).settingsKey, /"offset":10/, 'and the rebuilt record names the new setting');
  assert.notEqual(store.get(1).whiteAreaMm2, whitesBefore[1],
    'the rebuilt result is a different white area, not the cached one');
});
