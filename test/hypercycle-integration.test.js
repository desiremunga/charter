import test from 'node:test';
import assert from 'node:assert/strict';
import { issueCharter } from '../src/charter.js';
import { generateKeyPair } from '../src/keys.js';
import { CharterClient } from '../src/hypercycle/client.js';
import { signMessage } from '../src/hypercycle/secp256k1.js';
import { createMockCharterNode } from './helpers/mock-charter-node.js';

async function scenario(overrides = {}) {
  const principal = generateKeyPair();
  const agent = generateKeyPair();

  const charter = issueCharter({
    issuerPrivateKey: principal.privateKey,
    issuerDid: principal.did,
    principalDid: principal.did,
    delegateeDid: agent.did,
    scope: ['hypercycle://mock-node/aim/*/mail/**'],
    boundaries: { maxSpend: { amount: 5000, currency: 'USDC' }, maxCalls: 3 },
    ttlSeconds: 3600,
    ...overrides.charter,
  });

  const node = createMockCharterNode({
    operatorPrivateKey: overrides.operatorPrivateKey,
    authority: 'mock-node',
    ...overrides.node,
  });
  const listening = await node.listen();

  const client = new CharterClient({
    node: listening.url,
    delegateeKey: agent.privateKey,
    charter,
    privateKey: node.operatorPrivateKey,
    sender: node.operatorAddress,
  });
  client.useSigner((message) => signMessage(node.operatorPrivateKey, message));

  return { principal, agent, charter, node, listening, client };
}

test('a chartered call is accepted by the node', async (t) => {
  const { node, listening, client } = await scenario();
  t.after(() => listening.close());

  const res = await client.callAim({ slot: 0, actionPath: 'mail/envelope', payload: { bucket: 'b', envelope: { a: 1 } } });
  assert.equal(res.status, 200);
  assert.equal(node.state.calls.length, 1);
  assert.equal(node.state.calls[0].delegationId !== null, true);
  assert.equal(node.state.rejected.length, 0);
});

test('a call with no charter is refused by the node', async (t) => {
  const { node, listening } = await scenario();
  t.after(() => listening.close());

  // Speak raw Protocol V2 with no tx-charter header.
  const { buildProtocol2Message, buildSignedHeaders, hashBody } = await import('../src/hypercycle/protocol.js');
  const nonceRes = await fetch(`${listening.url}/nonce`, {
    method: 'GET',
    headers: { 'tx-sender': node.operatorAddress, 'tx-origin': node.operatorAddress, 'tx-protocol': '2', 'currency-type': 'USDC', 'tx-driver': 'ethereum', 'hypc-program': '' },
  });
  const { nonce } = await nonceRes.json();

  const body = JSON.stringify({ bucket: 'b', envelope: {} });
  const hashed = hashBody(body);
  const headers = {
    'tx-sender': node.operatorAddress,
    'tx-origin': node.operatorAddress,
    'tx-nonce': nonce,
    'tx-protocol': '2',
    'currency-type': 'USDC',
    'tx-driver': 'ethereum',
    'hypc-program': '',
    'Content-Type': 'application/json',
  };
  const message = buildProtocol2Message({ method: 'POST', uriPath: '/aim/0/mail/envelope', signedHeaders: buildSignedHeaders(headers, hashed) });
  headers['tx-signature'] = signMessage(node.operatorPrivateKey, message);

  const res = await fetch(`${listening.url}/aim/0/mail/envelope`, { method: 'POST', headers, body });
  assert.equal(res.status, 403);
  const json = await res.json();
  assert.equal(json.code, 'missing_charter');
  assert.equal(node.state.calls.length, 0);
});

test('a call outside the charter scope is refused', async (t) => {
  const { node, listening, client } = await scenario();
  t.after(() => listening.close());

  await assert.rejects(
    () => client.callAim({ slot: 0, actionPath: 'payments/transfer', payload: {} }),
    (err) => {
      assert.equal(err.status, 403);
      assert.equal(JSON.parse(err.body).code, 'scope_violation');
      return true;
    },
  );
  assert.equal(node.state.calls.length, 0);
  assert.equal(node.state.rejected[0].reason, 'scope_violation');
});

test('a call with a tampered charter is refused', async (t) => {
  const { node, listening, client, charter } = await scenario();
  t.after(() => listening.close());

  // The agent tries to widen its own scope in transit.
  const widened = {
    ...charter,
    claims: { ...charter.claims, scope: ['hypercycle://mock-node/aim/*/payments/**'] },
  };
  client.charter = widened;

  await assert.rejects(
    () => client.callAim({ slot: 0, actionPath: 'payments/transfer', payload: {} }),
    (err) => {
      assert.equal(err.status, 403);
      assert.equal(JSON.parse(err.body).code, 'bad_signature');
      return true;
    },
  );
  assert.equal(node.state.calls.length, 0);
});

test('a charter presented by the wrong agent is refused', async (t) => {
  const { node, listening, client, agent } = await scenario();
  t.after(() => listening.close());

  const impostor = generateKeyPair();
  client.delegateeKey = impostor.privateKey;

  await assert.rejects(
    () => client.callAim({ slot: 0, actionPath: 'mail/envelope', payload: { bucket: 'b' } }),
    (err) => {
      assert.equal(err.status, 403);
      assert.equal(JSON.parse(err.body).code, 'holder_binding_violation');
      return true;
    },
  );
  assert.equal(node.state.calls.length, 0);
  assert.equal(agent.did.length > 0, true);
});

