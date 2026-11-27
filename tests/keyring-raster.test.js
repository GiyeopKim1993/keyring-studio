'use strict';
/*
 * The M3 output stage: mm vector -> pixel mask, and the guards around it.
 *
 * The helpers live inside the app closure and are exposed on
 * window.__outlineDebug (same pattern as settingsKey), so these tests run the
 * real code rather than a copy. Every case here is a defect that was actually
 * measured on the 62-image corpus while wiring the keyring head into the cut
 * path — the comments record which one.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./harness.js');

const C = require('../vendor/clipper.js');
const K = require('../keyring.js');

const { window } = boot();
const D = window.__outlineDebug;
const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

function areaPx(mask) { let n = 0; for (let i = 0; i < mask.length; i++) if (mask[i]) n++; return n; }
function bboxPx(mask, w, h) {
  let a = [w, h, -1, -1];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) {
    if (x < a[0]) a[0] = x; if (y < a[1]) a[1] = y; if (x > a[2]) a[2] = x; if (y > a[3]) a[3] = y;
  }
  return a;
}

test('rasterizeKeyring reproduces outer-minus-hole area and leaves one hole', () => {
  const ppm = 20, w = 60 * ppm, h = 80 * ppm;
  const keep = (l, d) => K.keepLargest(K.offsetPaths(l, d, C));
  const bal = K.balance(keep(keep([rect(20, 20, 40, 60)], K.PREP_EXPAND_MM), -K.PREP_SHRINK_MM)[0], C);
  const out = D.rasterizeKeyring(new Uint8Array(w * h), w, h, { outer: bal.outerPath, holePath: bal.holePath }, ppm);
  const exact = Math.abs(K.signedArea(bal.outerPath)) - Math.abs(K.signedArea(bal.holePath));
  const got = areaPx(out) / (ppm * ppm);
  assert.ok(Math.abs(got - exact) / exact < 0.002, `area ${got} vs exact ${exact}`);
  assert.equal(D.enclosedRegionCount(out, w, h), 1, 'exactly the hanging hole');
  const bb = bboxPx(out, w, h).map((v, i) => (i < 2 ? v : v + 1) / ppm);
  const vb = (() => { let a = [Infinity, Infinity, -Infinity, -Infinity];
    for (const q of bal.outerPath) { if (q[0] < a[0]) a[0] = q[0]; if (q[1] < a[1]) a[1] = q[1]; if (q[0] > a[2]) a[2] = q[0]; if (q[1] > a[3]) a[3] = q[1]; }
    return a; })();
  bb.forEach((v, i) => assert.ok(Math.abs(v - vb[i]) <= 1.2 / ppm, `bbox edge ${i}: ${v} vs ${vb[i]}`));
  const hx = Math.round(bal.holeCenter[0] * ppm), hy = Math.round(bal.holeCenter[1] * ppm);
  assert.equal(out[hy * w + hx], 0, 'the hole centre is open');
});

test('untieRowVertices removes exact pixel-row ties that break the sweep', () => {
  // Real case: ppm 20, vertices at y = 13.91/13.925/13.934/13.94 mm land on
  // 278.2/278.5/278.68/278.8 px, and row 278 samples exactly 278.5. Without
  // the nudge one vertex is counted by a single edge, the sweep sees an odd
  // crossing count and (pre-fix) threw a winding error.
  const ppm = 20;
  const tied = [[0, 13.925], [1, 13.925], [1, 20], [0, 20]];
  assert.equal(D.untieRowVertices(tied, ppm).moved, 2);
  const clean = D.untieRowVertices([[0, 13.9], [1, 13.9], [1, 20], [0, 20]], ppm);
  assert.equal(clean.moved, 0);
  // the nudge is 1e-6 px = 5e-8 mm here: eleven orders below the cut tolerance
  assert.ok(Math.abs(clean.loop[0][1] - 13.9) < 1e-12);
  const nudged = D.untieRowVertices(tied, ppm).loop;
  assert.ok(Math.abs(nudged[0][1] - 13.925) < 1e-7);
  assert.ok(Math.abs(nudged[0][1] * ppm - 278.5) > 1e-9, 'no longer exactly on the sample row');
});

test('a thin spike stays attached and nonzero fill keeps one component', () => {
  // Corpus image 07 shipped a hair spike out of the reinforced outer (a boss
  // gap bridge meeting the flank): 0.68 mm² of material plus 0.01-0.04 mm²
  // slivers that read as 6 components and 2 holes. Two guards cover it: the
  // sweep is nonzero (not even-odd, which XORs self-overlaps into lens
  // islands) and removeSmall runs AFTER the rasterisation.
  const ppm = 10, w = 60 * ppm, h = 60 * ppm;
  const spiky = [[10, 10], [20, 10], [20.6, 2], [21.4, 2], [22, 10], [40, 10], [40, 40], [10, 40]];
  const hole = K.circlePath([25, 25], 1.5);
  const out = D.rasterizeKeyring(new Uint8Array(w * h), w, h, { outer: spiky, holePath: hole }, ppm);
  const want = Math.abs(K.signedArea(spiky)) - Math.abs(K.signedArea(hole));
  assert.ok(Math.abs(areaPx(out) / (ppm * ppm) - want) / want < 0.01,
    `spike + hole area ${areaPx(out) / (ppm * ppm)} vs ${want}`);
  assert.equal(D.enclosedRegionCount(out, w, h), 1, 'only the hanging hole');
  // the spike is connected to the body, so the mask is one piece
  const bb = bboxPx(out, w, h);
  assert.ok(Math.abs(bb[1] / ppm - 2) < 0.3, `the spike reaches y=2 mm, got ${bb[1] / ppm}`);
  // even-odd on a self-overlap would XOR: check nonzero explicitly by
  // rasterising a contour that doubles back over itself (area 0, mixed
  // orientation) — it must not throw and must not fragment.
  const bowtie = [[10, 10], [50, 50], [50, 10], [10, 50]];
  assert.equal(K.signedArea(bowtie), 0, 'the bowtie is the degenerate case');
  const bt = D.rasterizeKeyring(new Uint8Array(w * h), w, h, { outer: bowtie, holePath: K.circlePath([20, 40], 1.5) }, ppm);
  assert.ok(areaPx(bt) > 0);
  assert.ok(Number.isFinite(D.keyringHoleRingMm({ holeCenterMm: [20, 40], holeRadiusMm: 1.5, outer: bowtie })));
});

test('the mask is rebuilt from the vector, not unioned with the raster body', () => {
  // The +5/-3 prep moves the outline by up to 2 mm, so body pixels outside
  // the vector would be material with no cut line around them.
  const ppm = 10, w = 60 * ppm, h = 60 * ppm;
  const base = new Uint8Array(w * h);
  for (let y = 5 * ppm; y < 55 * ppm; y++) for (let x = 5 * ppm; x < 55 * ppm; x++) base[y * w + x] = 1;
  const out = D.rasterizeKeyring(base, w, h, { outer: rect(20, 20, 40, 40), holePath: K.circlePath([30, 30], 1.5) }, ppm);
  assert.equal(out[10 * w + 10], 0, 'base material outside the cut is dropped');
  const expected = 20 * 20 - Math.abs(K.signedArea(K.circlePath([30, 30], 1.5)));
  assert.ok(Math.abs(areaPx(out) / (ppm * ppm) - expected) / expected < 0.01);
});

test('canvasShiftForKeyring measures the overflow and shiftMaskBy applies it', () => {
  const ppm = 10, w = 60 * ppm, h = 60 * ppm;
  const kr = { outer: rect(-3, -2, 40, 55) };           // 3 mm left, 2 mm above
  const sh = D.canvasShiftForKeyring(kr, w, h, ppm);
  assert.deepEqual(Array.from(sh), [30, 20], 'shift right 3 mm and down 2 mm');
  const shifted = { ...kr, outer: kr.outer.map(p => [p[0] + sh[0] / ppm, p[1] + sh[1] / ppm]) };
  assert.deepEqual(Array.from(D.canvasShiftForKeyring(shifted, w, h, ppm)), [0, 0]);
  assert.deepEqual(Array.from(D.canvasShiftForKeyring(null, w, h, ppm)), [0, 0]);
  // a mask shift moves the pixels and drops what leaves the canvas
  const m = new Uint8Array(w * h);
  m[0] = 1; m[10 * w + 10] = 1;
  const sm = D.shiftMaskBy(m, w, h, 5, 7);
  assert.equal(sm[0], 0, 'the source pixel moved away');
  assert.equal(sm[17 * w + 15], 1, '(10,10) -> (15,17)');
  assert.equal(sm[7 * w + 5], 1, '(0,0) -> (5,7)');
  assert.equal(areaPx(sm), 2, 'nothing is lost inside the canvas');
  // a shift that pushes pixels off the canvas drops them
  const sm2 = D.shiftMaskBy(m, w, h, -5, -7);
  assert.equal(areaPx(sm2), 1);
  assert.equal(sm2[3 * w + 5], 1);
  // unshiftable geometry is an error, never a silently clipped head
  assert.throws(() => D.canvasShiftForKeyring({ outer: rect(-200, 0, 40, 10) }, w, h, ppm), /캔버스/, 'unshiftable head is an error, never a silent clip');
});

test('keyringHoleRingMm reports the material ring around the hole', () => {
  const kr = { holeCenterMm: [0, 0], holeRadiusMm: 1.5, outer: K.circlePath([0, 0], 5.5) };
  assert.ok(Math.abs(D.keyringHoleRingMm(kr) - 4.0) < 0.05, `ring ${D.keyringHoleRingMm(kr)}`);
  // measured 2.49 mm on all 62 corpus images; the guardrail is illupdf's
  // 1 mm minimum cuttable gap
  assert.ok(D.keyringHoleRingMm(kr) > 1.0);
});

test('computeKeyring turns a pixel mask into mm head geometry', () => {
  const ppm = 10, w = 60 * ppm, h = 80 * ppm;
  const mask = new Uint8Array(w * h);
  for (let y = 10 * ppm; y < 70 * ppm; y++) for (let x = 10 * ppm; x < 50 * ppm; x++) mask[y * w + x] = 1;
  const kr = D.computeKeyring(mask, w, h, ppm);
  assert.ok(kr, 'head computed');
  // Symmetric 40x60 body from (10,10) to (50,70) mm. The hole is resolved
  // against the PREPPED outer (body + 2 mm net), so it sits 1.5 mm above
  // y=8 -> y=6.5, i.e. 3.5 mm above the artwork: that is the head room the
  // boss needs, and the reason padY reserves safety + KEYRING_HEAD_ROOM_MM.
  assert.ok(Math.abs(kr.holeCenterMm[0] - 30) < 0.2, `hole x ${kr.holeCenterMm[0]}`);
  assert.ok(Math.abs(kr.holeCenterMm[1] - 6.5) < 0.2, `hole y ${kr.holeCenterMm[1]}`);
  assert.ok(Math.abs(kr.thetaRad) < K.THETA_TOL_RAD);
  assert.equal(kr.iterations, 1);
  // the net prep adds 2 mm all round; the head adds 5.5 mm above the hole
  assert.ok(Math.abs(kr.outerSizeMm[0] - 44) < 0.6, `outer w ${kr.outerSizeMm[0]}`);
  assert.ok(Math.abs(kr.outerSizeMm[1] - 69.5) < 0.8, `outer h ${kr.outerSizeMm[1]}`);
  // the shipped cut geometry is the simplified one, the exact loop is kept
  assert.ok(kr.outerOut.length < kr.outer.length, `${kr.outerOut.length} < ${kr.outer.length}`);
  assert.equal(kr.holeOut.length, 28, 'the hole keeps its exact 28-gon');
  assert.equal(kr.holeVisiblePx, true);
  // simplifyLoop stays inside its tolerance of the exact outer
  const dev = (() => {
    let worst = 0;
    for (const p of kr.outer) {
      let best = Infinity; const L = kr.outerOut;
      for (let i = 0; i < L.length; i++) {
        const a = L[i], b = L[(i + 1) % L.length];
        const vx = b[0] - a[0], vy = b[1] - a[1], l2 = vx * vx + vy * vy;
        const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / l2)) : 0;
        best = Math.min(best, Math.hypot(p[0] - (a[0] + t * vx), p[1] - (a[1] + t * vy)));
      }
      worst = Math.max(worst, best);
    }
    return worst;
  })();
  assert.ok(dev <= 0.1 + 1e-9, `RDP deviation ${dev} exceeds the 0.1 mm tolerance`);
});

test('downward edges rasterize where the vector says, not mirrored', () => {
  // Regression: the scanline fill anchored every edge's x0 at yMin, but on a
  // DOWNWARD edge the lower endpoint is b, so its crossings were mirrored
  // about the edge. On 07.png of the corpus the mask's left flank ramped the
  // wrong way in ~1 mm teeth (up to 57 px / 1.8 mm off its own exact vector),
  // which is what a traced export then shipped as a zigzag cut line.
  // A quad with four slanted edges puts both orientations on both flanks.
  const ppm = 20, w = 70 * ppm, h = 90 * ppm;
  const quad = [[20, 20], [40, 24], [44, 60], [16, 56]];
  const keep = (l, d) => K.keepLargest(K.offsetPaths(l, d, C));
  const bal = K.balance(keep(keep([quad], K.PREP_EXPAND_MM), -K.PREP_SHRINK_MM)[0], C);
  const out = D.rasterizeKeyring(new Uint8Array(w * h), w, h, { outer: bal.outerPath, holePath: bal.holePath }, ppm);

  const crossings = (loop, y) => {
    const xs = [];
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i], b = loop[(i + 1) % loop.length];
      if ((a[1] <= y && y < b[1]) || (b[1] <= y && y < a[1])) {
        xs.push(a[0] + (b[0] - a[0]) * ((y - a[1]) / (b[1] - a[1])));
      }
    }
    return xs.sort((p, q) => p - q);
  };

  let checked = 0;
  for (let yMm = 34; yMm <= 50; yMm += 0.5) {
    const xs = crossings(bal.outerPath, yMm);
    if (xs.length !== 2) continue; // mid-body rows: the two slanted flanks only
    const row = Math.floor(yMm * ppm);
    let left = Infinity, right = -1;
    for (let x = 0; x < w; x++) if (out[row * w + x]) { if (x < left) left = x; right = x; }
    assert.ok(left < right, `row ${row} has material`);
    const wantL = Math.ceil(xs[0] * ppm - 0.5), wantR = Math.floor(xs[1] * ppm - 0.5);
    assert.ok(Math.abs(left - wantL) <= 1, `row ${row}: left ${left} px vs vector ${wantL} px`);
    assert.ok(Math.abs(right - wantR) <= 1, `row ${row}: right ${right} px vs vector ${wantR} px`);
    checked++;
  }
  assert.ok(checked >= 20, `enough mid-body rows checked (${checked})`);
});
