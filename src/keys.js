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
 * The holder key is bound to the Charter via `holderKey`, so a Charter cannot
 * be lifted from one agent and replayed by another without breaking the
 * binding (see charter.js -> verifyBinding).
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
  // SubjectPublicKeyInfo prefix for Ed25519 (RFC 8410), 12 bytes.
  return Buffer.concat([
    Buffer.from([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00]),
    Buffer.from(publicKey),
  ]);
}

/** Build the DER PKCS#8 blob for a raw 32-byte Ed25519 seed. */
function pkcs8FromRaw(privateKey) {
  // PrivateKeyInfo prefix for Ed25519, 16 bytes.
  return Buffer.concat([
    Buffer.from([
      0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
      0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
    ]),
    Buffer.from(privateKey),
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
