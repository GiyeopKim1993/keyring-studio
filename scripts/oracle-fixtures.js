'use strict';
/* Oracle fixtures for the keyring port: raw silhouette loops in MILLIMETRES,
 * mask space (Y DOWN), exactly the coordinate system keyring.js works in.
 * scripts/oracle-run.py negates y (mm) to feed illupdf its native y-up pt
 * space; scripts/oracle-compare.js runs the JS side and diffs the results.
 */
const FIXTURES = [
  { name: 'rect-40x60', contours: [[[0, 0], [40, 0], [40, 60], [0, 60]]] },
  { name: 'rect-60x40-wide', contours: [[[0, 0], [60, 0], [60, 40], [0, 40]]] },
  {
    name: 'circle-r25-24gon',
    contours: [Array.from({ length: 24 }, (_, i) => {
      const t = 2 * Math.PI * i / 24;
      return [+(30 + 25 * Math.cos(t)).toFixed(6), +(30 + 25 * Math.sin(t)).toFixed(6)];
    })],
  },
  { name: 'L-shape', contours: [[[0, 0], [30, 0], [30, 20], [15, 20], [15, 60], [0, 60]]] },
  { name: 'T-shape', contours: [[[0, 0], [60, 0], [60, 15], [37, 15], [37, 60], [23, 60], [23, 15], [0, 15]]] },
  { name: 'triangle-apex-up', contours: [[[30, 0], [60, 60], [0, 60]]] },
  // U with a 6 mm notch between two prongs: exercises the global-peak floor
  // (notch bottom at 25 mm, floor at 15 mm) AND the side-clearance slide
  // (prong walls 3 mm from the axis < bossR + 0.75).
  { name: 'U-notch-6', contours: [[[0, 0], [17, 0], [17, 25], [23, 25], [23, 0], [40, 0], [40, 60], [0, 60]]] },
  // Main body plus a detached island 6 mm to the right: island attachment.
  {
    name: 'rect-with-island',
    contours: [
      [[0, 0], [40, 0], [40, 50], [0, 50]],
      [[46, 10], [52, 10], [52, 16], [46, 16]],
    ],
  },
  { name: 'trapezoid-lean', contours: [[[15, 0], [40, 0], [50, 50], [0, 50]]] },
  // Narrow plinth on a wide body: the boss straddles the plinth, so the
  // lower boss half comes within 5 mm of the shoulders -> gap bridges.
  { name: 'plinth-bridge', contours: [[[0, 10], [18, 10], [19, 4], [21, 4], [22, 10], [40, 10], [40, 50], [0, 50]]] },
  // Asymmetric head interactions: the reinforcement/cleanup adds material
  // OFF the starting axis, so the balance must iterate (and bracket).
  // Plinth right of the centroid: the 5 mm closing fills the plinth flanks
  // asymmetrically about rx and drags the composite centroid right.
  { name: 'asym-plinth-right', contours: [[[0, 10], [44, 10], [45, 4], [47, 4], [48, 10], [60, 10], [60, 50], [0, 50]]] },
  // Narrow plinth left of the centroid: only the LEFT boss flank comes
  // within 5 mm, so a single one-sided gap bridge fires each iteration.
  { name: 'side-plinth-left', contours: [[[0, 10], [24, 10], [25, 4], [27, 4], [28, 10], [60, 10], [60, 50], [0, 50]]] },
  // Notch whose centre sits right of the centroid: the global-peak floor and
  // the side-clearance slide act on an off-centre axis.
  { name: 'offcentre-notch', contours: [[[0, 0], [32, 0], [32, 22], [38, 22], [38, 0], [55, 0], [55, 55], [0, 55]]] },
  // Comb with teeth only on the LEFT: the 5 mm closing merges the 4 mm tooth
  // gaps (asymmetric mass) and the boss bridges to the last tooth, so the
  // composite centroid moves off rx and the balance must iterate/bracket.
  { name: 'comb-teeth-left', contours: [[[0, 20], [2, 20], [2, 10], [6, 10], [6, 20], [10, 20], [10, 10], [14, 10], [14, 20], [18, 20], [18, 10], [22, 10], [22, 20], [60, 20], [60, 50], [0, 50]]] },
  { name: 'comb-teeth-right', contours: [[[0, 20], [38, 20], [38, 10], [42, 10], [42, 20], [46, 20], [46, 10], [50, 10], [50, 20], [54, 20], [54, 10], [58, 10], [58, 20], [60, 20], [60, 50], [0, 50]]] },
  // V valley with UNEQUAL shoulders: the hole hangs over the valley on the
  // global-peak floor, the boss bridges to the near left shoulder only, and
  // the 5 mm cleanup fills the neck corners asymmetrically -> the composite
  // centroid walks off rx and the balance must iterate.
  { name: 'v-valley-asym', contours: [[[0, 0], [18, 0], [18, 26], [30, 32], [40, 12], [52, 12], [52, 60], [0, 60]]] },
  // Small body + off-centre plinth: the hole slides up the plinth flank, the
  // head hardware adds asymmetric mass on a SHORT lever arm, and the balance
  // has to walk rx (and bracket) instead of converging on the centroid.
  { name: 'small-body-plinth-right', contours: [[[0, 10], [16, 10], [16, 4], [18, 4], [18, 10], [24, 10], [24, 24], [0, 24]]] },
  // Wedge with a sloped top: the 5 mm cleanup fillets the boss/slope corner
  // on the downhill side only, so the composite centroid walks off rx and
  // the balance iterates on a short lever arm.
  { name: 'slope-wedge', contours: [[[0, 0], [60, 4], [60, 12], [0, 8]]] },
  // Floating head over a valley with UNEQUAL shoulder distances (left ~3 mm,
  // right ~8 mm after prep): only the left shoulder gets a gap bridge, so a
  // one-sided capsule hangs off the boss on a short arm -> rx must walk.
  { name: 'one-side-bridge', contours: [[[0, 0], [17, 0], [17, 26], [28, 31], [36, 14], [48, 14], [48, 60], [0, 60]]] },
];

if (require.main === module) process.stdout.write(JSON.stringify(FIXTURES, null, 1) + '\n');
module.exports = { FIXTURES };
