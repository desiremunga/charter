#!/usr/bin/env node
/**
 * Charter -> Mosaic Vault seeder.
 *
 * Writes the "Charter" knowledge box into the Mosaic Vault so the agent can
 * read what Charter is, how to use it, and what it will and will not do,
 * without the operator having to explain it.
 *
 * WHAT IS WRITTEN: policy material, tool contracts, endpoints, verification
 * commands. NEVER private keys, NEVER the issuer secret, NEVER delegatee
 * private keys, NEVER a raw charter signature blob. The box describes the
 * SERVICE; the service holds the KEYS.
 *
 * WHY THE WRITE GOES THROUGH THE APP: the sanctioned mutation path is the
 * preload bridge (window.electronAPI.vault.addBox / addEntry / updateEntry /
 * deleteEntry). The app rewrites vault.json wholesale on every change, so a
 * direct file write against a running instance is discarded. So:
 *
 *   - Mosaic running WITH a CDP port -> drive the live renderer over CDP.
 *   - Mosaic not running               -> write the files directly, in
 *                                          Mosaic's own shapes.
 *
 * The live MCP tool list is PROBED AT SEED TIME, not transcribed from the
 * source: a box that documents a tool the server no longer serves makes the
 * agent confidently call a tool that does not exist.
 *
 * Usage:
 *   node addon/vault/seed-vault.mjs            # seed (live if CDP is up)
 *   node addon/vault/seed-vault.mjs --verify   # verify only, change nothing
 *   node addon/vault/seed-vault.mjs --offline  # force the direct file path
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const APPDATA = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const VAULT_DIR = path.join(APPDATA, 'mosaic-companion');
const VAULT_INDEX = path.join(VAULT_DIR, 'vault.json');
const VAULT_CONTENT_DIR = path.join(VAULT_DIR, 'vault-content');
const AGENTS_FILE = path.join(VAULT_DIR, 'ai-agents.json');
const CDP_PORT = Number(process.env.MOSAIC_CDP_PORT || 9333);

const BOX_NAME = 'Charter';
const BOX_DESCRIPTION =
  'Charter - portable, revocable delegation receipts for AI agents: what an agent was ALLOWED to do, ' +
  'not what it did. Signed Charters with bounded scope, expiry, spend and call caps; delegable with ' +
  'attenuation, so a child can never exceed its parent; revocable by the issuer, principal or delegatee; ' +
  'bound to the holder so a stolen Charter cannot be replayed against a different call. It is the ' +
  'AUTHORISATION half of the story: Attestor proves what happened, Charter proves what was allowed. ' +
  'Local-only: loopback API on 4520, MCP server "charter", a Mosaic add-on tab, and a hash-style ' +
  'append-only audit trail. Not zero-knowledge yet - Phase 0 is a signed, verifiable, enforced core, ' +
  'with the Midnight binding reserved for later. 8 topics in total. Public operational knowledge only - ' +
  'no keys, no credentials, no charter signatures.';
const API_BASE = process.env.CHARTER_API || 'http://127.0.0.1:4520';
const MCP_SERVER = path.join(ROOT, 'addon', 'mcp', 'server.js');

// ---------------------------------------------------------------------------
// Live facts. Nothing here is transcribed from the README.
// ---------------------------------------------------------------------------

/** Probe the LIVE MCP server over real stdio JSON-RPC for its tool list. */
async function probeMcpTools() {
  const child = spawn(process.execPath, [MCP_SERVER], {
    env: { ...process.env, CHARTER_API: API_BASE },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  const pending = new Map();
  child.stdout.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    }
  });
  let nextId = 1;
  const send = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    const t = setTimeout(() => reject(new Error(`${method} timed out`)), 20000);
    pending.set(id, (m) => { clearTimeout(t); resolve(m); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });

  try {
    await send('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'charter-vault-seed', version: '1.0.0' },
    });
    const res = await send('tools/list', {});
    const tools = res.result?.tools || [];
    return {
      ok: true,
      count: tools.length,
      tools: tools.map((t) => ({
        name: t.name,
        required: t.inputSchema?.required || [],
        properties: Object.keys(t.inputSchema?.properties || {}),
      })),
    };
  } catch (err) {
    return { ok: false, count: 0, tools: [], error: err.message };
  } finally {
    child.kill();
  }
}

/** Probe the LIVE service for its health and inventory. */
async function probeService() {
  try {
    const res = await fetch(`${API_BASE}/api/health`, { signal: AbortSignal.timeout(4000) });
    const body = await res.json();
    return { ok: true, body };
  } catch (err) {
    return { ok: false, body: null, error: err.message };
  }
}

// ---------------------------------------------------------------------------
// The content. One labelled entry per topic.
// ---------------------------------------------------------------------------

