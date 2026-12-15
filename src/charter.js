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
/* ------------------------------------------------------------- boundaries */

/**
 * The boundary keys a delegation may narrow.
 *
 * Every one of these has to be compared against the parent. Leaving one out
 * is not a smaller rule - it is an unbounded one, because a child that omits
 * a cap the parent sets is claiming "no limit".
 */
const ATTENUATED_BOUNDARY_KEYS = ['maxSpend', 'maxCalls', 'allowedMethods', 'dailySpend'];

/**
 * Apply the parent's boundaries to a child's, inheriting what the child
 * omits and refusing anything wider.
 *
 * Used at ISSUANCE, where the result becomes the child's signed claims.
 *
 * @param {object} parentB
 * @param {object} childB
 * @returns {object} the child's effective boundaries
 */
function applyBoundaryAttenuation(parentB = {}, childB = {}) {
  const out = { ...childB };

  if (parentB.maxSpend) {
    if (!out.maxSpend) {
      out.maxSpend = { ...parentB.maxSpend };
    } else {
      if (out.maxSpend.amount > parentB.maxSpend.amount) {
        throw new CharterError('boundary_escalation', 'maxSpend exceeds the parent charter');
      }
      if (out.maxSpend.currency !== parentB.maxSpend.currency) {
        throw new CharterError('boundary_escalation', 'maxSpend currency differs from the parent charter');
      }
    }
  }

  if (parentB.maxCalls !== undefined) {
    if (out.maxCalls === undefined) out.maxCalls = parentB.maxCalls;
    else if (out.maxCalls > parentB.maxCalls) {
      throw new CharterError('boundary_escalation', 'maxCalls exceeds the parent charter');
    }
  }

  if (parentB.allowedMethods) {
    if (!out.allowedMethods) {
      out.allowedMethods = [...parentB.allowedMethods];
    } else {
      const allowed = new Set(parentB.allowedMethods.map((m) => String(m).toUpperCase()));
      const widened = out.allowedMethods.filter((m) => !allowed.has(String(m).toUpperCase()));
      if (widened.length > 0) {
        throw new CharterError('boundary_escalation', 'allowedMethods widens the parent charter', { widened });
      }
    }
  }

  if (parentB.dailySpend) {
    if (!out.dailySpend) {
      out.dailySpend = { ...parentB.dailySpend };
    } else {
      if (out.dailySpend.amount > parentB.dailySpend.amount) {
        throw new CharterError('boundary_escalation', 'dailySpend exceeds the parent charter');
      }
      if (out.dailySpend.currency !== parentB.dailySpend.currency) {
        throw new CharterError('boundary_escalation', 'dailySpend currency differs from the parent charter');
      }
    }
  }

  return out;
}

/**
 * Refuse a delegated charter whose boundaries exceed its parent's.
 *
 * Used at VERIFICATION, where the claims are already signed and cannot be
 * rewritten. A child that omits a boundary the parent sets is claiming an
 * unbounded permission, so it is refused rather than silently inheriting:
 * a properly issued child already carries the inherited cap.
 *
 * @param {object} parentB
 * @param {object} childB
 */
