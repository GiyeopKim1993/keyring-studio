'use strict';
/*
 * Site A rotation policy: a keyring hangs from its hole, so the hole must stay
 * at the top. 'hole-up' (0° only) is the default; 'hole-up-flip' (0/180) and
 * 'long-side' (the standi engine's 0/90/180/270) exist so the sheet cost of
 * that rule can be measured. The standi/site-B suites pin 'long-side'
 * explicitly instead of inheriting this default.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
global.ClipperLib = require('../vendor/clipper.js');
global.CutVector = require('../cut-vector.js');
const K = require('../keyring.js');
const {
  packNesting, rotationRots, orientationRots, buildVariants, placementMatrix,
} = require('../nesting.js');

const PPM = 4;

// A keyring blank: wMm x hMm outer with the 3 mm hole 3 mm below the top edge.
function keyringItem(name, wMm = 40, hMm = 65) {
  const outer = [[0, 0], [wMm, 0], [wMm, hMm], [0, hMm]].map(([x, y]) => [x * PPM, y * PPM]);
  const hole = K.circlePath([wMm / 2, 3], K.HOLE_R_MM).map(([x, y]) => [x * PPM, y * PPM]);
  return {
    name, width: wMm * PPM, height: hMm * PPM, pixelsPerMm: PPM,
    widthMm: wMm, heightMm: hMm, cutPaths: [outer, hole], whitePaths: [outer],
    holePx: [wMm / 2 * PPM, 3 * PPM], centroidPx: [wMm / 2 * PPM, hMm / 2 * PPM],
  };
}

const tf = (pt, m) => [m[0] * pt[0] + m[2] * pt[1] + m[4], m[1] * pt[0] + m[3] * pt[1] + m[5]];
// Raw artwork px -> sheet mm, through the same frame the packer sized: the
// preview and the obstacle grid both apply outlineShift first, then the matrix.
function toSheet(p, pt) {
  const s = p.outlineShift || [0, 0];
  return tf([pt[0] + s[0], pt[1] + s[1]], p.matrix || placementMatrix(p));
}
const variantsOf = (item, opts) => buildVariants(item, 0, { ...VARIANTS_OPTS, ...opts }).variants;
const VARIANTS_OPTS = {
  sheetWidthMm: 400, sheetHeightMm: 300, marginMm: 1, clearanceMm: 0.25,
  fillBases: false, baseSizeMm: 35, extraBases: 0, allowLandscape: true,
};

test('rotationRots: hole-up offers one orientation, the others offer more', () => {
  assert.deepEqual(rotationRots(40, 65, 'hole-up', true), [0]);
  assert.deepEqual(rotationRots(65, 40, 'hole-up', true), [0], 'a wide blank is not portrait-normalised either');
  assert.deepEqual(rotationRots(40, 65, 'hole-up-flip', true), [0, 180]);
  assert.deepEqual(rotationRots(40, 65, 'long-side', true), orientationRots(40, 65).concat([90, 270]));
  assert.deepEqual(rotationRots(65, 40, 'long-side', true), [90, 270, 180, 0], 'wide sources normalise to portrait first');
  assert.deepEqual(rotationRots(40, 65, 'long-side', false), orientationRots(40, 65), 'allowLandscape still applies');
  // A missing or misspelled policy falls back to the engine default rather than
  // to free rotation: forgetting the option must never turn a keyring upside
  // down. The engine is shared with the standi and mixed sites, so it carries
  // the safe default ('hole-up') and each site declares its own product rule at
  // load; this site declares the same one, so the fallback is unchanged here.
  assert.deepEqual(rotationRots(40, 65, undefined, true), [0]);
  assert.deepEqual(rotationRots(40, 65, 'typo', true), [0]);
});

test('buildVariants emits exactly one variant under the default policy', () => {
  const item = keyringItem('kr');
  const up = variantsOf(item, { rotPolicy: 'hole-up' });
  assert.equal(up.length, 1);
  assert.equal(up[0].rot, 0);
  assert.ok(Math.abs(up[0].widthMm - 40) < 1e-6 && Math.abs(up[0].heightMm - 65) < 1e-6);
  assert.deepEqual(variantsOf(item, { rotPolicy: 'hole-up-flip' }).map((v) => v.rot), [0, 180]);
  assert.equal(variantsOf(item, { rotPolicy: 'long-side' }).length, 4, 'the standi policy still searches four');
  // No policy at all means no rotation either.
  assert.deepEqual(buildVariants(item, 0, VARIANTS_OPTS).variants.map((v) => v.rot), [0]);
});

test('the packer default is hole-up: blanks keep their source orientation', () => {
  const r = packNesting([keyringItem('a'), keyringItem('b')]);
  assert.equal(r.placements.length, 2);
  for (const p of r.placements) {
    assert.equal(p.rot, 0, `default policy must not rotate, got ${p.rot}`);
    assert.ok(Math.abs(p.widthMm - 40) < 1e-6 && Math.abs(p.heightMm - 65) < 1e-6);
  }
  // A wide blank is not portrait-normalised under the default either: the
  // artwork is printed the way the operator supplied it.
  const wide = packNesting([keyringItem('w', 65, 40)]);
  assert.equal(wide.placements[0].rot, 0);
  assert.ok(wide.placements[0].widthMm > wide.placements[0].heightMm, 'stays landscape');
});

test('every placed keyring keeps its hole above the body', () => {
  // The product rule, checked on the shipped matrix rather than on p.rot: the
  // hole centre must land above the blank's centroid (mask space is Y DOWN)
  // and inside the top 10 mm band of the placed box.
  const items = [];
  for (let i = 0; i < 9; i++) items.push(keyringItem(`kr${i}`, 30 + (i % 4) * 6, 50 + (i % 3) * 9));
  const r = packNesting(items);
  assert.equal(r.placements.length, 9);
  for (const p of r.placements) {
    const item = items.find((it) => it.name === p.name);
    const hole = toSheet(p, item.holePx);
    const centroid = toSheet(p, item.centroidPx);
    assert.ok(hole[1] < centroid[1],
      `${p.name}: hole y ${hole[1].toFixed(2)} must be above the centroid ${centroid[1].toFixed(2)}`);
    assert.ok(hole[1] >= p.yMm - 1e-6 && hole[1] <= p.yMm + 10,
      `${p.name}: hole must stay in the top band, got y ${hole[1].toFixed(2)} vs box top ${p.yMm}`);
    assert.ok(hole[0] >= p.xMm - 1e-6 && hole[0] <= p.xMm + p.widthMm + 1e-6, 'hole stays inside the box');
  }
});

test('hole-up-flip is offered and measurable: interlocking gains pieces, but turns blanks upside down', () => {
  // Measured, not assumed: with an L-shaped blank on a 400x170 sheet, 180°
  // lets two pieces share a corner, so the same sheet takes 16 pieces instead
  // of 12. That is why the option exists. It is NOT the default, because at
  // 180° the hole points down and the keyring cannot hang — asserted below.
  const items = [];
  for (let i = 0; i < 16; i++) {
    const cut = [[0, 0], [60, 0], [60, 20], [20, 20], [20, 80], [0, 80]].map(([x, y]) => [x * PPM, y * PPM]);
    items.push({
      name: `L${i}`, width: 60 * PPM, height: 80 * PPM, pixelsPerMm: PPM, widthMm: 60, heightMm: 80,
      cutPaths: [cut], whitePaths: [cut], holePx: [30 * PPM, 4 * PPM], centroidPx: [30 * PPM, 40 * PPM],
    });
  }
  const sheet = { sheetWidthMm: 400, sheetHeightMm: 170, fillBases: false, extraBases: 0 };

  const up = packNesting(items, { ...sheet, rotPolicy: 'hole-up' });
  const flip = packNesting(items, { ...sheet, rotPolicy: 'hole-up-flip' });
  assert.equal(up.placements.length, 12, 'hole-up strands 4 pieces on the first sheet');
  assert.equal(flip.placements.length, 16, 'allowing 180° interlocks the L shapes');

  for (const r of [up, flip]) {
    assert.ok(r.placements.every((p) => p.rot === 0 || p.rot === 180), 'only 0/180 are ever offered');
  }
  const upsideDown = flip.placements.filter((p) => p.rot === 180);
  assert.ok(upsideDown.length > 0, 'the policy really does rotate some blanks');
  for (const p of upsideDown) {
    const item = items.find((it) => it.name === p.name);
    const hole = toSheet(p, item.holePx);
    const centroid = toSheet(p, item.centroidPx);
    assert.ok(hole[1] > centroid[1],
      `${p.name}: at 180° the hole lands below the centroid — exactly why hole-up is the default`);
  }
});

test('hole-up still keeps the 0.25 mm cut clearance and stays on the sheet', () => {
  const items = [];
  for (let i = 0; i < 12; i++) items.push(keyringItem(`s${i}`, 28 + (i % 5) * 7, 46 + (i % 4) * 10));
  const r = packNesting(items);
  assert.equal(r.placements.length, 12);
  for (const p of r.placements) {
    assert.ok(p.xMm >= 1 - 1e-9 && p.xMm + p.widthMm <= 399 + 1e-9, `${p.name} inside the sheet in x`);
    assert.ok(p.yMm >= 1 - 1e-9 && p.yMm + p.heightMm <= 299 + 1e-9, `${p.name} inside the sheet in y`);
  }
  for (let i = 0; i < r.placements.length; i++) {
    for (let j = i + 1; j < r.placements.length; j++) {
      const a = r.placements[i], b = r.placements[j];
      // The fixtures here are plain rectangles, so the promised clearance must
      // hold between the boxes as well, not just between the cut paths.
      const gapX = Math.max(b.xMm - (a.xMm + a.widthMm), a.xMm - (b.xMm + b.widthMm));
      const gapY = Math.max(b.yMm - (a.yMm + a.heightMm), a.yMm - (b.yMm + b.heightMm));
      assert.ok(Math.max(gapX, gapY) >= 0.25 - 1e-6,
        `${a.name}/${b.name} keep 0.25 mm, got gapX ${gapX.toFixed(3)} gapY ${gapY.toFixed(3)}`);
    }
  }
});
