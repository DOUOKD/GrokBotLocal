'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const testsDir = path.resolve(__dirname, '..', 'tests');
const files = fs
  .readdirSync(testsDir)
  .filter((name) => name.endsWith('.cjs'))
  .sort();

let pass = 0;
let fail = 0;

for (const name of files) {
  const full = path.join(testsDir, name);
  const res = spawnSync(process.execPath, [full], { stdio: 'pipe', encoding: 'utf8' });
  if (res.status === 0) {
    pass += 1;
    console.log(`PASS: ${name}`);
  } else {
    fail += 1;
    console.error(`FAIL: ${name} (exit=${res.status})`);
    const detail = ((res.stderr || '') + '\n' + (res.stdout || '')).trim().split(/\r?\n/).slice(-10).join('\n');
    if (detail) console.error(detail);
  }
}

console.log(`ALL_TESTS: PASS=${pass} FAIL=${fail} TOTAL=${files.length}`);
process.exit(fail > 0 ? 1 : 0);
