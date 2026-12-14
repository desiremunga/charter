/**
 * `did:key` identifiers for Ed25519 verification keys.
 *
 * A did:key is `did:key:z<base58btc(multicodec || rawPublicKey)>` where
 * multicodec 0xed01 is the Ed25519 public-key type and `z` is the multibase
 * base58btc prefix. The DID *is* the public key, so resolving it requires no
 * registry — which is exactly what a portable delegation receipt needs: a
 * verifier can check a principal's authority without a directory lookup.
 *
 * Midnight DIDs (`did:midnight:...`) are Phase 1 territory: the Charter
 * issuer key and the Midnight identity key are separate roles, and the
 * `principal.did` field carries whichever the issuer chose.
 */

import { base58Encode, base58Decode } from './base58.js';

const ED25519_PUB_MULTICODEC = Buffer.from([0xed, 0x01]);

/** The did:key for a raw 32-byte Ed25519 public key. */
export function didFromEd25519PublicKey(publicKey) {
  const raw = Buffer.from(publicKey);
  if (raw.length !== 32) throw new Error(`ed25519 public key must be 32 bytes, got ${raw.length}`);
  return 'did:key:' + 'z' + base58Encode(Buffer.concat([ED25519_PUB_MULTICODEC, raw]));
}

/**
 * Extract the raw Ed25519 public key from a did:key.
 * Returns null when the DID is not an Ed25519 did:key.
 */
export function ed25519PublicKeyFromDid(did) {
  if (typeof did !== 'string' || !did.startsWith('did:key:z')) return null;
  let decoded;
  try {
    decoded = base58Decode(did.slice('did:key:z'.length));
  } catch {
    return null;
  }
  if (decoded.length !== 2 + 32) return null;
  if (decoded[0] !== 0xed || decoded[1] !== 0x01) return null;
  return decoded.subarray(2);
}

/** True when the DID looks like a did:key we can verify against. */
export function isDidKey(did) {
  return ed25519PublicKeyFromDid(did) !== null;
}
