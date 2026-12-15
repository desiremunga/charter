/**
 * The Charter service engine.
 *
 * ONE implementation of every rule, shared by the HTTP API and the MCP
 * server, so the assistant and a human hitting the API can never observe
 * different behaviour for the same charter.
 *
 * Every operation returns a plain object with an `ok` flag rather than
 * throwing, because both callers need to turn a refusal into a structured
 * answer (an MCP tool result, a 403 with a reason) rather than a stack
 * trace.
 */

import {
  issueCharter,
  verifyCharter,
  verifySignature,
  checkScope,
  revokeCharter,
  applyRevocation,
  CharterError,
  charterId,
  shortId,
} from '../../src/charter.js';
import { generateKeyPair, didFromPrivateKey } from '../../src/keys.js';
import {
  listCharters,
  putCharter,
  findCharter,
  listRevocations,
  putRevocation,
  revocationSet,
  audit,
  loadIssuerKey,
  saveDelegateeKey,
  findDelegateeKey,
} from './store.js';

/** Wrap a thrown CharterError into a structured refusal. */
function refuse(err) {
  if (err instanceof CharterError) {
    return { ok: false, error: err.code, message: err.message, detail: err.detail ?? null };
  }
  return { ok: false, error: 'internal_error', message: err?.message ?? String(err), detail: null };
}

/**
 * The parent resolver used for chain verification.
 *
 * It resolves ONLY from this service's own store. A charter whose parent is
 * not in the store is a broken chain, and the service says so rather than
 * trusting it. This is the "fail closed on what you cannot check" rule
 * applied to the chain: an unverifiable parent is a refusal, not a pass.
 */
function parentResolver() {
  return (id) => {
    const rec = findCharter(id);
    return rec ? rec.charter : null;
  };
}

/* ------------------------------------------------------------------ summary */

/**
 * The ONE way a caller names a charter.
 *
 * Every endpoint accepts the same aliases, and every alias resolves to the
 * same charter. This exists because the aliases used to be spelled out per
 * endpoint, and they drifted: `/api/check` took `charterId | delegationId`,
 * `/api/revoke` took only `delegationId`, and neither accepted `id`. A
 * caller using the identifier name from the wrong endpoint got `not_found`
 * for a charter that existed - which reads like the charter was missing
 * rather than like the API was inconsistent.
 *
 * Accepted aliases, in order:
 *   charter       a literal charter envelope
 *   charterId     the claims digest
 *   delegationId  the uuid
 *   id            the claims digest
 *   shortId       the first 8 characters of the uuid
 *
 * The VALUE may be any of the three identifier forms, so
 * `{ charterId: '097d0099' }` resolves exactly like
 * `{ delegationId: '097d0099-526e-...' }`.
 *
 * @returns {{ok: true, charter: object, record: object}|{ok: false, error: string, message: string}}
 */
export function resolveCharterRef(args = {}) {
  // A literal envelope wins over any id.
  if (args.charter && typeof args.charter === 'object' && args.charter.claims) {
    const rec = findCharter(args.charter.claims.delegationId);
    return { ok: true, charter: args.charter, record: rec };
  }
  const id = args.charterId ?? args.delegationId ?? args.id ?? args.shortId ?? '';
  const rec = findCharter(typeof id === 'string' ? id : '');
  if (!rec) {
    return {
      ok: false,
      error: 'not_found',
      message: 'no such charter',
      detail: null,
    };
  }
  return { ok: true, charter: rec.charter, record: rec };
}

/**
 * A compact, display-ready view of a charter.
 * The renderer uses this; it deliberately omits nothing that identifies the
 * authority but omits the bulk of the signature bytes.
 */
export function summarise(record) {
  const c = record?.charter;
  if (!c?.claims) return null;
  const claims = c.claims;
  const revoked = listRevocations().some((r) => r.record?.delegationId === claims.delegationId);
  const now = Math.floor(Date.now() / 1000);
  const expired = claims.expiresAt <= now;
  let status = 'active';
  if (revoked) status = 'revoked';
  else if (expired) status = 'expired';
  else if (claims.parentDelegationId) status = 'delegated';

  return {
    delegationId: claims.delegationId,
    shortId: shortId(c),
    id: charterId(c),
    principal: claims.principal?.did ?? null,
    delegatee: claims.delegatee?.did ?? null,
    issuer: claims.issuer?.did ?? null,
    scope: claims.scope ?? [],
    boundaries: claims.boundaries ?? {},
    issuedAt: claims.issuedAt,
    expiresAt: claims.expiresAt,
    expiresInSeconds: claims.expiresAt - now,
    parentDelegationId: claims.parentDelegationId ?? null,
    childCount: listCharters().filter(
      (r) => r.charter?.claims?.parentDelegationId === claims.delegationId,
    ).length,
    status,
    revoked,
    expired,
    createdAt: record.createdAt ?? null,
    label: record.label ?? null,
  };
}

