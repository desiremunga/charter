/**
 * Permanent regressions for the independent security audit.
 *
 * Every test here corresponds to a finding that was independently
 * reproduced before it was fixed, so a regression breaks the build rather
 * than passing silently.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CharterError,
  applyRevocation,
  checkScope,
  issueCharter,
  revokeCharter,
  verifyCharter,
  verifySignature,
} from '../src/charter.js';
import { generateKeyPair, sign } from '../src/keys.js';
import { canonicalJson } from '../src/canonical.js';
import { parseScopePattern, scopePattern } from '../src/scope.js';
import { enforceCharter, normalisePath, normaliseResourceUri } from '../src/hypercycle/guard.js';
import { encodeCharterHeader } from '../src/hypercycle/transport.js';
import { buildSignedHeaders } from '../src/hypercycle/protocol.js';

function setup(overrides = {}) {
  const principal = generateKeyPair();
  const agent = generateKeyPair();
  const charter = issueCharter({
    issuerPrivateKey: principal.privateKey,
    issuerDid: principal.did,
    principalDid: principal.did,
    delegateeDid: agent.did,
    scope: ['hypercycle://*/aim/*/mail/**'],
    boundaries: { maxSpend: { amount: 5000, currency: 'USDC' }, maxCalls: 3 },
    ttlSeconds: 3600,
    ...overrides,
  });
  return { principal, agent, charter };
}

/**
 * Mint a delegated child directly, so its claims can be made deliberately
 * wider than the parent's. `issueCharter` would refuse; the point is to
 * prove that VERIFICATION refuses it too.
 */
function mintChild(parent, signer, claims) {
  const full = {
    ...parent.claims,
    ...claims,
    version: parent.claims.version,
    principal: parent.claims.principal,
    parentDelegationId: parent.claims.delegationId,
  };
  const signature = {
    alg: 'Ed25519',
    kid: signer.did,
    value: sign(signer.privateKey, Buffer.from(canonicalJson(full), 'utf8')).toString('base64url'),
  };
  return { claims: full, signature };
}

/** A guard context for a charter, with the header the guard expects. */
function guardCtx(charter, extra = {}) {
  return {
    headers: { 'tx-charter': encodeCharterHeader(charter) },
    resourceUri: 'hypercycle://node-a/aim/0/mail/envelope',
    method: 'POST',
    requireHolderAttestation: false,
    ...extra,
  };
}

/* ------------------------------------------------------- C1: issuer binding */

test('C1: a charter whose claims name a different issuer does not verify', () => {
  const { charter, principal, agent } = setup();
  // The signature still verifies against the REAL issuer key, but the
  // claims name someone else. Before the fix this was accepted.
  const impostor = {
    ...charter,
    claims: { ...charter.claims, issuer: { did: agent.did } },
  };
  assert.throws(
    () => verifySignature(impostor),
    (e) => e instanceof CharterError && (e.code === 'bad_signature' || e.code === 'issuer_mismatch'),
    'a self-asserted issuer must not be accepted',
  );
  // The honest control still works.
  assert.equal(verifySignature(charter).ok, true);
  assert.equal(charter.claims.issuer.did, principal.did);
});

/* --------------------------------------------- C2: revocation authority */

test('C2: a revocation signed by an unentitled key is refused', () => {
  const { charter } = setup();
  const attacker = generateKeyPair();
  const revocation = revokeCharter(charter, attacker.privateKey, null, 'not mine');
  assert.throws(
    () => applyRevocation(revocation, new Map(), charter),
    (e) => e instanceof CharterError && e.code === 'unauthorised_revocation',
    'an unentitled revoker must be refused',
  );
});

test('C2: a revocation whose record names another revoker is refused', () => {
  const { charter, principal, agent } = setup();
  // Hand-crafted: the record claims the agent is the revoker, but it is
  // signed by the principal's key. The authority must come from the
  // signing key, and the record must agree with it.
  const record = {
    version: 'charter-revocation/1',
    delegationId: charter.claims.delegationId,
    revokedAt: Math.floor(Date.now() / 1000),
    reason: 'mismatch',
    issuer: { did: agent.did },
  };
  const signature = {
    alg: 'Ed25519',
    kid: principal.did,
    value: sign(principal.privateKey, Buffer.from(canonicalJson(record), 'utf8')).toString('base64url'),
  };
  assert.throws(
    () => applyRevocation({ record, signature }, new Map(), charter),
    (e) => e instanceof CharterError && (e.code === 'malformed' || e.code === 'unauthorised_revocation'),
    'the record and the signature must name the same revoker',
  );
});

