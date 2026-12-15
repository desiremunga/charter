/**
 * MCP server for Charter — the assistant's tool surface.
 *
 * The assistant gets tools that answer the questions delegation authority
 * exists to answer:
 *
 *   "issue a charter so this agent can read mail but not send it",
 *   "is this charter still valid?",
 *   "may this agent make this call right now?",
 *   "revoke that charter",
 *   "show me the delegation chain and the audit trail".
 *
 * Design notes:
 *
 *  - The tools talk to the local HTTP API rather than to the library
 *    directly. The API is the platform's public surface, so there is one
 *    implementation of every rule - issuance, attenuation, revocation
 *    authority, chain verification - and one place where those rules live.
 *
 *  - Read-only tools say so in their descriptions; mutating tools say that
 *    they mutate state. A tool with no description is a silent integration
 *    failure: the assistant will not reliably pick it.
 *
 *  - No credentials. The API is reached over loopback. The issuer key never
 *    leaves the service and is never passed through this file.
 *
 *  - stdout is reserved for the MCP protocol. Diagnostics go to stderr,
 *    because a stray log line on stdout corrupts the JSON-RPC framing.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

/** Base URL of the local API. Configured by mcp/setup.js; never a secret. */
const API_BASE = String(
  process.env.CHARTER_API_URL || 'http://127.0.0.1:4520',
).replace(/\/+$/, '');

const server = new McpServer({
  name: 'charter',
  version: '1.0.0',
});

/* ------------------------------------------------------------------ http */

async function call(path, { method = 'GET', body = null } = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(`the Charter service returned a non-JSON response (HTTP ${res.status})`);
  }
  return payload;
}

/** The one text shape every tool returns. */
function text(value) {
  return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] };
}

/** A readable rendering of a charter summary. */
function renderSummary(s) {
  if (!s) return 'no charter';
  const b = s.boundaries || {};
  const limits = [];
  if (b.maxSpend) limits.push(`max spend ${b.maxSpend.amount} ${b.maxSpend.currency}`);
  if (b.maxCalls !== undefined) limits.push(`max calls ${b.maxCalls}`);
  if (b.allowedMethods?.length) limits.push(`methods ${b.allowedMethods.join('/')}`);
  const expires = new Date(s.expiresAt * 1000).toISOString();
  return [
    `delegation id : ${s.delegationId}`,
    `short id      : ${s.shortId}`,
    `status        : ${s.status}`,
    `principal     : ${s.principal}`,
    `delegatee     : ${s.delegatee}`,
    `issuer        : ${s.issuer}`,
    `scope         : ${(s.scope || []).join(', ')}`,
    `boundaries    : ${limits.join(', ') || 'none'}`,
    `expires       : ${expires}`,
    `parent        : ${s.parentDelegationId || 'none (root charter)'}`,
    `children      : ${s.childCount ?? 0}`,
  ].join('\n');
}

/* ----------------------------------------------------------------- tools */

