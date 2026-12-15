/**
 * Single-instance lock regression suite.
 *
 * Run: node service/lock.test.mjs
 *
 * The failure this guards against is not theoretical. Two orphan Charter
 * services were found running on ports 4521 and 4522 while the real one held
 * 4520 - each with its own issuer key and its own copy of the policy code,
 * invisible to every check because every check talked to 4520. This suite
 * pins the behaviour that makes that state impossible to reach silently.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { acquireStoreLock, pidAlive, describeStoreLock } from './lib/lock.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

let passed = 0;
let failed = 0;
const failures = [];

function check(name, condition, detail = '') {
  if (condition) {
    passed++;
    console.log(`  ok  ${name}`);
  } else {
    failed++;
    failures.push(`${name}${detail ? ` - ${detail}` : ''}`);
    console.log(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`);
  }
}

function tmpDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `charter-lock-${label}-`));
}

function writeLock(dir, payload) {
  fs.writeFileSync(path.join(dir, 'service.lock.json'), JSON.stringify(payload, null, 2));
}

console.log('charter service lock');

/* ------------------------------------------------------------------ */
console.log('\n pid liveness');

check('this process is alive', pidAlive(process.pid) === true);
check('pid 0 is not a process', pidAlive(0) === false);
check('negative pid is not a process', pidAlive(-1) === false);
check('non-integer pid is not a process', pidAlive('123') === false);
check('a very high pid is not alive', pidAlive(999999) === false);
check('null pid is not a process', pidAlive(null) === false);

/* ------------------------------------------------------------------ */
console.log('\n acquiring a free store');

{
  const dir = tmpDir('free');
  const res = acquireStoreLock(dir, { port: 4520, issuerDid: 'did:key:zTest' });
  check('acquires an unheld store', res.ok === true);
  check('lock file is written', fs.existsSync(path.join(dir, 'service.lock.json')));
  check('lock records this pid', res.holder.pid === process.pid);
  check('lock records the port', res.holder.port === 4520);
  check('lock records the issuer', res.holder.issuerDid === 'did:key:zTest');
  check('describeStoreLock sees it', describeStoreLock(dir)?.pid === process.pid);
  check('describeStoreLock reports alive', describeStoreLock(dir)?.alive === true);

  res.release();
  check('release removes the lock', !fs.existsSync(path.join(dir, 'service.lock.json')));

  // Releasing twice must not throw.
  let releasedTwice = true;
  try {
    res.release();
    res.release();
  } catch {
    releasedTwice = false;
  }
  check('release is idempotent', releasedTwice);
  fs.rmSync(dir, { recursive: true, force: true });
}

/* ------------------------------------------------------------------ */
console.log('\n refusing a store held by a live process');

{
  const dir = tmpDir('held');

  // The holder must be a FOREIGN live process. `acquireStoreLock`
  // deliberately exempts our own pid, so using process.pid here would
  // exercise the re-acquire path instead of the contended path.
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
    stdio: 'ignore',
  });
  try {
    // Give the child a moment to actually exist.
    await new Promise((r) => setTimeout(r, 300));
    check('helper process is alive', pidAlive(child.pid) === true);

    writeLock(dir, {
      pid: child.pid,
      port: 4520,
      issuerDid: 'did:key:zHolder',
      startedAt: new Date().toISOString(),
    });

    const res = acquireStoreLock(dir, { port: 4521, issuerDid: 'did:key:zOther' });
    check('refuses a store held by a live pid', res.ok === false);
    check('reports the holder pid', res.holder?.pid === child.pid);
    check('reason names the holder pid', new RegExp(`pid ${child.pid}`).test(res.reason || ''));
    check('reason names the port', /4520/.test(res.reason || ''));
    check('reason names the issuer', /did:key:zHolder/.test(res.reason || ''));
    check('does not overwrite the held lock', describeStoreLock(dir)?.pid === child.pid);
  } finally {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* ------------------------------------------------------------------ */
console.log('\n taking over a stale store');

{
  const dir = tmpDir('stale');
  writeLock(dir, {
    pid: 999999,
    port: 4520,
    issuerDid: 'did:key:zStale',
    startedAt: '2020-01-01T00:00:00.000Z',
  });
  const res = acquireStoreLock(dir, { port: 4521, issuerDid: 'did:key:zFresh' });
  check('takes over a store whose pid is gone', res.ok === true);
  check('records this pid after takeover', res.holder.pid === process.pid);
  fs.rmSync(dir, { recursive: true, force: true });
}

/* ------------------------------------------------------------------ */
console.log('\n tolerating a corrupt lock file');

{
  const dir = tmpDir('corrupt');
  fs.writeFileSync(path.join(dir, 'service.lock.json'), '{ this is not json');
  const res = acquireStoreLock(dir, { port: 4520, issuerDid: 'did:key:zFresh' });
  check('treats an unreadable lock as stale', res.ok === true);
  fs.rmSync(dir, { recursive: true, force: true });
}

{
  const dir = tmpDir('empty');
  // No lock file at all - the normal first-run case.
  const res = acquireStoreLock(dir, { port: 4520, issuerDid: 'did:key:zFresh' });
  check('first run acquires cleanly', res.ok === true);
  res.release();
  fs.rmSync(dir, { recursive: true, force: true });
}

/* ------------------------------------------------------------------ */
console.log(`\n${passed} passed, ${failed} failed`);

if (failed > 0) {
  console.error('\nfailures:');
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
