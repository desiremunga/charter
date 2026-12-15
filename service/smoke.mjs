#!/usr/bin/env node
/**
 * End-to-end exercise of the Charter service over HTTP.
 *
 * This is the acceptance test for the SERVICE, not for the library — the
 * library has its own unit tests. It drives the real HTTP surface the way
 * the renderer and the MCP server do, and asserts on the responses.
 *
 * Usage: node service/smoke.mjs [baseUrl]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = (process.argv[2] || 'http://127.0.0.1:4520').replace(/\/+$/, '');

// The directory the renderer is served from, and its PARENT - the sibling
// directory the static-file containment test uses as its canary target.
const RENDERER_PARENT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'addon',
  'mosaic-addon',
  'charter',
);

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

async function api(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`non-JSON response from ${path}: HTTP ${res.status}`);
  }
  return { status: res.status, json };
}

console.log(`\nCharter service smoke test -> ${BASE}\n`);

/* ------------------------------------------------------------- health */

console.log('health');
const healthStartedAt = Date.now();
const health = await api('/api/health');
const healthMs = Date.now() - healthStartedAt;
check('health returns ok', health.json.ok === true, JSON.stringify(health.json).slice(0, 200));
check('health reports the issuer did', typeof health.json.inventory?.issuerDid === 'string');
check('health reports the data dir', typeof health.json.dataDir === 'string');

// D41: /api/health is the liveness probe. The watchdog, the installer and
// CI all poll it, so it must not scale with the size of the ledger. It
// used to re-read the whole store once per charter and took 3.8 to 11.2
// seconds, which was longer than the watchdog's probe timeout - so the
// watchdog killed a healthy service. That is D42.
check('health answers promptly', healthMs < 2000, `took ${healthMs}ms`);

// The source-level guard: no endpoint may summarise the ledger one charter
// at a time. Each of those re-reads the entire store, so the cost is
// O(N^2) in the number of stored charters.
const engineSource = fs.readFileSync(new URL('./lib/engine.js', import.meta.url), 'utf8');

/** The body of ONE exported function, so a check cannot drift onto a neighbour. */
function functionBody(source, name) {
  const start = source.indexOf(`export function ${name}(`);
  if (start === -1) return '';
  const rest = source.slice(start);
  const end = rest.indexOf('\nexport function ');
  return end === -1 ? rest : rest.slice(0, end);
}

check(
  'summarise() does not re-read the store per charter',
  !/listCharters\(\)|listRevocations\(\)/.test(functionBody(engineSource, 'summarise')),
  'summarise() still calls listCharters()/listRevocations() - that is O(N^2)',
);
for (const fn of ['delegationTree', 'inventory', 'summariseAll']) {
  check(
    `${fn}() shares one context`,
    !/\.map\(\(r\) => summarise\(r\)\)/.test(functionBody(engineSource, fn)),
    `${fn}() summarises each charter without a shared context`,
  );
}

/* ------------------------------------------------------------- issue */

console.log('\nissue');
const dk = await api('/api/delegatee', { method: 'POST', body: {} });
check('delegatee keypair generated', dk.json.ok === true && dk.json.did?.startsWith('did:key:'));
const delegateeDid = dk.json.did;

const principalDid = 'did:key:z6MkkPiQqZ4cH8wPjK9dRcT7nBvY2sMxE3aQfG1hJ6kN';

const issued = await api('/api/charters', {
  method: 'POST',
  body: {
    principalDid,
    delegateeDid,
    scope: ['hypercycle://*/aim/*/mail/**', 'mcp://tool/payments#transfer'],
    boundaries: { maxSpend: { amount: 100, currency: 'USDC' }, maxCalls: 50, allowedMethods: ['GET', 'POST'] },
    ttlSeconds: 3600,
    label: 'smoke test',
  },
});
check('charter issued', issued.json.ok === true, JSON.stringify(issued.json).slice(0, 300));
check('issue returns HTTP 201', issued.status === 201, `got ${issued.status}`);
check('charter has a delegation id', typeof issued.json.charter?.claims?.delegationId === 'string');
check('scope is preserved', issued.json.charter?.claims?.scope?.length === 2);
check('boundaries are preserved', issued.json.charter?.claims?.boundaries?.maxCalls === 50);
const rootId = issued.json.charter.claims.delegationId;

