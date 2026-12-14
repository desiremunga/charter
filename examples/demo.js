/**
 * End-to-end demonstration of Charter.
 *
 * Runs the full story against an in-process mock HyperCycle node:
 *
 *   1. A principal signs a Charter for an agent: scope, spend cap, deadline.
 *   2. The agent calls a HyperCycle AIM endpoint — accepted.
 *   3. The agent calls an endpoint outside the scope — refused.
 *   4. The agent widens its own scope in transit — refused (signature).
 *   5. Another agent tries to reuse the Charter — refused (holder binding).
 *   6. The principal revokes the Charter — refused.
 *   7. The principal delegates a narrowed Charter to a sub-agent — accepted.
 *
 * Run with:  node examples/demo.js
 */

import { issueCharter, revokeCharter, applyRevocation, verifyCharter } from '../src/charter.js';
import { generateKeyPair } from '../src/keys.js';
import { pathToFileURL } from 'node:url';
import { CharterClient } from '../src/hypercycle/client.js';
import { signMessage } from '../src/hypercycle/secp256k1.js';
import { createMockCharterNode } from '../test/helpers/mock-charter-node.js';

const line = (s) => process.stdout.write(`${s}\n`);
const ok = (s) => line(`  PASS  ${s}`);
const no = (s) => line(`  FAIL  ${s}`);
const step = (s) => line(`\n== ${s}`);

