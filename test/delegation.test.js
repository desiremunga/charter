import test from 'node:test';
import assert from 'node:assert/strict';
import { issueCharter, verifyCharter } from '../src/charter.js';
import { generateKeyPair } from '../src/keys.js';

function root() {
  const principal = generateKeyPair();
  const agent = generateKeyPair();
  const charter = issueCharter({
    issuerPrivateKey: principal.privateKey,
    issuerDid: principal.did,
    principalDid: principal.did,
    delegateeDid: agent.did,
    scope: ['hypercycle://*/aim/*/mail/**', 'mcp://tool/payments#transfer'],
    boundaries: { maxSpend: { amount: 5000, currency: 'USDC' }, maxCalls: 10 },
    ttlSeconds: 3600,
  });
  return { principal, agent, charter };
}

test('a delegated charter narrowing scope is valid', () => {
  const { principal, agent, charter } = root();

  const sub = issueCharter({
    issuerPrivateKey: agent.privateKey,
    issuerDid: agent.did,
    principalDid: principal.did,
    delegateeDid: generateKeyPair().did,
    scope: ['hypercycle://*/aim/*/mail/**'],
    boundaries: { maxSpend: { amount: 1000, currency: 'USDC' }, maxCalls: 2 },
    ttlSeconds: 600,
    parent: charter,
  });

  const res = verifyCharter(sub, { resolveParent: (id) => (id === charter.claims.delegationId ? charter : null) });
  assert.equal(res.ok, true);
  assert.equal(res.chain.length, 2);
  assert.equal(res.chain[0], charter.claims.delegationId);
});

test('a delegated charter cannot widen the scope', () => {
  const { principal, agent, charter } = root();

  assert.throws(
    () => issueCharter({
      issuerPrivateKey: agent.privateKey,
      issuerDid: agent.did,
      principalDid: principal.did,
      delegateeDid: generateKeyPair().did,
      scope: ['hypercycle://*/aim/*/payments/**'],
      ttlSeconds: 600,
      parent: charter,
    }),
    (e) => e.code === 'scope_escalation',
  );
});

test('a delegated charter cannot raise the spend cap', () => {
  const { principal, agent, charter } = root();

  assert.throws(
    () => issueCharter({
      issuerPrivateKey: agent.privateKey,
      issuerDid: agent.did,
      principalDid: principal.did,
      delegateeDid: generateKeyPair().did,
      scope: ['hypercycle://*/aim/*/mail/**'],
      boundaries: { maxSpend: { amount: 999999, currency: 'USDC' } },
      ttlSeconds: 600,
      parent: charter,
    }),
    (e) => e.code === 'boundary_escalation',
  );
});

test('a delegated charter cannot outlive its parent', () => {
  const { principal, agent, charter } = root();

  assert.throws(
    () => issueCharter({
      issuerPrivateKey: agent.privateKey,
      issuerDid: agent.did,
      principalDid: principal.did,
      delegateeDid: generateKeyPair().did,
      scope: ['hypercycle://*/aim/*/mail/**'],
      ttlSeconds: 999999,
      parent: charter,
    }),
    (e) => e.code === 'expiry_escalation',
  );
});

test('a delegated charter inherits the parent spend cap when it omits one', () => {
  const { principal, agent, charter } = root();

  const sub = issueCharter({
    issuerPrivateKey: agent.privateKey,
    issuerDid: agent.did,
    principalDid: principal.did,
    delegateeDid: generateKeyPair().did,
    scope: ['hypercycle://*/aim/*/mail/**'],
    ttlSeconds: 600,
    parent: charter,
  });

  assert.equal(sub.claims.boundaries.maxSpend.amount, 5000);
});

test('a chain issued by someone other than the parent delegatee is rejected', () => {
  const { principal, charter } = root();
  const stranger = generateKeyPair();

  const forged = issueCharter({
    issuerPrivateKey: stranger.privateKey,
    issuerDid: stranger.did,
    principalDid: principal.did,
    delegateeDid: generateKeyPair().did,
    scope: ['hypercycle://*/aim/*/mail/**'],
    ttlSeconds: 600,
    parent: charter,
  });

  assert.throws(
    () => verifyCharter(forged, { resolveParent: () => charter }),
    (e) => e.code === 'chain_invalid',
  );
});

