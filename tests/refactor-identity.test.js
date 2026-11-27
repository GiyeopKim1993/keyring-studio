'use strict';
/*
 * Behaviour-identity guard for refactors. tests/golden/identity.json is the
 * fingerprint of a known-good tree (see tests/identity-capture.js); replaying
 * the same scripted session must produce exactly the same fingerprint.
 * Markup, comments and dead code may change freely — observable behaviour
 * may not.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runSession } = require('./identity-session.js');

const GOLDEN = path.join(__dirname, 'golden', 'identity.json');

test('the scripted session behaves exactly like the captured golden tree', async () => {
  assert.ok(fs.existsSync(GOLDEN), 'tests/golden/identity.json missing — run `node tests/identity-capture.js` on a known-good tree and commit it');
  const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  const now = await runSession();
  assert.deepEqual(now, golden);
});
