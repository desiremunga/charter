/**
 * Keccak-256 (the pre-standard SHA-3 used by Ethereum).
 *
 * Node's crypto provides SHA3-256, which is NOT the same function: SHA-3
 * uses 0x06 domain padding, Keccak uses the original 0x01 padding. Ethereum
 * addresses are Keccak-256, so we need this implementation.
 *
 * Pure JS, no dependencies.
 */

/**
 * Keccak-f[1600] round constants (24 x 64-bit).
 * These are the full 64-bit values; indexing them one-per-round is what the
 * Iota step expects.
 */
const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];

const ROT = [
  0, 1, 62, 28, 27,
  36, 44, 6, 55, 20,
  3, 10, 43, 25, 39,
  41, 45, 15, 21, 8,
  18, 2, 61, 56, 14,
];

const MASK = (1n << 64n) - 1n;

function rotl(x, n) {
  if (n === 0) return x;
  const b = BigInt(n);
  return ((x << b) | (x >> (64n - b))) & MASK;
}

function keccakF(state) {
  for (let round = 0; round < 24; round++) {
    // Theta
    const C = new Array(5);
    for (let x = 0; x < 5; x++) {
      C[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
    }
    for (let x = 0; x < 5; x++) {
      const D = C[(x + 4) % 5] ^ rotl(C[(x + 1) % 5], 1);
      for (let y = 0; y < 5; y++) state[x + 5 * y] ^= D;
    }
    // Rho + Pi
    const B = new Array(25).fill(0n);
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) {
        B[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(state[x + 5 * y], ROT[x + 5 * y]);
      }
    }
    // Chi
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) {
        state[x + 5 * y] = B[x + 5 * y] ^ (~B[((x + 1) % 5) + 5 * y] & MASK & B[((x + 2) % 5) + 5 * y]);
      }
    }
    // Iota
    state[0] ^= RC[round];
  }
}

/** @param {Buffer|Uint8Array} input @returns {Buffer} 32-byte digest */
export function keccak256(input) {
  const rate = 136; // 1088 bits for Keccak-256
  const msg = Buffer.from(input);

  const padLen = rate - (msg.length % rate);
  const padded = Buffer.alloc(msg.length + padLen);
  msg.copy(padded);
  padded[msg.length] = 0x01; // Keccak padding (NOT 0x06 as in SHA3)
  padded[padded.length - 1] |= 0x80;

  const state = new Array(25).fill(0n);

  for (let offset = 0; offset < padded.length; offset += rate) {
    for (let i = 0; i < rate / 8; i++) {
      state[i] ^= padded.readBigUInt64LE(offset + i * 8);
    }
    keccakF(state);
  }

  const out = Buffer.alloc(32);
  for (let i = 0; i < 4; i++) {
    out.writeBigUInt64LE(state[i], i * 8);
  }
  return out;
}

/** keccak256 of a hex string (no 0x prefix), returned as 0x-prefixed hex. */
export function keccak256Hex(hex) {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  return '0x' + keccak256(Buffer.from(clean, 'hex')).toString('hex');
}
