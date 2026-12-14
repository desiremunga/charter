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

function canonicalize(value) {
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
    return '[' + value.map((v) => canonicalize(v === undefined ? null : v)).join(',') + ']';
  }
  if (t === 'object') {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      // Default Array#sort compares UTF-16 code units, which is what RFC 8785 wants.
      .sort();
    const parts = keys.map((k) => JSON.stringify(k) + ':' + canonicalize(value[k]));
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