/* ------------------------------------------------------------ verify */

console.log('\nverify');
const verified = await api('/api/verify', { method: 'POST', body: { charterId: rootId } });
check('charter verifies', verified.json.ok === true, JSON.stringify(verified.json).slice(0, 300));
check('chain has one link for a root', verified.json.chain?.length === 1, `got ${verified.json.chain?.length}`);

/* -------------------------------------------------------------- check */

console.log('\nscope check');
const allowed = await api('/api/check', {
  method: 'POST',
  body: {
    charterId: rootId,
    method: 'GET',
    resourceUri: 'hypercycle://node1/aim/2/mail/list',
    cost: 1,
    costCurrency: 'USDC',
  },
});
check('in-scope call is allowed', allowed.json.ok === true && allowed.json.allowed === true, JSON.stringify(allowed.json).slice(0, 250));
check('allowed call reports the matched scope', typeof allowed.json.matchedScope === 'string');

const outOfScope = await api('/api/check', {
  method: 'POST',
  body: { charterId: rootId, method: 'GET', resourceUri: 'hypercycle://node1/aim/2/payments/transfer' },
});
check('out-of-scope call is refused', outOfScope.json.ok === false, JSON.stringify(outOfScope.json).slice(0, 200));
check('refusal names scope_violation', outOfScope.json.error === 'scope_violation', `got ${outOfScope.json.error}`);
check('refusal returns HTTP 403', outOfScope.status === 403, `got ${outOfScope.status}`);

const badMethod = await api('/api/check', {
  method: 'POST',
  body: { charterId: rootId, method: 'DELETE', resourceUri: 'hypercycle://node1/aim/2/mail/list' },
});
check('disallowed method is refused', badMethod.json.ok === false, JSON.stringify(badMethod.json).slice(0, 200));

const tooExpensive = await api('/api/check', {
  method: 'POST',
  body: {
    charterId: rootId,
    method: 'GET',
    resourceUri: 'hypercycle://node1/aim/2/mail/list',
    cost: 500,
    costCurrency: 'USDC',
  },
});
check('over-budget call is refused', tooExpensive.json.ok === false, JSON.stringify(tooExpensive.json).slice(0, 200));
check('over-budget refusal names budget_violation', tooExpensive.json.error === 'budget_violation', `got ${tooExpensive.json.error}`);

const noCurrency = await api('/api/check', {
  method: 'POST',
  body: { charterId: rootId, method: 'GET', resourceUri: 'hypercycle://node1/aim/2/mail/list', cost: 1 },
});
check('a cost with no currency is refused', noCurrency.json.ok === false, JSON.stringify(noCurrency.json).slice(0, 200));
check('the refusal names currency_unknown', noCurrency.json.error === 'currency_unknown', `got ${noCurrency.json.error}`);

const wrongCurrency = await api('/api/check', {
  method: 'POST',
  body: {
    charterId: rootId,
    method: 'GET',
    resourceUri: 'hypercycle://node1/aim/2/mail/list',
    cost: 1,
    costCurrency: 'EUR',
  },
});
check('a cost in the wrong currency is refused', wrongCurrency.json.ok === false, JSON.stringify(wrongCurrency.json).slice(0, 200));
check('the refusal names currency_mismatch', wrongCurrency.json.error === 'currency_mismatch', `got ${wrongCurrency.json.error}`);

const noCost = await api('/api/check', {
  method: 'POST',
  body: { charterId: rootId, method: 'GET', resourceUri: 'hypercycle://node1/aim/2/mail/list' },
});
check('a capped charter refuses a call that states no cost', noCost.json.ok === false, JSON.stringify(noCost.json).slice(0, 200));
check('the refusal names cost_unknown', noCost.json.error === 'cost_unknown', `got ${noCost.json.error}`);

/* --------------------------------------------------------- delegation */

console.log('\ndelegation');
const delegated = await api('/api/charters', {
  method: 'POST',
  body: {
    principalDid,
    delegateeDid,
    scope: ['hypercycle://*/aim/*/mail/**'],
    boundaries: { maxSpend: { amount: 10, currency: 'USDC' }, maxCalls: 5 },
    ttlSeconds: 900,
    parentDelegationId: rootId,
  },
});
check('delegated charter issued', delegated.json.ok === true, JSON.stringify(delegated.json).slice(0, 300));
const childId = delegated.json.charter.claims.delegationId;
check('child records its parent', delegated.json.charter.claims.parentDelegationId === rootId);