// The canonical topic list. The verifier imports this so the two files can
// never drift: a hardcoded count here went stale the moment a topic was
// added, and the check failed for the wrong reason.
export const ENTRIES = [
  {
    label: 'What Charter is',
    content: [
      'Charter is a portable delegation-receipt system for AI agents. It answers the question that comes',
      'BEFORE the work: WAS THIS AGENT ALLOWED TO DO THAT?',
      '',
      'THE ONE-LINE DISTINCTION:',
      '  Attestor proves what happened. Charter proves what was allowed.',
      '',
      'A CHARTER is a signed statement that a PRINCIPAL (a human or an organisation) authorised a',
      'DELEGATEE (an AI agent) to act inside a bounded SCOPE, until a DEADLINE, under explicit',
      'BOUNDARIES. It travels with the request and is checked by the node before the work is served.',
      '',
      'THE LIFECYCLE: grant -> constrain/attenuate -> present -> execute -> prove -> audit/revoke.',
      '',
      'FOUR DISTINCT ROLES, and the distinction is enforced, not documentary:',
      '  ISSUER    signs the Charter. For a root Charter this is the Mosaic issuer.',
      '  PRINCIPAL is who the Charter is on behalf of.',
      '  DELEGATEE receives the authority and holds the key that matches its did:key.',
      '  HOLDER    proves possession at call time. The delegatee is the holder in normal operation.',
      '',
      'Where things live:',
      `Service root    : ${ROOT}`,
      `Machine API     : ${API_BASE} (loopback only)`,
      `Mosaic add-on  : ${path.join(ROOT, 'addon', 'mosaic-addon', 'charter')}`,
      `MCP server     : ${MCP_SERVER}`,
      `Audit report   : ${path.join(ROOT, 'docs', 'AUDIT-REPORT.md')}`,
      `Repository    : https://github.com/desiremunga/charter`,
      `GitHub package: @desiremunga/charter@0.1.1 (public, GitHub Packages)`,
      `Release       : https://github.com/desiremunga/charter/releases/tag/v0.1.1`,
      '',
      'Charter is the AUTHORISATION half of the story. Attestor is the EVIDENCE half. Charter is',
      'infrastructure, not a vertical application: other add-ons are expected to consume Charters',
      'rather than reimplement authorization.',
    ].join('\n'),
  },
  {
    label: 'How to use the Charter MCP tools',
    content: [
      'Charter is exposed to the agent as an MCP server named "charter". The tool list below was probed',
      'LIVE from the running server at seed time - it is not transcribed from documentation. If a tool',
      'is absent here, the server does not serve it.',
      '',
      '__TOOL_LIST__',
      '',
      'HOW THEY COMPOSE:',
      '1. charter_delegatee_key - mint a delegatee keypair. Call this FIRST: a Charter can only be',
      '   issued to a delegatee whose key the service holds. The private key it returns is the',
      "   agent's credential - it must be handed to the agent and never written into a Vault box.",
      '2. charter_issue - issue a Charter. principalDid and delegateeDid are required, plus scope.',
      '3. charter_verify - verify a Charter by delegationId. Reports validity and the reason.',
      '4. charter_check_call - ask whether a specific call is authorised RIGHT NOW, given the',
      '   resourceUri, method and cost. This is the pre-flight check; it returns the exact rule that',
      '   refused, or an authorisation.',
      '5. charter_revoke - withdraw a Charter, with a reason. The reason lands in both the revocation',
      '   record and the audit trail.',
      '6. charter_list / charter_chain / charter_audit - the ledger, the delegation tree, and the',
      '   append-only audit trail.',
      '',
      'DELEGATED ISSUANCE: charter_issue accepts parentDelegationId. A child Charter is signed by the',
      "PARENT'S DELEGATEE, not by the service issuer - that is what makes a chain mean something: the",
      'holder of the parent says I may do this, within less than they could. A child that tries to',
      'exceed its parent is REFUSED AT ISSUANCE, not merely flagged later.',
    ].join('\n'),
  },
  {
    label: 'The Charter HTTP API',
    content: [
      'The same semantics the MCP tools expose, as plain HTTP on the loopback interface. The MCP server',
      'talks to THIS API, so an agent and a human cannot observe different behaviour for the same',
      'charter.',
      '',
      'READ:',
      '  GET  /api/health          service health and charter inventory',
      '  GET  /api/inventory       counts by state (active, revoked, expired, delegated)',
      '  GET  /api/charters        every charter the service holds',
      '  GET  /api/charters/:id    one charter, by any of its identifiers',
      '  GET  /api/revocations     the revocation ledger',
      '  GET  /api/audit           the append-only audit trail',
      '  GET  /api/tree            the delegation tree',
      '  GET  /api/audit-report    the generated audit report',
      '',
      'WRITE:',
      '  POST /api/charters        issue a charter',
      '  POST /api/verify          verify a charter',
      '  POST /api/check           authorise one call against a charter',
      '  POST /api/revoke          revoke a charter, with a reason',
      '  POST /api/delegatee       mint a delegatee keypair',
      '',
      'The dashboard is served from the same origin at /app/ and the root / redirects there, so the',
      'operator UI and the API never drift apart.',
      '',
      '__SERVICE_STATE__',
    ].join('\n'),
  },
  {
    label: 'Scope grammar and what a Charter can authorise',
    content: [
      'A SCOPE is a list of URI patterns. A CALL is authorised only if it matches at least one of them',
      'and satisfies every boundary.',
      '',
      'PATTERN GRAMMAR:',
      '  *   exactly one path segment',
      '  **  zero or more remaining segments',
      'Optional scheme, authority, path, fragment and method constraints.',
      '',
      'PATTERNS IN USE:',
      '  hypercycle://*/aim/*/mail/**   mail endpoints across AIM nodes',
      '  mcp://tool/payments#transfer   one tool, one fragment',
      '  mcp://tool/*                   any tool under one authority',
      '',
      'BOUNDARIES, all enforced before the call is served:',
      '  expiresAt      the charter expires. An expired charter is a refusal.',
      '  maxSpend       a spend cap, with an optional currency.',
      '  maxCalls       a call count cap, tracked in a per-charter budget ledger.',
      '  allowedMethods an allow-list of HTTP methods.',
      '',
      'THE METHOD RULE IS FAIL-CLOSED: a missing method is NEVER permission. If a scope constrains the',
      'method, or the boundaries list allowed methods, a call that arrives WITHOUT a method is refused',
      '(method_violation). An omitted field is a denial, never a wildcard.',
    ].join('\n'),
  },
  {
    label: 'The trust model and the rules that cannot be bent',
    content: [
      'These are the invariants. They are enforced in code and covered by tests.',
      '',
      '1. A FORGED CHARTER IS REJECTED. Ed25519 signature over canonical (RFC 8785-style) claims.',
      '2. A CHARTER CANNOT BE ALTERED IN TRANSIT. It travels in the tx-charter header, which the',
      '   existing AIM Protocol V2 signature already covers, alongside tx-charter-holder.',
      '3. ANOTHER AGENT CANNOT REPLAY A STOLEN CHARTER. The holder attestation binds the delegatee',
      '   key to the method, the URI path, the body hash, the nonce and the charter id, so the same',
      '   proof does not work against a different call.',
      '4. A DELEGATED CHARTER MAY NEVER EXCEED ITS PARENT. Scope, spend, call count and expiry all',
      '   attenuate. Escalation is refused at issuance.',
      '5. EVERY ANCESTOR IN A CHAIN IS VERIFIED. The chain is walked to its root and reported',
      '   oldest-first. A missing parent is a refusal, not a pass. The walk is depth-capped so a',
      '   resolver cycle cannot hang the verifier.',
      '6. ONLY THE ISSUER, PRINCIPAL OR DELEGATEE MAY REVOKE. A revocation names its ACTUAL signing',
      '   key, and it cannot be aimed at a different charter.',
      '7. REVOCATION IS CHECKED BEFORE EXECUTION. Order: signature, well-formedness, expiry,',
      '   revocation, chain.',
      '8. THE ISSUER KEY NEVER LEAVES THE SERVICE. It lives in a protected local store. It is absent',
      '   from MCP configuration, renderer configuration, Vault entries, logs and source.',
      '9. THE RENDERER HOLDS NO AUTHORITY. It is a view over the service. Every mutation goes through',
      '   the one policy engine.',
      '10. THE MCP SURFACE AND THE HTTP API SHARE ONE ENGINE. There is no second implementation of',
      '    the rules to drift.',
      '11. ONE SERVICE, ONE AUTHORITY PLANE. The service is the trust anchor, so exactly one',
      '    instance may own a data directory. A store lock records the pid, port and issuer, and a',
      '    second instance refuses to start BY NAME rather than failing with a socket error. Two',
      '    services over one directory would be two trust anchors with different issuer keys - the',
      '    exact failure the audit caught in the wild.',
      '12. THE SIGNED CLAIMS NAME THE KEY THAT ACTUALLY SIGNED. Verification resolves the key',
      '    from the signature and requires the claims to name that same issuer. A Charter cannot',
      '    claim an issuer its signer never was.',
      '13. REVOCATION AUTHORITY COMES FROM THE SIGNING KEY. Not from a field inside the signed',
      '    bytes, which only proves what the signer CLAIMED. A record naming a different revoker',
      '    than the one that signed it is refused.',
      '14. A DELEGATED CHARTER MAY NEVER EXCEED ITS PARENT ON ANY BOUNDARY. Scope, spend, call',
      '    count, daily spend, allowed methods and expiry all attenuate - and a child that OMITS a',
      '    boundary its parent sets is claiming an unbounded permission, so it is refused. The',
      '    check runs at issuance AND at verification, from one shared helper.',
      '15. THE CUMULATIVE SPEND CAP ACTUALLY APPLIES. The budget ledger is shared and bounded, so',
      '    a sequence of small calls cannot drain an allowance. A cost that is not a finite number',
      '    is refused, and a cost in a different currency than the cap is refused.',
      '16. A PATH CARRYING .. CANNOT ESCAPE ITS SCOPE. The scope check runs against the resolved',
      '    path, so a traversal cannot reach an endpoint the Charter does not authorise.',
      '17. THE SERVICE VERIFIES ONLY THE CHARTERS IT ISSUED. A Charter handed in by a caller is a',
      '    POINTER, never evidence: the service looks the id up in its own store and verifies the',
      '    record it issued. A self-signed forgery cannot be laundered through the API, because a',
      '    signature that verifies against the forger own key proves identity, not authority.',
      '18. THE CLOCK BELONGS TO THE SERVER. The request body is never passed through as',
      '    verification options, so a caller cannot move the clock or widen the skew to resurrect',
      '    an expired Charter.',
      '19. THE NAMED REVOKER IS THE REVOKER THAT SIGNS. A named identity must be one the service',
      '    holds a key for, and it must be entitled for THAT charter. A supplied key that is not',
      '    the named revoker is refused.',
      '20. A SPEND CAP IS EVALUATED OR IT IS NOT A CAP. A call that does not state its cost',
      '    cannot be shown to fit inside a spend limit, so it is refused. The currency of the cost',
      '    must be the currency of the cap.',
      '21. A CHARTER IS A BOUNDED GRANT. The lifetime and the scope list are bounded, and an',
      '    empty method allow-list permits no method rather than every method.',
      '22. A RENDERED VERDICT IS NOT AN EMPTY PANEL. Every result panel clears its empty-state',
      '    class before it shows a verdict, so a result never renders inside an empty frame.',
      '23. THE APP SERVES AN INSTALLED COPY. A dev add-on is copied into the Mosaic profile and',
      '    the app serves that copy, so a renderer change only reaches the app after the',
      '    installer runs and the tab reloads. The live verifier proves which copy it tested.',
      '24. A PICKER MUST NOT HAND OVER A DEAD GRANT. The charter pickers default to the newest',
      '    LIVE charter, because the ledger is append-only and its oldest entries have expired',
      '    or been revoked. Every option still states its status, so nothing is hidden.',
      '25. A SPEND CAP IS ENFORCED IN ITS OWN CURRENCY. The amount of a cost is compared with',
      '    the cap AND the currency is compared with the currency of the cap, in the core',
      '    library, so the published checker, the HyperCycle guard and the service all',
      '    enforce the same rule. A cap of 5000 USDC is not spendable as EUR.',
      '26. THE SERVICE IS INSTALLED, NOT MERELY RUN. It is started at logon by a scheduled task',
      '    through a launcher that gives it no console, so closing a terminal cannot kill it, and',
      '    a watchdog restarts it if it stops answering. The watchdog kills only a process it can',
      '    positively identify from the store lock, never whatever happens to hold the port.',
      '27. THE LIVENESS PROBE IS CHEAP, AND A SILENCE IS NOT A VERDICT. The health endpoint does',
      '    not scale with the size of the ledger, and the watchdog tells three states apart:',
      '    healthy, answered-and-broken, and did-not-answer. Only the second may cause an',
      '    immediate kill, the third never does on its own, and the watchdog decision is',
      '    covered by its own regression suite.',
      '',
      'THE SERVICE IS A HIGH-VALUE TARGET. It holds the issuer key and the keys of the delegatees it',
      'minted, because onward delegation requires signing as the holder. It binds loopback only and',
      'the key files carry owner-only permissions. It must NOT be exposed off-loopback without',
      'authentication.',
      '',
      'AUDITED. Every invariant above is enforced in code and covered by a test. The audit found',
      'and fixed 43 defects. Six of the first eleven, ALL SIXTEEN of the first independent',
      'audit\'s findings, ALL NINE of the second\'s, and ALL THREE of the live-UI pass\'s would have',
      'shipped with a green unit suite:',
      '',
      '  - a persisted issuer key reloaded as a string rather than bytes;',
      '  - delegated children signed by the wrong party;',
      '  - delegated charters with no valid revoker;',
      '  - the API advertised three identifiers per charter and resolved almost none of them',
      '    consistently, so the id the operator ledger DISPLAYS returned not_found;',
      '  - the generated backdrops were gitignored, so a clean clone shipped no artwork at all;',
      '  - two authority planes were running over one product, with different issuer keys, and',
      '    nothing in the product said so - the service now refuses to let it happen.',
      '',
      'An INDEPENDENT read-only audit then found sixteen more, including two forgeries: a Charter',
      'whose claims could name a different issuer than the key that signed them, and a revocation',
      'whose authority came from a self-asserted field rather than from its signing key. Every one',
      'was reproduced with a proof script BEFORE anything was changed, and re-proven closed',
      'afterwards. The lesson is recorded deliberately: a green unit suite is not evidence of',
      'correctness, it is evidence that the tested cases pass.',
      '',
      'A SECOND independent read-only audit, aimed at the service rather than the library, found',
      'the SAME class of defect in a DIFFERENT layer: the service verified whatever envelope a',
      'caller handed it, the caller could move the server clock, and a named revoker was ignored.',
      'It also showed that the service had its own copy of rules the library already enforced -',
      'which is why the product now has ONE trust anchor, ONE resolver and ONE policy engine. Five',
      'of its findings were reproduced against an isolated service instance and fixed, and the',
      'reproductions exposed four more. All nine are now closed and regression-tested.',
      '',
      'A LIVE UI PASS then drove the real renderer inside the running Mosaic app and clicked the',
      'real buttons. It found a verdict that kept its panel\'s empty-state class, and it found',
      'that the app serves an INSTALLED COPY of the add-on - so a patched renderer can sit in the',
      'repository while the app keeps serving the old one. Both are fixed and regression-tested.',
      '',
      'The audit report is docs/AUDIT-REPORT.md. It records what was checked, what was found, and',
      'what is still unproven - including the things this box cannot claim.',
    ].join('\n'),
  },
  {
    label: 'How to run and verify Charter',
    content: [
      'FROM THE PROJECT ROOT:',
      '',
      '  npm test              the core library suite',
      '  npm run demo          the end-to-end core demonstration',
      '  npm run serve         start the HTTP service on 127.0.0.1:4520',
      '  npm run smoke         the service acceptance suite (needs the service running)',
      '  npm run probe         the service integrity probe (needs the service running)',
      '  npm run lock:test     the single-instance lock regression suite',
      '  npm run test:mcp      the MCP conformance suite (needs the service running)',
      '  npm run addon:install register the Mosaic add-on (backs up addon-state.json)',
      '  npm run mcp:setup     register the MCP plugin (backs up mcp-plugins.json)',
      '  npm run vault:seed    write the Charter knowledge box into the Mosaic Vault',
      '  npm run vault:verify  prove the agent can read that box, with a negative control',
      '',
      'VERIFICATION AGAINST THE LIVE MOSAIC APP (the app must run with --remote-debugging-port=9333):',
      '  npm run mosaic:restart   clean restart, so the app re-reads its add-on registry',
      '  npm run mosaic:verify    registered -> tabbed -> activated -> mounted',
      '  npm run mosaic:artwork   prove the generated artwork loads and paints in the webview',
      '  node addon/vault/select-charter-tab.mjs      mount the tab and prove the renderer ran',
      '  node addon/vault/verify-mcp-and-shot.mjs     prove the MCP server reconnected',
      '  npm run mosaic:live-ui    drive the REAL UI: click Issue, prove the ledger grew,',
      '                             then read an allowed and a refused verdict',
      '',
      'IMPORTANT: MOSAIC KEEPS ITS ADD-ON REGISTRY IN MEMORY. Writing addon-state.json puts the',
      'add-on on DISK, not on SCREEN. The app must be restarted before a freshly installed add-on',
      'appears, and installDev is refused in a packaged build, so there is no in-session route.',
      'This was audit finding D8.',
      '',
      'THE SERVICE RUNS AS A BACKGROUND PROCESS. Do not start a SECOND instance against the same',
      'port and the same data directory - the port is already taken and the second process will',
      'either fail to bind or corrupt the store. Check first:',
      '  node -e "fetch(\'http://127.0.0.1:4520/api/health\').then(r=>r.json()).then(console.log)"',
      '',
      'THE DASHBOARD: http://127.0.0.1:4520/ redirects to the add-on renderer. It is the same',
      'renderer the Mosaic tab shows, served from the API origin.',
      '',
      'THE AUDIT REPORT is at docs/AUDIT-REPORT.md in the project. It records the enforced security',
      'properties, the defects found and fixed, the risk register and the honest limitations.',
      '',
      'CI AND RELEASES:',
      '  Repository    https://github.com/desiremunga/charter',
      '  Package       @desiremunga/charter@0.1.1, published to GitHub Packages, public, and',
      '                linked to the repository. The npmjs name @mosaic/charter is still NOT',
      '                published - there is no npm identity or scope for it yet.',
      '  Release       v0.1.1, with the source tarball attached. v0.1.0 exists and is marked',
      '                superseded; its tag permanently carried the earlier broken publish',
      '                workflow, which is why a corrective release was cut.',
      '',
      '  TWO WORKFLOWS, ON PURPOSE:',
      '    test.yml   the REQUIRED release gate - Node 20 and 22 on Ubuntu and Windows, the',
      '               live-service/MCP job, and the packaging job. Six required jobs.',
      '    macos.yml  Node 20 and 22 on macOS, as a SEPARATE workflow.',
      '',
      '  WHY SEPARATE: a macOS job that waits for a runner and is then cancelled BEFORE it',
      '  starts reports exactly like a failing test. continue-on-error does not cover a',
      '  cancellation, and max-parallel gates execution rather than queueing. Moving macOS to',
      '  its own workflow is the only arrangement where a runner-capacity event cannot turn the',
      '  release gate red. The macOS run stays visible in the Actions tab either way.',
      '',
      '  WHAT A CANCELLED MACOS JOB MEANS: zero steps executed and no runner name. That is a',
      '  capacity event on the GitHub side, not a product failure. Do not report it as a failing',
      '  test, and do not hide it either - the audit report itemises every non-green run with',
      '  its reason.',
      '',
      '  THE PUBLISH JOB READS ITSELF BACK. It publishes, then re-reads the package through the',
      '  registry and the API, checks visibility and repository linkage, and installs it into a',
      '  clean directory and imports it, before the job is allowed to pass. A publish that was',
      '  not read back has not succeeded.',
      '',
      '__VERIFY_COUNTS__',
    ].join('\n'),
  },
  {
    label: 'The Mosaic operator dashboard',
    content: [
      'Charter ships as a TAB in the Mosaic app, and the same renderer is served at',
      'http://127.0.0.1:4520/ for use without the desktop app.',
      '',
      'SIX TABS:',
      '  Overview  the ledger - six live counters (total, active, expired, revoked, delegated,',
      '            revocation records) over a generated aurora hero.',
      '  Issue    mint a charter: delegatee, scope patterns, expiry, spend and call caps. A',
      '            delegatee can be minted for you, and its key must be handed over.',
      '  Verify   paste or pick a charter and see exactly why it passes or fails - which rule,',
      '            and which claim.',
      '  Simulate run a proposed call against a charter and see the authorisation or the exact',
      '            refusal, without sending anything. Scope violations, budget exhaustion, expiry and',
      '            revocation are all shown.',
      '  Chain    the delegation tree, oldest-first, with the attenuations between levels.',
      '  Audit    the append-only audit trail.',
      '',
      'REVOCATION IS IN THE UI. Every live row in the ledger and every node in the chain carries a',
      'Revoke button. It opens a confirmation dialog naming the target charter, requires a reason,',
      'and states that the revocation is signed by the issuer key and recorded in the audit trail.',
      'The reason lands in BOTH the revocation record and the audit trail. Cancelling revokes',
      'nothing - do not treat a closed dialog as a revocation.',
      '',
      'THE DASHBOARD HOLDS NO AUTHORITY. It cannot sign, issue or verify on its own; every mutation',
      'goes through the one policy engine in the service. Closing the browser tab does not revoke',
      'anything.',
    ].join('\n'),
  },
  {
    label: 'What Charter cannot do yet',
    content: [
      'AN HONEST STATEMENT OF THE LIMITS. Do not overstate Charter to a user.',
      '',
      'NOT ZERO-KNOWLEDGE. Phase 0 is a signed, verifiable, enforced core. There is no ZK proof and no',
      'selective disclosure yet. The canonical claim encoding is deliberately designed so a later',
      'Midnight binding hashes identical bytes, but that binding does not exist.',
      '',
      'NO COMPACT COMPILATION LOCALLY. This host has no Windows Compact compiler asset, no WSL2 and no',
      'Docker. Custom Compact contracts belong in Linux CI.',
      '',
      'NO PROOF SERVER. Proof generation requires a proof server or an HTTP proof provider. The',
      'verification-side code runs on Windows; proof artifacts come from CI.',
      '',
      'NO AUTHENTICATION ON THE LOCAL API. The CORS allow-list restricts browser origins but is not',
      'authentication. A local process can call the API. Phase 1 should add a per-session token',
      'published to the add-on over IPC.',
      '',
      'NO AUDIT-TRAIL ROTATION. The JSONL trail is append-only and unbounded. Fine at local scale.',
      '',
      'THE SERVICE RETAINS DELEGATEE PRIVATE KEYS. That is required by the chain rule - a delegatee must',
      'be able to sign its own children - but it makes the service a target for anyone who can read',
      'its data directory.',
      '',
      'NOT PUBLISHED TO npmjs. It IS published to GitHub Packages as @desiremunga/charter@0.1.1 -',
      'public, linked to the repository, and verified by reading it back and installing it clean.',
      'The intended npmjs name is @mosaic/charter, and that one is still NOT published: it needs',
      'an npm account and a scope, neither of which exists on this machine yet. The scope on',
      'GitHub Packages is forced by the repository owner - this account has no "mosaic"',
      'organisation, so the package scope is "desiremunga".',
    ].join('\n'),
  },
];

