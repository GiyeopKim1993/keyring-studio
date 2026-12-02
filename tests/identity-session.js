'use strict';
/*
 * A scripted user session against the real app in jsdom, reduced to a plain
 * JSON fingerprint. The fingerprint is the app's observable behaviour: what
 * each control shows, which buttons are enabled, what the pipeline and the
 * nesting packer report for fixed synthetic inputs.
 *
 * tests/identity-capture.js writes the fingerprint of the current tree to
 * tests/golden/identity.json; tests/refactor-identity.test.js replays the same
 * session and demands an identical fingerprint. Any refactor that changes
 * behaviour (not wording of untouched strings, not markup) fails the suite.
 */
const { boot, fakeFile } = require('./harness.js');

const settle = (window, ms) => new Promise((r) => window.setTimeout(r, ms));
// Plain sleeps calibrated to the old one-pass pipeline race the size
// correction (the blank is measured, then the pipeline re-runs once on the
// corrected budget). Waits that mean "the batch/pipeline finished" therefore
// poll the status line instead of guessing a duration; short races keep
// sleeping so mid-run interleavings still happen where the test wants them.
// The nesting preview has no busy flag of its own; its status line is the
// signal, and it is written once the pack is drawn.
async function settleNesting(w, cap) {
  const t0 = Date.now();
  const el = () => w.document.getElementById('nestingStatus');
  if (el()) el().textContent = '';
  for (;;) {
    await new Promise((r) => w.setTimeout(r, 50));
    const st = el() ? el().textContent || '' : '';
    if (/행 \d+개|시트 \d+개|실패|없습니다/.test(st)) return;
    if (Date.now() - t0 > cap) return;
  }
}

async function settleDone(w, cap) {
  const t0 = Date.now();
  for (;;) {
    await new Promise((r) => w.setTimeout(r, 25));
    const st = w.document.getElementById('pipelineStatus')?.textContent || '';
    const busy = w.document.body.dataset.busy;
    if (!busy && (/^배치 완료/.test(st) || /처리 완료|이미지 준비 완료|실패/.test(st))) return;
    if (Date.now() - t0 > cap) return;
  }
}
const text = (window, id) => { const el = window.document.getElementById(id); return el ? el.textContent : null; };
const val = (window, id) => { const el = window.document.getElementById(id); return el ? el.value : null; };
const disabled = (window, id) => { const el = window.document.getElementById(id); return el ? el.disabled : null; };
const hidden = (window, id) => { const el = window.document.getElementById(id); return el ? el.hidden : null; };
const cls = (window, id) => { const el = window.document.getElementById(id); return el ? el.className : null; };

function fire(window, id, type) {
  window.document.getElementById(id).dispatchEvent(new window.Event(type, { bubbles: true }));
}
function click(window, id) {
  window.document.getElementById(id).dispatchEvent(new window.Event('click', { bubbles: true }));
}
function tabButton(window, i) {
  return Array.from(window.document.querySelectorAll('.batch-item[data-batch-index]'))
    .find((b) => b.dataset.batchIndex === String(i));
}

function itemSnapshot(window) {
  return {
    whiteInfo: text(window, 'whiteInfo'),
    metricStatus: text(window, 'metricStatus'),
    metricSize: text(window, 'metricSize'),
    metricComponents: text(window, 'metricComponents'),
    metricHoles: text(window, 'metricHoles'),
    metricWebs: text(window, 'metricWebs'),
    keyringInfo: text(window, 'keyringInfo'),
    keyringMeta: text(window, 'keyringMeta'),
    outputName: val(window, 'outputName'),
    tint: { value: val(window, 'editWhiteTint'), label: text(window, 'editTintLabel'), out: text(window, 'editWhiteTintText') },
    exports: ['pdfBtn', 'svgBtn', 'pngBtn', 'jsonBtn'].map((id) => disabled(window, id)),
  };
}

