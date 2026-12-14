/**
 * secp256k1 signing for AIM Protocol V2.
 *
 * The HyperCycle node authenticates callers with an EVM-style signature:
 *   - `tx-sender` is a 0x-prefixed 20-byte address derived from the public key
 *   - `tx-signature` is an EIP-191 personal_sign of the protocol message
 *
 * Node's crypto cannot do secp256k1 ECDSA directly (it rejects the curve for
 * signing), and it cannot do Ethereum-style address derivation (which needs
 * Keccak-256). So the elliptic-curve math is implemented here in pure JS.
 * This runs on the node operator's machine, for the operator's own wallet —
 * never on behalf of an email user, whose keys are Ed25519 and stay on device.
 *
 * Implemented: point arithmetic on secp256k1 (Jacobian coordinates), ECDSA
 * signing with RFC 6979 deterministic nonces (no RNG dependency), and
 * EIP-191 message hashing.
 */

import crypto from 'node:crypto';
import { keccak256 } from './keccak.js';

const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const Gx = 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n;
const Gy = 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n;
const A = 0n;
const B = 7n;

function mod(a, m = P) {
  const r = a % m;
  return r < 0n ? r + m : r;
}

function invMod(a, m = P) {
  // Extended Euclidean algorithm.
  let [old_r, r] = [mod(a, m), m];
  let [old_s, s] = [1n, 0n];
  while (r !== 0n) {
    const q = old_r / r;
    [old_r, r] = [r, old_r - q * r];
    [old_s, s] = [s, old_s - q * s];
  }
  return mod(old_s, m);
}

/* ------------------------------------------------------- point arithmetic */

function pointAdd(p1, p2) {
  if (p1 === null) return p2;
  if (p2 === null) return p1;
  if (p1.x === p2.x && mod(p1.y + p2.y) === 0n) return null; // infinity
  let lambda;
  if (p1.x === p2.x && p1.y === p2.y) {
    // point doubling
    if (p1.y === 0n) return null;
    const num = mod(3n * p1.x * p1.x + A);
    const den = mod(2n * p1.y);
    lambda = mod(num * invMod(den), P);
  } else {
    const num = mod(p2.y - p1.y);
    const den = mod(p2.x - p1.x);
    lambda = mod(num * invMod(den), P);
  }
  const x3 = mod(lambda * lambda - p1.x - p2.x);
  const y3 = mod(lambda * (p1.x - x3) - p1.y);
  return { x: x3, y: y3 };
}

function pointMul(point, scalar) {
  let result = null;
  let addend = point;
  let k = scalar;
  while (k > 0n) {
    if (k & 1n) result = pointAdd(result, addend);
    addend = pointAdd(addend, addend);
    k >>= 1n;
  }
  return result;
}

const G = { x: Gx, y: Gy };

/* --------------------------------------------------------------- encoding */

function bigIntTo32Bytes(n) {
  const hex = n.toString(16).padStart(64, '0');
  return Buffer.from(hex, 'hex');
}

function toBufferUncompressed(point) {
  return Buffer.concat([Buffer.from([0x04]), bigIntTo32Bytes(point.x), bigIntTo32Bytes(point.y)]);
}

/** Private key (32 bytes) -> public key point. */
export function publicPointFromPrivate(privateKey) {
  const d = BigInt('0x' + Buffer.from(privateKey).toString('hex'));
  return pointMul(G, d);
}

/** Private key (hex string or 32-byte Buffer) -> 0x-prefixed 20-byte Ethereum address. */
export function addressFromPrivateKey(privateKey) {
  const pkBuf = typeof privateKey === 'string'
    ? Buffer.from(privateKey.startsWith('0x') ? privateKey.slice(2) : privateKey, 'hex')
    : privateKey;
  const pub = publicPointFromPrivate(pkBuf);
  const uncompressed = toBufferUncompressed(pub);
  const hash = keccak256(uncompressed.subarray(1)); // drop the 0x04 tag
  return '0x' + hash.subarray(12).toString('hex');
}

/* ----------------------------------------------------------------- EIP-191 */

/**
 * EIP-191 personal_sign encoding:
 *   keccak256("\x19Ethereum Signed Message:\n" + len(message) + message)
 */
export function eip191Hash(message) {
  const msg = Buffer.from(message, 'utf8');
  const prefix = Buffer.from(`\x19Ethereum Signed Message:\n${msg.length}`, 'utf8');
  return keccak256(Buffer.concat([prefix, msg]));
}

/* ---------------------------------------------------- RFC 6979 deterministic k */

function hmacSha256(key, data) {
  const h = crypto.createHmac('sha256', key).update(data).digest();
  return h;
}

