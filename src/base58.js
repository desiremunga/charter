/**
 * Base58 (Bitcoin alphabet) — used by `did:key`, which is multibase base58btc.
 */

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const MAP = new Map();
for (let i = 0; i < ALPHABET.length; i++) MAP.set(ALPHABET[i], i);

/** Encode bytes to a base58 string. */
export function base58Encode(bytes) {
  const input = Buffer.from(bytes);
  if (input.length === 0) return '';

  let zeros = 0;
  while (zeros < input.length && input[zeros] === 0) zeros++;

  // Repeated division of the big number by 58.
  const digits = [0];
  for (let i = zeros; i < input.length; i++) {
    let carry = input[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }

  let out = '1'.repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i--) out += ALPHABET[digits[i]];
  return out;
}

/** Decode a base58 string to bytes. */
export function base58Decode(str) {
  if (str.length === 0) return Buffer.alloc(0);

  let zeros = 0;
  while (zeros < str.length && str[zeros] === '1') zeros++;

  const bytes = [0];
  for (let i = zeros; i < str.length; i++) {
    const val = MAP.get(str[i]);
    if (val === undefined) throw new Error(`invalid base58 character: ${str[i]}`);
    let carry = val;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }

  const out = Buffer.alloc(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) out[zeros + bytes.length - 1 - i] = bytes[i];
  return out;
}