/* ------------------------------------- C3/C4: boundary attenuation */

test('C3: issuing a child wider than the parent is refused', () => {
  const { principal, agent, charter } = setup();
  assert.throws(
    () =>
      issueCharter({
        issuerPrivateKey: agent.privateKey,
        issuerDid: agent.did,
        principalDid: principal.did,
        delegateeDid: generateKeyPair().did,
        parent: charter,
        scope: ['hypercycle://*/aim/*/mail/**'],
        boundaries: { maxSpend: { amount: 999999, currency: 'USDC' }, maxCalls: 3 },
        ttlSeconds: 3600,
      }),
    (e) => e instanceof CharterError && e.code === 'boundary_escalation',
    'a child wider than its parent must not be issuable',
  );
});

test('C4: a delegated charter that exceeds the parent boundary is refused', () => {
  const { principal, agent, charter } = setup();
  const child = mintChild(charter, agent, {
    delegationId: 'child-wider',
    issuer: { did: agent.did },
    delegatee: { did: agent.did },
    boundaries: { maxSpend: { amount: 999999, currency: 'USDC' }, maxCalls: 3 },
  });
  assert.throws(
    () => verifyCharter(child, { resolveParent: () => charter }),
    (e) => e instanceof CharterError && e.code === 'boundary_escalation',
    'a child wider than its parent must be refused',
  );
});

test('C4: a delegated charter that omits a parent boundary is refused', () => {
  const { principal, agent, charter } = setup();
  const child = mintChild(charter, agent, {
    delegationId: 'child-omits',
    issuer: { did: agent.did },
    delegatee: { did: agent.did },
    boundaries: { maxCalls: 3 },
  });
  assert.throws(
    () => verifyCharter(child, { resolveParent: () => charter }),
    (e) => e instanceof CharterError && e.code === 'boundary_escalation',
    'a child that omits a parent boundary must be refused',
  );
});

test('C4: a properly attenuated child still verifies', () => {
  const { principal, agent, charter } = setup();
  const child = mintChild(charter, agent, {
    delegationId: 'child-narrow',
    issuer: { did: agent.did },
    delegatee: { did: agent.did },
    boundaries: { maxSpend: { amount: 1000, currency: 'USDC' }, maxCalls: 2 },
  });
  const res = verifyCharter(child, { resolveParent: () => charter });
  assert.equal(res.ok, true);
  assert.deepEqual(res.chain, [charter.claims.delegationId, 'child-narrow']);
});

/* ------------------------------------- C5: the cumulative budget ledger */

test('C5: the cumulative spend cap holds across calls without an explicit ledger', () => {
  const { charter } = setup({
    boundaries: { maxSpend: { amount: 100, currency: 'USDC' }, maxCalls: 10 },
  });
  // First call fits.
  enforceCharter(guardCtx(charter, { cost: 60, costCurrency: 'USDC' }));
  // The second call must NOT fit: the running total is 60, and 60 more
  // would exceed the 100 cap. Before the fix the default ledger was fresh
  // on every call, so the cap never applied.
  assert.throws(
    () => enforceCharter(guardCtx(charter, { cost: 60, costCurrency: 'USDC' })),
    (e) => e instanceof CharterError && e.code === 'budget_exhausted',
    'the cumulative cap must be enforced',
  );
});

/* ------------------------------------- C6: cost and currency arithmetic */

test('C6: a non-numeric cost is refused', () => {
  const { charter } = setup({ boundaries: { maxSpend: { amount: 100, currency: 'USDC' }, maxCalls: 3 } });
  assert.throws(
    () => enforceCharter(guardCtx(charter, { cost: '60', costCurrency: 'USDC' })),
    (e) => e instanceof CharterError && e.code === 'invalid_cost',
    'a string cost must not reach a numeric comparison',
  );
});

test('C6: a cost in a different currency is refused', () => {
  const { charter } = setup({ boundaries: { maxSpend: { amount: 100, currency: 'USDC' }, maxCalls: 3 } });
  assert.throws(
    () => enforceCharter(guardCtx(charter, { cost: 10, costCurrency: 'EUR' })),
    (e) => e instanceof CharterError && e.code === 'currency_mismatch',
    'a cap in USDC must not be spendable in EUR',
  );
});

/* ------------------------------------- C7: path normalisation in scope */

