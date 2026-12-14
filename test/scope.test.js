import test from 'node:test';
import assert from 'node:assert/strict';
import { attenuateScope, findMatchingScope, matchesUri, parseScopePattern, scopePattern } from '../src/scope.js';

test('a wildcard scheme segment matches', () => {
  const p = parseScopePattern('hypercycle://*/aim/*/mail/**');
  assert.equal(matchesUri(p, 'hypercycle://node-a/aim/0/mail/envelope'), true);
  assert.equal(matchesUri(p, 'hypercycle://node-b/aim/3/mail/envelope/read'), true);
});

test('a wildcard does not cross a scheme boundary', () => {
  const p = parseScopePattern('hypercycle://*/aim/*/mail/**');
  assert.equal(matchesUri(p, 'mcp://node-a/aim/0/mail/envelope'), false);
});

test('** matches zero segments', () => {
  const p = parseScopePattern('hypercycle://node-a/aim/0/mail/**');
  assert.equal(matchesUri(p, 'hypercycle://node-a/aim/0/mail'), true);
});

test('a single * matches exactly one segment', () => {
  const p = parseScopePattern('hypercycle://node-a/aim/*/mail/envelope');
  assert.equal(matchesUri(p, 'hypercycle://node-a/aim/0/mail/envelope'), true);
  assert.equal(matchesUri(p, 'hypercycle://node-a/aim/0/0/mail/envelope'), false);
});

test('a fragment pins the tool', () => {
  const p = parseScopePattern('mcp://tool/payments#transfer');
  assert.equal(matchesUri(p, 'mcp://tool/payments#transfer'), true);
  assert.equal(matchesUri(p, 'mcp://tool/payments#withdraw'), false);
});

test('a method constraint restricts the pattern', () => {
  const p = parseScopePattern('hypercycle://node-a/aim/*/mail/**#POST');
  assert.equal(p.methods[0], 'POST');
  assert.equal(matchesUri(p, 'hypercycle://node-a/aim/0/mail/x', 'POST'), true);
  assert.equal(matchesUri(p, 'hypercycle://node-a/aim/0/mail/x', 'DELETE'), false);
});

test('scopePattern builds a method-qualified pattern', () => {
  assert.equal(scopePattern('mcp://tool/x', 'post'), 'mcp://tool/x#POST');
  assert.equal(scopePattern('mcp://tool/x', ['POST', 'GET']), 'mcp://tool/x#method=POST,GET');
});

test('findMatchingScope returns the matching pattern', () => {
  const found = findMatchingScope(['mcp://tool/other#x', 'hypercycle://*/aim/*/mail/**'], 'hypercycle://n/aim/0/mail/e');
  assert.equal(found.pattern, 'hypercycle://*/aim/*/mail/**');
});

test('findMatchingScope returns null when nothing matches', () => {
  assert.equal(findMatchingScope(['mcp://tool/other#x'], 'hypercycle://n/aim/0/mail/e'), null);
});

test('attenuateScope keeps only patterns present in the parent', () => {
  const out = attenuateScope(['a', 'b'], ['b', 'c']);
  assert.deepEqual(out, ['b']);
});

test('a malformed pattern is rejected', () => {
  assert.throws(() => parseScopePattern('no-scheme'));
  assert.throws(() => parseScopePattern(''));
});
