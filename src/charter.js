/**
 * Charter — the delegation receipt.
 *
 * A Charter is a signed statement that a PRINCIPAL authorised a DELEGATEE to
 * act within a bounded SCOPE, until a deadline, under explicit BOUNDARIES.
 *
 * The claim names follow `draft-nelson-agent-delegation-receipts` so that a
 * Charter is a privacy-preserving profile of that draft rather than a
 * competing spec. The fields the draft leaves to the application
 * (`scopeSchema`, `toolSchemaHash`, `authorityStateCommitment`) are carried
 * here as structured values.
 *
 * Layers, and which stack owns each:
 *
 *   Mosaic    — issues: a principal signs a Charter for an agent in its Vault
 *   HyperCycle — enforces: a node verifies the Charter before serving a call
 *   Midnight  — Phase 1: hides principal/scope behind ZK selective disclosure
 *
 * Phase 0 (this file) is the signed, verifiable, enforceable core with no ZK
 * dependency. Phase 1 swaps the issuer signature for a Midnight credential
 * presentation without changing the claim names or the enforcement rules.
 */

import crypto from 'node:crypto';
import { canonicalBytes, canonicalJson } from './canonical.js';
import { didFromEd25519PublicKey, ed25519PublicKeyFromDid } from './did.js';
import { generateKeyPair, sign, verify, didFromPrivateKey } from './keys.js';
import { attenuateScope, findMatchingScope, parseScopePattern } from './scope.js';

export const CHARTER_VERSION = 'charter/1';

export class CharterError extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = 'CharterError';
    this.code = code;
    this.detail = detail;
  }
}

/* ------------------------------------------------------------------ digest */

/** SHA-256 over canonical JSON, hex. */
export function digestOf(value) {
  return crypto.createHash('sha256').update(canonicalBytes(value)).digest('hex');
}

