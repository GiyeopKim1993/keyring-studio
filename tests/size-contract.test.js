'use strict';
/*
 * The size field is the long side of the FINISHED blank, head included — that
 * is the part that gets cut and shipped (index.html says so: "최종 크기 … 긴 변
 * 기준"). Regression for the 2026-11-27 field report: a 65 mm request produced
 * 74.3 mm blanks on every one of a 100-piece batch, because the artwork budget
 * was T−2·offset while the head (+5/−3 reinforcement, neck, boss, hole) is
 * absolute millimetre geometry added on top of that budget.
 *
 * The fix re-runs the pipeline once on a corrected budget. Two things must
 * hold afterwards, and both are asserted here:
 *   1. the cut contour's long side equals the requested size;
 *   2. the head did NOT shrink to get there — hole and boss stay at their
 *      physical millimetre constants. Scaling the finished blank instead would
 *      also satisfy (1) and would silently weaken every hanging hole.
 *
 * Shapes are solid silhouettes rather than the harness's dotted defaults: the
 * portrait one makes the head bind the long side, the wide one makes the width
 * bind, so both branches of the long-side rule are pinned.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, fakeFile } = require('./harness.js');

const settle = (w, ms = 60) => new Promise((r) => w.setTimeout(r, ms));
const TOL_MM = 0.05; // the app's own convergence tolerance

// Solid rounded silhouette with a transparent margin, written straight into the
// bitmap the app decodes (the harness canvas resamples nearest-neighbour, so
// the shape survives the pipeline's own scaling).
function solidBitmap(w, h, inset) {
  const data = new Uint8ClampedArray(w * h * 4);
  const x0 = inset, y0 = inset, x1 = w - inset - 1, y1 = h - inset - 1;
  const r = Math.min(x1 - x0, y1 - y0) * 0.2;
  const inCorner = (x, y) => {
    const cx = x < x0 + r ? x0 + r : (x > x1 - r ? x1 - r : null);
    const cy = y < y0 + r ? y0 + r : (y > y1 - r ? y1 - r : null);
    if (cx === null || cy === null) return true;
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const on = x >= x0 && x <= x1 && y >= y0 && y <= y1 && inCorner(x, y) ? 255 : 0;
      const i = (y * w + x) * 4;
      data[i] = on; data[i + 1] = on; data[i + 2] = on; data[i + 3] = on;
    }
  }
  return data;
}

// Bbox of the exact outer contour, recomputed here from the point list instead
// of trusting the app's own outerSizeMm bookkeeping.
function contourLongSideMm(outer) {
  let lo = [Infinity, Infinity];
  let hi = [-Infinity, -Infinity];
  for (const [x, y] of outer) {
    if (x < lo[0]) lo[0] = x;
    if (y < lo[1]) lo[1] = y;
    if (x > hi[0]) hi[0] = x;
    if (y > hi[1]) hi[1] = y;
  }
  return Math.max(hi[0] - lo[0], hi[1] - lo[1]);
}

async function processShape({ name, w, h, inset, targetHeight }) {
  const { window } = boot();
  const data = solidBitmap(w, h, inset);
  window.createImageBitmap = async () => ({ width: w, height: h, close() {}, __data: data, __tag: name });

  const input = window.document.getElementById('fileInput');
  Object.defineProperty(input, 'files', { value: [fakeFile(name, name)], configurable: true });
  input.dispatchEvent(new window.Event('change'));
  await settle(window, 400);

  const height = window.document.getElementById('heightInput');
  height.value = String(targetHeight);
  height.dispatchEvent(new window.Event('input', { bubbles: true }));
  height.dispatchEvent(new window.Event('change', { bubbles: true }));

  const btn = ['processBtn', 'batchProcessBtn']
    .map((id) => window.document.getElementById(id))
    .find((b) => b && !b.disabled);
  assert.ok(btn, `${name}: a process button is enabled once the file is loaded`);
  btn.dispatchEvent(new window.Event('click'));

  // The pipeline now runs twice (measure the blank, then re-run on the
  // corrected budget), and keyringInfo already exists after the first pass —
  // so wait for the terminal status line, not for geometry to appear.
  const t0 = Date.now();
  for (;;) {
    await settle(window, 25);
    const text = window.document.getElementById('pipelineStatus').textContent;
    if (/처리 완료|화이트 영역이 없습니다|오류|벗어났습니다/.test(text)) break;
    assert.ok(Date.now() - t0 < 40000, `${name}: pipeline finished (last status: ${text})`);
  }

  const status = window.document.getElementById('pipelineStatus').textContent;
  assert.ok(!/실패|오류/.test(status), `${name}: pipeline finished cleanly (status: ${status})`);
  const kr = window.__outline.state.geometry.keyringInfo;
  assert.ok(kr, `${name}: keyring geometry exists (status: ${status})`);
  return { kr, status };
}

for (const [label, shape, targetHeight] of [
  ['portrait, head binds the long side', { name: 'tall.png', w: 300, h: 620, inset: 24 }, 65],
  ['wide, width binds the long side', { name: 'wide.png', w: 620, h: 300, inset: 24 }, 65],
  ['portrait at a small size', { name: 'tall40.png', w: 300, h: 620, inset: 24 }, 40],
  ['near-square at a large size', { name: 'square.png', w: 420, h: 460, inset: 30 }, 100],
  // Big enough for the low-resolution size probe to engage (>=240 px on the
  // constrained axis at 1/3 resolution), so the probe path is contract-held too.
  ['portrait at print resolution (probe path)', { name: 'tall-hires.png', w: 1200, h: 2400, inset: 60 }, 65],
]) {
  test(`the finished blank lands on the requested long side — ${label}`, async () => {
    const { kr } = await processShape({ ...shape, targetHeight });

    const reported = Math.max(kr.outerSizeMm[0], kr.outerSizeMm[1]);
    assert.ok(
      Math.abs(reported - targetHeight) <= TOL_MM,
      `reported long side is ${reported.toFixed(2)} mm, requested ${targetHeight} mm`
    );

    const measured = contourLongSideMm(kr.outer);
    assert.ok(
      Math.abs(measured - targetHeight) <= TOL_MM,
      `the cut contour itself spans ${measured.toFixed(2)} mm, requested ${targetHeight} mm`
    );

    // Landing on the size by shrinking the head would break every hanging
    // hole: the head is physical hardware geometry, not artwork.
    assert.equal(kr.holeRadiusMm, 1.5, 'hole radius stays 1.5 mm');
    assert.equal(kr.bossRadiusMm, 3.5, 'boss radius stays 3.5 mm');
    assert.ok(kr.converged, 'the head balance still converges');
  });
}

for (const [label, shape] of [
  ['portrait artwork', { name: 'rot-tall.png', w: 300, h: 620, inset: 24 }],
  ['wide artwork', { name: 'rot-wide.png', w: 620, h: 300, inset: 24 }],
  ['very wide artwork', { name: 'rot-vwide.png', w: 760, h: 260, inset: 24 }],
]) {
  test(`conversion never rotates: ${label} keeps its own axes`, async () => {
    // Standing rule (2026-11-28): the conversion fits the requested long side
    // but must not rotate the artwork. The long-side rule only picks the
    // SCALE (which of the artwork's own axes binds the budget); the head is
    // added at the artwork's given top. balance() moves the hole along x so
    // the piece hangs level and REPORTS the residual tilt — it never applies
    // a rotation. Lock all of that: the blank's long axis must stay the
    // artwork's long axis, and the hole must sit in the top band of the blank
    // (a 90-degree rotation would put it on a side edge instead).
    const { kr } = await processShape({ ...shape, targetHeight: 65 });
    const [bw, bh] = kr.outerSizeMm;
    const artWide = shape.w > shape.h;
    assert.equal(
      bw > bh, artWide,
      `blank long axis ${bw > bh ? 'width' : 'height'} vs artwork ${artWide ? 'width' : 'height'} (${bw.toFixed(1)} x ${bh.toFixed(1)})`
    );
    const [hx, hy] = kr.holeCenterMm;
    assert.ok(hy < 0.5 * bh, `hole sits in the top half (y=${hy.toFixed(1)} of ${bh.toFixed(1)} mm)`);
    assert.ok(hx > 0.15 * bw && hx < 0.85 * bw, `hole stays off the side edges (x=${hx.toFixed(1)} of ${bw.toFixed(1)} mm)`);
    assert.ok(Math.abs(kr.thetaRad) <= 0.01, `reported hang tilt stays within the balance tolerance (${kr.thetaRad})`);
  });
}