// ---------------------------------------------------------------------------
// Direct file path - used only when Mosaic is NOT running.
// ---------------------------------------------------------------------------

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function findOrCreateBox() {
  const index = readJson(VAULT_INDEX, { boxes: [] });
  if (!Array.isArray(index.boxes)) index.boxes = [];
  const existing = index.boxes.find((b) => b.name && b.name.toLowerCase() === BOX_NAME.toLowerCase());
  if (existing) {
    // THE DESCRIPTION IS PART OF THE CONTENT, AND IT GOES STALE THE MOMENT
    // THE CONTENT CHANGES. Refresh it on an existing box.
    if (existing.description !== BOX_DESCRIPTION) {
      existing.description = BOX_DESCRIPTION;
      existing.updatedAt = Date.now();
    }
    return { index, box: existing, created: false };
  }
  const now = Date.now();
  const box = {
    id: `box-${now}`,
    name: BOX_NAME,
    description: BOX_DESCRIPTION,
    sourceType: 'manual',
    createdAt: now,
    updatedAt: now,
  };
  index.boxes.push(box);
  return { index, box, created: true };
}

function writeBoxContent(box, entries) {
  fs.mkdirSync(VAULT_CONTENT_DIR, { recursive: true });
  const file = path.join(VAULT_CONTENT_DIR, `${box.id}.json`);
  const existing = readJson(file, null);
  const prior = existing && Array.isArray(existing.entries) ? existing.entries : [];
  const now = Date.now();
  const merged = [];
  for (const e of entries) {
    const match = prior.find((p) => p.label === e.label);
    merged.push({
      id: match ? match.id : `entry-${now}-${merged.length}`,
      label: e.label,
      content: e.content,
      createdAt: match ? match.createdAt : now,
      updatedAt: now,
    });
  }
  // The incoming set is authoritative: anything not in it is an orphan.
  const incomingLabels = new Set(entries.map((e) => e.label));
  const orphans = prior.filter((p) => !incomingLabels.has(p.label));
  writeJson(file, { boxId: box.id, entries: merged });
  return { file, entries: merged, orphans };
}

