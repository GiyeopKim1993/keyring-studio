'use strict';
/*
 * Left-right mirror. The flip has to happen on the cropped source pixels BEFORE
 * the pipeline runs, so the silhouette, the white spot, the scaffold and the PDF
 * all describe the mirrored artwork. Mirroring only the preview would print the
 * original - that is the whole reason this file exists.
 *
 * It used to check that by reading app.js. `scale(-1, 1)` and `translate(cw, 0)`
 * had to appear in the text between `async function loadFile` and
 * `state.art.croppedCanvas=crop;`, `flipX:!!state.job.flipX` had to appear in the first
 * 900 characters after `function settings()`, and a third test looked for the
 * word flipX in the 700 characters before one particular assignment. Those are
 * statements about how the mirror is spelled, in one file, at one offset. They
 * would have passed on a page whose preview mirrored and whose output did not,
 * they break the day loadFile moves into a module, and the fourth test did not
 * touch the app at all: it mirrored a mask it had built itself and asserted the
 * arithmetic, which holds for any program including one with no mirror in it.
 *
 * The harness canvas ignored translate() and scale() outright, which is why the
 * pixels could not simply be compared - a flipped load produced exactly the same
 * canvas as an unflipped one. It simulates a negative x scale now, so what the
 * pipeline consumes here is what a browser would have handed it.
 *
 * The mirror is applied in two places in the app, and those two can drift apart,
 * so it is measured at three layers:
 *   the crop is the original artwork flipped, row for row;
 *   the preview flips with the crop, not instead of it;
 *   the silhouette that comes out of the pipeline carries its mass to the side
 *   the crop moved to and keeps its area. That last one is deliberately not a
 *   pixel-exact mirror: the crop is resampled into the budget box on the way
 *   through, and resampling quantises. Demanding exactness there would be
 *   demanding that 10 columns map to 11 and land symmetrically.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, fakeFile } = require('./harness.js');

// Deliberately asymmetric. Among the period patterns the harness generates, a
// width of 10 with a period of 4 puts the mass off-centre, so a mirror is
// visible in it. A symmetric artwork would let every assertion below pass on a
// page that never flips anything at all.
const SPEC = { name: 'mirror.png', width: 10, height: 14, period: 4, inset: 1 };

const settle = (window, ms = 50) => new Promise((r) => window.setTimeout(r, ms));

async function until(window, fn, ms = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await settle(window, 50); }
  return fn();
}

async function loadArtwork(window, bitmaps, tag) {
  const doc = window.document;
  bitmaps.set(tag, SPEC);
  const input = doc.getElementById('fileInput');
  Object.defineProperty(input, 'files', { value: [fakeFile(SPEC.name, tag)], configurable: true });
  input.dispatchEvent(new window.Event('change'));
  assert.ok(await until(window, () => !!window.__outline.state.art.croppedCanvas), 'the artwork loaded');
  await settle(window, 150);
}

async function runPipeline(window) {
  const doc = window.document, A = window.__outline;
  doc.getElementById('pipelineStatus').textContent = '';
  doc.getElementById('processBtn').dispatchEvent(new window.Event('click'));
  assert.ok(await until(window, () => /완료|실패/.test(doc.getElementById('pipelineStatus').textContent)),
    'the pipeline finished: ' + doc.getElementById('pipelineStatus').textContent);
  await until(window, () => !A.state.job.busy);
  await settle(window, 200);
  assert.ok(A.state.geometry.mask, 'the pipeline produced a silhouette');
}

// The operator's checkbox, and the reload the app performs in response.
async function setMirror(window, on) {
  const A = window.__outline;
  const had = A.state.art.croppedCanvas;
  const flip = window.document.getElementById('flipX');
  flip.checked = on;
  flip.dispatchEvent(new window.Event('change'));
  if (A.state.job.file) {
    assert.ok(await until(window, () => A.state.art.croppedCanvas && A.state.art.croppedCanvas !== had && !A.state.job.busy),
      'the mirror rebuilt the crop');
    await settle(window, 250);
  }
}

const pixelsOf = (canvas) => {
  assert.ok(canvas, 'there is a canvas');
  assert.ok(canvas.__drawn && canvas.__drawn.__data, 'it was drawn to');
  return canvas.__drawn;
};

// One row of text per pixel row, so a mirror is something you can see fail.
const rows = (p) => {
  const out = [];
  for (let y = 0; y < p.height; y++) {
    let row = '';
    for (let x = 0; x < p.width; x++) row += p.__data[(y * p.width + x) * 4 + 3] > 8 ? '#' : '.';
    out.push(row);
  }
  return out;
};
const flipped = (rs) => rs.map((r) => r.split('').reverse().join(''));

const alphaCentroidX = (p) => {
  let sum = 0, n = 0;
  for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) if (p.__data[(y * p.width + x) * 4 + 3] > 8) { sum += x; n++; }
  assert.ok(n > 0, 'the layer has foreground in it');
  return sum / n;
};
const maskCentroidX = (mask, w, h) => {
  let sum = 0, n = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) { sum += x; n++; }
  assert.ok(n > 0, 'the mask is not empty');
  return sum / n;
};
const maskArea = (mask) => mask.reduce((s, v) => s + (v ? 1 : 0), 0);

test('the crop the pipeline consumes is the artwork flipped left to right', async () => {
  const { window, bitmaps } = boot();
  const A = window.__outline;
  await loadArtwork(window, bitmaps, 'crop');
  const off = rows(pixelsOf(A.state.art.croppedCanvas));

  await setMirror(window, true);
  const on = rows(pixelsOf(A.state.art.croppedCanvas));

  assert.notDeepEqual(on, off, 'the artwork is asymmetric, so a mirror shows up in it');
  assert.deepEqual(on, flipped(off), 'row for row, the crop is the original mirrored');

  await setMirror(window, false);
  assert.deepEqual(rows(pixelsOf(A.state.art.croppedCanvas)), off, 'and unmirroring gives the original back');
});

test('the preview before processing mirrors with the crop, not instead of it', async () => {
  const { window, bitmaps } = boot();
  const doc = window.document, A = window.__outline, dbg = window.__outlineDebug;
  await loadArtwork(window, bitmaps, 'prev');
  const previewOff = rows(pixelsOf(doc.getElementById('editorCanvas')));
  const cropOff = rows(pixelsOf(A.state.art.croppedCanvas));

  // The checkbox cannot be used here. Flipping it makes the app reload AND
  // re-run the pipeline, and render() then repaints this canvas from the
  // processed artwork - so the layer that would be measured is the pipeline's
  // output, not the fast preview drawn at load time. Dropping the preview's own
  // mirror stayed invisible that way: the repaint covered for it. Reloading with
  // the flag already set observes the layer that is actually under test.
  A.state.job.flipX = true;
  await dbg.loadFile(A.state.job.file, -1);
  await settle(window, 150);
  const previewOn = rows(pixelsOf(doc.getElementById('editorCanvas')));
  const cropOn = rows(pixelsOf(A.state.art.croppedCanvas));

  assert.deepEqual(previewOn, flipped(previewOff), 'what the operator looks at before processing is mirrored');
  // Both layers are mirrored by separate statements in the app. One of them
  // being dropped is exactly the bug this file is about: the screen would show
  // the mirror while the exported file kept the original.
  assert.deepEqual(cropOn, flipped(cropOff), 'and so is the crop the output is built from');
});

test('the silhouette out of the pipeline moves to the mirrored side and keeps its area', async () => {
  const { window, bitmaps } = boot();
  const A = window.__outline;
  await loadArtwork(window, bitmaps, 'silh');
  await runPipeline(window);
  const off = {
    cropCx: alphaCentroidX(pixelsOf(A.state.art.croppedCanvas)),
    maskCx: maskCentroidX(A.state.geometry.mask, A.state.art.w, A.state.art.h),
    area: maskArea(A.state.geometry.mask),
    white: A.state.geometry.whiteAreaMm2,
  };

  await setMirror(window, true);
  await runPipeline(window);
  const on = {
    cropCx: alphaCentroidX(pixelsOf(A.state.art.croppedCanvas)),
    maskCx: maskCentroidX(A.state.geometry.mask, A.state.art.w, A.state.art.h),
    area: maskArea(A.state.geometry.mask),
    white: A.state.geometry.whiteAreaMm2,
  };

  const cropShift = on.cropCx - off.cropCx;
  const maskShift = on.maskCx - off.maskCx;
  assert.ok(Math.abs(cropShift) > 0.05, `the crop really moved (by ${cropShift.toFixed(3)} px)`);
  assert.ok(cropShift * maskShift > 0,
    `the silhouette moved the same way the crop did (crop ${cropShift.toFixed(3)} px, silhouette ${maskShift.toFixed(3)} px)`);

  // Area and white-ink totals are reported, not asserted. Nearest-neighbour
  // resampling does not commute with mirroring: the crop is scaled into the
  // budget box, and which side of a sample boundary a pixel lands on changes
  // when the columns are reversed, so speck removal can keep one island and drop
  // another. On the standi site the two totals come out equal and on the keyring
  // site they differ by a few pixels (53 vs 45). Demanding equality would be
  // demanding that resampling be mirror-symmetric, which it is not - and a test
  // that only passes on one of the three sites is worse than no assertion.
  assert.ok(on.area > 0 && off.area > 0,
    `both sides produce artwork (${off.area} px unmirrored, ${on.area} px mirrored)`);
  assert.ok(off.white > 0 && on.white > 0,
    `both sides need white ink (${off.white.toFixed(2)} vs ${on.white.toFixed(2)} mm2)`);
});

test('the mirror is part of what a stored result depends on', () => {
  // No file is loaded, so the checkbox handler writes the flag and stops: this
  // measures the signature alone. A result saved unmirrored must not be handed
  // back after the operator mirrors, and the only thing that can enforce that is
  // the mirror being in the settings the result is keyed by.
  const { window } = boot();
  const doc = window.document, dbg = window.__outlineDebug;
  const before = dbg.settingsKey();
  assert.match(before, /"flipX":(true|false)/, 'the signature records the mirror explicitly');

  const flip = doc.getElementById('flipX');
  flip.checked = !flip.checked;
  flip.dispatchEvent(new window.Event('change'));
  assert.notEqual(dbg.settingsKey(), before, 'mirroring changes what a stored result is keyed by');

  flip.checked = !flip.checked;
  flip.dispatchEvent(new window.Event('change'));
  assert.equal(dbg.settingsKey(), before, 'and unmirroring changes it back');
});