const childVerified = await api('/api/verify', { method: 'POST', body: { charterId: childId } });
check('child verifies', childVerified.json.ok === true, JSON.stringify(childVerified.json).slice(0, 250));
check('chain has two links', childVerified.json.chain?.length === 2, `got ${childVerified.json.chain?.length}`);
check('chain is oldest-first', childVerified.json.chain?.[0] === rootId, JSON.stringify(childVerified.json.chain));

const escalation = await api('/api/charters', {
  method: 'POST',
  body: {
    principalDid,
    delegateeDid,
    scope: ['hypercycle://*/aim/*/mail/**'],
    boundaries: { maxSpend: { amount: 9999, currency: 'USDC' } },
    ttlSeconds: 900,
    parentDelegationId: rootId,
  },
});
check('spend escalation is refused', escalation.json.ok === false, JSON.stringify(escalation.json).slice(0, 200));
check('escalation names boundary_escalation', escalation.json.error === 'boundary_escalation', `got ${escalation.json.error}`);

const scopeEscalation = await api('/api/charters', {
  method: 'POST',
  body: {
    principalDid,
    delegateeDid,
    scope: ['hypercycle://*/aim/*/payments/**'],
    ttlSeconds: 900,
    parentDelegationId: rootId,
  },
});
check('scope escalation is refused', scopeEscalation.json.ok === false);
check('scope escalation names scope_escalation', scopeEscalation.json.error === 'scope_escalation', `got ${scopeEscalation.json.error}`);

const outlive = await api('/api/charters', {
  method: 'POST',
  body: {
    principalDid,
    delegateeDid,
    scope: ['hypercycle://*/aim/*/mail/**'],
    ttlSeconds: 999999,
    parentDelegationId: rootId,
  },
});
check('outliving the parent is refused', outlive.json.ok === false);
check('outliving names expiry_escalation', outlive.json.error === 'expiry_escalation', `got ${outlive.json.error}`);

/* ------------------------------------------------------------- revoke */

console.log('\nrevocation');
const revoked = await api('/api/revoke', {
  method: 'POST',
  body: { delegationId: childId, reason: 'smoke test' },
});
check('charter revoked', revoked.json.ok === true, JSON.stringify(revoked.json).slice(0, 250));

const afterRevoke = await api('/api/check', {
  method: 'POST',
  body: { delegationId: childId, method: 'GET', resourceUri: 'hypercycle://node1/aim/2/mail/list' },
});
check('a revoked charter refuses calls', afterRevoke.json.ok === false, JSON.stringify(afterRevoke.json).slice(0, 250));
check('revoked refusal names revoked', afterRevoke.json.error === 'revoked', `got ${afterRevoke.json.error}`);

const verifyRevoked = await api('/api/verify', { method: 'POST', body: { charterId: childId } });
check('a revoked charter fails verification', verifyRevoked.json.ok === false);
check('verify revocation names revoked', verifyRevoked.json.error === 'revoked', `got ${verifyRevoked.json.error}`);

/* ------------------------------------------- identifier aliases (D9) */

console.log('\nidentifier aliases');
// Every endpoint names a charter the same way, and every identifier form
// the summary advertises resolves. This used to be true for none of the
// combinations: /api/revoke accepted only `delegationId`, neither verify
// nor check accepted `id`, and the short id - the one the operator ledger
// DISPLAYS - resolved nowhere at all.
const aliasCharter = await api('/api/charters', {
  method: 'POST',
  body: {
    principalDid,
    delegateeDid,
    scope: ['hypercycle://*/aim/*/mail/**'],
    ttlSeconds: 3600,
    label: 'alias test',
  },
});
check('an alias-test charter was issued', aliasCharter.json.ok === true);

const aliasForms = [
  ['delegationId', aliasCharter.json.summary?.delegationId],
  ['shortId', aliasCharter.json.summary?.shortId],
  ['id', aliasCharter.json.summary?.id],
];
const aliasNames = ['charterId', 'delegationId', 'id', 'shortId'];