server.tool(
  'charter_issue',
  'Issue a signed delegation charter for an AI agent. MUTATES state: creates a new charter in the ledger and signs it with the service issuer key. Use this when a principal authorises an agent to act within a bounded scope. The scope patterns are URI patterns where "*" matches one path segment and "**" matches any depth. A charter with a parentDelegationId is a delegation: it may only NARROW the parent, never widen it.',
  {
    principalDid: z.string().describe('did:key of the human or organisation being represented.'),
    delegateeDid: z.string().describe('did:key of the agent being authorised.'),
    scope: z.array(z.string()).describe('Scope URI patterns, e.g. "hypercycle://*/aim/*/mail/**" or "mcp://tool/payments#transfer".'),
    maxSpend: z.number().nonnegative().optional().describe('Maximum cumulative spend, in the currency below. Omit for no spend limit.'),
    currency: z.string().optional().describe('Currency of maxSpend, e.g. USDC. Defaults to USD.'),
    maxCalls: z.number().int().nonnegative().optional().describe('Maximum number of calls the agent may make under this charter.'),
    allowedMethods: z.array(z.string()).optional().describe('HTTP methods the agent may use, e.g. ["GET","POST"]. Omit for any method.'),
    ttlSeconds: z.number().int().positive().optional().describe('Lifetime in seconds. Defaults to 3600 (1 hour).'),
    parentDelegationId: z.string().optional().describe('Delegation id of the parent charter. When set, the new charter may only narrow the parent.'),
    instructions: z.string().optional().describe('Private operator instructions. Hashed into the claims; never published in the envelope.'),
    label: z.string().optional().describe('Human label for the ledger.'),
  },
  async (args) => {
    const boundaries = {};
    if (args.maxSpend !== undefined) {
      boundaries.maxSpend = { amount: args.maxSpend, currency: args.currency || 'USD' };
    }
    if (args.maxCalls !== undefined) boundaries.maxCalls = args.maxCalls;
    if (args.allowedMethods?.length) {
      boundaries.allowedMethods = args.allowedMethods.map((m) => String(m).toUpperCase());
    }
    const res = await call('/api/charters', {
      method: 'POST',
      body: {
        principalDid: args.principalDid,
        delegateeDid: args.delegateeDid,
        scope: args.scope,
        boundaries,
        instructions: args.instructions ?? null,
        ttlSeconds: args.ttlSeconds ?? 3600,
        parentDelegationId: args.parentDelegationId ?? null,
        label: args.label ?? null,
      },
    });
    if (!res.ok) {
      return text(`REFUSED (${res.error}): ${res.message}`);
    }
    return text(`Charter issued.\n\n${renderSummary(res.summary)}`);
  },
);

server.tool(
  'charter_list',
  'Read-only. List every charter in the ledger with its status, scope, boundaries and expiry. No side effects.',
  {},
  async () => {
    const res = await call('/api/charters');
    if (!res.charters?.length) return text('No charters have been issued yet.');
    const blocks = res.charters.map((s) => renderSummary(s));
    return text(`${res.charters.length} charter(s).\n\n${blocks.join('\n\n---\n\n')}`);
  },
);

server.tool(
  'charter_verify',
  'Read-only. Verify a charter end to end: issuer signature, expiry, revocation, and the whole delegation chain walked to its root. Use this to check whether a charter is still authoritative. A charter whose parent is missing from the ledger is REFUSED, not trusted.',
  {
    delegationId: z.string().optional().describe('Identifier of the charter to verify. Accepts the full delegation id, the short id shown in the ledger, or the claims digest - all three name the same charter. Omit to use the most recently issued charter.'),
  },
  async (args) => {
    let id = args.delegationId;
    if (!id) {
      const list = await call('/api/charters');
      if (!list.charters?.length) return text('There are no charters to verify.');
      id = list.charters[list.charters.length - 1].delegationId;
    }
    const res = await call('/api/verify', { method: 'POST', body: { charterId: id } });
    if (!res.ok) {
      return text(`REFUSED (${res.error}): ${res.message}`);
    }
    return text(
      `VALID.\n\ndelegation id : ${res.delegationId}\nissuer        : ${res.issuerDid}\nchain (oldest first):\n${res.chain.map((c, i) => `  ${i + 1}. ${c}`).join('\n')}`,
    );
  },
);

server.tool(
  'charter_check_call',
  'Read-only. Answer the node-side question: may this agent make this call, right now, under this charter? Checks the charter is valid and unrevoked, that the resource URI and method fall inside the scope, and that the cost fits the boundary. This does NOT spend anything - it is a check, not an execution.',
  {
    delegationId: z.string().describe('Identifier of the charter to check against. Accepts the full delegation id, the short id shown in the ledger, or the claims digest.'),
    resourceUri: z.string().describe('The resource URI of the proposed call, e.g. "hypercycle://node1/aim/2/mail/list".'),
    method: z.string().optional().describe('HTTP method of the proposed call, e.g. GET. Omit only when the charter does not restrict methods.'),
    cost: z.number().nonnegative().optional().describe('Cost of the call. Required when the charter carries a spend limit.'),
    costCurrency: z.string().min(1).optional().describe('Currency of the cost. Must match the charter spend currency when the charter has one.'),
  },
  async (args) => {
    const res = await call('/api/check', {
      method: 'POST',
      body: {
        charterId: args.delegationId,
        resourceUri: args.resourceUri,
        method: args.method ?? null,
        cost: args.cost ?? null,
        costCurrency: args.costCurrency ?? null,
      },
    });
    if (res.ok) {
      return text(`ALLOWED.\nmatched scope : ${res.matchedScope}\ndelegation id : ${res.delegationId}\nchain         : ${res.chain.join(' -> ')}`);
    }
    return text(`REFUSED (${res.error}): ${res.message}`);
  },
);

