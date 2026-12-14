/**
 * Charter — portable, verifiable delegation receipts for AI agents.
 *
 *   Attestor proves what happened.
 *   Charter  proves what was allowed.
 *
 * Phase 0 (this package) is a signed, verifiable, enforceable delegation
 * receipt with no zero-knowledge dependency. Phase 1 replaces the issuer
 * signature with a Midnight credential presentation without changing the
 * claim names or the enforcement rules.
 */

export {
  CHARTER_VERSION,
  CharterError,
  applyRevocation,
  charterId,
  checkScope,
  claimsDigest,
  digestOf,
  hashBytes,
  issueCharter,
  revokeCharter,
  serializeCharter,
  shortId,
  verifyCharter,
  verifySignature,
} from './charter.js';

export {
  attenuateScope,
  findMatchingScope,
  matchesUri,
  parseScopePattern,
  scopePattern,
} from './scope.js';

export { canonicalBytes, canonicalJson } from './canonical.js';
export { didFromEd25519PublicKey, ed25519PublicKeyFromDid, isDidKey } from './did.js';
export { generateKeyPair, publicKeyFromDid, sign, verify } from './keys.js';

export * as hypercycle from './hypercycle/index.js';