test('a broken chain is rejected when the parent is missing', () => {
  const { principal, agent, charter } = root();
  const sub = issueCharter({
    issuerPrivateKey: agent.privateKey,
    issuerDid: agent.did,
    principalDid: principal.did,
    delegateeDid: generateKeyPair().did,
    scope: ['hypercycle://*/aim/*/mail/**'],
    ttlSeconds: 600,
    parent: charter,
  });

  assert.throws(
    () => verifyCharter(sub, { resolveParent: () => null }),
    (e) => e.code === 'chain_broken',
  );
});

test('a chain with no resolver is rejected rather than silently trusted', () => {
  const { principal, agent, charter } = root();
  const sub = issueCharter({
    issuerPrivateKey: agent.privateKey,
    issuerDid: agent.did,
    principalDid: principal.did,
    delegateeDid: generateKeyPair().did,
    scope: ['hypercycle://*/aim/*/mail/**'],
    ttlSeconds: 600,
    parent: charter,
  });

  assert.throws(() => verifyCharter(sub), (e) => e.code === 'chain_unverifiable');
});

test('a three-level chain is verified all the way up', () => {
  const { principal, agent, charter } = root();
  const sub2 = generateKeyPair();

  const mid = issueCharter({
    issuerPrivateKey: agent.privateKey,
    issuerDid: agent.did,
    principalDid: principal.did,
    delegateeDid: sub2.did,
    scope: ['hypercycle://*/aim/*/mail/**'],
    boundaries: { maxSpend: { amount: 500, currency: 'USDC' } },
    ttlSeconds: 900,
    parent: charter,
  });

  const leaf = issueCharter({
    issuerPrivateKey: sub2.privateKey,
    issuerDid: sub2.did,
    principalDid: principal.did,
    delegateeDid: generateKeyPair().did,
    scope: ['hypercycle://*/aim/*/mail/**'],
    boundaries: { maxSpend: { amount: 100, currency: 'USDC' } },
    ttlSeconds: 600,
    parent: mid,
  });

  const byId = new Map([
    [charter.claims.delegationId, charter],
    [mid.claims.delegationId, mid],
  ]);
  const res = verifyCharter(leaf, { resolveParent: (id) => byId.get(id) ?? null });

  assert.equal(res.ok, true);
  assert.equal(res.chain.length, 3);
  assert.deepEqual(res.chain, [
    charter.claims.delegationId,
    mid.claims.delegationId,
    leaf.claims.delegationId,
  ]);
});

test('a broken grandparent link fails the whole chain', () => {
  const { principal, agent, charter } = root();
  const sub2 = generateKeyPair();

  const mid = issueCharter({
    issuerPrivateKey: agent.privateKey,
    issuerDid: agent.did,
    principalDid: principal.did,
    delegateeDid: sub2.did,
    scope: ['hypercycle://*/aim/*/mail/**'],
    ttlSeconds: 900,
    parent: charter,
  });

  const leaf = issueCharter({
    issuerPrivateKey: sub2.privateKey,
    issuerDid: sub2.did,
    principalDid: principal.did,
    delegateeDid: generateKeyPair().did,
    scope: ['hypercycle://*/aim/*/mail/**'],
    ttlSeconds: 600,
    parent: mid,
  });

  // The resolver can find the immediate parent but not the root.
  const byId = new Map([[mid.claims.delegationId, mid]]);
  assert.throws(
    () => verifyCharter(leaf, { resolveParent: (id) => byId.get(id) ?? null }),
    (e) => e.code === 'chain_broken',
  );
});

test('a cyclic parent resolver is stopped rather than recursing forever', () => {
  const { principal, agent, charter } = root();
  const sub = issueCharter({
    issuerPrivateKey: agent.privateKey,
    issuerDid: agent.did,
    principalDid: principal.did,
    delegateeDid: generateKeyPair().did,
    scope: ['hypercycle://*/aim/*/mail/**'],
    ttlSeconds: 600,
    parent: charter,
  });

  // A resolver that always returns the same charter creates a cycle.
  assert.throws(
    () => verifyCharter(sub, { resolveParent: () => sub }),
    (e) => e.code === 'chain_too_deep' || e.code === 'chain_invalid',
  );
});
