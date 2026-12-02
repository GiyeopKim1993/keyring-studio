'use strict';
/*
 * Search-option bench (not a test: `node tests/nesting-search-bench.js [trials] [seed]`).
 *
 * Packs the same deterministic jobs with every search setting and reports how
 * often each one changes the SHEET COUNT, in which direction, and what it costs.
 * Sheet count is the only number the operator pays for, so it is the only score.
 *
 * Two size bands, because the settings do not behave the same in both:
 *   small  4-12 pieces  - the whole pool fits the 16 item candidate window, so a
 *                         global order cannot change what a row may choose
 *   big   17-24 pieces  - the window truncates, and order decides what a row sees
 * Bases are not filled here: they cost seconds per sheet and do not influence
 * where artwork lands.
 */
const { boot } = require('./harness.js');

const { packSheets } = boot().window.OutlineNesting;
const OPTS = { sheetWidthMm: 400, sheetHeightMm: 300, marginMm: 1, clearanceMm: 0.25, fillBases: false, baseSizeMm: 35, extraBases: 0 };

const VARIANTS = {
  'size-desc': { order: 'size-desc' },
  'size-asc': { order: 'size-asc' },
  'fast': { beamWidth: 2, candidateLimit: 8 },
  'thorough': { beamWidth: 6, candidateLimit: 40 },
  'absorb': { absorbLastSheet: true },
  'asc+absorb': { order: 'size-asc', absorbLastSheet: true },
};

// Stand-like sizes: 45-190mm wide, 45-285mm tall, on a 400x300 sheet.
const W = [45, 60, 80, 100, 130, 160, 190];
const H = [45, 70, 100, 148, 190, 240, 285];

function rect(name, wMm, hMm) {
  const ppm = 2, w = wMm * ppm, h = hMm * ppm;
  const loop = [[0, 0], [w, 0], [w, h], [0, h]];
  return { name, cutPaths: [loop], whitePaths: [loop], width: w, height: h, pixelsPerMm: ppm, widthMm: wMm, heightMm: hMm };
}

function band(label, trials, seed, sizeOf) {
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const tally = {};
  for (const k of Object.keys(VARIANTS)) tally[k] = { better: 0, worse: 0, same: 0, saved: 0, lost: 0, ms: 0 };
  let baseSheets = 0, baseMs = 0, multi = 0;
  for (let t = 0; t < trials; t++) {
    const n = sizeOf();
    const items = Array.from({ length: n }, (_, i) => rect(`i${i}`, pick(W), pick(H)));
    let t0 = Date.now();
    const b = packSheets(items, OPTS);
    baseMs += Date.now() - t0;
    baseSheets += b.sheets.length;
    if (b.sheets.length > 1) multi++;
    for (const [k, extra] of Object.entries(VARIANTS)) {
      t0 = Date.now();
      const r = packSheets(items, { ...OPTS, ...extra });
      tally[k].ms += Date.now() - t0;
      const d = b.sheets.length - r.sheets.length;
      if (d > 0) { tally[k].better++; tally[k].saved += d; } else if (d < 0) { tally[k].worse++; tally[k].lost -= d; } else tally[k].same++;
    }
  }
  console.log(`\n== ${label}: ${trials} jobs, ${multi} needed more than one sheet, base averaged ${(baseSheets / trials).toFixed(2)} sheets in ${(baseMs / trials).toFixed(0)}ms`);
  for (const [k, v] of Object.entries(tally)) {
    console.log(`   ${k.padEnd(13)} sheets saved ${String(v.saved).padStart(3)} / added ${String(v.lost).padStart(3)}` +
      `   jobs better ${String(v.better).padStart(3)} worse ${String(v.worse).padStart(3)} same ${String(v.same).padStart(3)}` +
      `   time ${(v.ms / Math.max(1, baseMs)).toFixed(2)}x`);
  }
}

const trials = Number(process.argv[2] || 40);
const seed = Number(process.argv[3] || 777);
let s = seed;
const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
band('small jobs (4-12 pieces)', trials, seed, () => 4 + Math.floor(rnd() * 9));
band('big jobs (17-24 pieces)', trials, seed + 1, () => 17 + Math.floor(rnd() * 8));