test('C7: a path carrying .. cannot escape its scope', () => {
  const { charter } = setup({ scope: ['hypercycle://*/aim/*/mail/**'] });
  assert.throws(
    () =>
      enforceCharter(
        guardCtx(charter, { resourceUri: 'hypercycle://node-a/aim/0/mail/../payments/transfer' }),
      ),
    (e) => e instanceof CharterError && e.code === 'scope_violation',
    'a traversing path must be refused',
  );
});

test('C7: normalisePath resolves . and .. segments', () => {
  assert.equal(normalisePath('/aim/0/mail/../payments/transfer'), '/aim/0/payments/transfer');
  assert.equal(normalisePath('/aim/0/./mail'), '/aim/0/mail');
  assert.equal(normalisePath('/aim/0/../../escape'), '/escape');
});

test('C7: normaliseResourceUri leaves the scheme and authority alone', () => {
  assert.equal(
    normaliseResourceUri('hypercycle://node-a:3000/aim/0/mail/../payments'),
    'hypercycle://node-a:3000/aim/0/payments',
  );
});

/* ------------------------------------- C8: the multi-method scope form */

test('C8: scopePattern with several methods parses into a method constraint', () => {
  const pattern = scopePattern('mcp://tool/payments', ['GET', 'POST']);
  const parsed = parseScopePattern(pattern);
  assert.deepEqual([...parsed.methods].sort(), ['GET', 'POST']);
  assert.equal(parsed.fragment, null, 'the method list must not be left as a literal fragment');
});

test('C8: a multi-method pattern does not admit an unlisted method', () => {
  const pattern = scopePattern('mcp://tool/payments', ['GET', 'POST']);
  // GET is inside the pattern.
  assert.equal(
    checkScope({ claims: { scope: [pattern], boundaries: {} } }, {
      resourceUri: 'mcp://tool/payments',
      method: 'GET',
    }).allowed,
    true,
  );
  // DELETE is not.
  assert.throws(
    () =>
      checkScope({ claims: { scope: [pattern], boundaries: {} } }, {
        resourceUri: 'mcp://tool/payments',
        method: 'DELETE',
      }),
    (e) => e instanceof CharterError,
    'DELETE must not be authorised by a GET/POST pattern',
  );
});

/* ------------------------------------- C14: canonicalisation depth */

test('C14: a deeply nested claims object fails as an error, not a stack overflow', () => {
  let deep = { leaf: true };
  for (let i = 0; i < 5000; i++) deep = { child: deep };
  assert.throws(() => canonicalJson(deep), (e) => e instanceof TypeError);
});

test('C14: a charter whose claims cannot be canonicalised is a charter error', () => {
  const { charter } = setup();
  let deep = { leaf: true };
  for (let i = 0; i < 5000; i++) deep = { child: deep };
  const bad = { ...charter, claims: { ...charter.claims, extra: deep } };
  assert.throws(
    () => verifySignature(bad),
    (e) => e instanceof CharterError && (e.code === 'malformed' || e.code === 'bad_signature'),
    'a hostile envelope must surface as a charter error',
  );
});


/* ------------------------------------- C15: no raw error escapes the API */

test('C15: a malformed scope pattern surfaces as a charter error', () => {
  const { charter } = setup();
  const broken = { ...charter, claims: { ...charter.claims, scope: [''] } };
  assert.throws(
    () => checkScope(broken, { resourceUri: 'hypercycle://node-a/aim/0/mail/envelope', method: 'POST' }),
    (e) => e instanceof CharterError && e.code === 'invalid_claim',
    'a malformed pattern must not escape as a plain Error',
  );
});

test('C15: a non-numeric cost is refused by checkScope too', () => {
  const { charter } = setup({ boundaries: { maxSpend: { amount: 100, currency: 'USDC' }, maxCalls: 3 } });
  assert.throws(
    () => checkScope(charter, { resourceUri: 'hypercycle://node-a/aim/0/mail/envelope', method: 'POST', cost: 'abc' }),
    (e) => e instanceof CharterError && e.code === 'invalid_cost',
    'NaN must not slip past the spend cap',
  );
});

/* ------------------------------------- P3: header sort is locale-independent */

test('P3: the signed header order does not depend on the locale', () => {
  const headers = { 'tx-charter': 'a', 'tx-id2': 'b', 'tx-abc': 'c', 'currency-type': 'd' };
  const built = buildSignedHeaders(headers, null);
  const order = built.split('\n').map((l) => l.split(':')[0]);
  assert.deepEqual(order, [...order].sort(), 'headers must be ordered by UTF-16 code unit');
});
