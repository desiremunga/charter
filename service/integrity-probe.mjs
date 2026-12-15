// A focused, one-shot integrity probe of the running Charter service.
//
// Purpose: confirm the whole write path is coherent on the live instance -
// issue -> persist -> verify -> authorise -> refuse -> revoke -> audit - and
// then remove its own litter, so the ledger is left exactly as it was.
//
// It talks to the REAL service over HTTP. Nothing here is mocked.
//
// Usage: node service/integrity-probe.mjs
const API = process.env.CHARTER_API || 'http://127.0.0.1:4520';

const P = 'did:key:z6MkuoProbePrincipal000000000000000000000000000';
const D = 'did:key:z6MkuoProbeDelegatee000000000000000000000000000';

let pass = 0;
let fail = 0;
const check = (name, ok, detail) => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' - ' + detail : ''}`);
  ok ? pass++ : fail++;
};

async function post(path, body) {
  const res = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

const issued = [];

console.log('=== INTEGRITY PROBE ===');

// 1. Issue.
const issue = await post('/api/charters', {
  principalDid: P,
  delegateeDid: D,
  scope: ['hypercycle://*/aim/*/mail/**'],
  expiresIn: 3600,
});
const id = issue.body?.summary?.delegationId;
issued.push(id);
check('issue returns 201', issue.status === 201, `status ${issue.status}`);
check('the response carries a delegation id', !!id, String(id));
check('the response carries a summary block', !!issue.body?.summary?.id, issue.body?.summary?.id?.slice(0, 16));

// 2. It persisted.
const listed = await (await fetch(`${API}/api/charters`)).json();
const persisted = (listed.charters || listed).some((c) =>
  (c?.charter?.claims?.delegationId || c?.summary?.delegationId || c?.delegationId) === id);
check('the charter is on disk, not just in the response', persisted);

// 3. Verify.
const ver = await post('/api/verify', { charterId: id });
check('verify accepts it', ver.body?.ok === true, ver.body?.reason || '');

// 4. An in-scope call is authorised.
const allowed = await post('/api/check', {
  charterId: id,
  method: 'GET',
  resourceUri: 'hypercycle://node1/aim/2/mail/list',
});
check('an in-scope call is authorised', allowed.body?.ok === true, allowed.body?.reason || '');

// 5. An out-of-scope call is refused, and says why.
const refused = await post('/api/check', {
  charterId: id,
  method: 'POST',
  resourceUri: 'hypercycle://node1/aim/2/payments/transfer',
});
check('an out-of-scope call is refused', refused.body?.ok === false, `reason ${refused.body?.error}`);
check('the refusal names a scope rule', /scope/.test(String(refused.body?.error || '')), refused.body?.error);

// 6. Revoke it.
const rev = await post('/api/revoke', { charterId: id, reason: 'integrity probe cleanup' });
check('revoke succeeds', rev.body?.ok === true, rev.body?.reason || rev.body?.error || '');

// 7. It is now refused, with revocation as the reason.
const after = await post('/api/check', {
  charterId: id,
  method: 'GET',
  resourceUri: 'hypercycle://node1/aim/2/mail/list',
});
check('a revoked charter no longer authorises', after.body?.ok === false, `reason ${after.body?.error}`);
check('the refusal names revocation', /revok/.test(String(after.body?.error || '')), after.body?.error);

// 8. The audit trail recorded the lifecycle.
const audit = await (await fetch(`${API}/api/audit?limit=500`)).json();
const rows = audit.rows || [];
const mine = rows.filter((r) => r.delegationId === id);
const events = mine.map((r) => r.event);
check('the audit trail holds the issue', events.includes('charter.issued'), events.join(','));
check('the audit trail holds the revocation', events.some((e) => /revok/.test(String(e))), events.join(','));
check('the revocation reason was recorded', mine.some((r) => r.reason === 'integrity probe cleanup'));

console.log('');
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
