import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson } from '../src/canonical.js';

test('canonical json sorts object keys', () => {
  assert.equal(canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
  assert.equal(canonicalJson({ z: { y: 1, x: 2 } }), '{"z":{"x":2,"y":1}}');
});

test('canonical json is stable regardless of insertion order', () => {
  const a = { scope: ['x'], expiresAt: 2, issuedAt: 1 };
  const b = { issuedAt: 1, expiresAt: 2, scope: ['x'] };
  assert.equal(canonicalJson(a), canonicalJson(b));
});

test('canonical json preserves array order', () => {
  assert.equal(canonicalJson(['b', 'a']), '["b","a"]');
});

test('canonical json drops undefined object members', () => {
  assert.equal(canonicalJson({ a: 1, b: undefined }), '{"a":1}');
});

test('canonical json normalises -0 to 0', () => {
  assert.equal(canonicalJson({ a: -0 }), '{"a":0}');
});

test('canonical json escapes strings', () => {
  assert.equal(canonicalJson({ a: 'he said "hi"\n' }), '{"a":"he said \\"hi\\"\\n"}');
});

test('canonical json rejects non-finite numbers', () => {
  assert.throws(() => canonicalJson({ a: Infinity }), TypeError);
});