/* -------------------------------------------------------------------- issue */

/**
 * Issue a Charter through the service's issuer key.
 *
 * @param {object} args - principalDid, delegateeDid, scope, boundaries,
 *   instructions, ttlSeconds, expiresAt, parentDelegationId, label
 */
export function issue(args = {}) {
  try {
    const issuer = loadIssuerKey();
    const {
      principalDid,
      delegateeDid,
      scope = [],
      boundaries = {},
      instructions = null,
      ttlSeconds = 3600,
      expiresAt = null,
      parentDelegationId = null,
      delegateePrivateKey = null,
      label = null,
      metadata = null,
    } = args;

    let parent = null;
    if (parentDelegationId) {
      const rec = findCharter(parentDelegationId);
      if (!rec) {
        return {
          ok: false,
          error: 'parent_not_found',
          message: `no parent charter with delegationId ${parentDelegationId}`,
          detail: null,
        };
      }
      parent = rec.charter;
    }

    // Who signs this charter?
    //
    // A ROOT charter is signed by the service's issuer key: the service is
    // the authority that speaks for the principal.
    //
    // A DELEGATED charter must be signed by the PARENT's delegatee, because
    // the delegatee is the holder of the parent's authority and is the one
    // attenuating it. The library enforces this, and it is the rule that
    // makes a chain mean something: "the holder of the parent says I may do
    // this, within less than they could".
    //
    // So the signing key is resolved from the parent's delegatee:
    //   - if the service minted that delegatee, the service has its key;
    //   - otherwise the caller must supply it (delegateePrivateKey), and the
    //     service signs as that holder would.
    let signingKey = { privateKey: issuer.privateKey, did: issuer.did };
    if (parent) {
      const parentDelegatee = parent.claims.delegatee.did;
      const supplied = delegateePrivateKey
        ? Buffer.from(delegateePrivateKey, 'base64url')
        : null;

      if (supplied && supplied.length === 32) {
        const suppliedDid = didFromPrivateKey(supplied);
        if (suppliedDid !== parentDelegatee) {
          return {
            ok: false,
            error: 'delegatee_key_mismatch',
            message:
              'the supplied delegatee key does not match the parent charter delegatee, '
              + 'so it cannot sign for that authority',
            detail: { parentDelegatee, suppliedDid },
          };
        }
        signingKey = { privateKey: supplied, did: suppliedDid };
      } else {
        const held = findDelegateeKey(parentDelegatee);
        if (!held) {
          return {
            ok: false,
            error: 'delegatee_key_required',
            message:
              'delegating this charter requires the parent delegatee\'s private key: '
              + 'the service did not mint it, so it cannot sign on that holder\'s behalf',
            detail: { parentDelegatee },
          };
        }
        signingKey = { privateKey: held, did: parentDelegatee };
      }
    }

    const charter = issueCharter({
      issuerPrivateKey: signingKey.privateKey,
      issuerDid: signingKey.did,
      principalDid,
      delegateeDid,
      scope,
      boundaries,
      instructions,
      ttlSeconds,
      expiresAt,
      parent: parent ?? null,
      metadata,
    });

    const record = {
      charter,
      label,
      createdAt: new Date().toISOString(),
    };
    putCharter(record);
    audit({
      event: 'charter.issued',
      delegationId: charter.claims.delegationId,
      principal: principalDid,
      delegatee: delegateeDid,
      issuer: signingKey.did,
      scope: charter.claims.scope,
      boundaries: charter.claims.boundaries,
      parentDelegationId: charter.claims.parentDelegationId,
    });

    return { ok: true, charter, summary: summarise(record) };
  } catch (err) {
    return refuse(err);
  }
}

/* ------------------------------------------------------------------- verify */

/**
 * Verify a charter end to end: signature, expiry, revocation, chain.
 * The charter may be supplied by id (from the store) or as a literal.
 */