let aliasOk = 0;
let aliasTotal = 0;
for (const [formName, formValue] of aliasForms) {
  for (const name of aliasNames) {
    aliasTotal += 1;
    const v = await api('/api/verify', { method: 'POST', body: { [name]: formValue } });
    const k = await api('/api/check', {
      method: 'POST',
      body: { [name]: formValue, method: 'GET', resourceUri: 'hypercycle://node1/aim/2/mail/list' },
    });
    if (v.json.ok === true && k.json.ok === true) aliasOk += 1;
    else {
      check(
        `the ${formName} resolves under the alias ${name}`,
        false,
        `verify=${v.json.error} check=${k.json.error}`,
      );
    }
  }
}
check(
  'every identifier form resolves under every alias',
  aliasOk === aliasTotal,
  `${aliasOk}/${aliasTotal}`,
);

// And revocation accepts them too - the endpoint that used to be the
// strictest of all.
const aliasRevoke = await api('/api/revoke', {
  method: 'POST',
  body: { shortId: aliasCharter.json.summary?.shortId, reason: 'alias test' },
});
check('revoke accepts the short id', aliasRevoke.json.ok === true, JSON.stringify(aliasRevoke.json).slice(0, 200));
const aliasRevoke2 = await api('/api/revoke', {
  method: 'POST',
  body: { charterId: aliasCharter.json.summary?.id, reason: 'alias test' },
});
check('revoke accepts the claims digest', aliasRevoke2.json.ok === true, JSON.stringify(aliasRevoke2.json).slice(0, 200));

/* ---------------------------------------------------------- inventory */

console.log('\ninventory and audit');
const inv = await api('/api/inventory');
check('inventory counts the charters', inv.json.total >= 2, `got ${inv.json.total}`);
check('inventory counts a revocation', inv.json.revocations >= 1, `got ${inv.json.revocations}`);

const tree = await api('/api/tree');
check('tree has a root', Array.isArray(tree.json.tree) && tree.json.tree.length >= 1);
check('root carries its child', (tree.json.tree[0]?.children || []).length >= 1, JSON.stringify(tree.json.tree).slice(0, 250));

const auditRows = await api('/api/audit?limit=200');
check('audit trail has rows', (auditRows.json.rows || []).length > 0);
const events = new Set((auditRows.json.rows || []).map((r) => r.event));
check('audit records issuance', events.has('charter.issued'), [...events].join(', '));
check('audit records refusals', events.has('charter.scope_check'), [...events].join(', '));
check('audit records revocation', events.has('charter.revoked'), [...events].join(', '));

const report = await api('/api/audit-report');
check('audit report runs over every charter', report.json.checked >= 2, `got ${report.json.checked}`);
check('audit report counts the invalid one', report.json.invalid >= 1, `got ${report.json.invalid}`);

/* --------------------------------------------------------------- cors */

console.log('\nCORS');
const allowedOrigin = await fetch(`${BASE}/api/health`, { headers: { Origin: 'mosaic-addon://charter' } });
check('the add-on origin is allowed', allowedOrigin.status === 200, `got ${allowedOrigin.status}`);
check('the add-on origin is echoed', allowedOrigin.headers.get('access-control-allow-origin') === 'mosaic-addon://charter');

const foreign = await fetch(`${BASE}/api/health`, { headers: { Origin: 'https://evil.example' } });
check('a foreign origin is refused with 403', foreign.status === 403, `got ${foreign.status}`);

/* -------------------------------------------------- static file containment */

console.log('\nSTATIC FILE CONTAINMENT');

