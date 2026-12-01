'use strict';
/*
 * Turning the sheet is opt-in here, and it never turns a keyring.
 *
 * On the standi site the same code turns the sheet automatically, because a
 * portrait sheet fed the other way saves paper and a standee has no hanging
 * direction. A keyring does: the conversion puts the hole at the top and the
 * hole-up policy keeps it there. Turning the SHEET does not rotate the artwork
 * inside it, but it hands the press a page whose long edge runs the other way,
 * and a driver set to fit-the-paper will rotate that page into a product whose
 * hole points sideways. So the checkbox starts unchecked, the typed orientation
 * wins unless the operator asks, and the pack under a turn still places every
 * piece at rot 0.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./harness.js');

const rect = (w, h) => {
  const ppm = 2;
  return [[0, 0], [w * ppm, 0], [w * ppm, h * ppm], [0, h * ppm]];
};
function piece(name, wMm, hMm) {
  return {
    name, width: wMm * 2, height: hMm * 2, pixelsPerMm: 2,
    widthMm: wMm, heightMm: hMm, cutPaths: [rect(wMm, hMm)], whitePaths: [rect(wMm, hMm)],
  };
}
const OPTS = {
  sheetWidthMm: 300, sheetHeightMm: 200, marginMm: 1, clearanceMm: 0.25,
  fillBases: false, order: 'auto', rotPolicy: 'hole-up',
};
// Twelve 60x140 keyrings: four per row on 300x200 (three sheets), but the same
// sheet fed as 200x300 takes two rows of three - two sheets.
const TWELVE = () => Array.from({ length: 12 }, (_, i) => piece(`k${i}`, 60, 140));

test('the sheet turn is off unless the operator asks for it', () => {
  const { window } = boot();
  const doc = window.document;
  assert.equal(doc.getElementById('sheetAutoTurn').checked, false, 'off by default');
  assert.equal(window.OutlineApp.nestingOptions().autoTurn, false);

  const job = window.OutlineApp.packJobForSize(TWELVE(), { ...OPTS });
  assert.equal(job.turned, false, 'the typed orientation is kept');
  assert.equal(job.w, 300);
  assert.equal(job.h, 200);
  assert.equal(job.packed.sheets.length, 3, 'three sheets rather than turning on its own');
});

test('turned on, the same sheet is fed the other way and saves one', () => {
  const { window } = boot();
  const doc = window.document;
  doc.getElementById('sheetAutoTurn').checked = true;
  doc.getElementById('sheetAutoTurn').dispatchEvent(new window.Event('change'));
  assert.equal(window.OutlineApp.nestingOptions().autoTurn, true);

  const job = window.OutlineApp.packJobForSize(TWELVE(), { ...OPTS, autoTurn: true });
  assert.equal(job.turned, true);
  assert.equal(job.w, 200);
  assert.equal(job.h, 300);
  assert.equal(job.packed.sheets.length, 2);
});

test('a turned sheet still places every keyring hole-up', () => {
  const { window } = boot();
  const job = window.OutlineApp.packJobForSize(TWELVE(), { ...OPTS, autoTurn: true });
  assert.equal(job.turned, true, 'the frame is the turned one');
  const rots = job.packed.sheets.flatMap((s) => s.result.placements.map((p) => Number(p.rot) || 0));
  assert.equal(rots.length, 12);
  assert.deepEqual([...new Set(rots)], [0],
    'turning the page turned no artwork: the hole stays at the top');
  // Every piece also stays inside the frame it was packed in.
  for (const s of job.packed.sheets) {
    assert.equal(s.result.sheetWidthMm, 200);
    assert.equal(s.result.sheetHeightMm, 300);
    for (const p of s.result.placements) {
      assert.ok(p.xMm + p.widthMm <= 200 + 1e-6, 'inside the turned width');
      assert.ok(p.yMm + p.heightMm <= 300 + 1e-6, 'inside the turned height');
    }
  }
});

test('a perfect tie keeps the typed orientation', () => {
  const { window } = boot();
  const items = Array.from({ length: 12 }, (_, i) => piece(`k${i}`, 60, 60));
  const job = window.OutlineApp.packJobForSize(items, { ...OPTS, sheetWidthMm: 300, sheetHeightMm: 300, autoTurn: true });
  assert.equal(job.turned, false, 'square sheet, square pieces: nothing to gain');
  assert.equal(job.packed.sheets.length, 1);
});

test('the house default is never turned into something else', () => {
  const { window } = boot();
  const items = Array.from({ length: 6 }, (_, i) => piece(`k${i}`, 60, 140));
  const job = window.OutlineApp.packJobForSize(items, {
    ...OPTS, sheetWidthMm: 400, sheetHeightMm: 300, autoTurn: true,
  });
  assert.equal(job.turned, false);
  assert.equal(job.w, 400);
  assert.equal(job.h, 300);
});

test('a turn that places nothing never wins', () => {
  const { window } = boot();
  // 40x65 blanks on a 60x70 sheet: the typed frame takes one per sheet, while the
  // turned 70x60 frame is too short for a 65 mm blank and packs nothing at all.
  // An empty pack reports zero sheets, which used to read as "fewer sheets" and
  // win - the operator got "no image fits the sheet" instead of the six sheets
  // they could have had. Unplaced is compared first, exactly like the table.
  const items = Array.from({ length: 6 }, (_, i) => piece(`k${i}`, 40, 65));
  const job = window.OutlineApp.packJobForSize(items, {
    ...OPTS, sheetWidthMm: 60, sheetHeightMm: 70, autoTurn: true,
  });
  assert.equal(job.turned, false);
  assert.equal(job.w, 60);
  assert.equal(job.h, 70);
  assert.equal(job.packed.sheets.length, 6);
  // Length, not deepEqual: the array comes from the jsdom realm.
  assert.equal(job.packed.unplaced.length, 0);
});