export async function runDemo() {
  // ---- actors -----------------------------------------------------------
  const principal = generateKeyPair();
  const agent = generateKeyPair();
  const subAgent = generateKeyPair();
  const stranger = generateKeyPair();

  line('CHARTER — verifiable delegation receipts for AI agents');
  line(`principal  ${principal.did}`);
  line(`agent      ${agent.did}`);

  // ---- 1. issue ---------------------------------------------------------
  step('1. The principal signs a Charter');
  const charter = issueCharter({
    issuerPrivateKey: principal.privateKey,
    issuerDid: principal.did,
    principalDid: principal.did,
    delegateeDid: agent.did,
    scope: ['hypercycle://demo-node/aim/*/mail/**'],
    boundaries: { maxSpend: { amount: 250, currency: 'USDC' }, maxCalls: 3 },
    instructions: 'Only send mail to the addresses on the whitelist.',
    ttlSeconds: 3600,
  });
  line(`  delegationId  ${charter.claims.delegationId}`);
  line(`  scope         ${charter.claims.scope.join(', ')}`);
  line(`  maxSpend      ${charter.claims.boundaries.maxSpend.amount} ${charter.claims.boundaries.maxSpend.currency}`);
  line(`  maxCalls      ${charter.claims.boundaries.maxCalls}`);
  line(`  instructions  ${charter.claims.instructionsHash ? 'committed as a hash, not carried in the envelope' : 'none'}`);
  line(`  envelope size ${JSON.stringify(charter).length} bytes`);

  // ---- node -------------------------------------------------------------
  const node = createMockCharterNode({ authority: 'demo-node' });
  const listening = await node.listen();
  line(`\n  mock HyperCycle node listening on ${listening.url}`);

  const client = new CharterClient({
    node: listening.url,
    delegateeKey: agent.privateKey,
    charter,
    privateKey: node.operatorPrivateKey,
    sender: node.operatorAddress,
  });
  client.useSigner((m) => signMessage(node.operatorPrivateKey, m));

  try {
    // ---- 2. allowed call ------------------------------------------------
    step('2. The agent makes a call inside its scope');
    const res = await client.callAim({ slot: 0, actionPath: 'mail/envelope', payload: { bucket: 'demo', envelope: { to: 'alice' } } });
    res.status === 200 ? ok(`node accepted the call (${res.data.id})`) : no(`expected 200, got ${res.status}`);

    // ---- 3. out of scope ------------------------------------------------
    step('3. The agent calls an endpoint outside its scope');
    try {
      await client.callAim({ slot: 0, actionPath: 'payments/transfer', payload: { amount: 10 } });
      no('expected the node to refuse');
    } catch (err) {
      const code = JSON.parse(err.body ?? '{}').code;
      code === 'scope_violation' ? ok(`node refused: ${code}`) : no(`expected scope_violation, got ${code}`);
    }

    // ---- 4. tampering ----------------------------------------------------
    step('4. The agent tries to widen its own scope in transit');
    const widened = { ...charter, claims: { ...charter.claims, scope: ['hypercycle://demo-node/aim/*/payments/**'] } };
    const tamperedClient = new CharterClient({
      node: listening.url,
      delegateeKey: agent.privateKey,
      charter: widened,
      privateKey: node.operatorPrivateKey,
      sender: node.operatorAddress,
    });
    tamperedClient.useSigner((m) => signMessage(node.operatorPrivateKey, m));
    try {
      await tamperedClient.callAim({ slot: 0, actionPath: 'payments/transfer', payload: { amount: 10 } });
      no('expected the node to refuse');
    } catch (err) {
      const code = JSON.parse(err.body ?? '{}').code;
      code === 'bad_signature' ? ok(`node refused: ${code}`) : no(`expected bad_signature, got ${code}`);
    }

    // ---- 5. replay by another agent --------------------------------------
    step('5. Another agent tries to reuse the Charter');
    const impostorClient = new CharterClient({
      node: listening.url,
      delegateeKey: stranger.privateKey,
      charter,
      privateKey: node.operatorPrivateKey,
      sender: node.operatorAddress,
    });
    impostorClient.useSigner((m) => signMessage(node.operatorPrivateKey, m));
    try {
      await impostorClient.callAim({ slot: 0, actionPath: 'mail/envelope', payload: { bucket: 'demo' } });
      no('expected the node to refuse');
    } catch (err) {
      const code = JSON.parse(err.body ?? '{}').code;
      code === 'holder_binding_violation' ? ok(`node refused: ${code}`) : no(`expected holder_binding_violation, got ${code}`);
    }

    // ---- 6. spend budget ------------------------------------------------
    step('6. The agent exhausts its spend budget');
    await client.callAim({ slot: 0, actionPath: 'mail/envelope', payload: { bucket: 'demo' } });
    try {
      await client.callAim({ slot: 0, actionPath: 'mail/envelope', payload: { bucket: 'demo' } });
      no('expected the node to refuse');
    } catch (err) {
      const code = JSON.parse(err.body ?? '{}').code;
      ['budget_exhausted', 'call_budget_exhausted'].includes(code) ? ok(`node refused: ${code}`) : no(`expected a budget error, got ${code}`);
    }
    line(`  ledger for this charter: ${JSON.stringify(node.ledger.snapshot(charter.claims.delegationId))}`);

    // ---- 7. delegation chain --------------------------------------------
    step('7. The principal delegates a narrowed Charter to a sub-agent');
    const subCharter = issueCharter({
      issuerPrivateKey: agent.privateKey,
      issuerDid: agent.did,
      principalDid: principal.did,
      delegateeDid: subAgent.did,
      scope: ['hypercycle://demo-node/aim/*/mail/**'],
      boundaries: { maxSpend: { amount: 100, currency: 'USDC' }, maxCalls: 1 },
      ttlSeconds: 600,
      parent: charter,
    });
    const chain = verifyCharter(subCharter, { resolveParent: (id) => (id === charter.claims.delegationId ? charter : null) });
    ok(`chain verified: ${chain.chain.length} links`);

    try {
      issueCharter({
        issuerPrivateKey: agent.privateKey,
        issuerDid: agent.did,
        principalDid: principal.did,
        delegateeDid: subAgent.did,
        scope: ['hypercycle://demo-node/aim/*/payments/**'],
        ttlSeconds: 600,
        parent: charter,
      });
      no('expected the escalation to be refused');
    } catch (err) {
      err.code === 'scope_escalation' ? ok('escalated scope refused at issuance') : no(`unexpected error: ${err.code}`);
    }

    // ---- 8. revocation ---------------------------------------------------
    step('8. The principal revokes the Charter');
    const revoked = applyRevocation(revokeCharter(charter, principal.privateKey, principal.did, 'suspicious activity'), new Map(), charter);
    const revokedNode = createMockCharterNode({ authority: 'demo-node', revoked });
    const revokedListening = await revokedNode.listen();
    const revokedClient = new CharterClient({
      node: revokedListening.url,
      delegateeKey: agent.privateKey,
      charter,
      privateKey: revokedNode.operatorPrivateKey,
      sender: revokedNode.operatorAddress,
    });
    revokedClient.useSigner((m) => signMessage(revokedNode.operatorPrivateKey, m));
    try {
      await revokedClient.callAim({ slot: 0, actionPath: 'mail/envelope', payload: { bucket: 'demo' } });
      no('expected the node to refuse');
    } catch (err) {
      const code = JSON.parse(err.body ?? '{}').code;
      code === 'revoked' ? ok('node refused: revoked') : no(`expected revoked, got ${code}`);
    }
    await revokedListening.close();

    line('\n-- node activity --');
    line(`  accepted calls: ${node.state.calls.length}`);
    line(`  refused calls:  ${node.state.rejected.length}`);
    for (const r of node.state.rejected) line(`    ${r.route} -> ${r.reason}`);
  } finally {
    await listening.close();
  }

  line('\nDone.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runDemo().catch((err) => {
    process.stderr.write(`demo failed: ${err.stack}\n`);
    process.exit(1);
  });
}
