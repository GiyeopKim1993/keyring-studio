'use strict';
/*
 * Narrow sheets must not abandon placeable pieces.
 *
 * The multi-sheet loop stops feeding a leftover into the next sheet when the
 * packer calls it 'sheet-size'. That label used to mean "some variant is wider
 * than the sheet" - true of any rotating-policy piece on a 150 mm sheet, because
 * the turned variant overruns it while the upright one fits fine. The loop
 * therefore gave up with pieces still placeable: on the standi site 12 pieces on
 * 150x500 packed 7 and reported 5 unplaced. The label now means "no variant
 * fits the frame at all".
 *
 * Under this site's hole-up default a piece has one variant, so the old
 * width-only test could not misroute a narrow piece - but it did miss the
 * too-tall one, labelling a 90x600 keyring on a 150x500 sheet 'sheet-full'
 * (a full sheet, keep trying) instead of 'sheet-size' (no sheet will ever take
 * it). Both cases are pinned here.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = process.env.STAGE_DIR || path.join(__dirname, '..');
const mod = { exports: {} };
const win = {};
win.self = win;
win.navigator = { userAgent: 'node', platform: 'node', appName: 'node' };
const load = (code, args) => new Function('window', 'globalThis', 'self', 'navigator', 'console', 'module', 'exports', code)(...args);
const clipper = (() => {
  load(fs.readFileSync(path.join(SRC, 'vendor/clipper.js'), 'utf8'),
    [win, win, win, win.navigator, console, mod, mod.exports]);
  return mod.exports;
})();
load(fs.readFileSync(path.join(SRC, 'nesting-geometry.js'), 'utf8'), [win, win, win, win.navigator, console]);
load(fs.readFileSync(path.join(SRC, 'nesting.js'), 'utf8'), [win, win, win, win.navigator, console]);
const N = win.OutlineNesting;
N.exposeClipper(clipper);

function piece(name, wMm, hMm) {
  const ppm = 2;
  const rect = [[0, 0], [wMm * ppm, 0], [wMm * ppm, hMm * ppm], [0, hMm * ppm]];
  return {
    name, width: wMm * ppm, height: hMm * ppm, pixelsPerMm: ppm,
    widthMm: wMm, heightMm: hMm, cutPaths: [rect], whitePaths: [rect],
  };
}

const NARROW = { sheetWidthMm: 150, sheetHeightMm: 500, marginMm: 1, clearanceMm: 0.25, fillBases: false, order: 'auto' };

test('a rotating policy keeps leftovers for the next sheet', () => {
  // 149 mm tall pieces on a 150x500 sheet: three rows fit per sheet, and under
  // 'long-side' the turned variant (149 wide) overruns the 148 mm usable width -
  // exactly the combination that used to be mislabelled sheet-size and dropped.
  const items = Array.from({ length: 4 }, (_, i) => piece(`k${i}`, 90, 149));
  const packed = N.packSheets(items, { ...NARROW, rotPolicy: 'long-side' });
  assert.deepEqual(packed.unplaced.map((u) => u.name), [], 'nothing is abandoned');
  assert.equal(packed.sheets.length, 2, 'three rows per sheet, four pieces');
  const placed = packed.sheets.reduce((a, s) => a + s.result.placements.length, 0);
  assert.equal(placed, 4);
});

test('hole-up reports a too-tall piece as sheet-size, not sheet-full', () => {
  const items = [piece('tall', 90, 600), piece('k0', 90, 149)];
  const packed = N.packSheets(items, { ...NARROW });
  assert.equal(packed.unplaced.length, 1);
  assert.equal(packed.unplaced[0].name, 'tall');
  assert.equal(packed.unplaced[0].reason, 'sheet-size',
    'no variant fits the frame, so no further sheet can take it');
  const placed = packed.sheets.reduce((a, s) => a + s.result.placements.length, 0);
  assert.equal(placed, 1, 'the placeable keyring still packs');
});

test('hole-up never rotates a piece to make a narrow sheet work', () => {
  // The narrow-sheet fix must not become a back door for turning keyrings: the
  // piece that only fits sideways stays unplaced rather than shipping with its
  // hole pointing at the side.
  const items = [piece('wide', 300, 60)];
  const packed = N.packSheets(items, { ...NARROW });
  assert.equal(packed.unplaced.length, 1);
  assert.equal(packed.unplaced[0].reason, 'sheet-size');
  assert.equal(packed.sheets.length, 0, 'no sheet is produced for an unplaceable job');
});
