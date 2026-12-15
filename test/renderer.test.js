/**
 * Renderer regression guards.
 *
 * These are SOURCE-level checks, not DOM tests: the renderer runs inside an
 * Electron webview, so the honest way to guard it in CI is to assert the
 * invariant in the source and to drive the real DOM in the live verifier
 * (addon/vault/verify-live-ui.mjs).
 *
 * D39: the charter pickers defaulted to the first entry in an append-only
 * ledger. After a few hours of use that first entry is a grant that expired
 * or was revoked long ago, so the Verify and Simulate panels opened on a
 * charter whose only possible verdict is "refused". The pickers must default
 * to the newest LIVE charter, and the live verifier must select the charter
 * it just issued rather than the first one whose scope looks right.
 *
 * D37: the result panels carry class "result-empty" while they are empty.
 * The verdict renderer used to assign innerHTML without clearing that
 * class, so a rendered verdict stayed styled as an empty placeholder and
 * the panel still reported itself as empty. Every result panel must now go
 * through setResult(), which clears the class first.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const rendererDir = path.join(here, '..', 'addon', 'mosaic-addon', 'charter', 'renderer');
const appJs = fs.readFileSync(path.join(rendererDir, 'app.js'), 'utf8');

const PANELS = ['issue-result', 'verify-result', 'simulate-result'];

test('D37: a helper exists that clears the empty-state class', () => {
  assert.match(appJs, /function setResult\s*\(/, 'setResult() helper is missing');
  assert.match(appJs, /el\.className\s*=\s*'result'/, 'setResult() must reset the panel class');
});

test('D37: no result panel assigns innerHTML directly', () => {
  for (const panel of PANELS) {
    const direct = new RegExp(`\\$\('${panel}'\)\.innerHTML`);
    assert.equal(direct.test(appJs), false, `${panel} still assigns innerHTML directly`);
  }
});

test('D37: every result panel renders through the helper', () => {
  for (const panel of PANELS) {
    assert.ok(appJs.includes(`setResult('${panel}',`), `${panel} does not use setResult()`);
  }
});

test('the renderer sends the cost currency the spend rule requires', () => {
  assert.match(appJs, /costCurrency/, 'the renderer must send costCurrency');
  assert.match(appJs, /s-currency/, 'the renderer must read the currency field');
});

test('the renderer never blocks the webview with window.prompt', () => {
  // Comments may mention window.prompt while explaining why it is banned;
  // only a real call counts.
  const code = appJs
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  assert.equal(/window\.prompt\s*\(/.test(code), false, 'window.prompt blocks the webview');
});

test('D39: the charter pickers default to the newest live charter', () => {
  // The ledger is append-only, so the first entries go stale. Selecting one
  // of them by default hands the operator a verdict that can only be
  // "refused", which looks like a product fault.
  assert.match(appJs, /status\s*===\s*'active'/, 'the picker does not filter for live charters');
  assert.match(appJs, /expiresAt\s*>\s*a\.expiresAt/, 'the picker does not pick the newest live charter');
  assert.match(appJs, /node\.value\s*=\s*newest\.delegationId/, 'the picker does not select the newest live charter');
});

test('D39: the live verifier selects the charter it just issued', () => {
  // Matching the picker on the scope alone finds every charter this gate
  // has ever issued, and the oldest ones have expired - so the gate tested
  // a dead grant and reported a fault that was not there.
  const verifier = fs.readFileSync(
    path.join(here, '..', 'addon', 'vault', 'verify-live-ui.mjs'), 'utf8');
  assert.match(verifier, /issuedId/, 'the verifier does not capture the issued delegation id');
  assert.match(verifier, /o\.v\s*===\s*\$\{JSON\.stringify\(issuedId\)\}/,
    'the verifier does not select the charter it issued');
  assert.match(verifier, /expired\|revoked/i,
    'the verifier does not check that the charter it issued is still live');
});

test('the empty-state panel class is the one the CSS defines', () => {
  const css = fs.readFileSync(path.join(rendererDir, 'styles.css'), 'utf8');
  assert.match(css, /\.result-empty\s*\{/, '.result-empty is not styled');
  assert.match(css, /\.result\s*\{/, '.result is not styled');
});