async function runSession() {
  const { window, bitmaps } = boot();
  const doc = window.document;

  // Two synthetic images become one batch; the whole batch is processed.
  const specs = [
    { name: 'stand-a.png', width: 12, height: 12, period: 2, inset: 2 },
    { name: 'stand-b.png', width: 14, height: 10, period: 3, inset: 1 },
  ];
  const input = doc.getElementById('fileInput');
  Object.defineProperty(input, 'files', { value: specs.map((s, i) => fakeFile(s.name, 'fp' + i)), configurable: true });
  bitmaps.set('fp0', specs[0]); bitmaps.set('fp1', specs[1]);
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
  await settle(window, 400);
  click(window, 'batchProcessBtn');
  await settleDone(window, 15000);

  const fp = {};
  fp.batchHead = text(window, 'batchQueueBar') && doc.querySelector('#batchQueueBar .batch-head span')
    ? doc.querySelector('#batchQueueBar .batch-head span').textContent : null;
  fp.batchDone = doc.querySelectorAll('.batch-item.done').length;
  fp.navAfterProcess = ['workflowStep3', 'workflowStep4'].map((id) => disabled(window, id));

  fp.items = [];
  for (const i of [0, 1]) {
    tabButton(window, i).dispatchEvent(new window.Event('click', { bubbles: true }));
    await settle(window, 300);
    fp.items.push(itemSnapshot(window));
  }

  // White density is per work object: edit item 2, check item 1 kept its own.
  tabButton(window, 1).dispatchEvent(new window.Event('click', { bubbles: true }));
  await settle(window, 300);
  doc.getElementById('editWhiteTint').value = '40';
  fire(window, 'editWhiteTint', 'input');
  await settle(window, 60);
  const tintOnItem2 = itemSnapshot(window).tint;
  tabButton(window, 0).dispatchEvent(new window.Event('click', { bubbles: true }));
  await settle(window, 300);
  const tintOnItem1 = itemSnapshot(window).tint;
  tabButton(window, 1).dispatchEvent(new window.Event('click', { bubbles: true }));
  await settle(window, 300);
  const tintOnItem2Again = itemSnapshot(window).tint;
  fp.tint = { item2: tintOnItem2, item1WhileItem2Edited: tintOnItem1, item2Restored: tintOnItem2Again };

  // A settings change invalidates the result; re-running rebuilds it.
  doc.getElementById('offsetInput').value = '3';
  fire(window, 'offsetInput', 'input');
  await settle(window, 60);
  fp.dirty = { status: text(window, 'pipelineStatus'), exports: ['pdfBtn', 'svgBtn', 'pngBtn', 'jsonBtn'].map((id) => disabled(window, id)), keyringInfo: text(window, 'keyringInfo') };
  click(window, 'processBtn');
  // Poll, do not guess a duration: the size-correction loop re-runs the
  // pipeline and its budget changed since this fingerprint was captured, so a
  // fixed sleep now lands mid-correction and the snapshot records a busy state.
  await settleDone(window, 60000);
  fp.rerun = itemSnapshot(window);
  fp.rerun.status = text(window, 'pipelineStatus');

  // Nesting sheet over the two stored results.
  click(window, 'nestingPreviewBtn');
  await settleNesting(window, 120000);
  fp.nesting = {
    status: text(window, 'nestingStatus'),
    summary: text(window, 'nestSummaryText'),
    editStepHidden: hidden(window, 'nestEditStep'),
    hasPreviewSvg: !!doc.querySelector('#nestingPreview svg'),
    rotateEnabled: disabled(window, 'nestRotateBtn'),
    // Bezier cut loops must survive the packer: a NaN in any preview path
    // means some consumer destructured a ['C',...] vertex as [x,y].
    previewNaN: Array.from(doc.querySelectorAll('#nestingPreview path'))
      .filter((p) => (p.getAttribute('d') || '').includes('NaN')).length,
    sheets: doc.querySelectorAll('#nestingPreview .nest-sheet').length,
  };

  // Export panel: mode switch and export-time names.
  click(window, 'modeSheet');
  await settle(window, 60);
  fp.modeSheet = { single: hidden(window, 'singleExportBox'), sheet: hidden(window, 'sheetExportBox'), hint: text(window, 'expoSummary') };
  click(window, 'modeSingle');
  await settle(window, 60);
  fp.modeSingle = { single: hidden(window, 'singleExportBox'), sheet: hidden(window, 'sheetExportBox'), hint: text(window, 'expoSummary') };

  doc.getElementById('whiteSwatch').value = 'custom';
  fire(window, 'whiteSwatch', 'change');
  await settle(window, 60);
  doc.getElementById('whiteCustom').value = 'MyWhite';
  fire(window, 'whiteCustom', 'input');
  doc.getElementById('cutSwatch').value = 'MyCut';
  fire(window, 'cutSwatch', 'input');
  await settle(window, 60);
  fp.swatches = { customWrap: cls(window, 'whiteCustomWrap'), white: val(window, 'whiteCustom'), cut: val(window, 'cutSwatch') };

  click(window, 'pdfImportClear');
  await settle(window, 60);
  fp.afterClear = { count: text(window, 'pdfImportCount'), nestingStatus: text(window, 'nestingStatus'), preview: cls(window, 'nestingPreview') };

  return fp;
}

module.exports = { runSession };