function grantToAgents(box) {
  const agents = readJson(AGENTS_FILE, []);
  if (!Array.isArray(agents)) return [];
  const targets = agents.filter((a) => a && a.isActive === true && Array.isArray(a.boxAccess) && a.boxAccess.length > 0);
  const changed = [];
  for (const a of targets) {
    if (!a.boxAccess.includes(box.id)) {
      a.boxAccess.push(box.id);
      changed.push(a.id);
    }
  }
  if (changed.length) writeJson(AGENTS_FILE, agents);
  return targets.map((a) => ({ id: a.id, name: a.name, added: changed.includes(a.id) }));
}

function seedDirect(entries) {
  const { index, box, created } = findOrCreateBox();
  writeJson(VAULT_INDEX, index);
  const { file, entries: written } = writeBoxContent(box, entries);
  const grants = grantToAgents(box);
  return { box, created, file, entries: written, grants };
}

// ---------------------------------------------------------------------------
// Live path - drive the running renderer over CDP, through the preload bridge.
// ---------------------------------------------------------------------------

async function detectCdp() {
  for (const endpoint of ['/json', '/json/list']) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}${endpoint}`, { signal: AbortSignal.timeout(1500) });
      const targets = await res.json();
      if (Array.isArray(targets) && targets.length) return { ok: true, targets, endpoint };
    } catch {
      /* try the next endpoint */
    }
  }
  return { ok: false, targets: [] };
}

async function cdpCall(wsUrl, method, params) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const id = Math.floor(Math.random() * 1e9);
    const timer = setTimeout(() => {
      try { ws.close(); } catch { /* ignore */ }
      reject(new Error(`CDP ${method} timed out`));
    }, 20000);
    ws.addEventListener('open', () => ws.send(JSON.stringify({ id, method, params })));
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id !== id) return;
      clearTimeout(timer);
      try { ws.close(); } catch { /* ignore */ }
      if (msg.error) reject(new Error(`${method}: ${msg.error.message}`));
      else resolve(msg.result);
    });
    ws.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error(`CDP ${method}: socket error`));
    });
  });
}

async function cdpEval(wsUrl, expression) {
  const res = await cdpCall(wsUrl, 'Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description || 'evaluation threw');
  }
  return res.result?.value;
}

async function seedLive(cdp, entries) {
  const script = `(async () => {
    const ENTRIES = ${JSON.stringify(entries)};
    const BOX_NAME = ${JSON.stringify(BOX_NAME)};
    const BOX_DESCRIPTION = ${JSON.stringify(BOX_DESCRIPTION)};
    const api = window.electronAPI;
    if (!api || !api.vault) return { error: 'no vault bridge on this target' };

    const boxes = await api.vault.getBoxes();
    let box = (boxes || []).find(b => (b.name || '').toLowerCase() === BOX_NAME.toLowerCase());
    let created = false;
    if (!box) {
      const res = await api.vault.addBox({ name: BOX_NAME, description: BOX_DESCRIPTION, sourceType: 'manual' });
      const after = await api.vault.getBoxes();
      box = (after || []).find(b => (b.name || '').toLowerCase() === BOX_NAME.toLowerCase());
      if (!box) return { error: 'addBox did not create the box: ' + JSON.stringify(res) };
      created = true;
    }
    if (!box.id) return { error: 'box has no id' };

    if (!created && (box.description || '') !== BOX_DESCRIPTION) {
      try {
        await api.vault.updateBox(box.id, { description: BOX_DESCRIPTION });
        box.description = BOX_DESCRIPTION;
      } catch (e) {
        return { error: 'updateBox is unavailable on this bridge: ' + e.message };
      }
    }

    const existing = await api.vault.getBoxContent(box.id);
    const prior = (existing && existing.entries) || [];
    const results = [];
    for (const e of ENTRIES) {
      const match = prior.find(p => p.label === e.label);
      if (match) {
        await api.vault.updateEntry(box.id, match.id, { label: e.label, content: e.content });
        results.push({ label: e.label, action: 'updated' });
      } else {
        await api.vault.addEntry(box.id, { label: e.label, content: e.content });
        results.push({ label: e.label, action: 'added' });
      }
    }

    // The incoming set is authoritative: delete the orphans.
    const incomingLabels = new Set(ENTRIES.map(e => e.label));
    for (const p of prior) {
      if (incomingLabels.has(p.label)) continue;
      try {
        await api.vault.deleteEntry(box.id, p.id);
        results.push({ label: p.label, action: 'deleted' });
      } catch (e) {
        results.push({ label: p.label, action: 'delete-failed' });
      }
    }

    const after = await api.vault.getBoxContent(box.id);

    // Grant the box to the agents that already carry a boxAccess list and are
    // active. The grant lives on the agent record - there is no per-box ACL.
    const ai = window.electronAPI.aiAgents;
    const grants = [];
    if (ai && typeof ai.get === 'function' && typeof ai.update === 'function') {
      const all = await ai.get();
      const list = Array.isArray(all) ? all : (all && Array.isArray(all.agents) ? all.agents : []);
      for (const a of list) {
        if (!a || a.isActive !== true) continue;
        if (!Array.isArray(a.boxAccess) || a.boxAccess.length === 0) continue;
        if (a.boxAccess.includes(box.id)) { grants.push({ id: a.id, added: false }); continue; }
        const res = await ai.update(a.id, { boxAccess: [...a.boxAccess, box.id] });
        grants.push({ id: a.id, added: !(res && res.success === false) });
      }
    }

    return {
      created,
      box: { id: box.id, name: box.name, description: box.description },
      entries: results,
      entryCount: (after && after.entries) ? after.entries.length : 0,
      labels: (after && after.entries) ? after.entries.map(e => e.label) : [],
      state: after && after.state,
      grants
    };
  })()`;

  const wanted = (process.env.MOSAIC_CDP_TARGETS || 'mosaic-companion,app.asar').split(',').map((s) => s.trim());
  for (const t of cdp.targets) {
    if (t.type !== 'page') continue;
    const url = t.url || '';
    if (!wanted.some((w) => url.includes(w))) continue;
    const value = await cdpEval(t.webSocketDebuggerUrl, script);
    if (value && !value.error) return value;
    if (value && value.error) console.error(`  target ${url}: ${value.error}`);
  }
  throw new Error('no Mosaic renderer target accepted the seeding script');
}

// ---------------------------------------------------------------------------
// Verification - reads only, never changes anything.
// ---------------------------------------------------------------------------

async function verify() {
  const results = [];
  const index = readJson(VAULT_INDEX, { boxes: [] });
  const box = (index.boxes || []).find((b) => b.name && b.name.toLowerCase() === BOX_NAME.toLowerCase());
  results.push({
    check: 'box exists in the vault index',
    verdict: box ? 'PASS' : 'FAIL',
    detail: box ? `${box.name} (${box.id})` : `no box named ${BOX_NAME}`,
  });
  if (!box) return { results, box: null };

  const file = path.join(VAULT_CONTENT_DIR, `${box.id}.json`);
  const content = readJson(file, null);
  const entries = content && Array.isArray(content.entries) ? content.entries : [];
  results.push({
    check: 'box content file parses and holds entries',
    verdict: entries.length ? 'PASS' : 'FAIL',
    detail: `${entries.length} entries in ${path.basename(file)}`,
  });

  const labels = entries.map((e) => e.label);
  const missing = ENTRIES.map((e) => e.label).filter((l) => !labels.includes(l));
  const extra = labels.filter((l) => !ENTRIES.map((e) => e.label).includes(l));
  results.push({
    check: 'every expected topic is present',
    verdict: missing.length ? 'FAIL' : 'PASS',
    detail: missing.length ? `missing: ${missing.join(', ')}` : `${labels.length} topics seeded`,
  });
  results.push({
    check: 'no orphan topic left behind',
    verdict: extra.length ? 'FAIL' : 'PASS',
    detail: extra.length ? `orphans: ${extra.join(', ')}` : 'the label set matches the seeder exactly',
  });

  // The description is what the agent reads BEFORE opening the box.
  results.push({
    check: 'the box description names the topics it actually holds',
    verdict: box.description === BOX_DESCRIPTION ? 'PASS' : 'FAIL',
    detail: box.description === BOX_DESCRIPTION ? 'description is current' : 'description is stale',
  });

  // The security-relevant check: nothing secret in the box.
  //
  // A PUBLIC KEY IDENTIFIER IS NOT A LEAK. The issuer's did:key is the
  // public identity by design - it is what a verifier looks up - and it is
  // printed by the health endpoint. So the scan strips did:key identifiers
  // BEFORE looking for key-shaped runs, and what remains is a candidate
  // secret.
  const blob = JSON.stringify(entries);
  const leaks = [];
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(blob)) leaks.push('a private key');
  // A raw private key field would be a JSON key, not prose.
  if (/"(privateKey|private_key|secret|apiKey|api_key)"\s*:/i.test(blob)) leaks.push('a credential field');
  // Strip the public identifiers, then look for a base64url run of 43+ chars:
  // that is the shape of a raw 32-byte key.
  const withoutPublicIds = blob.replace(/did:key:z[1-9A-HJ-NP-Za-km-z]{40,}/g, '<public-did>');
  const keyShaped = withoutPublicIds.match(/\b[A-Za-z0-9_-]{43,}\b/g) || [];
  if (keyShaped.length) leaks.push(`a base64url key-shaped run (${keyShaped[0].slice(0, 12)}...)`);
  // A card number is 13-19 digits, optionally grouped in 4s.
  const cardish = blob.match(/\b\d{4}(?:[ -]\d{4}){3,4}\b/g) || [];
  if (cardish.length) leaks.push(`a card-like number (${cardish[0]})`);
  const longBare = (blob.match(/\b\d{13,19}\b/g) || []).filter((d) => !d.startsWith('179') && !d.startsWith('178'));
  if (longBare.length) leaks.push(`a long bare number (${longBare[0]})`);
  results.push({
    check: 'the box carries no credential or private key',
    verdict: leaks.length ? 'LEAK' : 'PASS',
    detail: leaks.length ? `contains ${leaks.join(', ')}` : 'policy material, public identifiers and pointers only',
  });

  const agents = readJson(AGENTS_FILE, []);
  const granted = (Array.isArray(agents) ? agents : []).filter(
    (a) => a && Array.isArray(a.boxAccess) && a.boxAccess.includes(box.id),
  );
  results.push({
    check: 'at least one agent can read the box',
    verdict: granted.length ? 'PASS' : 'WARN',
    detail: granted.length ? granted.map((a) => a.name || a.id).join(', ') : 'no agent carries the grant',
  });

  return { results, box, granted };
}

// ---------------------------------------------------------------------------

async function main() {
  const verifyOnly = process.argv.includes('--verify');
  const forceOffline = process.argv.includes('--offline');

  // Probe the live facts BEFORE building the content, so the box documents
  // what is running rather than what the source once said.
  const mcp = await probeMcpTools();
  const svc = await probeService();
  const mcpBlock = mcp.ok
    ? mcp.tools.map((t) => {
      const args = t.properties.length ? t.properties.join(', ') : 'none';
      const req = t.required.length ? `  (required: ${t.required.join(', ')})` : '';
      return `  ${t.name}(${args})${req}`;
    }).join('\n')
    : `  (the MCP server could not be probed at seed time: ${mcp.error})`;
  const svcBlock = svc.ok
    ? [
      `  service      : ${svc.body.service} ${svc.body.version}`,
      `  port         : ${svc.body.port}`,
      `  issuer DID   : ${svc.body.inventory.issuerDid}`,
      `  charters     : ${svc.body.inventory.total} total, ${svc.body.inventory.active} active, ${svc.body.inventory.revoked} revoked`,
      `  revocations  : ${svc.body.inventory.revocations}`,
    ].join('\n')
    : `  (the service was not reachable at seed time: ${svc.error})`;
  const verifyBlock = [
    `  npm test          the core library suite`,
    `  npm run demo      the end-to-end core demonstration`,
    `  npm run smoke     the service acceptance suite`,
    `  npm run test:mcp  the MCP conformance suite`,
  ].join('\n');

  const ENTRIES_RENDERED = ENTRIES.map((e) => ({
    ...e,
    content: e.content
      .replace('__TOOL_LIST__', mcpBlock)
      .replace('__SERVICE_STATE__', svcBlock)
      .replace('__VERIFY_COUNTS__', verifyBlock),
  }));

  if (!verifyOnly) {
    const cdp = await detectCdp();
    if (cdp.ok && !forceOffline) {
      console.log(`Mosaic is running with a CDP port on ${CDP_PORT} - writing through the app.`);
      console.log(`  MCP tools probed live: ${mcp.ok ? mcp.count : 'unavailable'}`);
      console.log(`  Service probed live  : ${svc.ok ? 'reachable' : 'unreachable'}`);
      const live = await seedLive(cdp, ENTRIES_RENDERED);
      if (!live || live.error) {
        console.error(`  live seeding failed: ${live && live.error ? live.error : 'unknown error'}`);
        process.exitCode = 1;
        return;
      }
      console.log(`Box            : ${live.box.name} (${live.box.id})${live.created ? ' [created]' : ' [existing]'}`);
      console.log(`Entries       : ${live.entryCount} (state: ${live.state})`);
      for (const e of live.entries) console.log(`  - ${e.label} [${e.action}]`);
      console.log(`Granted to    : ${live.grants.map((g) => g.id).join(', ') || 'none'}`);
    } else {
      console.log('Mosaic is not running - writing the vault files directly, in Mosaic\'s own shapes.');
      const seeded = seedDirect(ENTRIES_RENDERED);
      console.log(`Box            : ${seeded.box.name} (${seeded.box.id})${seeded.created ? ' [created]' : ' [existing, filled]'}`);
      console.log(`Content file   : ${seeded.file}`);
      console.log(`Entries written: ${seeded.entries.length}`);
      for (const e of seeded.entries) console.log(`  - ${e.label}`);
      console.log(`Granted to     : ${seeded.grants.map((a) => `${a.id} (${a.name})`).join(', ') || 'none'}`);
    }
  }

  const v = await verify();
  console.log('');
  console.log(`Verification of box "${v.box ? v.box.name : BOX_NAME}":`);
  for (const r of v.results) console.log(`  [${r.verdict}] ${r.check} - ${r.detail}`);
  const bad = v.results.filter((r) => r.verdict === 'FAIL' || r.verdict === 'LEAK');
  console.log('');
  if (bad.length) {
    console.error(`FAILED: ${bad.length} check(s) did not pass.`);
    process.exitCode = 1;
  } else {
    console.log('All vault checks passed.');
  }
}

// Only seed when run directly. The verifier imports ENTRIES from this file,
// and an unguarded main() would re-seed the Vault on every import.
const IS_MAIN = (() => {
  try {
    return process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
  } catch {
    return false;
  }
})();

if (IS_MAIN) {
  main().catch((err) => {
    console.error(`[charter-vault] ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
  });
}
