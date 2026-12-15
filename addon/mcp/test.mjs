#!/usr/bin/env node
/**
 * MCP conformance test for the Charter MCP server.
 *
 * This is not a unit test with a mocked transport — it spawns the real
 * server as a child process, speaks the real stdio JSON-RPC protocol to it,
 * and calls every tool the server advertises. If the server cannot complete
 * a handshake, this fails.
 *
 * Usage: node addon/mcp/test.mjs [apiBaseUrl]
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, 'server.js');
const API_BASE = process.argv[2] || 'http://127.0.0.1:4520';

let pass = 0;
let fail = 0;
const failures = [];

function check(name, ok, detail = '') {
  if (ok) {
    pass += 1;
    console.log(`  PASS  ${name}`);
  } else {
    fail += 1;
    failures.push(`${name} — ${detail}`);
    console.log(`  FAIL  ${name}  ${detail}`);
  }
}

/** A minimal JSON-RPC client over the server's stdio transport. */
class McpClient {
  constructor(child) {
    this.child = child;
    this.buffer = '';
    this.pending = new Map();
    this.nextId = 1;
    this.stderr = '';

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      let idx;
      while ((idx = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(JSON.stringify(msg.error)));
          else resolve(msg.result);
        }
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { this.stderr += d; });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    const payload = { jsonrpc: '2.0', id, method, params };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`timeout waiting for ${method}`));
        }
      }, 20000);
    });
  }

  notify(method, params = {}) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  /** Call a tool and return the concatenated text blocks. */
  async callTool(name, args = {}) {
    const res = await this.send('tools/call', { name, arguments: args });
    const text = (res.content || [])
      .filter((c) => c.type === 'text')
      .map((c) => c.text)
      .join('\n');
    return { text, isError: res.isError === true, raw: res };
  }
}

console.log(`\nCharter MCP conformance test -> ${API_BASE}\n`);

const child = spawn(process.execPath, [SERVER], {
  env: { ...process.env, CHARTER_API_URL: API_BASE },
  stdio: ['pipe', 'pipe', 'pipe'],
});
const mcp = new McpClient(child);

