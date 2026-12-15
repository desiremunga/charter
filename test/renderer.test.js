/**
 * Renderer regression guards.
 *
 * These are SOURCE-level checks, not DOM tests: the renderer runs inside an
 * Electron webview, so the honest way to guard it in CI is to assert the
 * invariant in the source and to drive the real DOM in the live verifier
 * (addon/vault/verify-live-ui.mjs).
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

test('the empty-state panel class is the one the CSS defines', () => {
  const css = fs.readFileSync(path.join(rendererDir, 'styles.css'), 'utf8');
  assert.match(css, /\.result-empty\s*\{/, '.result-empty is not styled');
  assert.match(css, /\.result\s*\{/, '.result is not styled');
});
