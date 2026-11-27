/* Keyring head geometry — a millimetre-space port of the illupdf keyring
 * preset (github.com/GiyeopKim1993/Illupdf, converting/engine/keyring/*).
 *
 * Coordinate convention matches cut-vector.js: millimetres, mask space,
 * Y DOWN. illupdf works in points with Y UP; every "top"/"above" test is
 * mirrored here (top = min y, the hole sits at smaller y than the body,
 * the clearance slide moves toward -y). With the y negation the balance
 * angle theta is numerically identical to illupdf's, which the oracle
 * comparison in scripts/oracle-compare.py exploits.
 *
 * Pipeline (per balance iteration):
 *   resolveHoleCenter  — local top at rx, global-peak 15 mm safety floor,
 *                         then slide up in 0.1 mm steps while either side
 *                         clearance is <= bossR + 0.75 mm.
 *   reinforcedOuter     — union(body, boss circle, 8 mm neck capsule from
 *                         the local top anchor to the hole centre, gap
 *                         bridges under the boss), keep the largest loop,
 *                         then a 5 mm minimum-gap closing cleanup.
 *   theta               — atan2(cx_final - rx, cy_final - hole_cy) on the
 *                         composite centroid (outer minus hole); rx is
 *                         updated by bracket bisection until |theta| <=
 *                         0.01 rad, mirroring balance.py.
 */