// A canary OUTSIDE the renderer directory, in a SIBLING whose name merely
// extends the base ("renderer-evil" next to "renderer"). A plain
// startsWith(baseDir) test would accept that path - the string
// "…\renderer-evil\canary.txt" does start with "…\renderer" - so the
// containment check must be a separator-boundary test, not a prefix test.
const siblingDir = path.join(RENDERER_PARENT, 'renderer-evil');
fs.mkdirSync(siblingDir, { recursive: true });
const canary = path.join(siblingDir, 'canary.txt');
fs.writeFileSync(canary, 'SIBLING_ESCAPE_SUCCEEDED\n', 'utf8');
try {
  const attacks = [
    '/app/../renderer-evil/canary.txt',
    '/app/..%2frenderer-evil%2fcanary.txt',
    '/app/..%5crenderer-evil%5ccanary.txt',
    '/app/%2e%2e/renderer-evil/canary.txt',
    '/app/..%252f..%252frenderer-evil%252fcanary.txt',
    '/app/....//renderer-evil//canary.txt',
    '/app/%252e%252e/renderer-evil/canary.txt',
    '/../renderer-evil/canary.txt',
    '/app/subdir/../../renderer-evil/canary.txt',
  ];
  const leaks = [];
  for (const a of attacks) {
    const res = await fetch(`${BASE}${a}`);
    const body = await res.text();
    if (body.includes('SIBLING_ESCAPE_SUCCEEDED')) leaks.push(`${a} -> ${res.status}`);
  }
  check('no static request escapes the renderer directory', leaks.length === 0, leaks.join('; ') || `${attacks.length} attacks contained`);

  // And the legitimate file still serves, so the guard is not simply
  // refusing everything.
  const okFile = await fetch(`${BASE}/app/index.html`);
  check('the renderer shell still serves', okFile.status === 200, `got ${okFile.status}`);
} finally {
  fs.rmSync(siblingDir, { recursive: true, force: true });
}

/* --------------------------------------------------------- trust anchor */

console.log('\ntrust anchor');

// The service verifies the charters IT issued. A caller-supplied envelope
// is only a pointer to one of them, never evidence in its own right, so a
// self-signed forgery cannot be laundered through /api/verify or
// /api/check.
{
  const lib = await import('../src/index.js');
  const keylib = await import('../src/keys.js');
  const canon = await import('../src/canonical.js');
  const attacker = keylib.generateKeyPair();
  const claims = {
    version: 'charter/1',
    delegationId: 'forged-smoke-0001',
    principal: { did: attacker.did },
    delegatee: { did: attacker.did },
    issuer: { did: attacker.did },
    scope: ['mcp://tool/**'],
    boundaries: {},
    issuedAt: Math.floor(Date.now() / 1000),
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  };
  const forged = {
    claims,
    signature: {
      alg: 'Ed25519',
      kid: attacker.did,
      value: keylib
        .sign(attacker.privateKey, Buffer.from(canon.canonicalJson(claims), 'utf8'))
        .toString('base64url'),
    },
  };

  const v = await api('/api/verify', { method: 'POST', body: { charter: forged } });
  check('a forged self-signed envelope does not verify', v.json.ok === false, JSON.stringify(v.json).slice(0, 200));

  const c = await api('/api/check', {
    method: 'POST',
    body: { charter: forged, resourceUri: 'mcp://tool/x', method: 'DELETE' },
  });
  check('a forged self-signed envelope does not authorise a call', c.json.ok === false, JSON.stringify(c.json).slice(0, 200));
}

// The clock belongs to the server. A caller cannot move it.
{
  const shortLived = await api('/api/charters', {
    method: 'POST',
    body: {
      principalDid,
      delegateeDid,
      scope: ['hypercycle://*/aim/*/mail/**'],
      boundaries: {},
      ttlSeconds: 1,
    },
  });
  const shortId = shortLived.json.charter.claims.delegationId;
  // The service allows a small clock skew, so wait past it.
  await new Promise((r) => setTimeout(r, 7000));

  const plain = await api('/api/verify', { method: 'POST', body: { charterId: shortId } });
  check('an expired charter does not verify', plain.json.ok === false, JSON.stringify(plain.json).slice(0, 200));

  const withNow = await api('/api/verify', { method: 'POST', body: { charterId: shortId, now: 0 } });
  check('a caller-supplied now cannot resurrect an expired charter', withNow.json.ok === false, JSON.stringify(withNow.json).slice(0, 200));

  const withSkew = await api('/api/verify', { method: 'POST', body: { charterId: shortId, clockSkewSeconds: 1000000000 } });
  check('a caller-supplied clock skew cannot resurrect an expired charter', withSkew.json.ok === false, JSON.stringify(withSkew.json).slice(0, 200));
}

