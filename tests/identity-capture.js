'use strict';
/*
 * Writes the behaviour fingerprint of the CURRENT tree to
 * tests/golden/identity.json. Run it intentionally, right before a refactor:
 *
 *   node tests/identity-capture.js
 *
 * The golden is committed; tests/refactor-identity.test.js then holds every
 * later tree to it. Never run the capture to make a failing identity test
 * pass — inspect the diff first.
 */
const fs = require('node:fs');
const path = require('node:path');
const { runSession } = require('./identity-session.js');

runSession().then((fp) => {
  const out = path.join(__dirname, 'golden', 'identity.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(fp, null, 1) + '\n');
  console.log('golden written:', out);
}).catch((err) => { console.error(err); process.exit(1); });
