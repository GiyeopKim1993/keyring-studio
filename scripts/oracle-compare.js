'use strict';
/* JS side of the oracle comparison: mirrors scripts/oracle-run.py exactly
 * (area filter -> buildBaseOutline -> 0.1 mm open -> 0.1 mm close ->
 * +5 mm expand -> -3 mm shrink -> balance) in mask-space millimetres, then
 * diffs against the illupdf output.
 *
 * Usage: node scripts/oracle-compare.js /tmp/kr-fixtures.json /tmp/kr-oracle.json
 */
const fs = require('node:fs');
const C = require('../vendor/clipper.js');
const CV = require('../cut-vector.js');
const K = require('../keyring.js');

const TOL_HOLE_MM = 0.02;
const TOL_THETA_RAD = 2e-4;
const TOL_BBOX_MM = 0.03;
const TOL_AREA_MM2 = (area) => Math.max(0.5, area * 0.005);

function offsetKeep(loops, delta) {
  return K.keepLargest(K.offsetPaths(loops, delta, C));
}

function prepare(contours) {
  // area filter >= 2 mm^2 (pipeline.py)
  let paths = contours.filter((l) => Math.abs(K.signedArea(l)) >= 2.0);
  if (!paths.length) throw new Error('no significant outline islands after area filtering');
  let base = paths.length > 1 ? K.buildBaseOutline(paths, C) : paths[0];
  const r = 0.1;
  let op = offsetKeep([base], -r);
  if (op.length) { const op2 = offsetKeep(op, r); if (op2.length) base = op2[0]; }
  let ce = offsetKeep([base], r);
  if (ce.length) { const cs = offsetKeep(ce, -r); if (cs.length) base = cs[0]; }
  const exp = offsetKeep([base], 5.0);
  const outer = offsetKeep(exp, -3.0);
  if (!outer.length) throw new Error('outline layer generation produced an empty result');
  return outer[0];
}

function bboxOf(loop) {
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const [x, y] of loop) {
    if (x < minx) minx = x; if (x > maxx) maxx = x;
    if (y < miny) miny = y; if (y > maxy) maxy = y;
  }
  return [minx, miny, maxx, maxy];
}

function main() {
  const fixtures = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const oracle = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
  let fail = 0;
  const rows = [];
  for (const fx of fixtures) {
    const o = oracle[fx.name];
    if (!o) { console.log(`SKIP ${fx.name}: no oracle entry`); continue; }
    const outer = prepare(fx.contours);
    const r = K.balance(outer, C);
    // pipeline.py: cleanup_tiny_protrusions(0.2 mm) when the long side >= 20 mm
    let finalOuter = r.outerPath;
    const bbRaw = bboxOf(finalOuter);
    if (Math.max(bbRaw[2] - bbRaw[0], bbRaw[3] - bbRaw[1]) >= K.FINAL_CLEANUP_MIN_SIDE_MM) {
      const cleaned = K.cleanupTinyProtrusions([finalOuter], K.FINAL_CLEANUP_OPENING_MM, C);
      if (cleaned.length) finalOuter = cleaned[0];
    }
    const bb = bboxOf(finalOuter);
    const area = Math.abs(K.signedArea(finalOuter));
    const dHole = Math.hypot(r.holeCenter[0] - o.holeMm[0], r.holeCenter[1] - o.holeMm[1]);
    const dTheta = Math.abs(r.theta - o.thetaRad);
    const dBbox = Math.max(...[0, 1, 2, 3].map((i) => Math.abs(bb[i] - o.bboxMm[i])));
    const dArea = Math.abs(area - o.outerAreaMm2);
    const ok = dHole <= TOL_HOLE_MM && dTheta <= TOL_THETA_RAD
      && dBbox <= TOL_BBOX_MM && dArea <= TOL_AREA_MM2(area);
    if (!ok) fail++;
    rows.push({
      fixture: fx.name, ok,
      holeJs: r.holeCenter.map((v) => +v.toFixed(4)), holePy: o.holeMm.map((v) => +v.toFixed(4)),
      dHole: +dHole.toFixed(4), thetaJs: +r.theta.toFixed(6), thetaPy: +o.thetaRad.toFixed(6),
      itersJs: r.iterations, itersPy: o.iterations,
      areaJs: +area.toFixed(2), areaPy: +o.outerAreaMm2.toFixed(2),
      dBbox: +dBbox.toFixed(4), bridgesJs: r.bridges,
    });
  }
  for (const row of rows) console.log((row.ok ? 'PASS' : 'FAIL'), JSON.stringify(row));
  console.log(fail === 0 ? `ORACLE MATCH: ${rows.length}/${rows.length}` : `ORACLE MISMATCH: ${fail}/${rows.length}`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