try {
  /* ------------------------------------------------------- handshake */

  console.log('handshake');
  const init = await mcp.send('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'charter-conformance-test', version: '1.0.0' },
  });
  check('initialize returns a protocol version', typeof init.protocolVersion === 'string', JSON.stringify(init));
  check('server identifies itself', init.serverInfo?.name === 'charter', JSON.stringify(init.serverInfo));
  check('server reports a version', typeof init.serverInfo?.version === 'string');
  mcp.notify('notifications/initialized');

  /* ----------------------------------------------------- tool listing */

  console.log('\ntool listing');
  const tools = await mcp.send('tools/list');
  const names = (tools.tools || []).map((t) => t.name);
  check('tools are advertised', names.length >= 7, `${names.length} tools`);
  for (const expected of [
    'charter_issue',
    'charter_list',
    'charter_verify',
    'charter_check_call',
    'charter_revoke',
    'charter_chain',
    'charter_audit',
  ]) {
    check(`tool ${expected} is present`, names.includes(expected), names.join(', '));
  }
  const everyToolHasDescription = (tools.tools || []).every((t) => typeof t.description === 'string' && t.description.length > 40);
  check('every tool has a usable description', everyToolHasDescription);
  const issueTool = (tools.tools || []).find((t) => t.name === 'charter_issue');
  check('charter_issue declares an input schema', Boolean(issueTool?.inputSchema?.properties?.scope));
  check('charter_issue declares a scope array', issueTool?.inputSchema?.properties?.scope?.type === 'array');

  /* ------------------------------------------------------ tool calls */

  console.log('\ntool calls');
  const keyRes = await mcp.callTool('charter_delegatee_key');
  check('charter_delegatee_key returns a did', /did:key:/.test(keyRes.text), keyRes.text.slice(0, 120));
  const delegateeDid = (keyRes.text.match(/did:key:\w+/) || [])[0];
  check('the delegatee did was extracted', Boolean(delegateeDid));

  const principalDid = 'did:key:z6MkkPiQqZ4cH8wPjK9dRcT7nBvY2sMxE3aQfG1hJ6kN';

  const issueRes = await mcp.callTool('charter_issue', {
    principalDid,
    delegateeDid,
    scope: ['hypercycle://*/aim/*/mail/**'],
    maxSpend: 250,
    currency: 'USDC',
    maxCalls: 25,
    allowedMethods: ['GET', 'POST'],
    ttlSeconds: 1800,
    label: 'mcp conformance',
  });
  check('charter_issue issues a charter', /Charter issued/.test(issueRes.text), issueRes.text.slice(0, 200));
  check('the issued summary names the scope', /hypercycle:\/\/\*\/aim\/\*\/mail\/\*\*/.test(issueRes.text));
  check('the issued summary names the boundaries', /max spend 250 USDC/.test(issueRes.text), issueRes.text.slice(0, 300));
  const delegationId = (issueRes.text.match(/delegation id\s*:\s*(\S+)/) || [])[1];
  check('the delegation id was captured', Boolean(delegationId));
  const shortId = (issueRes.text.match(/short id\s*:\s*(\S+)/) || [])[1];
  check('the short id was captured', Boolean(shortId), issueRes.text.slice(0, 200));

  const listRes = await mcp.callTool('charter_list');
  check('charter_list shows the charter', listRes.text.includes(delegationId || 'zzz'), listRes.text.slice(0, 200));

  const verifyRes = await mcp.callTool('charter_verify', { delegationId });
  check('charter_verify reports VALID', /VALID/.test(verifyRes.text), verifyRes.text.slice(0, 200));
  check('charter_verify shows the chain', /chain \(oldest first\)/.test(verifyRes.text));

  // The ledger DISPLAYS the short id, so that is the identifier an operator
  // will actually paste. It has to resolve, or the product lies about which
  // charter is meant. (This is the D9 defect, seen from the MCP surface.)
  const verifyByShort = await mcp.callTool('charter_verify', { delegationId: shortId });
  check('charter_verify accepts the short id', /VALID/.test(verifyByShort.text), verifyByShort.text.slice(0, 200));
  const listByShort = await mcp.callTool('charter_list');
  check('charter_list shows the short id', listByShort.text.includes(shortId || 'zzz'), listByShort.text.slice(0, 200));

  // The charter carries a spend limit, so the call has to state its cost
  // and the currency of that cost.
  const allowRes = await mcp.callTool('charter_check_call', {
    delegationId,
    resourceUri: 'hypercycle://node1/aim/2/mail/list',
    method: 'GET',
    cost: 1,
    costCurrency: 'USDC',
  });
  check('an in-scope call is ALLOWED', /ALLOWED/.test(allowRes.text), allowRes.text.slice(0, 200));

  const noCostRes = await mcp.callTool('charter_check_call', {
    delegationId,
    resourceUri: 'hypercycle://node1/aim/2/mail/list',
    method: 'GET',
  });
  check('a capped charter refuses a call that states no cost', /cost_unknown/.test(noCostRes.text), noCostRes.text.slice(0, 200));

  const denyRes = await mcp.callTool('charter_check_call', {
    delegationId,
    resourceUri: 'hypercycle://node1/aim/2/payments/transfer',
    method: 'POST',
  });
  check('an out-of-scope call is REFUSED', /REFUSED/.test(denyRes.text), denyRes.text.slice(0, 200));
  check('the refusal names the rule', /scope_violation/.test(denyRes.text), denyRes.text.slice(0, 200));

  const chainRes = await mcp.callTool('charter_chain');
  check('charter_chain renders a tree', /◆|└─/.test(chainRes.text), chainRes.text.slice(0, 200));

  const auditRes = await mcp.callTool('charter_audit', { limit: 20 });
  check('charter_audit returns rows', /charter\./.test(auditRes.text), auditRes.text.slice(0, 200));

  /* ---------------------------------------------------------- revoke */

  console.log('\nrevocation through MCP');
  const revokeRes = await mcp.callTool('charter_revoke', {
    delegationId,
    reason: 'mcp conformance test',
  });
  check('charter_revoke revokes', /Revoked/.test(revokeRes.text), revokeRes.text.slice(0, 200));

  const afterRes = await mcp.callTool('charter_check_call', {
    delegationId,
    resourceUri: 'hypercycle://node1/aim/2/mail/list',
    method: 'GET',
  });
  check('a revoked charter refuses calls', /REFUSED/.test(afterRes.text), afterRes.text.slice(0, 200));
  check('the refusal names revocation', /revoked/.test(afterRes.text), afterRes.text.slice(0, 200));

  /* ------------------------------------------- error surface sanity */

  console.log('\nerror handling');
  const badVerify = await mcp.callTool('charter_verify', { delegationId: 'does-not-exist' });
  check('an unknown charter is refused, not crashed', /REFUSED/.test(badVerify.text), badVerify.text.slice(0, 200));

  const badIssue = await mcp.callTool('charter_issue', {
    principalDid,
    delegateeDid,
    scope: [],
  });
  check('an empty scope is refused', /REFUSED/.test(badIssue.text), badIssue.text.slice(0, 200));
} catch (err) {
  fail += 1;
  failures.push(`harness error: ${err.message}`);
  console.log(`  FAIL  harness error: ${err.message}`);
  if (mcp.stderr) console.log(`  server stderr: ${mcp.stderr.slice(0, 600)}`);
} finally {
  child.kill();
}

console.log(`\n${pass} passed, ${fail} failed\n`);
if (fail) {
  for (const f of failures) console.log(`  FAILED: ${f}`);
  process.exit(1);
}
