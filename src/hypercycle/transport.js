/**
 * Charter transport for HyperCycle AIM Protocol V2.
 *
 * A Charter travels with an AIM call in two `tx-` headers:
 *
 *   tx-charter         base64url(canonical JSON of the Charter envelope)
 *   tx-charter-holder  base64url(Ed25519 signature by the DELEGATEE)
 *
 * Both headers start with `tx-`, so AIM Protocol V2's signed-header set
 * (`buildSignedHeaders`: every `tx-*` header except tx-signature/tx-id/
 * tx-value, plus currency-type) covers them automatically. That gives two
 * properties for free:
 *
 *   1. The Charter is committed to by the caller's own Protocol V2 signature
 *      — it cannot be swapped in flight.
 *   2. The holder attestation is committed to as well, so the operator
 *      cannot substitute a different delegatee's attestation.
 *
 * The holder attestation signs a CONTEXT string, not the signed-header set.
 * That keeps it non-circular: the context is derived only from values both
 * sides already know (method, uri path, body hash, nonce, charter id).
 */

import crypto from 'node:crypto';
import { canonicalBytes, canonicalJson } from '../canonical.js';
import { sign, verify } from '../keys.js';
import { ed25519PublicKeyFromDid } from '../did.js';

export const CHARTER_HEADER = 'tx-charter';
export const HOLDER_HEADER = 'tx-charter-holder';

/** Encode a Charter envelope for transport. */
export function encodeCharterHeader(charter) {
  return Buffer.from(canonicalJson(charter), 'utf8').toString('base64url');
}

/** Decode a Charter envelope from a header value. */
export function decodeCharterHeader(value) {
  if (!value || typeof value !== 'string') throw new Error('charter header is missing');
  let json;
  try {
    json = Buffer.from(value, 'base64url').toString('utf8');
  } catch {
    throw new Error('charter header is not valid base64url');
  }
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error('charter header does not contain valid JSON');
  }
  return parsed;
}

/**
 * The canonical resource URI for an AIM call, as seen by the scope matcher.
 *
 * @param {object} args
 * @param {string} args.authority  the node's own identity (host or DID)
 * @param {number|string} args.slot
 * @param {string} args.actionPath
 * @returns {string}
 */
export function aimResourceUri({ authority, slot, actionPath }) {
  const path = String(actionPath).replace(/^\/+/, '');
  return `hypercycle://${authority}/aim/${slot}/${path}`;
}

/**
 * Build the context string that the delegatee signs.
 * Both the client and the node derive it independently; any mismatch in the
 * method, path, body, nonce or charter id invalidates the attestation.
 */
export function holderContext({ method, uriPath, bodyHash, nonce, charterId }) {
  return canonicalJson({
    domain: 'charter/holder-attestation/1',
    method: String(method).toUpperCase(),
    uriPath,
    bodyHash,
    nonce,
    charterId,
  });
}

/**
 * Sign the holder attestation with the delegatee's Ed25519 key.
 * @param {Buffer} delegateePrivateKey
 * @param {object} ctx  { method, uriPath, bodyHash, nonce, charterId }
 * @returns {string} base64url signature
 */
export function signHolderAttestation(delegateePrivateKey, ctx) {
  return sign(delegateePrivateKey, canonicalBytes(holderContext(ctx))).toString('base64url');
}

/**
 * Verify a holder attestation against the delegatee DID named in the Charter.
 * @param {object} charter
 * @param {string} signatureB64Url
 * @param {object} ctx
 * @returns {{ ok: true }}
 * @throws {Error}
 */
export function verifyHolderAttestation(charter, signatureB64Url, ctx) {
  const delegateeDid = charter?.claims?.delegatee?.did;
  if (!delegateeDid) throw new Error('charter does not name a delegatee');
  const pub = ed25519PublicKeyFromDid(delegateeDid);
  if (!pub) throw new Error(`delegatee is not a verifiable Ed25519 did:key: ${delegateeDid}`);
  if (!signatureB64Url) throw new Error('holder attestation is missing');

  let sig;
  try {
    sig = Buffer.from(signatureB64Url, 'base64url');
  } catch {
    throw new Error('holder attestation is not valid base64url');
  }
  if (!verify(pub, canonicalBytes(holderContext(ctx)), sig)) {
    throw new Error('holder attestation does not verify against the charter delegatee');
  }
  return { ok: true };
}

/** SHA-256 hex of a request body string. */
export function bodyHash(bodyString) {
  return crypto.createHash('sha256').update(bodyString ?? '', 'utf8').digest('hex');
}