((root, factory) => {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.Keyring = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  'use strict';
  const CV = (typeof module !== 'undefined' && module.exports)
    ? require('./cut-vector.js')
    : (typeof globalThis !== 'undefined' ? globalThis.CutVector : null);

  // ---- illupdf constants (hole.py / reinforcement.py / balance.py) --------
  const HOLE_R_MM = 1.5;                 // KEYRING_HOLE_RADIUS_MM
  const BOSS_R_MM = 3.5;                 // KEYRING_BOSS_RADIUS_MM
  const NECK_WIDTH_MM = 8.0;             // KEYRING_NECK_WIDTH_MM
  const BOSS_MIN_GAP_MM = 5.0;           // KEYRING_BOSS_MINIMUM_GAP_MM
  const GAP_MIN_DEPTH_MM = 1.0;          // KEYRING_BOSS_GAP_MIN_DEPTH_MM
  const GAP_MIN_SPAN_MM = 1.5;           // KEYRING_BOSS_GAP_MIN_SPAN_MM
  const ISLAND_BRIDGE_MM = 3.5;          // ISLAND_ATTACHMENT_WIDTH_MM
  const MIN_CUTTABLE_GAP_MM = 1.0;       // MINIMUM_CUTTABLE_GAP_MM
  const SIDE_CLEARANCE_MM = 0.75;        // KEYRING_SIDE_CLEARANCE_THRESHOLD_MM
  const SLIDE_STEP_MM = 0.1;             // KEYRING_BOSS_SLIDE_STEP_MM
  const GLOBAL_PEAK_MARGIN_MM = 15.0;    // hole.py safety_margin_pt
  const GUARD = 4096;                    // INTERNAL_ITERATION_GUARD
  const THETA_TOL_RAD = 0.01;            // THETA_TOLERANCE_RAD
  const THETA_IMPROVE_TOL_RAD = 1e-5;    // THETA_IMPROVEMENT_TOLERANCE_RAD
  const BRACKET_TOL_MM = 0.01;           // BRACKET_WIDTH_TOLERANCE_MM
  const RX_STEP_TOL_MM = 0.001;          // RX_RECURRING_STEP_MM
  const CIRCLE_SAGITTA_MM = 0.01;        // CIRCLE_SAGITTA_MM
  // converting/engine/pipeline.py preprocessing for the keyring preset.
  const PREP_MIN_AREA_MM2 = 2.0;         // pieces smaller than this are dropped
  const PREP_OPEN_CLOSE_MM = 0.1;        // morphological open then close
  const PREP_EXPAND_MM = 5.0;            // boss/headroom expansion
  const PREP_SHRINK_MM = 3.0;            // shrink back, leaving +2 mm net
  const EPS_MM = 1e-6;                   // GEOMETRY_EPSILON_PT, in mm

  // ---- clipper offsets -----------------------------------------------------
  // illupdf offsets through pyclipper's PyclipperOffset, whose defaults are
  // miter limit 2 and an arc tolerance of 0.25 clipper units (units are
  // 1/1000 pt there, so ~8.8e-5 mm). cut-vector.js offsets at a 0.01 mm arc
  // tolerance, which is ~100x coarser and moved rounded apexes by 0.02 mm in
  // the oracle run. Keyring geometry offsets at the finer tolerance so the
  // port tracks the reference; the 1000 units/mm grid matches cut-vector.js.
  const OFFSET_SCALE = 1000;             // clipper integer units per mm
  const OFFSET_ARC_TOL_MM = 0.0001;      // matches pyclipper's default
  const OFFSET_MITER_LIMIT = 2;

  function toClip(loop) {
    return loop.map(p => ({ X: Math.round(p[0] * OFFSET_SCALE), Y: Math.round(p[1] * OFFSET_SCALE) }));
  }
  function fromClip(path) { return path.map(p => [p.X / OFFSET_SCALE, p.Y / OFFSET_SCALE]); }

  // Clipper may arrive as an explicit argument (Node tests), as a module
  // global (vendor/clipper.js sets window.ClipperLib / __clipperModule), or
  // not at all — in which case the caller gets a clear error instead of a
  // silent no-op.
  function clipper() {
    const g = (typeof globalThis !== 'undefined') ? globalThis : null;
    return (g && (g.ClipperLib || g.__clipperModule)) || null;
  }
  function requireClipper(C) {
    const lib = C || clipper();
    if (!lib) throw new Error('Clipper not available (load vendor/clipper.js before keyring.js)');
    return lib;
  }

  function offsetPaths(loops, deltaMm, C) {
    C = requireClipper(C);
    const co = new C.ClipperOffset(OFFSET_MITER_LIMIT, OFFSET_ARC_TOL_MM * OFFSET_SCALE);
    for (const l of loops) co.AddPath(toClip(l), C.JoinType.jtRound, C.EndType.etClosedPolygon);
    const out = new C.Paths();
    co.Execute(out, deltaMm * OFFSET_SCALE);
    const paths = out.map(fromClip).map(dedupeConsecutive).filter(l => l.length >= 3);
    return paths;
  }

  function dedupeConsecutive(loop) {
    const out = [];
    for (const p of loop) {
      const q = out[out.length - 1];
      if (!q || q[0] !== p[0] || q[1] !== p[1]) out.push(p);
    }
    if (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
    return out;
  }

  // ---- polygon primitives (geometry/polygons.py) --------------------------
  function signedArea(loop) {
    let a = 0;
    for (let i = 0; i < loop.length; i++) {
      const [x1, y1] = loop[i], [x2, y2] = loop[(i + 1) % loop.length];
      a += x1 * y2 - x2 * y1;
    }
    return a / 2;
  }

  function areaCentroid(loop) {
    const sa = signedArea(loop);
    if (Math.abs(sa) <= EPS_MM) throw new Error('polygon area is too small to calculate a centroid');
    let cx = 0, cy = 0;
    for (let i = 0; i < loop.length; i++) {
      const [x1, y1] = loop[i], [x2, y2] = loop[(i + 1) % loop.length];
      const cross = x1 * y2 - x2 * y1;
      cx += (x1 + x2) * cross;
      cy += (y1 + y2) * cross;
    }
    return { area: Math.abs(sa), centroid: [cx / (6 * sa), cy / (6 * sa)] };
  }

  function circlePath(center, r) {
    if (!(r > 0)) throw new Error('circle radius must be positive');
    const sagitta = CIRCLE_SAGITTA_MM;
    let n;
    if (sagitta <= 0 || sagitta >= r) n = 24;
    else {
      const angle = Math.acos(Math.max(-1, Math.min(1, 1 - sagitta / r)));
      n = Math.max(24, Math.ceil(Math.PI / Math.max(angle, 1e-6)));
    }
    const out = [];
    for (let i = 0; i < n; i++) {
      const t = 2 * Math.PI * i / n;
      out.push([center[0] + r * Math.cos(t), center[1] + r * Math.sin(t)]);
    }
    return out;
  }

  function keepLargest(loops) {
    let best = null, bestA = -1;
    for (const l of loops) {
      if (l.length < 3) continue;
      const a = Math.abs(signedArea(l));
      if (a > bestA) { bestA = a; best = l; }
    }
    return best ? [best] : [];
  }

  function pointDist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }

  // illupdf measures vertex-to-vertex (closest_points_between_paths), not
  // point-to-segment; keep that exact semantics so the oracle matches.
  function closestPointsBetweenPaths(A, B) {
    let best = [A[0], B[0]], bd = pointDist(A[0], B[0]);
    for (const a of A) for (const b of B) {
      const d = pointDist(a, b);
      if (d < bd) { bd = d; best = [a, b]; }
    }
    return best;
  }

  function closestPointsSetToPath(pts, path) {
    let bs = pts[0], bt = path[0], bd = pointDist(pts[0], path[0]);
    for (const s of pts) for (const t of path) {
      const d = pointDist(s, t);
      if (d < bd) { bd = d; bs = s; bt = t; }
    }
    return [bs, bt, bd];
  }

  function polylineLength(pts) {
    let L = 0;
    for (let i = 0; i + 1 < pts.length; i++) L += pointDist(pts[i], pts[i + 1]);
    return L;
  }

  // ---- line intersections (geometry/intersections.py) ---------------------
  function dedupeNumeric(values) {
    const out = [];
    for (const v of values.slice().sort((a, b) => a - b)) {
      if (!out.length || Math.abs(v - out[out.length - 1]) > EPS_MM) out.push(v);
    }
    return out;
  }

  function horizontalIntersections(loop, y) {
    const xs = [];
    for (let i = 0; i < loop.length; i++) {
      const [x1, y1] = loop[i], [x2, y2] = loop[(i + 1) % loop.length];
      if (Math.abs(y1 - y2) <= EPS_MM) {
        if (Math.abs(y - y1) <= EPS_MM) xs.push(x1, x2);
        continue;
      }
      if (y < Math.min(y1, y2) - EPS_MM || y > Math.max(y1, y2) + EPS_MM) continue;
      const t = (y - y1) / (y2 - y1);
      if (t >= -EPS_MM && t <= 1 + EPS_MM) xs.push(x1 + t * (x2 - x1));
    }
    return dedupeNumeric(xs);
  }

  function verticalIntersections(loop, x) {
    const ys = [];
    for (let i = 0; i < loop.length; i++) {
      const [x1, y1] = loop[i], [x2, y2] = loop[(i + 1) % loop.length];
      if (Math.abs(x1 - x2) <= EPS_MM) {
        if (Math.abs(x - x1) <= EPS_MM) ys.push(y1, y2);
        continue;
      }
      if (x < Math.min(x1, x2) - EPS_MM || x > Math.max(x1, x2) + EPS_MM) continue;
      const t = (x - x1) / (x2 - x1);
      if (t >= -EPS_MM && t <= 1 + EPS_MM) ys.push(y1 + t * (y2 - y1));
    }
    return dedupeNumeric(ys);
  }

  // Y DOWN: the topmost crossing is the MINIMUM y (illupdf: max y).
  function topmostY(loop, x) {
    const ys = verticalIntersections(loop, x);
    if (!ys.length) throw new Error('the keyring balance axis does not intersect the outline');
    return Math.min(...ys);
  }

  // ---- hole placement (keyring/hole.py) -----------------------------------
  function sideClearances(loop, center) {
    const xs = horizontalIntersections(loop, center[1]);
    const left = xs.filter(x => x < center[0] - EPS_MM).map(x => center[0] - x);
    const right = xs.filter(x => x > center[0] + EPS_MM).map(x => x - center[0]);
    return [left.length ? Math.min(...left) : null, right.length ? Math.min(...right) : null];
  }

  function sideClearanceTight(loop, center, bossR) {
    const threshold = bossR + SIDE_CLEARANCE_MM;
    const [l, r] = sideClearances(loop, center);
    return (l !== null && l <= threshold) || (r !== null && r <= threshold);
  }

  function resolveHoleCenter(outer, rx, holeR = HOLE_R_MM, bossR = BOSS_R_MM) {
    // 1. local top at rx
    const topY = topmostY(outer, rx);
    // 2. global-peak safety floor: never hang the hole more than 15 mm below
    //    the absolute top of the silhouette (chain interference).
    let gmin = Infinity;
    for (const [, y] of outer) if (y < gmin) gmin = y;
    const effectiveTop = Math.min(topY, gmin + GLOBAL_PEAK_MARGIN_MM);
    // 3. hole sits above the effective top; slide further up (−y) while a
    //    side clearance stays tight.
    const center = [rx, effectiveTop - holeR];
    if (!sideClearanceTight(outer, center, bossR)) return center;
    for (let i = 0; i < GUARD; i++) {
      center[1] -= SLIDE_STEP_MM;
      if (!sideClearanceTight(outer, center, bossR)) return center;
    }
    throw new Error('keyring boss side-clearance adjustment exceeded the internal safety guard');
  }

  // ---- reinforcement (keyring/reinforcement.py) ---------------------------
  function capsuleShapes(a, b, widthMm) {
    if (!(widthMm > 0)) throw new Error('bridge width must be positive');
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len = Math.hypot(dx, dy), half = widthMm / 2;
    if (len <= EPS_MM) return [circlePath(a, half)];
    const ux = dx / len, uy = dy / len, nx = -uy, ny = ux;
    const rect = [
      [a[0] + nx * half, a[1] + ny * half],
      [b[0] + nx * half, b[1] + ny * half],
      [b[0] - nx * half, b[1] - ny * half],
      [a[0] - nx * half, a[1] - ny * half],
    ];
    return [rect, circlePath(a, half), circlePath(b, half)];
  }

  function buildCloseGapRuns(sourcePts, targetPath, threshold) {
    const records = sourcePts.map(s => {
      const [, t, d] = closestPointsSetToPath([s], targetPath);
      return [s, t, d];
    });
    const runs = [];
    let cur = [];
    for (const rec of records) {
      if (rec[2] < threshold) { cur.push(rec); continue; }
      if (cur.length) { runs.push(cur); cur = []; }
    }
    if (cur.length) runs.push(cur);
    return runs;
  }

  function bossGapBridges(outer, bossPath, holeCenter, C) {
    const threshold = BOSS_MIN_GAP_MM, minDepth = GAP_MIN_DEPTH_MM, minSpan = GAP_MIN_SPAN_MM;
    const shapes = [];
    // Y DOWN: the body-side half of the boss is at y >= hole_cy + minDepth.
    const lowerBoss = bossPath.filter(p => p[1] >= holeCenter[1] + minDepth);
    if (!lowerBoss.length) return shapes;
    for (const isLeft of [true, false]) {
      const side = lowerBoss.filter(p => isLeft ? p[0] <= holeCenter[0] : p[0] >= holeCenter[0]);
      if (!side.length) continue;
      const runs = buildCloseGapRuns(side, outer, threshold);
      if (!runs.length) continue;
      let longest = runs[0], longestL = polylineLength(runs[0].map(r => r[0]));
      for (const run of runs.slice(1)) {
        const L = polylineLength(run.map(r => r[0]));
        if (L > longestL) { longest = run; longestL = L; }
      }
      if (longestL < minSpan) continue;
      let best = longest[0];
      for (const rec of longest) if (rec[2] < best[2]) best = rec;
      const [bossPt, bodyPt] = best;
      if (bodyPt[1] < holeCenter[1] + minDepth) continue;
      shapes.push(...capsuleShapes(bodyPt, bossPt, threshold));
    }
    return shapes;
  }

  // Clipper-backed cleanup: offset(+gap/2) then offset(−gap/2), keep largest
  // (clipping.py cleanup_minimum_gap via cut-vector closing()).
  // clipping.py cleanup_minimum_gap: offset(+gap/2) then offset(-gap/2),
  // keep the largest loop. Falls back like the reference when a step empties.
  function cleanupMinimumGap(loops, gapMm, C) {
    if (!(gapMm > 0)) return keepLargest(loops);
    const expanded = offsetPaths(loops, gapMm / 2, C);
    if (!expanded.length) return keepLargest(loops);
    const shrunk = offsetPaths(expanded, -gapMm / 2, C);
    if (!shrunk.length) return keepLargest(expanded);
    return keepLargest(shrunk);
  }

  // geometry/clipping.py cleanup_tiny_protrusions — pipeline.py applies it to
  // the FINAL cutline (after the keyring balance) whenever the outline's long
  // side is >= 20 mm: erode by gap/2, dilate back, intersect with the
  // original (so it only ever removes material, never grows), keep largest.
  // This is what drops the hair spikes the reinforcement can leave where a
  // boss gap bridge meets the flank (0.68 mm² lens + 0.01-0.04 mm² slivers on
  // corpus image 07, which read as extra components and an extra hole).
  const FINAL_CLEANUP_OPENING_MM = 0.2;  // cleanup_tiny_protrusions(opening_gap_mm=0.2)
  const FINAL_CLEANUP_MIN_SIDE_MM = 20.0; // pipeline.py long-side guard

  function cleanupTinyProtrusions(loops, openingGapMm, C) {
    C = requireClipper(C);
    const original = loops.slice();
    if (!(openingGapMm > 0)) return keepLargest(original);
    const r = openingGapMm / 2;
    const eroded = offsetPaths(original, -r, C);
    if (!eroded.length) return keepLargest(original);
    const opened = offsetPaths(eroded, r, C);
    if (!opened.length) return keepLargest(original);
    const intersected = CV.intersect(original, opened, C);
    if (!intersected.length) return keepLargest(opened);
    return keepLargest(intersected);
  }

  function attachIslandToOutline(mainPath, islandPath, bridgeWidthMm, C) {
    const [mainAnchor, islandAnchor] = closestPointsBetweenPaths(mainPath, islandPath);
    const bridges = capsuleShapes(mainAnchor, islandAnchor, bridgeWidthMm);
    const unified = CV.unionAll([mainPath, islandPath, ...bridges], C);
    if (!unified.length) throw new Error('island attachment produced an empty outline');
    const cleaned = cleanupMinimumGap(unified, MIN_CUTTABLE_GAP_MM, C);
    if (!cleaned.length) throw new Error('island cleanup produced an empty outline');
    return cleaned[0];
  }

  function buildBaseOutline(contours, C) {
    C = requireClipper(C);
    if (!contours.length) throw new Error('base outline generation did not receive any contours');
    const ordered = contours.slice().sort((a, b) => Math.abs(signedArea(b)) - Math.abs(signedArea(a)));
    let combined = ordered[0];
    for (const island of ordered.slice(1)) {
      combined = attachIslandToOutline(combined, island, ISLAND_BRIDGE_MM, C);
    }
    return combined;
  }

  function reinforcedOuter(outer, holeCenter, C, bossR = BOSS_R_MM) {
    const boss = circlePath(holeCenter, bossR);
    const anchorY = topmostY(outer, holeCenter[0]);
    const neck = capsuleShapes([holeCenter[0], anchorY], holeCenter, NECK_WIDTH_MM);
    const bridges = bossGapBridges(outer, boss, holeCenter, C);
    const union = keepLargest(CV.unionAll([outer, boss, ...neck, ...bridges], C));
    if (!union.length) throw new Error('keyring boss reinforcement produced an empty outline');
    const cleaned = cleanupMinimumGap(union, Math.max(MIN_CUTTABLE_GAP_MM, BOSS_MIN_GAP_MM), C);
    if (!cleaned.length) throw new Error('keyring minimum-gap cleanup produced an empty outline');
    return { outer: cleaned[0], boss, bridges };
  }

  // ---- hanging balance (keyring/balance.py) -------------------------------
  function balance(outerIn, C) {
    C = requireClipper(C);
    const outer0 = outerIn;
    const holeR = HOLE_R_MM, bossR = BOSS_R_MM;
    const baseCentroid = areaCentroid(outer0).centroid;
    let rx = baseCentroid[0];
    let prev = null, bracketLow = null, bracketHigh = null, best = null;
    const seen = new Map();
    let iteration = 0;
    while (true) {
      iteration += 1;
      if (iteration > GUARD) throw new Error('keyring balancing did not converge before the internal safety guard');
      const holeCenter = resolveHoleCenter(outer0, rx, holeR, bossR);
      const holePath = circlePath(holeCenter, holeR);
      const rein = reinforcedOuter(outer0, holeCenter, C, bossR);
      const outerPath = rein.outer;
      const { area: outerArea, centroid: outerCentroid } = areaCentroid(outerPath);
      const holeArea = Math.PI * holeR * holeR;
      const finalArea = outerArea - holeArea;
      if (finalArea <= EPS_MM) throw new Error('keyring balancing produced a non-positive final area');
      const cxF = (outerArea * outerCentroid[0] - holeArea * holeCenter[0]) / finalArea;
      const cyF = (outerArea * outerCentroid[1] - holeArea * holeCenter[1]) / finalArea;
      const errorX = cxF - rx;
      // Y DOWN: the hole hangs ABOVE the centroid, so the arm is cy_final −
      // hole_cy (illupdf y-up: hole_cy − cy_final); numerically identical
      // under the y negation.
      const theta = Math.atan2(errorX, Math.max(EPS_MM, cyF - holeCenter[1]));
      const cand = {
        rx, errorX, theta, outerPath, holePath, bossPath: rein.boss,
        holeCenter, centroid: [cxF, cyF], bridges: rein.bridges.length / 3,
      };
      if (best === null || Math.abs(cand.theta) < Math.abs(best.theta)) best = cand;
      if (prev !== null && prev.errorX * cand.errorX < 0) {
        const pair = [prev, cand].sort((a, b) => a.rx - b.rx);
        bracketLow = pair[0]; bracketHigh = pair[1];
      } else if (bracketLow !== null && bracketHigh !== null) {
        if (cand.errorX * bracketLow.errorX > 0) bracketLow = cand;
        else if (cand.errorX * bracketHigh.errorX > 0) bracketHigh = cand;
      }
      if (Math.abs(cand.theta) <= THETA_TOL_RAD) return result(best, iteration);
      const q = Math.round(cand.rx * 1000) / 1000;
      const prevTheta = seen.get(q);
      const absTheta = Math.abs(cand.theta);
      if (prevTheta !== undefined && prevTheta - absTheta <= THETA_IMPROVE_TOL_RAD) return result(best, iteration);
      seen.set(q, prevTheta === undefined ? absTheta : Math.min(prevTheta, absTheta));
      let nextRx;
      if (bracketLow !== null && bracketHigh !== null) {
        if (Math.abs(bracketHigh.rx - bracketLow.rx) <= BRACKET_TOL_MM) return result(best, iteration);
        nextRx = (bracketLow.rx + bracketHigh.rx) / 2;
      } else {
        nextRx = (cand.rx + cand.centroid[0]) / 2;
      }
      if (Math.abs(nextRx - cand.rx) <= RX_STEP_TOL_MM) return result(best, iteration);
      prev = cand;
      rx = nextRx;
    }
  }

  function result(cand, iterations) {
    return {
      outerPath: cand.outerPath, holePath: cand.holePath, bossPath: cand.bossPath,
      holeCenter: cand.holeCenter, centroid: cand.centroid,
      theta: cand.theta, iterations, bridges: cand.bridges,
    };
  }

  return {
    HOLE_R_MM, BOSS_R_MM, NECK_WIDTH_MM, BOSS_MIN_GAP_MM, GAP_MIN_DEPTH_MM, GAP_MIN_SPAN_MM,
    ISLAND_BRIDGE_MM, MIN_CUTTABLE_GAP_MM, SIDE_CLEARANCE_MM, SLIDE_STEP_MM,
    GLOBAL_PEAK_MARGIN_MM, GUARD, THETA_TOL_RAD, BRACKET_TOL_MM, RX_STEP_TOL_MM, EPS_MM,
    CIRCLE_SAGITTA_MM, PREP_MIN_AREA_MM2, PREP_OPEN_CLOSE_MM, PREP_EXPAND_MM, PREP_SHRINK_MM,
    clipper,
    signedArea, areaCentroid, circlePath, keepLargest, pointDist,
    offsetPaths, dedupeConsecutive, OFFSET_SCALE, OFFSET_ARC_TOL_MM,
    closestPointsBetweenPaths, closestPointsSetToPath, polylineLength,
    horizontalIntersections, verticalIntersections, topmostY,
    sideClearances, sideClearanceTight, resolveHoleCenter,
    capsuleShapes, buildCloseGapRuns, bossGapBridges, cleanupMinimumGap,
    attachIslandToOutline, buildBaseOutline, reinforcedOuter, balance,
    cleanupTinyProtrusions, FINAL_CLEANUP_OPENING_MM, FINAL_CLEANUP_MIN_SIDE_MM,
  };
});
