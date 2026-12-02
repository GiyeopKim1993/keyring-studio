'use strict';
/*
 * Boots the real index.html inside jsdom and drives the two regressions:
 *   1. white layer must never leak across batch items
 *   2. a tab click during processBatch must never misroute a result
 */
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const SRC = process.env.STAGE_DIR || require('node:path').join(__dirname, '..');
// The load order is whatever index.html says it is. This harness used to carry
// its own copy of the list, so adding a script meant editing the markup, the
// harness and the deploy file list - and a file missing from the harness list
// does not fail loudly, it simply never loads and some helper is undefined at
// runtime. Reading the markup makes that impossible: there is one list.
const SCRIPT_TAG = /<script[^>]*\ssrc="([^"]+)"[^>]*><\/script>/g;
function scriptOrder(html) {
  const out = [];
  let m;
  while ((m = SCRIPT_TAG.exec(html)) !== null) out.push(m[1]);
  if (!out.length) throw new Error('no <script src> tags found in ' + path.join(SRC, 'index.html'));
  return out;
}

function boot(query = '') {
  const rawHtml = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8');
  // Read the order before stripping the tags: the markup is the only list.
  const order = scriptOrder(rawHtml);
  // jsdom must not fetch the scripts itself (there is no server here); the loop
  // below evaluates the same files in the same order straight from disk, so a
  // file the markup names but the tree lacks fails loudly instead of leaving a
  // helper undefined at runtime.
  const html = rawHtml.replace(/<script[^>]*src="[^"]*"[^>]*><\/script>/g, '');
  // `query` lets a test drive the ?debug=1 / ?vec=0 branches (the app reads
  // location.search), e.g. boot('?debug=1') for the __stages snapshot.
  const url = 'https://localhost/' + (query ? (query[0] === '?' ? query : '?' + query) : '');
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url });
  const { window } = dom;

  // Minimal canvas: enough for the pipeline to run, records what it drew.
  //
  // The mirror transform is simulated instead of ignored. translate() and
  // scale() used to be empty, so a page that flips its artwork produced the
  // same pixels here as one that does not - which is why the mirror could only
  // be "tested" by looking for scale(-1, 1) in the source text. Now a negative
  // x scale flips the rows it draws, so what the pipeline consumes is what the
  // browser would have handed it, and the output can be measured.
  //
  // The transform lives on the context object, not on the canvas, because the
  // app calls getContext('2d') again for every draw: render() must not inherit
  // the mirror that loadFile applied to the preview. Anything that never scales
  // by -1 behaves exactly as it did before.
  window.HTMLCanvasElement.prototype.getContext = function () {
    const c = this;
    const st = { sx: 1, sy: 1 };
    const stack = [];
    // Horizontal flip of RGBA rows; width and height are unchanged.
    const mirrored = (src) => {
      const d = src.__data, w = src.width, h = src.height;
      if (!d || !w || !h) return src;
      const out = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const si = (y * w + x) * 4, di = (y * w + (w - 1 - x)) * 4;
          out[di] = d[si]; out[di + 1] = d[si + 1]; out[di + 2] = d[si + 2]; out[di + 3] = d[si + 3];
        }
      }
      return { width: w, height: h, __data: out, close() {} };
    };
    const placed = (src) => (st.sx < 0 ? mirrored(src) : src);
    return {
      canvas: c,
      fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, globalAlpha: 1,
      globalCompositeOperation: 'source-over', lineCap: 'butt', lineJoin: 'miter', font: '10px sans-serif',
      imageSmoothingEnabled: true, filter: 'none',
      save() { stack.push({ sx: st.sx, sy: st.sy }); },
      restore() { const t = stack.pop(); if (t) { st.sx = t.sx; st.sy = t.sy; } },
      beginPath() {}, closePath() {}, moveTo() {}, lineTo() {},
      bezierCurveTo() {}, quadraticCurveTo() {}, arc() {}, arcTo() {}, rect() {}, ellipse() {},
      fill() {}, stroke() {}, clip() {}, rotate() {},
      translate() {},
      scale(x, y) { st.sx *= (typeof x === 'number' ? x : 1); st.sy *= (typeof y === 'number' ? y : 1); },
      setTransform() {}, resetTransform() { st.sx = 1; st.sy = 1; }, setLineDash() {},
      drawImage(img) {
        if (img && img.__data) c.__drawn = placed(img);
        else if (img && img.__drawn) { c.__drawn = placed(img.__drawn); c.__needResample = true; }
      },
      fillRect() {}, strokeRect() {}, clearRect() {}, putImageData() {}, measureText: () => ({ width: 10 }),
      createLinearGradient: () => ({ addColorStop() {} }),
      getImageData: (x, y, w, h) => {
        const drawn = c.__drawn;
        if (!drawn) return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
        if (drawn.width === w && drawn.height === h) return { width: w, height: h, data: drawn.__data };
        // Nearest-neighbour resample, so a canvas drawn from a smaller canvas
        // still yields usable pixels the way a real browser would.
        const out = new Uint8ClampedArray(w * h * 4);
        for (let y = 0; y < h; y++) {
          const sy = Math.min(drawn.height - 1, Math.floor(y * drawn.height / h));
          for (let x = 0; x < w; x++) {
            const sx = Math.min(drawn.width - 1, Math.floor(x * drawn.width / w));
            const si = (sy * drawn.width + sx) * 4, di = (y * w + x) * 4;
            out[di] = drawn.__data[si]; out[di + 1] = drawn.__data[si + 1];
            out[di + 2] = drawn.__data[si + 2]; out[di + 3] = drawn.__data[si + 3];
          }
        }
        return { width: w, height: h, data: out };
      },
      createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      toDataURL: () => 'data:image/png;base64,AA==',
    };
  };
  window.HTMLCanvasElement.prototype.toBlob = function (cb) {
    cb(new window.Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' }));
  };
  window.HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,AA==';

  // Bitmaps are synthetic: each file encodes its own pixel pattern.
  const bitmaps = new Map();
  window.createImageBitmap = async (blob) => {
    const tag = blob && blob.__tag;
    const spec = bitmaps.get(tag) || { width: 8, height: 8, period: 3, inset: 1 };
    const data = new Uint8ClampedArray(spec.width * spec.height * 4);
    for (let i = 0; i < spec.width * spec.height; i++) {
      const x = i % spec.width, y = (i / spec.width) | 0;
      const inside = x >= spec.inset && y >= spec.inset && x < spec.width - spec.inset && y < spec.height - spec.inset;
      const on = inside && (i % spec.period === 0) ? 255 : 0;
      data[i * 4] = on; data[i * 4 + 1] = on; data[i * 4 + 2] = on; data[i * 4 + 3] = on;
    }
    return { width: spec.width, height: spec.height, close() {}, __data: data, __tag: tag };
  };

  for (const file of order) {
    const code = fs.readFileSync(path.join(SRC, file), 'utf8');
    window.eval(code + '\n//# sourceURL=' + file);
  }
  return { dom, window, bitmaps };
}

function fakeFile(name, tag) {
  const file = new File([new Uint8Array([1, 2, 3])], name, { type: 'image/png' });
  Object.defineProperty(file, '__tag', { value: tag, enumerable: false });
  return file;
}

module.exports = { boot, fakeFile };