test('the call budget is enforced across calls', async (t) => {
  const { node, listening, client } = await scenario({
    charter: { boundaries: { maxSpend: { amount: 5000, currency: 'USDC' }, maxCalls: 2 } },
  });
  t.after(() => listening.close());

  await client.callAim({ slot: 0, actionPath: 'mail/envelope', payload: { bucket: 'b' } });
  await client.callAim({ slot: 0, actionPath: 'mail/envelope', payload: { bucket: 'b' } });

  await assert.rejects(
    () => client.callAim({ slot: 0, actionPath: 'mail/envelope', payload: { bucket: 'b' } }),
    (err) => {
      assert.equal(err.status, 403);
      assert.equal(JSON.parse(err.body).code, 'call_budget_exhausted');
      return true;
    },
  );
  assert.equal(node.state.calls.length, 2);
});

test('the spend budget is enforced cumulatively', async (t) => {
  const { node, listening, client } = await scenario({
    charter: { boundaries: { maxSpend: { amount: 250, currency: 'USDC' }, maxCalls: 100 } },
  });
  t.after(() => listening.close());

  await client.callAim({ slot: 0, actionPath: 'mail/envelope', payload: { bucket: 'b' } });
  await client.callAim({ slot: 0, actionPath: 'mail/envelope', payload: { bucket: 'b' } });

  await assert.rejects(
    () => client.callAim({ slot: 0, actionPath: 'mail/envelope', payload: { bucket: 'b' } }),
    (err) => {
      assert.equal(err.status, 403);
      assert.equal(JSON.parse(err.body).code, 'budget_exhausted');
      return true;
    },
  );
  assert.equal(node.state.calls.length, 2);
  assert.equal(node.ledger.spent(node.state.calls[0].delegationId, 'USDC'), 200);
});

test('the charter headers are covered by the protocol v2 signature', async (t) => {
  const { node, listening, client } = await scenario();
  t.after(() => listening.close());

  // If the Charter headers were outside the signed-header set, stripping
  // them from a captured request would still verify. Instead, we confirm
  // the node's own reconstruction includes them: a request whose Charter
  // header is altered in flight fails signature verification.
  const { buildProtocol2Message, buildSignedHeaders, hashBody } = await import('../src/hypercycle/protocol.js');
  const { encodeCharterHeader } = await import('../src/hypercycle/transport.js');

  const nonceRes = await fetch(`${listening.url}/nonce`, {
    method: 'GET',
    headers: { 'tx-sender': node.operatorAddress, 'tx-origin': node.operatorAddress, 'tx-protocol': '2', 'currency-type': 'USDC', 'tx-driver': 'ethereum', 'hypc-program': '' },
  });
  const { nonce } = await nonceRes.json();

  const body = JSON.stringify({ bucket: 'b', envelope: {} });
  const hashed = hashBody(body);
  const headers = {
    'tx-sender': node.operatorAddress,
    'tx-origin': node.operatorAddress,
    'tx-nonce': nonce,
    'tx-protocol': '2',
    'currency-type': 'USDC',
    'tx-driver': 'ethereum',
    'hypc-program': '',
    'Content-Type': 'application/json',
    'tx-charter': encodeCharterHeader(client.charter),
  };
  const message = buildProtocol2Message({ method: 'POST', uriPath: '/aim/0/mail/envelope', signedHeaders: buildSignedHeaders(headers, hashed) });
  headers['tx-signature'] = signMessage(node.operatorPrivateKey, message);

  // Swap the Charter header AFTER signing: the signature must no longer verify.
  headers['tx-charter'] = encodeCharterHeader({ ...client.charter, claims: { ...client.charter.claims, delegationId: 'other' } });

  const res = await fetch(`${listening.url}/aim/0/mail/envelope`, { method: 'POST', headers, body });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, 'signature does not verify');
});

test('a revoked charter is refused at the node', async (t) => {
  const { node, listening, client, charter, principal } = await scenario();
  t.after(() => listening.close());

  const { applyRevocation, revokeCharter } = await import('../src/charter.js');
  const revoked = applyRevocation(revokeCharter(charter, principal.privateKey, principal.did), new Map(), charter);

  const node2 = createMockCharterNode({ authority: 'mock-node', revoked });
  const listening2 = await node2.listen();
  t.after(() => listening2.close());

  const client2 = new CharterClient({
    node: listening2.url,
    delegateeKey: client.delegateeKey,
    charter,
    privateKey: node2.operatorPrivateKey,
    sender: node2.operatorAddress,
  });
  client2.useSigner((message) => signMessage(node2.operatorPrivateKey, message));

  await assert.rejects(
    () => client2.callAim({ slot: 0, actionPath: 'mail/envelope', payload: { bucket: 'b' } }),
    (err) => {
      assert.equal(err.status, 403);
      assert.equal(JSON.parse(err.body).code, 'revoked');
      return true;
    },
  );
});
