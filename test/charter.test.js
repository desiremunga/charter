import test from 'node:test';
import assert from 'node:assert/strict';
import { CharterError, applyRevocation, checkScope, issueCharter, revokeCharter, verifyCharter, verifySignature } from '../src/charter.js';
import { generateKeyPair } from '../src/keys.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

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

test('issued charter verifies', () => {
  const { charter } = setup();
  const res = verifyCharter(charter);
  assert.equal(res.ok, true);
  assert.equal(res.claims.delegatee.did.startsWith('did:key:z'), true);
});

test('signature does not verify over tampered claims', () => {
  const { charter } = setup();
  const tampered = {
    ...charter,
    claims: { ...charter.claims, boundaries: { maxSpend: { amount: 999999, currency: 'USDC' } } },
  };
  assert.throws(() => verifySignature(tampered), (e) => e instanceof CharterError && e.code === 'bad_signature');
});

test('tampering with the scope breaks verification', () => {
  const { charter } = setup();
  const tampered = { ...charter, claims: { ...charter.claims, scope: ['hypercycle://*/aim/*/mail/**', 'mcp://*'] } };
  assert.throws(() => verifySignature(tampered), (e) => e.code === 'bad_signature');
});

test('an expired charter is rejected', () => {
  const { charter } = setup({ ttlSeconds: 60 });
  assert.throws(
    () => verifyCharter(charter, { now: charter.claims.expiresAt + 120 }),
    (e) => e instanceof CharterError && e.code === 'expired',
  );
});

test('clock skew tolerates a slightly stale charter', () => {
  const { charter } = setup({ ttlSeconds: 60 });
  const res = verifyCharter(charter, { now: charter.claims.expiresAt + 10, clockSkewSeconds: 30 });
  assert.equal(res.ok, true);
});

test('a revoked charter is rejected', () => {
  const { charter, principal } = setup();
  const revoked = applyRevocation(revokeCharter(charter, principal.privateKey, principal.did, 'key compromise'), new Map(), charter);
  assert.throws(
    () => verifyCharter(charter, { revoked }),
    (e) => e instanceof CharterError && e.code === 'revoked',
  );
});

test('a forged revocation is rejected', () => {
  const { charter } = setup();
  const attacker = generateKeyPair();
  const revocation = revokeCharter(charter, attacker.privateKey, attacker.did);
  assert.throws(
    () => applyRevocation(revocation, new Map(), charter),
    (e) => e instanceof CharterError && (e.code === 'bad_signature' || e.code === 'unauthorised_revocation'),
  );
});

test('a revocation from a stranger is rejected even with a valid signature', () => {
  const { charter } = setup();
  const stranger = generateKeyPair();
  const revocation = revokeCharter(charter, stranger.privateKey, stranger.did);
  assert.throws(
    () => applyRevocation(revocation, new Map(), charter),
    (e) => e.code === 'unauthorised_revocation',
  );
});

test('a revocation derives its kid from the signing key when none is given', () => {
  const { charter, principal } = setup();
  const revocation = revokeCharter(charter, principal.privateKey);
  assert.equal(revocation.signature.kid, principal.did);
  assert.equal(revocation.record.issuer.did, principal.did);
  const set = applyRevocation(revocation, new Map(), charter);
  assert.equal(set.has(charter.claims.delegationId), true);
});

test('a revocation whose kid does not match its signing key is refused', () => {
  const { charter, principal } = setup();
  const other = generateKeyPair();
  // Declaring a revoker that is not the signing key must not mint a
  // record whose signature can never verify.
  assert.throws(
    () => revokeCharter(charter, principal.privateKey, other.did),
    (e) => e.code === 'key_mismatch',
  );
});

test('the delegatee may revoke its own charter', () => {
  const { charter, agent } = setup();
  const revocation = revokeCharter(charter, agent.privateKey, agent.did, 'agent stood down');
  const set = applyRevocation(revocation, new Map(), charter);
  assert.equal(set.has(charter.claims.delegationId), true);
});

test('a revocation targeting a different charter is rejected', () => {
  const { charter, principal } = setup();
  const other = setup().charter;
  const revocation = revokeCharter(other, principal.privateKey, principal.did);
  assert.throws(
    () => applyRevocation(revocation, new Map(), charter),
    (e) => e.code === 'mismatched_revocation',
  );
});

test('scope admits a matching call', () => {
  const { charter } = setup();
  // The charter carries a spend limit, so the call must state its cost AND
  // the currency of that cost. A cap of "5000 USDC" that can be spent as
  // 5000 EUR is not a cap.
  const res = checkScope(charter, {
    resourceUri: 'hypercycle://node-eu-1/aim/0/mail/envelope',
    method: 'POST',
    cost: 10,
    costCurrency: 'USDC',
  });
  assert.equal(res.allowed, true);
});

test('D40: a capped call that states a cost with no currency is refused', () => {
  const { charter } = setup();
  assert.throws(
    () => checkScope(charter, { resourceUri: 'hypercycle://node-eu-1/aim/0/mail/envelope', method: 'POST', cost: 10 }),
    (e) => e.code === 'currency_unknown',
  );
});