export function verify(charterOrId = null, opts = {}) {
  try {
    let charter = charterOrId;
    if (typeof charterOrId === 'string' || charterOrId === null || charterOrId === undefined) {
      const rec = findCharter(charterOrId ?? '');
      if (!rec) {
        return { ok: false, error: 'not_found', message: 'no such charter', detail: null };
      }
      charter = rec.charter;
    }
    if (!charter?.claims) {
      return { ok: false, error: 'malformed', message: 'charter must carry claims', detail: null };
    }

    const result = verifyCharter(charter, {
      now: opts.now,
      clockSkewSeconds: opts.clockSkewSeconds,
      revoked: revocationSet(),
      resolveParent: parentResolver(),
    });
    audit({
      event: 'charter.verified',
      delegationId: charter.claims.delegationId,
      chain: result.chain,
    });
    return {
      ok: true,
      delegationId: result.delegationId,
      chain: result.chain,
      issuerDid: result.issuerDid,
      summary: summarise({ charter }),
    };
  } catch (err) {
    audit({
      event: 'charter.verify_failed',
      error: err?.code ?? 'internal_error',
      delegationId: charterOrId?.claims?.delegationId ?? null,
    });
    return refuse(err);
  }
}

/* ------------------------------------------------------------- scope check */

/**
 * Check a proposed CALL against a charter.
 *
 * This is the operation the product exists for: "may this agent do this
 * thing, right now, under this charter?" It answers exactly that and
 * nothing else — it does not spend budget, because a scope check is a
 * question, not an action.
 *
 * @param {object} args { charterId | charter, resourceUri, method, cost }
 */
export function check(args = {}) {
  try {
    const { resourceUri, method = null, cost = null } = args;
    // The same aliases every other endpoint takes.
    const resolved = resolveCharterRef(args);
    if (!resolved.ok) return resolved;
    const charter = resolved.charter;
    if (!charter?.claims) {
      return { ok: false, error: 'malformed', message: 'charter must carry claims', detail: null };
    }

    // A revoked or expired charter refuses the call regardless of scope.
    const v = verify(charter);
    if (!v.ok) return v;

    const scope = checkScope(charter, { resourceUri, method, cost });
    audit({
      event: 'charter.scope_check',
      delegationId: charter.claims.delegationId,
      resourceUri,
      method,
      allowed: true,
      matchedScope: scope.matchedScope,
    });
    return {
      ok: true,
      allowed: true,
      matchedScope: scope.matchedScope,
      delegationId: charter.claims.delegationId,
      chain: v.chain,
    };
  } catch (err) {
    audit({
      event: 'charter.scope_check',
      resourceUri: args.resourceUri ?? null,
      method: args.method ?? null,
      allowed: false,
      error: err?.code ?? 'internal_error',
    });
    return refuse(err);
  }
}

/* ------------------------------------------------------------------- revoke */

/**
 * Revoke a charter.
 *
 * The revoker's authority is enforced by the library: only the issuer, the
 * principal or the delegatee of THAT charter may revoke it.
 *
 * The service therefore has to find a key it actually holds that is
 * entitled for this particular charter:
 *   - an explicitly supplied revoker key (checked against the charter by
 *     the library, so a wrong key is refused);
 *   - the service's issuer key (entitled for a root charter it issued);
 *   - a service-minted delegatee key, when that delegatee is the charter's
 *     issuer or its delegatee.
 *
 * If none applies, the revocation is REFUSED rather than signed with a key
 * that happens to verify. A revocation that nobody can verify is worse than
 * no revocation, because it looks like authority was withdrawn.
 */
