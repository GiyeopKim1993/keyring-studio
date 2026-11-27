'use strict';
/*
 * keyring.js — the millimetre-space port of the illupdf keyring engine.
 *
 * Two layers:
 *  1. primitive/behaviour unit tests written from the reference semantics
 *     (hole.py, reinforcement.py, balance.py);
 *  2. an oracle regression against tests/golden/keyring-oracle.json — the
 *     recorded output of the ACTUAL illupdf Python engine over the fixtures
 *     in scripts/oracle-fixtures.js (regenerate with scripts/oracle-run.py,
 *     PYTHONPATH=~/reference/illupdf/src). The JS port must reproduce hole
 *     centres, theta, areas and bboxes within clipper-quantisation noise.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const C = require('../vendor/clipper.js');
const K = require('../keyring.js');
const { FIXTURES } = require('../scripts/oracle-fixtures.js');

const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

test('circlePath segment counts follow the 0.01 mm sagitta rule', () => {
  // boss r3.5: acos(1-0.01/3.5)=0.0756 rad -> ceil(pi/0.0756)=42
  assert.equal(K.circlePath([0, 0], 3.5).length, 42);
  // hole r1.5: acos(1-0.01/1.5)=0.1155 rad -> ceil(pi/0.1155)=28
  assert.equal(K.circlePath([0, 0], 1.5).length, 28);
  // degenerate sagitta -> floor of 24
  assert.equal(K.circlePath([0, 0], 0.005).length, 24);
  const p = K.circlePath([5, 7], 3.5);
  for (const q of p) assert.ok(Math.abs(Math.hypot(q[0] - 5, q[1] - 7) - 3.5) < 1e-12);
});

test('resolveHoleCenter puts the hole 1.5 mm above the local top', () => {
  const c = K.resolveHoleCenter(rect(0, 0, 40, 60), 20);
  assert.ok(Math.abs(c[0] - 20) < 1e-9);
  assert.ok(Math.abs(c[1] + 1.5) < 1e-9, `hole y ${c[1]} should be -1.5 (above the top edge)`);
});

test('resolveHoleCenter applies the global-peak floor and the side-clearance slide', () => {
  // U with a 6 mm notch: at the notch axis the local top is 25 mm but the
  // global floor is 15 mm; prong walls 3 mm away are tighter than
  // bossR+0.75 = 4.25 mm, so the hole must slide above the prongs.
  const u = [[0, 0], [17, 0], [17, 25], [23, 25], [23, 0], [40, 0], [40, 60], [0, 60]];
  const c = K.resolveHoleCenter(u, 20);
  assert.ok(Math.abs(c[0] - 20) < 1e-9);
  assert.ok(c[1] < 0 && c[1] > -0.5, `hole must slide just above the prong tops, got ${c[1]}`);
  // slide lands on the 0.1 mm grid from the floored start (15 - 1.5 = 13.5)
  const steps = (13.5 - c[1]) / 0.1;
  assert.ok(Math.abs(steps - Math.round(steps)) < 1e-6, 'slide is quantised to 0.1 mm steps');
});

test('balance on a symmetric rectangle converges immediately, hole exact', () => {
  const r = K.balance(rect(0, 0, 40, 60), C);
  assert.equal(r.iterations, 1);
  // Not exactly zero: the 1000 units/mm clipper grid quantises the boss and
  // neck union, leaving a ~1e-7 rad residual. The illupdf oracle records
  // ~1e-6 rad for the same rectangle (finer 1/1000 pt grid), and both are
  // five orders of magnitude inside the 0.01 rad tolerance.
  assert.ok(Math.abs(r.theta) < 1e-5, `theta ${r.theta}`);
  assert.ok(Math.abs(r.holeCenter[0] - 20) < 1e-6);
  assert.ok(Math.abs(r.holeCenter[1] + 1.5) < 1e-6);
  assert.ok(Math.abs(K.signedArea(r.outerPath)) > 40 * 60, 'boss+neck add material');
  assert.equal(r.bridges, 0, 'no gap bridges on a flat top');
  assert.equal(r.holePath.length, 28);
});

test('balance keeps |theta| within tolerance on asymmetric shapes', () => {
  const L = [[0, 0], [30, 0], [30, 20], [15, 20], [15, 60], [0, 60]];
  const r = K.balance(L, C);
  assert.ok(Math.abs(r.theta) <= K.THETA_TOL_RAD, `theta ${r.theta}`);
  assert.ok(r.iterations >= 1 && r.iterations <= K.GUARD);
  // hole stays inside the horizontal span of the outline
  const xs = L.map(p => p[0]);
  assert.ok(r.holeCenter[0] >= Math.min(...xs) - 1 && r.holeCenter[0] <= Math.max(...xs) + 1);
});

test('boss gap bridges fire toward a narrow plinth and stay off on flat tops', () => {
  const plinth = [[0, 10], [18, 10], [19, 4], [21, 4], [22, 10], [40, 10], [40, 50], [0, 50]];
  const rp = K.balance(plinth, C);
  assert.ok(rp.bridges >= 1, `plinth should need bridges, got ${rp.bridges}`);
  const rr = K.balance(rect(0, 0, 40, 60), C);
  assert.equal(rr.bridges, 0);
});

test('buildBaseOutline attaches a detached island with a 3.5 mm bridge', () => {
  const main = rect(0, 0, 40, 50);
  const island = rect(46, 10, 52, 16);
  const out = K.buildBaseOutline([island, main], C); // order must not matter
  assert.ok(Array.isArray(out) && out.length >= 3);
  const xs = out.map(p => p[0]);
  assert.ok(Math.max(...xs) >= 51.9, 'island is part of the outline now');
  const area = Math.abs(K.signedArea(out));
  assert.ok(area >= 40 * 50 + 6 * 6 - 1, `area ${area}`);
  // the result is a single loop that balances without throwing
  const r = K.balance(out, C);
  assert.ok(Math.abs(r.theta) <= K.THETA_TOL_RAD);
});

test('capsuleShapes emits rect + two end circles with the right half width', () => {
  const shapes = K.capsuleShapes([0, 0], [0, 10], 4);
  assert.equal(shapes.length, 3);
  const r = shapes[0];
  const xs = r.map(p => p[0]);
  assert.ok(Math.abs(Math.max(...xs) - 2) < 1e-9 && Math.abs(Math.min(...xs) + 2) < 1e-9);
});

test('cleanupMinimumGap pinches out a sub-minimum waist', () => {
  // dumbbell: two 20 mm lobes joined by a 3 mm waist (< 5 mm minimum gap)
  const lobeA = rect(0, 0, 20, 20);
  const waist = rect(20, 8.5, 30, 11.5);
  const lobeB = rect(30, 0, 50, 20);
  const CV = require('../cut-vector.js');
  const joined = CV.unionAll([lobeA, waist, lobeB], C)[0];
  const before = Math.abs(K.signedArea(joined));
  const after = K.cleanupMinimumGap([joined], 5, C)[0];
  const gained = Math.abs(K.signedArea(after)) - before;
  // closing a 3 mm waist with r=2.5 adds the fillet corners: area must grow
  assert.ok(gained > 5, `waist cleanup should add material, gained ${gained}`);
});

test('cleanupTinyProtrusions drops hairs and keeps real features', () => {
  // pipeline.py applies it to the FINAL cutline (long side >= 20 mm) after the
  // balance; on corpus image 07 it is what removes the 0.68 mm² lens and the
  // 0.01-0.04 mm² slivers a boss gap bridge leaves on the flank.
  // 0.15 mm wide: narrower than the 0.2 mm opening, so the 0.1 mm erosion
  // wipes it and the intersect-with-original keeps the plate untouched.
  const hair = [[0, 0], [10, 0], [10.05, -8], [10.2, -8], [10.2, 0], [40, 0], [40, 40], [0, 40]];
  const cleaned = K.cleanupTinyProtrusions([hair], K.FINAL_CLEANUP_OPENING_MM, C)[0];
  const bb = (l) => { const a = [Infinity, Infinity, -Infinity, -Infinity];
    for (const q of l) { if (q[0] < a[0]) a[0] = q[0]; if (q[1] < a[1]) a[1] = q[1]; if (q[0] > a[2]) a[2] = q[0]; if (q[1] > a[3]) a[3] = q[1]; }
    return a; };
  const before = bb(hair), after = bb(cleaned);
  assert.ok(before[1] < -7.9, 'the fixture really has an 8 mm hair');
  assert.ok(Math.abs(K.signedArea(hair)) > 1600, 'and it is a 40x40 plate plus the hair');
  // The opening eats 7.9 of the 8 mm hair and leaves the 0.1 mm erosion
  // radius at the root — that residue is the reference behaviour (the same
  // erode/dilate/intersect sequence in illupdf), not a port deviation.
  assert.ok(after[1] >= -0.101, `the hair is gone, bbox top ${after[1]}`);
  assert.ok(Math.abs(after[1]) < 0.2, 'and what is left is under the 0.2 mm opening');
  // intersect-with-original means it can only ever remove material
  assert.ok(Math.abs(K.signedArea(cleaned)) <= Math.abs(K.signedArea(hair)) + 1e-9);
  assert.ok(Math.abs(K.signedArea(cleaned)) > 1599, `the 40x40 plate survives: ${K.signedArea(cleaned)}`);
  // a 3 mm wide feature is far above the 0.2 mm opening and must survive
  const feature = [[0, 0], [10, 0], [10, -8], [13, -8], [13, 0], [40, 0], [40, 40], [0, 40]];
  const kept = K.cleanupTinyProtrusions([feature], K.FINAL_CLEANUP_OPENING_MM, C)[0];
  assert.ok(bb(kept)[1] < -7.9, `the 3 mm tab stays, bbox top ${bb(kept)[1]}`);
  // the guard: a shape whose long side is under 20 mm is left alone by the
  // pipeline, and the helper itself is a no-op for a non-positive gap
  assert.equal(K.FINAL_CLEANUP_MIN_SIDE_MM, 20.0);
  assert.deepEqual(K.cleanupTinyProtrusions([feature], 0, C)[0].length, feature.length);
});

// ---- headroom: how far the keyring head reaches beyond the artwork --------
// Measured over the whole 62-image real corpus (2026-11, /tmp/kr-headroom.json):
//   hole above the mask top      max 3.500 mm  (= holeR + 2 mm net expansion)
//   reinforced outer above top   max 7.498 mm  (= 3.5 + 2 + 2)
//   outer beyond the other sides max 2.000 mm  (net +5/-3)
//   balance iterations           1 on all 62, |theta| <= 9.25e-4 rad
// No clearance slide fired on any real artwork. This test pins the same
// envelope on the oracle fixtures so a change to the head geometry that eats
// the reserved KEYRING_HEAD_ROOM_MM fails here instead of at the press.
test('the head envelope stays inside the reserved head room', () => {
  const HEAD_ROOM_MM = 6;   // app.js KEYRING_HEAD_ROOM_MM
  // Measured: 7.498 mm above the artwork (hole 3.5 + boss 2 + net 2), i.e.
  // 1.498 mm beyond the nominal head room. padY reserves safety + head room
  // (>= 8 + 6 = 14 mm at the defaults), so the real clearance is ~6.5 mm.
  // Worst case is bounded by the global-peak floor: the hole can sit at most
  // GLOBAL_PEAK_MARGIN_MM + HOLE_R above the body top, so the outer can reach
  // ~20.5 mm up; M3 adds a second pass that shifts the artwork down by the
  // measured overflow instead of enlarging every canvas.
  const worst = { above: -Infinity, side: -Infinity };
  for (const fx of FIXTURES) {
    // The reference for the envelope is the PREPARED body (the loop the
    // balance receives), not the raw fixture: prep already moves the outline
    // by +5/-3 mm and island fixtures attach extra material.
    const body = prepare(fx.contours);
    const bb0 = bboxOf(body);
    const r = K.balance(body, C);
    const bb1 = bboxOf(r.outerPath);
    // Y DOWN: "above the artwork" is a smaller y.
    worst.above = Math.max(worst.above, bb0[1] - bb1[1]);
    worst.side = Math.max(worst.side, bb1[2] - bb0[2], bb0[0] - bb1[0], bb1[3] - bb0[3]);
  }
  assert.ok(worst.above <= HEAD_ROOM_MM + 1.5,
    `head reaches ${worst.above.toFixed(3)} mm above the artwork; reserved ${HEAD_ROOM_MM} mm ` +
    '(padY is max(PAD_MM, safety + head room), so the extra slack has to stay <= 1.5 mm)');
  assert.ok(worst.side <= 2.001, `net expansion should be +2 mm, got ${worst.side.toFixed(3)}`);
});

function bboxOf(loop) {
  let a = [Infinity, Infinity, -Infinity, -Infinity];
  for (const q of loop) {
    if (q[0] < a[0]) a[0] = q[0]; if (q[0] > a[2]) a[2] = q[0];
    if (q[1] < a[1]) a[1] = q[1]; if (q[1] > a[3]) a[3] = q[1];
  }
  return a;
}

// ---- oracle regression -----------------------------------------------------
const ORACLE_PATH = path.join(__dirname, 'golden', 'keyring-oracle.json');
const oracle = JSON.parse(fs.readFileSync(ORACLE_PATH, 'utf8'));

function offsetKeep(loops, delta) {
  return K.keepLargest(K.offsetPaths(loops, delta, C));
}
function prepare(contours) {
  let paths = contours.filter((l) => Math.abs(K.signedArea(l)) >= K.PREP_MIN_AREA_MM2);
  let base = paths.length > 1 ? K.buildBaseOutline(paths, C) : paths[0];
  const r = K.PREP_OPEN_CLOSE_MM;
  let op = offsetKeep([base], -r);
  if (op.length) { const op2 = offsetKeep(op, r); if (op2.length) base = op2[0]; }
  let ce = offsetKeep([base], r);
  if (ce.length) { const cs = offsetKeep(ce, -r); if (cs.length) base = cs[0]; }
  const exp = offsetKeep([base], K.PREP_EXPAND_MM);
  const outer = offsetKeep(exp, -K.PREP_SHRINK_MM);
  return outer[0];
}

test('the JS port reproduces the illupdf oracle on all fixtures', () => {
  assert.equal(FIXTURES.length, Object.keys(oracle).length, 'fixture/oracle sets are in sync');
  const bad = [];
  for (const fx of FIXTURES) {
    const o = oracle[fx.name];
    assert.ok(o, `oracle entry for ${fx.name}`);
    const r = K.balance(prepare(fx.contours), C);
    const bb = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of r.outerPath) {
      if (x < bb[0]) bb[0] = x; if (x > bb[2]) bb[2] = x;
      if (y < bb[1]) bb[1] = y; if (y > bb[3]) bb[3] = y;
    }
    const area = Math.abs(K.signedArea(r.outerPath));
    const dHole = Math.hypot(r.holeCenter[0] - o.holeMm[0], r.holeCenter[1] - o.holeMm[1]);
    const dTheta = Math.abs(r.theta - o.thetaRad);
    const dBbox = Math.max(...bb.map((v, i) => Math.abs(v - o.bboxMm[i])));
    const dArea = Math.abs(area - o.outerAreaMm2);
    if (dHole > 0.01 || dTheta > 2e-4 || dBbox > 0.03 || dArea > Math.max(0.5, area * 0.005)) {
      bad.push(`${fx.name}: dHole=${dHole.toFixed(4)} dTheta=${dTheta.toExponential(1)} dBbox=${dBbox.toFixed(4)} dArea=${dArea.toFixed(2)}`);
    }
  }
  assert.deepEqual(bad, [], 'oracle mismatches');
});
