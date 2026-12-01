'use strict';
/*
 * The manual editor measures against the sheet it draws, not the size inputs.
 *
 * A turned sheet is packed in the swapped frame, but nestingSheetRect kept
 * reading #sheetW/#sheetH. On a turned 300x200 job the SVG drew 200x300 while
 * every pointer coordinate was scaled by 300 and the drag clamped to the
 * unturned frame: 100 px of drag moved an item 29.94 mm instead of 19.96, and
 * items could be dragged outside the visible sheet while the exported PDF stayed
 * correct (it keeps each sheet's own size). The packer's own result.sheetWidthMm
 * is now the authority. Ported together with the sheet turn so the two cannot
 * disagree here either.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./harness.js');

const SRC = process.env.STAGE_DIR || path.join(__dirname, '..');

test('the editor frame follows the packed sheet, turned or not', () => {
  const { window } = boot();
  const rect = window.OutlineApp.nestingSheetRect;
  assert.equal(typeof rect, 'function', 'nestingSheetRect is exposed');
  // Compared field by field: the app runs in the jsdom realm, so its object
  // literal is not reference-equal to one written here.
  const frame = (r) => `${r.w}x${r.h}`;

  // No pack yet: the typed inputs are all there is.
  window.document.getElementById('sheetW').value = '300';
  window.document.getElementById('sheetH').value = '200';
  assert.equal(frame(rect(null)), '300x200');

  // A sheet packed in the turned frame is measured in that frame, even though
  // the inputs still say 300x200.
  assert.equal(frame(rect({ result: { sheetWidthMm: 200, sheetHeightMm: 300 } })), '200x300');

  // An unturned sheet keeps its own frame too.
  assert.equal(frame(rect({ result: { sheetWidthMm: 400, sheetHeightMm: 300 } })), '400x300');

  // A sheet with no usable numbers falls back rather than returning NaN.
  assert.equal(frame(rect({ result: {} })), '300x200');
});

test('every editor call site passes the sheet it is measuring', () => {
  const src = fs.readFileSync(path.join(SRC, 'app.js'), 'utf8');
  const bare = [...src.matchAll(/nestingSheetRect\(\s*\)/g)];
  assert.equal(bare.length, 0,
    'a bare nestingSheetRect() reads the size inputs and is wrong once a sheet is turned');
  assert.match(src, /function nestingSheetRect\(sheet\)/);
  // Pointer mapping and the drag clamp both name a sheet.
  assert.match(src, /nestingSheetRect\(sheetAt\(Number\(svg\.dataset\.sheet\)\)\)/);
  assert.match(src, /nestingSheetRect\(sheet\)/);
});