export function revoke(args = {}) {
  try {
    const { reason = 'revoked by operator', revokerPrivateKey = null } = args;
    // The same aliases every other endpoint takes. This endpoint used to
    // accept `delegationId` only, so a caller using the alias the other
    // endpoints take got `not_found` for a charter that existed.
    const resolved = resolveCharterRef(args);
    if (!resolved.ok) return resolved;
    const rec = resolved.record;
    const charter = resolved.charter;
    const delegationId = charter.claims.delegationId;

    const issuer = loadIssuerKey();
    const entitled = new Set([
      charter.signature?.kid,
      charter.claims?.issuer?.did,
      charter.claims?.principal?.did,
      charter.claims?.delegatee?.did,
    ].filter(Boolean));

    let key = null;
    if (revokerPrivateKey) {
      const priv = Buffer.from(revokerPrivateKey, 'base64url');
      if (priv.length !== 32) {
        return {
          ok: false,
          error: 'malformed',
          message: 'the revoker key is not a 32-byte ed25519 seed',
          detail: null,
        };
      }
      key = { privateKey: priv, did: didFromPrivateKey(priv) };
    } else if (entitled.has(issuer.did)) {
      key = { privateKey: issuer.privateKey, did: issuer.did };
    } else {
      // Look for a service-minted delegatee that is entitled for this charter.
      for (const candidate of [charter.claims?.issuer?.did, charter.claims?.delegatee?.did]) {
        if (!candidate || !entitled.has(candidate)) continue;
        const held = findDelegateeKey(candidate);
        if (held) {
          key = { privateKey: held, did: candidate };
          break;
        }
      }
    }

    if (!key) {
      return {
        ok: false,
        error: 'no_revoker_key',
        message:
          'the service holds no key entitled to revoke this charter; '
          + 'supply the revoker private key explicitly',
        detail: { entitled: [...entitled] },
      };
    }

    const revocation = revokeCharter(charter, key.privateKey, key.did, reason);
    const set = revocationSet();
    applyRevocation(revocation, set, charter);
    putRevocation({ ...revocation, createdAt: new Date().toISOString() });

    audit({
      event: 'charter.revoked',
      delegationId,
      reason,
      revoker: key.did,
    });
    return { ok: true, revocation, summary: summarise(rec) };
  } catch (err) {
    audit({
      event: 'charter.revoke_failed',
      delegationId: args.delegationId ?? null,
      error: err?.code ?? 'internal_error',
    });
    return refuse(err);
  }
}

/* --------------------------------------------------------------- delegation */

/**
 * The delegation tree, for the renderer's chain view.
 * Roots are charters with no parent; children hang off their parent.
 */
export function delegationTree() {
  const rows = listCharters().map((r) => summarise(r)).filter(Boolean);
  const byId = new Map(rows.map((r) => [r.delegationId, { ...r, children: [] }]));
  const roots = [];
  for (const node of byId.values()) {
    const parent = node.parentDelegationId ? byId.get(node.parentDelegationId) : null;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const sortRec = (n) => {
    n.children.sort((a, b) => a.issuedAt - b.issuedAt);
    n.children.forEach(sortRec);
  };
  roots.forEach(sortRec);
  roots.sort((a, b) => a.issuedAt - b.issuedAt);
  return roots;
}

/**
 * Generate a fresh delegatee keypair the caller can use.
 *
 * The private key is kept by the service so that this delegatee can later
 * delegate onward — the chain rule requires the parent's delegatee to sign
 * the child, and a key the service threw away could never sign one. The key
 * is still returned to the caller so it can be held by the agent itself.
 */
export function newDelegatee() {
  const kp = generateKeyPair();
  saveDelegateeKey(kp.did, kp.privateKey.toString('base64url'));
  return {
    ok: true,
    did: kp.did,
    privateKey: kp.privateKey.toString('base64url'),
    publicKey: kp.publicKey.toString('base64url'),
  };
}

/* --------------------------------------------------------------- inventory */

/** A summary of the whole service, for the health endpoint and the UI. */
export function inventory() {
  const rows = listCharters().map((r) => summarise(r)).filter(Boolean);
  const now = Math.floor(Date.now() / 1000);
  return {
    total: rows.length,
    active: rows.filter((r) => r.status === 'active').length,
    delegated: rows.filter((r) => r.status === 'delegated').length,
    revoked: rows.filter((r) => r.status === 'revoked').length,
    expired: rows.filter((r) => r.status === 'expired').length,
    revocations: listRevocations().length,
    issuerDid: loadIssuerKey().did,
    serverTime: now,
  };
}

/** Verify every stored charter and report per-charter outcomes. */
export function auditAll() {
  const rows = listCharters();
  const results = rows.map((r) => {
    const v = verify(r.charter);
    return {
      delegationId: r.charter?.claims?.delegationId ?? null,
      shortId: shortId(r.charter ?? { claims: { delegationId: '????????' } }),
      ok: v.ok,
      error: v.ok ? null : v.error,
      message: v.ok ? null : v.message,
      chain: v.ok ? v.chain : null,
    };
  });
  return {
    checked: results.length,
    valid: results.filter((r) => r.ok).length,
    invalid: results.filter((r) => !r.ok).length,
    results,
  };
}

export { verifySignature };