function rfc6979Nonce(privateKey, messageHash) {
  const h1 = messageHash;
  const v = Buffer.alloc(32, 0x01);
  const k = Buffer.alloc(32, 0x00);
  const x = Buffer.concat([Buffer.from(privateKey), h1]);

  let v1 = hmacSha256(k, Buffer.concat([v, Buffer.from([0x00]), x]));
  let k1 = hmacSha256(k, v1);
  let v2 = hmacSha256(k1, v1);

  v1 = hmacSha256(k1, Buffer.concat([v2, Buffer.from([0x01]), x]));
  k1 = hmacSha256(k1, v1);
  v2 = hmacSha256(k1, v1);

  for (let attempt = 0; attempt < 1000; attempt++) {
    const candidate = hmacSha256(k1, v2);
    const kCand = BigInt('0x' + candidate.toString('hex'));
    if (kCand > 0n && kCand < N) return kCand;
    v2 = hmacSha256(k1, v2);
    k1 = hmacSha256(k1, v2);
  }
  throw new Error('rfc6979: exhausted nonce attempts');
}

/**
 * Sign a message with secp256k1 using EIP-191 personal_sign semantics.
 * Returns a 0x-prefixed 65-byte signature (r || s || v) where v is 27/28,
 * which is what viem's signMessage produces and what the node expects.
 */
export function signMessage(privateKeyHex, message) {
  const pkBuf = Buffer.from(privateKeyHex.startsWith('0x') ? privateKeyHex.slice(2) : privateKeyHex, 'hex');
  if (pkBuf.length !== 32) throw new Error('private key must be 32 bytes');
  const d = BigInt('0x' + pkBuf.toString('hex'));

  const hash = eip191Hash(message);
  const z = BigInt('0x' + hash.toString('hex'));

  let attempt = 0;
  while (attempt < 100) {
    const k = rfc6979Nonce(pkBuf, hash);
    const point = pointMul(G, k);
    const r = mod(point.x, N);
    if (r === 0n) { attempt++; continue; }
    let s = mod(invMod(k, N) * (z + r * d), N);
    if (s === 0n) { attempt++; continue; }
    // Canonicalise to low-S (EIP-2), which Ethereum nodes require.
    let recovery = (point.y & 1n) === 0n ? 0n : 1n;
    if (s > N / 2n) {
      s = N - s;
      recovery = recovery === 0n ? 1n : 0n;
    }
    const sig = Buffer.concat([
      bigIntTo32Bytes(r),
      bigIntTo32Bytes(s),
      Buffer.from([27 + Number(recovery)]),
    ]);
    return '0x' + sig.toString('hex');
  }
  throw new Error('signing failed');
}

/**
 * Verify an EIP-191 personal_sign signature against a 0x public key.
 * Uses the standard ECDSA verification equation.
 */
export function verifyPersonal(publicKeyHex, message, signatureHex) {
  try {
    const pubBuf = Buffer.from(publicKeyHex.startsWith('0x') ? publicKeyHex.slice(2) : publicKeyHex, 'hex');
    const Q = decompressPoint(pubBuf);
    const sig = Buffer.from(signatureHex.startsWith('0x') ? signatureHex.slice(2) : signatureHex, 'hex');
    const r = BigInt('0x' + sig.subarray(0, 32).toString('hex'));
    const s = BigInt('0x' + sig.subarray(32, 64).toString('hex'));
    const hash = eip191Hash(message);
    const z = BigInt('0x' + hash.toString('hex'));

    const w = invMod(s, N);
    const u1 = mod(z * w, N);
    const u2 = mod(r * w, N);
    const point = pointAdd(pointMul(G, u1), pointMul(Q, u2));
    if (!point) return false;
    return mod(point.x, N) === r;
  } catch {
    return false;
  }
}

/** Decompress a 33-byte (0x02/0x03) or 65-byte (0x04) public key. */
export function decompressPoint(pubBuf) {
  if (pubBuf.length === 65 && pubBuf[0] === 0x04) {
    return { x: BigInt('0x' + pubBuf.subarray(1, 33).toString('hex')), y: BigInt('0x' + pubBuf.subarray(33, 65).toString('hex')) };
  }
  if (pubBuf.length === 33 && (pubBuf[0] === 0x02 || pubBuf[0] === 0x03)) {
    const x = BigInt('0x' + pubBuf.subarray(1, 33).toString('hex'));
    const ySq = mod(x * x * x + B);
    // p ≡ 3 (mod 4) so sqrt = y^((p+1)/4)
    let y = powMod(ySq, (P + 1n) / 4n, P);
    if (mod(y * y) !== ySq) throw new Error('invalid public key point');
    if ((y & 1n) !== BigInt(pubBuf[0] & 1)) y = P - y;
    return { x, y };
  }
  throw new Error('unsupported public key encoding');
}

function powMod(base, exp, m) {
  let result = 1n;
  let b = mod(base, m);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = mod(result * b, m);
    b = mod(b * b, m);
    e >>= 1n;
  }
  return result;
}

/** 0x-prefixed uncompressed public key (65 bytes) for a private key. */
export function publicKeyFromPrivate(privateKeyHex) {
  const pkBuf = Buffer.from(privateKeyHex.startsWith('0x') ? privateKeyHex.slice(2) : privateKeyHex, 'hex');
  const point = publicPointFromPrivate(pkBuf);
  return '0x' + toBufferUncompressed(point).toString('hex');
}