/** SHA-256 over arbitrary bytes, hex. */
export function hashBytes(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

/** The digest a Charter's signature covers. */
export function claimsDigest(claims) {
  return digestOf(claims);
}

/* ------------------------------------------------------------------ issue */

function normaliseBoundaries(boundaries = {}) {
  const out = {};
  if (boundaries.maxSpend !== undefined && boundaries.maxSpend !== null) {
    const { amount, currency } = boundaries.maxSpend;
    if (!Number.isFinite(amount) || amount < 0) throw new CharterError('invalid_boundary', 'maxSpend.amount must be a non-negative number');
    if (!currency) throw new CharterError('invalid_boundary', 'maxSpend.currency is required');
    out.maxSpend = { amount, currency };
  }
  if (boundaries.maxCalls !== undefined && boundaries.maxCalls !== null) {
    if (!Number.isInteger(boundaries.maxCalls) || boundaries.maxCalls < 0) {
      throw new CharterError('invalid_boundary', 'maxCalls must be a non-negative integer');
    }
    out.maxCalls = boundaries.maxCalls;
  }
  if (boundaries.allowedMethods !== undefined && boundaries.allowedMethods !== null) {
    if (!Array.isArray(boundaries.allowedMethods)) {
      throw new CharterError('invalid_boundary', 'allowedMethods must be an array');
    }
    out.allowedMethods = boundaries.allowedMethods.map((m) => String(m).toUpperCase());
  }
  if (boundaries.dailySpend !== undefined && boundaries.dailySpend !== null) {
    const { amount, currency } = boundaries.dailySpend;
    if (!Number.isFinite(amount) || amount < 0) throw new CharterError('invalid_boundary', 'dailySpend.amount must be a non-negative number');
    if (!currency) throw new CharterError('invalid_boundary', 'dailySpend.currency is required');
    out.dailySpend = { amount, currency };
  }
  return out;
}

/**
 * Issue a Charter.
 *
 * @param {object} args
 * @param {Buffer} [args.issuerPrivateKey] Ed25519 seed; generated if absent
 * @param {string} [args.issuerDid]             issuer did:key; derived if absent
 * @param {string} args.principalDid            the human / org being represented
 * @param {string} args.delegateeDid            the agent authorised to act
 * @param {string[]} args.scope                 scope URI patterns
 * @param {object} [args.boundaries]            spend / call / method limits
 * @param {string} [args.instructions]          private operator instructions
 * @param {number} [args.ttlSeconds]            lifetime from now
 * @param {number} [args.expiresAt]             absolute expiry (unix seconds)
 * @param {string} [args.delegationId]          explicit id (generated if absent)
 * @param {object} [args.parent]                parent Charter for a delegation chain
 * @param {string} [args.toolSchemaHash]
 * @param {object} [args.scopeSchema]
 * @param {object} [args.metadata]
 * @param {number} [args.now]                  clock override for tests
 * @returns {object} Charter envelope
 */
export function issueCharter(args = {}) {
  const {
    principalDid,
    delegateeDid,
    scope = [],
    boundaries = {},
    instructions = null,
    ttlSeconds = 3600,
    expiresAt = null,
    delegationId = null,
    parent = null,
    toolSchemaHash = null,
    scopeSchema = null,
    metadata = null,
    now = Math.floor(Date.now() / 1000),
  } = args;

  if (!principalDid) throw new CharterError('invalid_claim', 'principalDid is required');
  if (!delegateeDid) throw new CharterError('invalid_claim', 'delegateeDid is required');
  if (!Array.isArray(scope) || scope.length === 0) {
    throw new CharterError('invalid_claim', 'scope must be a non-empty array');
  }
  // Validate every pattern up front, and report it as a claim error rather
  // than letting a raw scope error escape.
  for (const s of scope) {
    try {
      parseScopePattern(s);
    } catch (err) {
      throw new CharterError('invalid_claim', `invalid scope pattern "${s}": ${err.message}`);
    }
  }

  let issuerPrivateKey = args.issuerPrivateKey ?? null;
  let issuerDid = args.issuerDid ?? null;
  if (!issuerPrivateKey) {
    const kp = generateKeyPair();
    issuerPrivateKey = kp.privateKey;
    issuerDid = issuerDid ?? kp.did;
  }
  if (!issuerDid) throw new CharterError('invalid_claim', 'issuerDid is required when issuerPrivateKey is supplied');

  const resolvedExpiry = expiresAt ?? (now + Math.floor(ttlSeconds));
  if (resolvedExpiry <= now) throw new CharterError('invalid_claim', 'expiresAt must be in the future');

  let finalScope = scope;
  let finalBoundaries = normaliseBoundaries(boundaries);
  let parentDelegationId = null;

  if (parent) {
    // A delegated Charter may never exceed its parent. Attenuation is
    // enforced at issuance, not merely checked later.
    parentDelegationId = parent.claims.delegationId;
    const parentScope = parent.claims.scope;
    const attenuated = attenuateScope(parentScope, scope);
    if (attenuated.length !== scope.length) {
      throw new CharterError(
        'scope_escalation',
        'delegated scope must be a subset of the parent charter scope',
        { requested: scope, parentScope },
      );
    }
    finalScope = attenuated;

    const parentBoundaries = parent.claims.boundaries ?? {};
    if (parentBoundaries.maxSpend && finalBoundaries.maxSpend) {
      if (finalBoundaries.maxSpend.amount > parentBoundaries.maxSpend.amount) {
        throw new CharterError('boundary_escalation', 'maxSpend exceeds the parent charter');
      }
      if (finalBoundaries.maxSpend.currency !== parentBoundaries.maxSpend.currency) {
        throw new CharterError('boundary_escalation', 'maxSpend currency differs from the parent charter');
      }
    } else if (parentBoundaries.maxSpend && !finalBoundaries.maxSpend) {
      // Inheriting the parent's cap is the safe default.
      finalBoundaries.maxSpend = { ...parentBoundaries.maxSpend };
    }
    if (parentBoundaries.maxCalls !== undefined) {
      if (finalBoundaries.maxCalls === undefined) finalBoundaries.maxCalls = parentBoundaries.maxCalls;
      else if (finalBoundaries.maxCalls > parentBoundaries.maxCalls) {
        throw new CharterError('boundary_escalation', 'maxCalls exceeds the parent charter');
      }
    }
    if (resolvedExpiry > parent.claims.expiresAt) {
      throw new CharterError('expiry_escalation', 'a delegated charter may not outlive its parent');
    }
  }

  const claims = {
    version: CHARTER_VERSION,
    delegationId: delegationId ?? crypto.randomUUID(),
    issuedAt: now,
    expiresAt: resolvedExpiry,
    principal: { did: principalDid },
    delegatee: { did: delegateeDid },
    issuer: { did: issuerDid },
    scope: finalScope,
    boundaries: finalBoundaries,
    scopeSchema: scopeSchema ?? null,
    toolSchemaHash,
    instructionsHash: instructions ? hashBytes(Buffer.from(instructions, 'utf8')) : null,
    parentDelegationId,
    authorityStateCommitment: args.authorityStateCommitment ?? null,
    metadata: metadata ?? null,
  };

  const signature = sign(issuerPrivateKey, canonicalBytes(claims));

  return {
    version: CHARTER_VERSION,
    claims,
    signature: {
      alg: 'Ed25519',
      kid: issuerDid,
      value: signature.toString('base64url'),
    },
    // Plaintext instructions are deliberately NOT part of the envelope.
    // They travel out of band to the delegatee only.
  };
}

/* ------------------------------------------------------------------ verify */

/**
 * Verify a Charter's issuer signature and internal consistency.
 * This does NOT check expiry, revocation or scope coverage — those are
 * separate concerns (see verifyCharter).
 *
 * @param {object} charter
 * @returns {{ ok: true, issuerDid: string, claimsDigest: string }}
 * @throws {CharterError}
 */
export function verifySignature(charter) {
  if (!charter || typeof charter !== 'object') throw new CharterError('malformed', 'charter must be an object');
  const { claims, signature } = charter;
  if (!claims || typeof claims !== 'object') throw new CharterError('malformed', 'charter.claims is missing');
  if (!signature || typeof signature !== 'object') throw new CharterError('malformed', 'charter.signature is missing');
  if (claims.version !== CHARTER_VERSION) {
    throw new CharterError('unsupported_version', `unsupported charter version: ${claims.version}`);
  }

  const pub = ed25519PublicKeyFromDid(signature.kid);
  if (!pub) throw new CharterError('unknown_issuer', `issuer key is not a verifiable did:key: ${signature.kid}`);

  let sigBytes;
  try {
    sigBytes = Buffer.from(signature.value, 'base64url');
  } catch {
    throw new CharterError('malformed', 'signature.value is not valid base64url');
  }

  if (!verify(pub, canonicalBytes(claims), sigBytes)) {
    throw new CharterError('bad_signature', 'charter signature does not verify against the issuer key');
  }

  return { ok: true, issuerDid: signature.kid, claimsDigest: claimsDigest(claims) };
}

/**
 * Full Phase-0 verification of a Charter.
 *
 * Checks, in order:
 *   1. issuer signature over canonical claims
 *   2. claim well-formedness (scope patterns parse, boundaries sane)
 *   3. expiry (with optional clock skew allowance)
 *   4. revocation, if a revocation list is supplied
 *   5. delegation chain, if a parent resolver is supplied
 *
 * @param {object} charter
 * @param {object} [opts]
 * @param {number} [opts.now]
 * @param {number} [opts.clockSkewSeconds]
 * @param {Set<string>|Map<string,object>} [opts.revoked] revoked delegation ids
 * @param {(id: string) => object|null} [opts.resolveParent] parent charter lookup
 * @returns {{ ok: true, claims: object, delegationId: string, chain: string[] }}
 * @throws {CharterError}
 */
export function verifyCharter(charter, opts = {}) {
  const {
    now = Math.floor(Date.now() / 1000),
    clockSkewSeconds = 30,
    revoked = null,
    resolveParent = null,
    depth = 0,
  } = opts;

  // A resolver that returns a cycle would otherwise recurse forever.
  if (depth > 32) throw new CharterError('chain_too_deep', 'the delegation chain exceeds 32 links');

  const sig = verifySignature(charter);
  const claims = charter.claims;

  if (!Array.isArray(claims.scope) || claims.scope.length === 0) {
    throw new CharterError('malformed', 'charter scope must be a non-empty array');
  }
  claims.scope.forEach((s) => parseScopePattern(s));

  if (!claims.principal?.did || !claims.delegatee?.did) {
    throw new CharterError('malformed', 'charter must name both a principal and a delegatee');
  }
  if (!Number.isFinite(claims.expiresAt) || !Number.isFinite(claims.issuedAt)) {
    throw new CharterError('malformed', 'charter must carry integer issuedAt and expiresAt');
  }
  if (claims.expiresAt <= claims.issuedAt) {
    throw new CharterError('malformed', 'charter expiresAt must be after issuedAt');
  }

  if (now > claims.expiresAt + clockSkewSeconds) {
    throw new CharterError('expired', 'charter has expired', { expiresAt: claims.expiresAt, now });
  }

  if (revoked) {
    const id = claims.delegationId;
    const hit = revoked instanceof Map ? revoked.get(id) : (revoked.has ? revoked.has(id) ? id : null : null);
    if (hit) {
      throw new CharterError('revoked', 'charter has been revoked', { delegationId: id, record: revoked instanceof Map ? revoked.get(id) : null });
    }
  }

  const chain = [claims.delegationId];
  if (claims.parentDelegationId) {
    if (!resolveParent) {
      throw new CharterError('chain_unverifiable', 'charter references a parent but no parent resolver was supplied');
    }
    const parent = resolveParent(claims.parentDelegationId);
    if (!parent) {
      throw new CharterError('chain_broken', 'parent charter not found', { parentDelegationId: claims.parentDelegationId });
    }
    // The parent must itself be valid — including its own chain. Passing
    // resolveParent through means a three-level chain is verified all the
    // way up, not just one link.
    const parentResult = verifyCharter(parent, { ...opts, depth: depth + 1 });
    const parentClaims = parent.claims;
    if (parentClaims.delegatee.did !== claims.issuer.did) {
      throw new CharterError(
        'chain_invalid',
        'a delegated charter must be issued by its parent charter delegatee',
        { parentDelegatee: parentClaims.delegatee.did, issuer: claims.issuer.did },
      );
    }
    // The child may never exceed the parent.
    for (const s of claims.scope) {
      if (!parentClaims.scope.includes(s)) {
        throw new CharterError('scope_escalation', 'delegated scope exceeds the parent charter', { scope: s });
      }
    }
    const pb = parentClaims.boundaries ?? {};
    const cb = claims.boundaries ?? {};
    if (pb.maxSpend && cb.maxSpend) {
      if (cb.maxSpend.amount > pb.maxSpend.amount) throw new CharterError('boundary_escalation', 'delegated maxSpend exceeds the parent');
      if (cb.maxSpend.currency !== pb.maxSpend.currency) throw new CharterError('boundary_escalation', 'delegated maxSpend currency differs from the parent');
    }
    if (pb.maxCalls !== undefined && cb.maxCalls !== undefined && cb.maxCalls > pb.maxCalls) {
      throw new CharterError('boundary_escalation', 'delegated maxCalls exceeds the parent');
    }
    if (claims.expiresAt > parentClaims.expiresAt) {
      throw new CharterError('expiry_escalation', 'delegated charter outlives its parent');
    }
    // Oldest ancestor first.
    chain.unshift(...parentResult.chain);
  }

  return { ok: true, claims, delegationId: claims.delegationId, chain, issuerDid: sig.issuerDid };
}

/**
 * Check a call against a Charter's scope and method boundaries.
 *
 * @param {object} charter
 * @param {object} call  { resourceUri, method, cost? }
 * @returns {{ allowed: true, matchedScope: string }}
 * @throws {CharterError}
 */
export function checkScope(charter, call) {
  const { resourceUri, method = null, cost = null } = call ?? {};
  if (!resourceUri) throw new CharterError('invalid_call', 'resourceUri is required');

  const claims = charter.claims;
  const matched = findMatchingScope(claims.scope, resourceUri, method);
  if (!matched) {
    throw new CharterError('scope_violation', 'the call is outside the charter scope', {
      resourceUri,
      scope: claims.scope,
    });
  }

  const boundaries = claims.boundaries ?? {};
  if (boundaries.allowedMethods?.length) {
    // Fail closed: a method allow-list that cannot be checked against the
    // call's method is not satisfied.
    if (!method) {
      throw new CharterError('method_violation', 'the charter restricts the method but the call supplied none', {
        allowedMethods: boundaries.allowedMethods,
      });
    }
    const m = String(method).toUpperCase();
    if (!boundaries.allowedMethods.includes(m)) {
      throw new CharterError('method_violation', 'the method is not permitted by the charter', { method, allowedMethods: boundaries.allowedMethods });
    }
  }

  if (cost !== null && cost !== undefined && boundaries.maxSpend) {
    if (Number(cost) > boundaries.maxSpend.amount) {
      throw new CharterError('budget_violation', 'the call cost exceeds the charter maxSpend', {
        cost,
        maxSpend: boundaries.maxSpend,
      });
    }
  }

  return { allowed: true, matchedScope: matched.pattern };
}

/* ------------------------------------------------------------------ revoke */

/**
 * Build a signed revocation record.
 * @param {object} charter      the charter being revoked
 * @param {Buffer} issuerPrivateKey
 * @param {string} [issuerDid]
 * @param {string} [reason]
 * @param {number} [now]
 */
export function revokeCharter(charter, issuerPrivateKey, issuerDid = null, reason = 'revoked', now = Math.floor(Date.now() / 1000)) {
  if (!charter?.claims?.delegationId) throw new CharterError('malformed', 'charter must carry a delegationId');
  // The kid MUST be the did:key of the key that actually signed, otherwise
  // the record is unverifiable (or, worse, verifiable against the wrong key).
  const kid = issuerDid ?? didFromPrivateKey(issuerPrivateKey);
  const record = {
    version: 'charter-revocation/1',
    delegationId: charter.claims.delegationId,
    revokedAt: now,
    reason,
    issuer: { did: kid },
  };
  const signature = sign(issuerPrivateKey, canonicalBytes(record));
  return {
    record,
    signature: { alg: 'Ed25519', kid, value: signature.toString('base64url') },
  };
}

/**
 * Verify a revocation record and fold it into a revocation set.
 *
 * Authority matters: a revocation is only meaningful if it comes from
 * someone entitled to revoke THAT charter. The entitled parties are the
 * charter's issuer, its principal and its delegatee. Without this check
 * anyone could revoke anyone's charter — a denial-of-service on the whole
 * delegation layer.
 *
 * @param {object} revocation
 * @param {Map} [set]
 * @param {object} [charter] the charter being revoked (required)
 * @returns {Map}
 */
export function applyRevocation(revocation, set = new Map(), charter = null) {
  const { record, signature } = revocation ?? {};
  if (!record || !signature) throw new CharterError('malformed', 'revocation must carry a record and a signature');

  if (!charter) {
    throw new CharterError('missing_charter', 'applyRevocation requires the charter being revoked, to check revocation authority');
  }

  const pub = ed25519PublicKeyFromDid(signature.kid);
  if (!pub) throw new CharterError('unknown_issuer', `revocation issuer is not a verifiable did:key: ${signature.kid}`);
  let sigBytes;
  try {
    sigBytes = Buffer.from(signature.value, 'base64url');
  } catch {
    throw new CharterError('malformed', 'revocation signature is not valid base64url');
  }
  if (!verify(pub, canonicalBytes(record), sigBytes)) {
    throw new CharterError('bad_signature', 'revocation signature does not verify');
  }

  const authorised = new Set([
    charter.signature?.kid,
    charter.claims?.issuer?.did,
    charter.claims?.principal?.did,
    charter.claims?.delegatee?.did,
  ].filter(Boolean));
  if (!authorised.has(record.issuer?.did)) {
    throw new CharterError('unauthorised_revocation', 'the revoker is not entitled to revoke this charter', {
      revoker: record.issuer?.did ?? null,
      authorised: [...authorised],
    });
  }

  if (record.delegationId !== charter.claims.delegationId) {
    throw new CharterError('mismatched_revocation', 'the revocation targets a different charter', {
      revoked: record.delegationId,
      charter: charter.claims.delegationId,
    });
  }

  set.set(record.delegationId, record);
  return set;
}

/* --------------------------------------------------------------- utilities */

/** The claims digest of a Charter — its stable identifier for storage. */
export function charterId(charter) {
  return claimsDigest(charter.claims);
}

/** A stable, human-facing short id for logs. */
export function shortId(charter) {
  return charter.claims.delegationId.slice(0, 8);
}

/** Serialise a Charter for transport (canonical, so digests are stable). */
export function serializeCharter(charter) {
  return canonicalJson(charter);
}

export { didFromEd25519PublicKey, ed25519PublicKeyFromDid, generateKeyPair };