function assertBoundaryAttenuation(parentB = {}, childB = {}) {
  for (const key of ATTENUATED_BOUNDARY_KEYS) {
    const parentVal = parentB[key];
    if (parentVal === undefined || parentVal === null) continue;
    const childVal = childB[key];
    if (childVal === undefined || childVal === null) {
      throw new CharterError(
        'boundary_escalation',
        `the delegated charter omits ${key}, which its parent sets`,
        { key, parent: parentVal },
      );
    }
    if (key === 'maxSpend' || key === 'dailySpend') {
      if (childVal.amount > parentVal.amount) {
        throw new CharterError('boundary_escalation', `${key} exceeds the parent charter`);
      }
      if (childVal.currency !== parentVal.currency) {
        throw new CharterError('boundary_escalation', `${key} currency differs from the parent charter`);
      }
    } else if (key === 'maxCalls') {
      if (childVal > parentVal) {
        throw new CharterError('boundary_escalation', `${key} exceeds the parent charter`);
      }
    } else if (key === 'allowedMethods') {
      const allowed = new Set(parentVal.map((m) => String(m).toUpperCase()));
      const widened = childVal.filter((m) => !allowed.has(String(m).toUpperCase()));
      if (widened.length > 0) {
        throw new CharterError('boundary_escalation', 'allowedMethods widens the parent charter', { widened });
      }
    }
  }
}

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

    // One helper for issuance and verification, so the two cannot drift.
    finalBoundaries = applyBoundaryAttenuation(parent.claims.boundaries ?? {}, finalBoundaries);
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

  // The signed claims must name the signer.
  //
  // Without this, `claims.issuer.did` is a self-assertion: anyone can sign a
  // charter that CLAIMS to have been issued by somebody else. The delegation
  // rule below compares the parent's delegatee against `claims.issuer.did`,
  // so an unbound field there lets a stranger mint a chain that reads as
  // "issued by the victim" while being signed by the stranger. The issuer
  // identity in the claims is the whole point of the field, so bind it to
  // the key that actually signed.
  const claimedIssuer = claims.issuer?.did;
  if (claimedIssuer && claimedIssuer !== signature.kid) {
    throw new CharterError(
      'issuer_mismatch',
      'the charter claims a different issuer than the one that signed it',
      { claimedIssuer, signer: signature.kid },
    );
  }

  let sigBytes;
  try {
    sigBytes = Buffer.from(signature.value, 'base64url');
  } catch {
    throw new CharterError('malformed', 'signature.value is not valid base64url');
  }

  // A claims object the canonicaliser refuses (too deeply nested, a
  // non-finite number) must surface as a charter error, not as a raw
  // TypeError or a RangeError from a stack overflow.
  let signedBytes;
  try {
    signedBytes = canonicalBytes(claims);
  } catch (err) {
    throw new CharterError('malformed', `the charter claims cannot be canonicalised: ${err.message}`);
  }

  if (!verify(pub, signedBytes, sigBytes)) {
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
  // A malformed pattern is a charter error, not a raw scope error leaking
  // out of a function documented to throw CharterError only.
  claims.scope.forEach((s) => {
    try {
      parseScopePattern(s);
    } catch (err) {
      throw new CharterError('invalid_claim', `invalid scope pattern "${s}": ${err.message}`);
    }
  });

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
    // The resolver's ANSWER must be the charter the child NAMED. Without
    // this, a resolver that returns the wrong charter silently substitutes
    // it: the chain reports a parent the child never referenced, and the
    // revoked status and boundaries of the NAMED parent are never consulted.
    if (parent.claims?.delegationId !== claims.parentDelegationId) {
      throw new CharterError(
        'chain_invalid',
        'the resolved parent is not the charter this charter names',
        { named: claims.parentDelegationId, resolved: parent.claims?.delegationId ?? null },
      );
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
    // The child may never exceed the parent on ANY boundary, including the
    // ones that used to be skipped. A child that omits a boundary its parent
    // sets is claiming an unbounded permission, so it is refused.
    assertBoundaryAttenuation(parentClaims.boundaries ?? {}, claims.boundaries ?? {});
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
/**
 * A spend limit that cannot be evaluated is not a limit.
 *
 * When a charter carries a spend boundary, a call that does not state its
 * cost cannot be shown to fit inside that boundary. The call is refused
 * rather than waved through on the assumption that it is cheap.
 *
 * ONE implementation, shared by the scope checker, the HyperCycle guard
 * and the local service, so all three fail in the same way.
 *
 * @param {object} charter      the charter (or its claims)
 * @param {number|null} cost    the stated cost of the call
 * @param {string|null} [costCurrency]
 */
export function assertCostKnown(charter, cost, costCurrency = null) {
  const claims = charter?.claims ?? charter ?? {};
  const boundaries = claims.boundaries ?? {};
  const cap = boundaries.maxSpend ?? boundaries.dailySpend ?? null;
  if (!cap) return;
  if (cost === null || cost === undefined) {
    throw new CharterError(
      'cost_unknown',
      'the charter carries a spend limit, so the call must state its cost',
      { spendLimit: cap, currency: costCurrency },
    );
  }
}

/**
 * The currency of a cost must be the currency of the cap. A cap of
 * "100 USDC" that can be spent as 100 EUR is not a cap.
 *
 * ONE implementation, shared by the scope checker, the HyperCycle guard and
 * the local service, so all three fail in the same way. This rule used to
 * exist only in the guard and in the service, which left the PUBLISHED
 * `checkScope` accepting a cost in any currency - so a consumer using the
 * npm package directly got weaker enforcement than the service gave.
 *
 * The cost itself is `assertCostKnown`'s business: a call that states no
 * cost at all is refused there, and this rule stays silent about it.
 *
 * @param {object} charter         the charter (or its claims)
 * @param {number|null} cost       the stated cost of the call
 * @param {string|null} costCurrency the currency of that cost
 */
export function assertCostCurrency(charter, cost, costCurrency = null) {
  const claims = charter?.claims ?? charter ?? {};
  const boundaries = claims.boundaries ?? {};
  const caps = [boundaries.maxSpend, boundaries.dailySpend].filter((c) => c && c.currency);
  if (!caps.length) return;
  if (cost === null || cost === undefined) return;

  if (!costCurrency) {
    throw new CharterError(
      'currency_unknown',
      'the charter carries a spend limit, so the call must state the currency of its cost',
      { spendLimit: caps[0] },
    );
  }
  for (const cap of caps) {
    if (costCurrency !== cap.currency) {
      throw new CharterError('currency_mismatch', 'the call currency does not match the charter spend currency', {
        callCurrency: costCurrency,
        charterCurrency: cap.currency,
      });
    }
  }
}

export function checkScope(charter, call) {
  const {
    resourceUri,
    method = null,
    cost = null,
    costCurrency = null,
    requireCostWhenCapped = true,
  } = call ?? {};
  if (!resourceUri) throw new CharterError('invalid_call', 'resourceUri is required');

  const claims = charter.claims;
  if (!Array.isArray(claims.scope) || claims.scope.length === 0) {
    throw new CharterError('malformed', 'charter scope must be a non-empty array');
  }
  // A malformed pattern must surface as a charter error. The scope engine
  // throws a plain Error, which escapes this function and is not a
  // CharterError, so node code that switches on `err.code` mis-classifies
  // a malformed charter as an internal fault.
  let matched;
  try {
    matched = findMatchingScope(claims.scope, resourceUri, method);
  } catch (err) {
    throw new CharterError('invalid_claim', `the charter carries an invalid scope pattern: ${err.message}`);
  }
  if (!matched) {
    throw new CharterError('scope_violation', 'the call is outside the charter scope', {
      resourceUri,
      scope: claims.scope,
    });
  }

  const boundaries = claims.boundaries ?? {};
  // The allow-list is honoured when it is PRESENT, not when it is
  // non-empty. An empty list is an explicit statement that no method is
  // permitted; treating it as "no restriction" turned a deny-all into a
  // permit-all.
  if (Array.isArray(boundaries.allowedMethods)) {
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

  // A spend limit that cannot be evaluated is not a limit. When the
  // charter carries a spend boundary and the call does not state a cost,
  // the cap is unknowable, so the call is refused rather than waved
  // through on the assumption that it is cheap.
  //
  // The guard evaluates the cost itself (it also has to know the currency
  // and the cumulative spend), so it opts out here and applies the same
  // rule through assertCostKnown().
  if (requireCostWhenCapped !== false) {
    assertCostKnown(claims, cost);
  }

  if (cost !== null && cost !== undefined) {
    // A cost that is not a finite number must never reach a comparison.
    // `Number('abc')` is NaN, and NaN compares false against every
    // limit, so a string cost slipped past the cap entirely.
    if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0) {
      throw new CharterError('invalid_cost', 'the call cost must be a finite, non-negative number', {
        cost: typeof cost === 'number' ? cost : String(cost),
      });
    }
    if (boundaries.maxSpend && cost > boundaries.maxSpend.amount) {
      throw new CharterError('budget_violation', 'the call cost exceeds the charter maxSpend', {
        cost,
        maxSpend: boundaries.maxSpend,
      });
    }
  }

  // The currency of the cost has to be the currency of the cap. Without
  // this, checkScope accepted a cost in any currency, which is weaker than
  // the service and the guard.
  //
  // It runs AFTER the amount checks on purpose. A cost that is not a
  // number is an invalid cost, and a cost over the cap is a budget
  // violation, whatever currency it claims; the currency is only the next
  // question once the amount is known to be acceptable.
  assertCostCurrency(claims, cost, costCurrency);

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
  // The kid is derived from the key that ACTUALLY signs. A caller-declared
  // revoker that is not that key is refused outright, rather than minting
  // a record whose signature can never verify.
  const kid = didFromPrivateKey(issuerPrivateKey);
  if (issuerDid && issuerDid !== kid) {
    throw new CharterError(
      'key_mismatch',
      'the declared revoker does not match the key that signs the revocation',
      { declared: issuerDid, signingKey: kid },
    );
  }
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

  // Authority is decided by the key that ACTUALLY SIGNED, not by a field
  // the signer chose.
  //
  // `record.issuer.did` is inside the signed bytes, so the signature only
  // proves "the holder of key K signed a record that says I am D". It does
  // not prove that K belongs to D. Reading authority out of that field lets
  // anyone revoke anyone's charter by simply claiming to be the principal -
  // a denial of service on the whole delegation layer.
  //
  // The revoker is `signature.kid`. The record's own issuer field must
  // agree with it, so a record cannot claim one identity and be signed by
  // another.
  const revokerDid = signature.kid;
  if (record.issuer?.did && record.issuer.did !== revokerDid) {
    throw new CharterError(
      'malformed',
      'the revocation names a different revoker than the one that signed it',
      { claimed: record.issuer.did, signer: revokerDid },
    );
  }

  const authorised = new Set([
    charter.signature?.kid,
    charter.claims?.issuer?.did,
    charter.claims?.principal?.did,
    charter.claims?.delegatee?.did,
  ].filter(Boolean));
  if (!authorised.has(revokerDid)) {
    throw new CharterError('unauthorised_revocation', 'the revoker is not entitled to revoke this charter', {
      revoker: revokerDid,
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
