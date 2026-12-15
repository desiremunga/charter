/**
 * RFC 8785-style canonical JSON.
 *
 * A charter's signature must cover an unambiguous byte sequence, so the
 * claims are serialised canonically before signing: object keys sorted by
 * UTF-16 code unit, no insignificant whitespace, strings escaped per
 * JSON.stringify, numbers via the ECMAScript Number-to-String algorithm.
 *
 * This is the same shape JCS uses, which means a Phase 2 Midnight binding
 * can hash these bytes without re-deriving a different preimage.
 */

/**
 * Maximum nesting depth.
 *
 * The canonicaliser recurses, so an attacker-supplied envelope nested
 * thousands of levels deep would overflow the stack. The overflow escapes
 * as a RangeError, which is not a CharterError, so a node switching on
 * `err.code` mis-classifies a hostile envelope as an internal fault. A
 * depth limit turns it into an ordinary, catchable error.
 */
export const MAX_CANONICAL_DEPTH = 64;

function canonicalize(value, depth = 0) {
  if (depth > MAX_CANONICAL_DEPTH) {
    throw new TypeError(`cannot canonicalize a value nested deeper than ${MAX_CANONICAL_DEPTH}`);
  }
  if (value === null) return 'null';

  const t = typeof value;
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('cannot canonicalize a non-finite number');
    // -0 must serialise as 0 per RFC 8785.
    return JSON.stringify(value === 0 ? 0 : value);
  }
  if (t === 'string') return JSON.stringify(value);
  if (t === 'bigint') return JSON.stringify(value.toString());
  if (Array.isArray(value)) {
    return '[' + value.map((v) => canonicalize(v === undefined ? null : v, depth + 1)).join(',') + ']';
  }
  if (t === 'object') {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      // Default Array#sort compares UTF-16 code units, which is what RFC 8785 wants.
      .sort();
    const parts = keys.map((k) => JSON.stringify(k) + ':' + canonicalize(value[k], depth + 1));
    return '{' + parts.join(',') + '}';
  }
  throw new TypeError('cannot canonicalize a value of type ' + t);
}

/** Canonical JSON string for a value. */
export function canonicalJson(value) {
  return canonicalize(value);
}

/** Canonical JSON bytes for a value. */
export function canonicalBytes(value) {
  return Buffer.from(canonicalJson(value), 'utf8');
}