test('D40: a cost in a different currency is refused', () => {
  const { charter } = setup();
  assert.throws(
    () => checkScope(charter, {
      resourceUri: 'hypercycle://node-eu-1/aim/0/mail/envelope',
      method: 'POST',
      cost: 10,
      costCurrency: 'EUR',
    }),
    (e) => e.code === 'currency_mismatch',
  );
});

test('D40: the currency rule is the same rule in all three places', () => {
  // One implementation, in the core library. The guard and the service
  // both call it, so they cannot drift apart from the published checker.
  const src = fs.readFileSync(path.join(here, '..', 'src', 'charter.js'), 'utf8');
  assert.match(src, /export function assertCostCurrency\s*\(/, 'the core has no shared currency rule');
  const guard = fs.readFileSync(path.join(here, '..', 'src', 'hypercycle', 'guard.js'), 'utf8');
  assert.match(guard, /assertCostCurrency\(/, 'the guard does not use the shared rule');
  const engine = fs.readFileSync(path.join(here, '..', 'service', 'lib', 'engine.js'), 'utf8');
  assert.match(engine, /assertCostCurrency\(/, 'the service does not use the shared rule');
  // ...and neither keeps a second copy of the rule.
  assert.equal(/currency_mismatch['"]\s*,/.test(guard), false, 'the guard still has its own copy');
  assert.equal(/currency_mismatch['"]\s*,/.test(engine), false, 'the service still has its own copy');
});

test('a spend-capped charter refuses a call that states no cost', () => {
  const { charter } = setup();
  assert.throws(
    () => checkScope(charter, { resourceUri: 'hypercycle://node-eu-1/aim/0/mail/envelope', method: 'POST' }),
    (e) => e.code === 'cost_unknown',
  );
});

test('a charter with no spend limit accepts a call that states no cost', () => {
  const { charter } = setup({ boundaries: { maxCalls: 3 } });
  const res = checkScope(charter, { resourceUri: 'hypercycle://node-eu-1/aim/0/mail/envelope', method: 'POST' });
  assert.equal(res.allowed, true);
});

test('scope rejects a call outside the grant', () => {
  const { charter } = setup();
  assert.throws(
    () => checkScope(charter, { resourceUri: 'hypercycle://node-eu-1/aim/0/payments/transfer', method: 'POST' }),
    (e) => e instanceof CharterError && e.code === 'scope_violation',
  );
});

test('a disallowed method is rejected even when the URI matches', () => {
  const { charter } = setup({ scope: ['hypercycle://*/aim/*/mail/**#DELETE'] });
  assert.throws(
    () => checkScope(charter, { resourceUri: 'hypercycle://node-eu-1/aim/0/mail/envelope', method: 'POST' }),
    (e) => e.code === 'method_violation' || e.code === 'scope_violation',
  );
});

test('a method-restricted scope fails closed when the call supplies no method', () => {
  const { charter } = setup({ scope: ['hypercycle://*/aim/*/mail/**#POST'] });
  assert.throws(
    () => checkScope(charter, { resourceUri: 'hypercycle://node-eu-1/aim/0/mail/envelope' }),
    (e) => e.code === 'method_violation' || e.code === 'scope_violation',
  );
});

test('an allowedMethods boundary fails closed when the call supplies no method', () => {
  const { charter } = setup({ boundaries: { allowedMethods: ['POST'] } });
  assert.throws(
    () => checkScope(charter, { resourceUri: 'hypercycle://node-eu-1/aim/0/mail/envelope' }),
    (e) => e.code === 'method_violation',
  );
});

test('a cost above maxSpend is rejected', () => {
  const { charter } = setup();
  assert.throws(
    () => checkScope(charter, { resourceUri: 'hypercycle://node-eu-1/aim/0/mail/envelope', method: 'POST', cost: 99999 }),
    (e) => e.code === 'budget_violation',
  );
});

test('instructions are never carried in the envelope', () => {
  const { charter } = setup({ instructions: 'only transfer to the blue account' });
  const serialised = JSON.stringify(charter);
  assert.equal(serialised.includes('blue account'), false);
  assert.equal(charter.claims.instructionsHash !== null, true);
});

test('an issuer with a different key than the claimed issuer did cannot forge', () => {
  const principal = generateKeyPair();
  const impostor = generateKeyPair();
  const charter = issueCharter({
    issuerPrivateKey: impostor.privateKey,
    issuerDid: principal.did, // claim someone else issued it
    principalDid: principal.did,
    delegateeDid: generateKeyPair().did,
    scope: ['mcp://tool/*'],
  });
  assert.throws(() => verifySignature(charter), (e) => e.code === 'bad_signature');
});

test('an empty scope is rejected at issuance', () => {
  const principal = generateKeyPair();
  assert.throws(
    () => issueCharter({ principalDid: principal.did, delegateeDid: principal.did, scope: [] }),
    (e) => e.code === 'invalid_claim',
  );
});

test('a malformed scope pattern is rejected at issuance', () => {
  const principal = generateKeyPair();
  assert.throws(
    () => issueCharter({ principalDid: principal.did, delegateeDid: principal.did, scope: ['not-a-uri'] }),
    (e) => e.code === 'invalid_claim',
  );
});