server.tool(
  'charter_revoke',
  'MUTATES state: revokes a charter immediately, by signing a revocation record with the service issuer key. Use this when authority must be withdrawn. A revoked charter stops authorising any call. The revocation is recorded in the audit trail.',
  {
    delegationId: z.string().describe('Identifier of the charter to revoke. Accepts the full delegation id, the short id shown in the ledger, or the claims digest.'),
    reason: z.string().optional().describe('Why it is being revoked. Recorded in the revocation record and the audit trail.'),
    revokerDid: z.string().optional().describe('Identity of the revoker. The service only signs with a key it holds for that identity, and only if that identity is the issuer, principal or delegatee of this charter. Omit to revoke as the service issuer.'),
  },
  async (args) => {
    const res = await call('/api/revoke', {
      method: 'POST',
      body: { delegationId: args.delegationId, reason: args.reason || 'revoked by operator' },
    });
    if (!res.ok) {
      return text(`REFUSED (${res.error}): ${res.message}`);
    }
    return text(`Revoked.\n\ndelegation id : ${args.delegationId}\nrevoked at    : ${res.revocation.record.revokedAt}\nreason        : ${res.revocation.record.reason}\nrevoker       : ${res.revocation.record.issuer.did}`);
  },
);

server.tool(
  'charter_chain',
  'Read-only. Show the delegation tree: which charters are roots, which were delegated from which, and the status of every link. Use this to understand how authority was narrowed.',
  {},
  async () => {
    const res = await call('/api/tree');
    if (!res.tree?.length) return text('No delegation chains exist yet.');
    const lines = [];
    const walk = (node, depth) => {
      const indent = '  '.repeat(depth);
      lines.push(`${indent}${depth === 0 ? '◆' : '└─'} ${node.shortId} [${node.status}] scope=${(node.scope || []).join(', ')}`);
      (node.children || []).forEach((c) => walk(c, depth + 1));
    };
    res.tree.forEach((r) => walk(r, 0));
    return text(lines.join('\n'));
  },
);

server.tool(
  'charter_audit',
  'Read-only. Read the audit trail: every issuance, verification, scope check, refusal and revocation, newest first, with the exact rule that decided each one. Use this to answer "what happened and why".',
  {
    limit: z.number().int().positive().optional().describe('Maximum number of rows to return. Defaults to 50.'),
  },
  async (args) => {
    const res = await call(`/api/audit?limit=${args.limit || 50}`);
    if (!res.rows?.length) return text('The audit trail is empty.');
    const lines = res.rows.map((r) => {
      const { at, event, ...rest } = r;
      const detail = Object.entries(rest)
        .filter(([, v]) => v !== null && v !== undefined && v !== '')
        .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`)
        .join(' ');
      return `${at}  ${event.padEnd(24)} ${detail}`;
    });
    return text(lines.join('\n'));
  },
);

server.tool(
  'charter_delegatee_key',
  'MUTATES state: generates a fresh Ed25519 keypair for a new agent and returns the did:key and the private key. Use this when a charter needs a delegatee that does not have a key yet. The service retains the private key in its protected local store so this delegatee can later delegate onward (a child charter must be signed by the parent delegatee, per the chain rule). Give the private key to the agent now: it is the agent\'s credential, and anyone holding it can act under the charters granted to that did.',
  {},
  async () => {
    const res = await call('/api/delegatee', { method: 'POST', body: {} });
    return text(
      `New delegatee keypair.\n\ndid:key      : ${res.did}\nprivate key : ${res.privateKey}\npublic key  : ${res.publicKey}\n\nThe private key is the agent's credential. Hand it over now and store it in the agent's own key material, not in chat.`,
    );
  },
);

/* ------------------------------------------------------------------ boot */

await server.connect(new StdioServerTransport());
// Diagnostics go to stderr; stdout carries the MCP framing.
console.error(`[charter] MCP server ready; API base ${API_BASE}`);
