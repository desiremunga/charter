/**
 * Ed25519 key handling for Charter issuers, delegatees and holders.
 *
 * Node's crypto has native Ed25519 support (`crypto.sign(null, ...)`), so
 * there is no dependency and no pure-JS curve code to audit.
 *
 * Key roles in a Charter:
 *   - issuer     : the principal who signs the delegation (human / org / agent)
 *   - delegatee  : the agent authorised to act
 *   - holder     : the agent presenting the Charter at call time
 *
 * The holder key is bound to the Charter through the `tx-charter-holder`
 * attestation, so a Charter cannot be lifted from one agent and replayed by
 * another without breaking the binding (see hypercycle/transport.js).
 */

import crypto from 'node:crypto';
import { didFromEd25519PublicKey, ed25519PublicKeyFromDid } from './did.js';

/**
 * Generate an Ed25519 keypair.
 * @returns {{ privateKey: Buffer, publicKey: Buffer, did: string }}
 */
export function generateKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pub = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  const priv = privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32);
  return { privateKey: priv, publicKey: pub, did: didFromEd25519PublicKey(pub) };
}

/** Build the DER SPKI blob Node's crypto needs to import a raw Ed25519 key. */
function spkiFromRaw(publicKey) {
  const raw = Buffer.from(publicKey);
  // The length check is not decoration. A seed that is not exactly 32 bytes
  // produces a DER blob whose trailing bytes Node ignores, so crypto happily
  // imports the FIRST 32 bytes of the wrong material and signs with a key
  // nobody holds. Failing loudly here turns a silent unverifiable
  // signature into an immediate, obvious error.
  if (raw.length !== 32) {
    throw new TypeError(`ed25519 public key must be 32 bytes, got ${raw.length}`);
  }
  // SubjectPublicKeyInfo prefix for Ed25519 (RFC 8410), 12 bytes.
  return Buffer.concat([
    Buffer.from([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00]),
    raw,
  ]);
}

/** Build the DER PKCS#8 blob for a raw 32-byte Ed25519 seed. */
function pkcs8FromRaw(privateKey) {
  const raw = Buffer.from(privateKey);
  // See spkiFromRaw: a wrong-length seed is silently truncated by Node.
  if (raw.length !== 32) {
    throw new TypeError(`ed25519 seed must be 32 bytes, got ${raw.length}`);
  }
  // PrivateKeyInfo prefix for Ed25519, 16 bytes.
  return Buffer.concat([
    Buffer.from([
      0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
      0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
    ]),
    raw,
  ]);
}

/**
 * Sign a message with an Ed25519 private key.
 * @param {Buffer} privateKey 32-byte seed
 * @param {Buffer|Uint8Array|string} message
 * @returns {Buffer} 64-byte signature
 */
export function sign(privateKey, message) {
  const key = crypto.createPrivateKey({
    key: pkcs8FromRaw(privateKey),
    format: 'der',
    type: 'pkcs8',
  });
  const msg = Buffer.isBuffer(message) ? message : Buffer.from(message);
  return crypto.sign(null, msg, key);
}

/**
 * Verify an Ed25519 signature.
 * @param {Buffer} publicKey 32-byte raw public key
 * @param {Buffer|Uint8Array|string} message
 * @param {Buffer} signature
 * @returns {boolean}
 */
export function verify(publicKey, message, signature) {
  try {
    const key = crypto.createPublicKey({
      key: spkiFromRaw(publicKey),
      format: 'der',
      type: 'spki',
    });
    const msg = Buffer.isBuffer(message) ? message : Buffer.from(message);
    return crypto.verify(null, msg, key, Buffer.from(signature));
  } catch {
    return false;
  }
}

/** Resolve a did:key to its raw 32-byte public key. Throws if not an Ed25519 did:key. */
export function publicKeyFromDid(did) {
  const raw = ed25519PublicKeyFromDid(did);
  if (!raw) throw new Error(`not a verifiable Ed25519 did:key: ${did}`);
  return raw;
}

/**
 * Derive the did:key for a raw 32-byte Ed25519 seed.
 * The public key is recovered from the seed by signing and reading back the
 * verifier — Node exposes no seed -> public-key export for raw Ed25519.
 *
 * @param {Buffer} privateKey 32-byte seed
 * @returns {string} did:key
 */
export function didFromPrivateKey(privateKey) {
  const seed = Buffer.from(privateKey);
  if (seed.length !== 32) throw new Error(`ed25519 seed must be 32 bytes, got ${seed.length}`);
  // Derive the public key object from the private one, then export SPKI.
  const priv = crypto.createPrivateKey({
    key: pkcs8FromRaw(seed),
    format: 'der',
    type: 'pkcs8',
  });
  const spki = crypto.createPublicKey(priv).export({ type: 'spki', format: 'der' });
  return didFromEd25519PublicKey(spki.subarray(-32));
}
