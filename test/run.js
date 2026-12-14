#!/usr/bin/env node
/**
 * Portable test runner.
 *
 * `node --test "test/*.test.js"` only works from Node 21 onwards — Node 20
 * treats the quoted glob as a literal path and fails with
 * "Could not find '.../test/*.test.js'". Passing an explicit FILE works on
 * every supported version, so this runner discovers the test files itself
 * and runs each one in its own node process.
 *
 * Usage:  node test/run.js [file ...]
 */

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

const explicit = process.argv.slice(2);
const files = explicit.length
  ? explicit.map((f) => path.resolve(process.cwd(), f))
  : readdirSync(here)
      .filter((f) => f.endsWith('.test.js'))
      .sort()
      .map((f) => path.join(here, f));

if (files.length === 0) {
  process.stderr.write('no test files found\n');
  process.exit(1);
}

let failed = 0;
let passed = 0;

for (const file of files) {
  const rel = path.relative(process.cwd(), file);
  const res = spawnSync(process.execPath, ['--test', file], { stdio: 'inherit' });
  if (res.status === 0) {
    passed++;
  } else {
    failed++;
    process.stderr.write(`\n  FAILED: ${rel}\n`);
  }
}

process.stdout.write(`\n${passed} test file(s) passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
