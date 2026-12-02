'use strict';
/*
 * Static contract between the three front-end files. Refactors tend to leave
 * orphaned markup, listeners for elements that no longer exist, or CSS for
 * classes nothing wears any more. These checks make such leftovers fail the
 * suite instead of rotting silently:
 *
 *   1. every id the scripts look up exists in index.html, exactly once
 *   2. every <label for> points at a real control
 *   3. every class a stylesheet selects is actually worn by markup or added
 *      by script (classes scripts toggle at runtime are an explicit list)
 *   4. every [data-*] attribute a stylesheet selects exists in the markup
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(SRC, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
// The scripts to scan are the ones the page actually loads. This list used to
// be written out by hand, in three copies, so a module was invisible to the
// contract until somebody remembered to add it to all three - shared/imaging.js
// was missing from every one of them.
const SCRIPT_TAG = /<script[^>]*\ssrc="([^"]+)"[^>]*><\/script>/g;
const scripts = [...html.matchAll(SCRIPT_TAG)]
  .map((m) => m[1])
  .filter((f) => f !== 'vendor/clipper.js')   // vendored third-party, not ours to lint
  .map((f) => fs.readFileSync(path.join(SRC, f), 'utf8'));
const js = scripts.join('\n');

// Classes the scripts wear at runtime. Everything the sources spell out is
// extracted just below: classList calls, className assignments, and class
// attributes inside template strings - including the literal parts of a
// `${cond ? 'x' : ''}` expression, which is how the batch rows build `done` and
// the comparison table builds `cmp-row-best`.
//
// This used to be a hand-written list of 35 names, in three copies, and the
// copies had already drifted: mix-nest was never given the nest job list or the
// comparison table names even though that page builds both. Adding a class to a
// template meant editing a test first - the same trap the script list fell into.
//
// What a scan still cannot see is a name that reaches className as a variable:
// setStatus() does els.status.className = 'status-line ' + kind, so 'busy' and
// 'error' only ever appear as call arguments. Those two stay listed, and each
// one has to still appear in the code - an entry that stops matching is the
// remains of a rename, and the last test here says so rather than letting the
// exception quietly widen.
const CONCATENATED_CLASSES = ['busy', 'error'];

const runtimeClasses = new Set(CONCATENATED_CLASSES);
const addClassValue = (value) => {
  if (!value) return;
  const flat = value.replace(/\$\{([^}]*)\}/g,
    (_, expr) => [...expr.matchAll(/['"]([^'"]*)['"]/g)].map((q) => ' ' + q[1] + ' ').join(' '));
  flat.split(/\s+/).filter(Boolean).forEach((c) => runtimeClasses.add(c));
};
for (const m of js.matchAll(/classList\.(?:add|remove|toggle|replace)\(\s*['"]([\w-]+)['"]/g)) runtimeClasses.add(m[1]);
for (const m of js.matchAll(/className\s*=\s*['"`]([^'"`]*)['"`]/g)) addClassValue(m[1]);
for (const m of js.matchAll(/class\s*=\s*(?:\\?"([^"\\]*)\\?"|'([^']*)')/g)) addClassValue(m[1] !== undefined ? m[1] : m[2]);

const htmlIds = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
const htmlClasses = new Set([...html.matchAll(/\sclass="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/).filter(Boolean)));
const htmlAttrs = new Set([...html.matchAll(/\s(data-[a-z-]+)=/g)].map((m) => m[1]));

test('index.html has no duplicate ids', () => {
  const seen = new Map();
  for (const id of htmlIds) seen.set(id, (seen.get(id) || 0) + 1);
  const dupes = [...seen].filter(([, n]) => n > 1).map(([id]) => id);
  assert.deepEqual(dupes, [], `duplicate ids: ${dupes.join(', ')}`);
});

test('every id the scripts reference exists in the markup', () => {
  const wanted = new Set();
  for (const m of js.matchAll(/\$\('([\w-]+)'\)/g)) wanted.add(m[1]);
  for (const m of js.matchAll(/getElementById\('([\w-]+)'\)/g)) wanted.add(m[1]);
  const missing = [...wanted].filter((id) => !htmlIds.includes(id));
  assert.deepEqual(missing, [], `scripts reference missing ids: ${missing.join(', ')}`);
});

test('every label for= points at a real control', () => {
  const missing = [...html.matchAll(/<label[^>]*\sfor="([^"]+)"/g)].map((m) => m[1])
    .filter((id) => !htmlIds.includes(id));
  assert.deepEqual(missing, [], `labels without a target: ${missing.join(', ')}`);
});

test('the stylesheet selects no class the app never wears', () => {
  const dead = [];
  // selector chunks: everything before a '{' that is not an at-rule prelude
  for (const m of css.matchAll(/([^{}@]+)\{/g)) {
    for (const chunk of m[1].split(',')) {
      const classes = [...chunk.matchAll(/\.(-?[a-zA-Z][\w-]*)/g)].map((c) => c[1]);
      for (const c of classes) {
        if (!htmlClasses.has(c) && !runtimeClasses.has(c)) dead.push(c + '  ←  ' + chunk.trim());
      }
      for (const a of chunk.matchAll(/\[(data-[a-z-]+)/g)) {
        if (!htmlAttrs.has(a[1])) dead.push(a[1] + '  ←  ' + chunk.trim());
      }
    }
  }
  assert.deepEqual(dead, [], `dead stylesheet selectors:\n${dead.join('\n')}`);
});

test('the runtime classes a scan cannot see are still spelled in the code', () => {
  assert.ok(runtimeClasses.size >= 10,
    `the scan extracts what the scripts wear at runtime; it found ${runtimeClasses.size}`);
  const stale = CONCATENATED_CLASSES.filter((c) => !new RegExp(`['"\`]${c}['"\`]`).test(js));
  assert.deepEqual(stale, [],
    `listed as worn at runtime, but no script the page loads mentions them: ${stale.join(', ')}`);
});