// A charter is a bounded grant.
{
  const unbounded = await api('/api/charters', {
    method: 'POST',
    body: {
      principalDid,
      delegateeDid,
      scope: ['hypercycle://*/aim/*/mail/**'],
      boundaries: {},
      ttlSeconds: 1e15,
    },
  });
  check('an unbounded ttlSeconds is refused', unbounded.json.ok === false, JSON.stringify(unbounded.json).slice(0, 200));

  const manyScopes = await api('/api/charters', {
    method: 'POST',
    body: {
      principalDid,
      delegateeDid,
      scope: Array.from({ length: 200 }, (_, i) => `hypercycle://node${i}/aim/0/mail/**`),
      boundaries: {},
      ttlSeconds: 3600,
    },
  });
  check('an oversized scope list is refused', manyScopes.json.ok === false, JSON.stringify(manyScopes.json).slice(0, 200));
}

// An empty method allow-list is a deny-all, not a permit-all.
{
  const empty = await api('/api/charters', {
    method: 'POST',
    body: {
      principalDid,
      delegateeDid,
      scope: ['hypercycle://*/aim/*/mail/**'],
      boundaries: { allowedMethods: [] },
      ttlSeconds: 3600,
    },
  });
  const emptyId = empty.json.charter?.claims?.delegationId;
  const c = await api('/api/check', {
    method: 'POST',
    body: { charterId: emptyId, method: 'DELETE', resourceUri: 'hypercycle://node1/aim/2/mail/list' },
  });
  check('an empty allowedMethods list refuses every method', c.json.ok === false, JSON.stringify(c.json).slice(0, 200));
}

/* -------------------------------------------------------- revocation identity */

console.log('\nrevocation identity');

// The revoker that is named has to be the revoker that signs. The service
// used to accept a `revokerDid` and ignore it, signing the revocation
// with whatever key it happened to hold.
{
  const keylib3 = await import('../src/keys.js');
  const stranger = keylib3.generateKeyPair();
  const target = await api('/api/charters', {
    method: 'POST',
    body: {
      principalDid,
      delegateeDid: stranger.did,
      scope: ['hypercycle://*/aim/*/mail/**'],
      boundaries: {},
      ttlSeconds: 3600,
    },
  });
  const targetId = target.json.charter.claims.delegationId;

  const unknownRevoker = await api('/api/revoke', {
    method: 'POST',
    body: { charterId: targetId, reason: 'not entitled', revokerDid: stranger.did },
  });
  check('a revoker the service holds no key for is refused',
    unknownRevoker.json.ok === false, JSON.stringify(unknownRevoker.json).slice(0, 200));
  check('the refusal names no_revoker_key',
    unknownRevoker.json.error === 'no_revoker_key', `got ${unknownRevoker.json.error}`);

  const notEntitled = await api('/api/revoke', {
    method: 'POST',
    body: { charterId: targetId, reason: 'not entitled', revokerDid: delegateeDid },
  });
  check('a revoker that is not entitled for the charter is refused',
    notEntitled.json.ok === false, JSON.stringify(notEntitled.json).slice(0, 200));
  check('the refusal names revoker_not_entitled',
    notEntitled.json.error === 'revoker_not_entitled', `got ${notEntitled.json.error}`);

  const stillLive = await api('/api/verify', { method: 'POST', body: { charterId: targetId } });
  check('the charter is still live after the refused revocations',
    stillLive.json.ok === true, JSON.stringify(stillLive.json).slice(0, 200));

  // A supplied key that does not match the named revoker is refused.
  const other = keylib3.generateKeyPair();
  const mismatch = await api('/api/revoke', {
    method: 'POST',
    body: {
      charterId: targetId,
      reason: 'mismatch',
      revokerDid: stranger.did,
      revokerPrivateKey: other.privateKey.toString('base64url'),
    },
  });
  check('a supplied key that is not the named revoker is refused',
    mismatch.json.ok === false, JSON.stringify(mismatch.json).slice(0, 200));
  check('the refusal names revoker_mismatch',
    mismatch.json.error === 'revoker_mismatch', `got ${mismatch.json.error}`);
}

/* -------------------------------------------------------------- done */

console.log(`\n${pass} passed, ${fail} failed\n`);
if (fail) {
  for (const f of failures) console.log(`  FAILED: ${f}`);
  process.exit(1);
}
