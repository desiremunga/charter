
/* ------------------------------------------------------------ new rules */

test('the scope command states the cost of a capped call', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-cli-cost-'));
  try {
    const file = path.join(dir, 'charter.json');
    const issued = run([
      'issue', '--scope', 'mcp://tool/*', '--delegatee', DELEGEE,
      '--max-spend', '100', '--currency', 'USDC', '--out', file,
    ], { CHARTER_ISSUER_KEY: KEY });
    assert.equal(issued.code, 0, issued.stderr);

    // No cost stated: the spend limit cannot be evaluated.
    const noCost = run(['scope', '--file', file, '--resource', 'mcp://tool/x']);
    assert.equal(noCost.code, 1);
    assert.match(noCost.stdout + noCost.stderr, /cost_unknown/);

    // A cost inside the limit is allowed.
    const withCost = run(['scope', '--file', file, '--resource', 'mcp://tool/x', '--cost', '10']);
    assert.equal(withCost.code, 0, withCost.stdout + withCost.stderr);
    assert.match(withCost.stdout, /"allowed": true/);

    // A cost beyond the limit is refused.
    const tooMuch = run(['scope', '--file', file, '--resource', 'mcp://tool/x', '--cost', '1000']);
    assert.equal(tooMuch.code, 1);
    assert.match(tooMuch.stdout + tooMuch.stderr, /budget_violation/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * CLI regressions for the independent security audits.
 *
 * The CLI is the one surface a user can drive directly, and three of the
 * first audit's findings lived there: the revocation set was ignored
 * (fail-open), the revocation file was written in a shape the library
 * could not read, and the kid did not match the signing key.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, '..', 'bin', 'charter.js');

const DELEGEE = 'did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK';

function run(args, env = {}) {
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...args], {
      encoding: 'utf8',
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      code: err.status ?? 1,
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? '',
    };
  }
}

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'charter-cli-'));
}

const KEY = Buffer.alloc(32, 7).toString('base64url');
const OTHER_KEY = Buffer.alloc(32, 9).toString('base64url');

test('CLI: issue with a supplied issuer key produces a usable charter', () => {
  const dir = tmpdir();
  const file = path.join(dir, 'c.json');
  const res = run(['issue', '--scope', 'mcp://tool/*', '--delegatee', DELEGEE, '--out', file], {
    CHARTER_ISSUER_KEY: KEY,
  });
  assert.equal(res.code, 0, res.stderr);
  const charter = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(charter.claims.issuer.did.startsWith('did:key:'), 'the issuer DID must be derived from the supplied key');
  assert.ok(charter.claims.principal.did.startsWith('did:key:'), 'the principal must be set');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('CLI: verify reports a live charter as valid and not revoked', () => {
  const dir = tmpdir();
  const file = path.join(dir, 'c.json');
  run(['issue', '--scope', 'mcp://tool/*', '--delegatee', DELEGEE, '--out', file], { CHARTER_ISSUER_KEY: KEY });
  const res = run(['verify', '--file', file], { CHARTER_ISSUER_KEY: KEY });
  assert.equal(res.code, 0, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.equal(out.valid, true);
  assert.equal(out.revoked, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('CLI: revoke writes a record the library can read back', () => {
  const dir = tmpdir();
  const file = path.join(dir, 'c.json');
  const rev = path.join(dir, 'r.json');
  run(['issue', '--scope', 'mcp://tool/*', '--delegatee', DELEGEE, '--out', file], { CHARTER_ISSUER_KEY: KEY });
  const res = run(['revoke', '--file', file, '--out', rev, '--reason', 'test'], { CHARTER_ISSUER_KEY: KEY });
  assert.equal(res.code, 0, res.stderr);
  const doc = JSON.parse(fs.readFileSync(rev, 'utf8'));
  assert.ok(doc.record, 'the file must carry a record');
  assert.ok(doc.signature, 'the file must carry a signature');
  assert.equal(doc.signature.kid, doc.record.issuer.did, 'the kid and the record must name the same revoker');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('CLI: verify of a revoked charter FAILS', () => {
  const dir = tmpdir();
  const file = path.join(dir, 'c.json');
  const rev = path.join(dir, 'r.json');
  run(['issue', '--scope', 'mcp://tool/*', '--delegatee', DELEGEE, '--out', file], { CHARTER_ISSUER_KEY: KEY });
  run(['revoke', '--file', file, '--out', rev], { CHARTER_ISSUER_KEY: KEY });
  const res = run(['verify', '--file', file, '--revoked', rev], { CHARTER_ISSUER_KEY: KEY });
  assert.notEqual(res.code, 0, 'a revoked charter must not verify as valid');
  assert.match(res.stdout + res.stderr, /revoked/i);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('CLI: an unentitled revoker is refused', () => {
  const dir = tmpdir();
  const file = path.join(dir, 'c.json');
  run(['issue', '--scope', 'mcp://tool/*', '--delegatee', DELEGEE, '--out', file], { CHARTER_ISSUER_KEY: KEY });
  const res = run(['revoke', '--file', file, '--out', path.join(dir, 'x.json')], {
    CHARTER_ISSUER_KEY: OTHER_KEY,
  });
  assert.notEqual(res.code, 0, 'an unentitled revoker must be refused');
  assert.match(res.stdout + res.stderr, /not entitled/i);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('CLI: a generated private key never reaches stdout', () => {
  const res = run(['issue', '--scope', 'mcp://tool/*', '--delegatee', DELEGEE]);
  assert.equal(res.code, 0, res.stderr);
  assert.doesNotMatch(res.stdout, /issuer_key/, 'the key must not be on stdout');
  // stdout must still be pure JSON.
  assert.doesNotThrow(() => JSON.parse(res.stdout));
});
