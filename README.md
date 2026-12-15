# Charter

[![CI](https://github.com/desiremunga/charter/actions/workflows/test.yml/badge.svg)](https://github.com/desiremunga/charter/actions/workflows/test.yml)
[![Node 20+](https://img.shields.io/badge/node-%3E%3D20-5FA04E?logo=node.js&logoColor=white)](https://nodejs.org)
[![Zero dependencies](https://img.shields.io/badge/runtime%20deps-0-5FA04E)](https://github.com/desiremunga/charter)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/badge/release-v0.1.1-blue)](https://github.com/desiremunga/charter/releases)
[![Audit](https://img.shields.io/badge/defects%20fixed-43-green)](docs/AUDIT-REPORT.md)
[![Node.js](https://img.shields.io/npm/v/@mosaic/charter)](https://www.npmjs.com/package/@mosaic/charter)

**Portable, verifiable delegation receipts for AI agents.**

> Attestor proves *what happened*.
> Charter proves *what was allowed*.

A Charter is a signed statement that a **principal** authorised a **delegatee**
to act within a bounded **scope**, until a deadline, under explicit
**boundaries** — and which any third party can verify without trusting the
issuer, the agent, or the network.

Phase 0 (this repo) is the signed, verifiable, enforceable core with **no
zero-knowledge dependency**. Phase 1 swaps the issuer signature for a Midnight
credential presentation without changing the claim names or the enforcement
rules.

**43 defects have been found and fixed** — by two independent audits, by the
live end-to-end UI pass, by installing the published package into a clean
directory, and by exercising the watchdog against a loaded service. See
[`CHANGELOG.md`](CHANGELOG.md) for the version history and
[`docs/AUDIT-REPORT.md`](docs/AUDIT-REPORT.md) for the evidence.

---

## Why it exists

There is a hole between the standards that exist:

| Standard | Covers | Leaves open |
|---|---|---|
| **A2A** | agent-to-agent messaging | *"does not define the scope, representation, validity, or revocation semantics of the authorization decision"* |
| **IETF `draft-nelson-agent-delegation-receipts`** | the grant | a JWS — **full disclosure**; selective disclosure, revocation distribution and key management are explicitly **out of scope** |
| **AP2 mandates** | payment authority | payments only |
| **PACT** | consumer consent | closed 3-party, 1-hour tokens |
| **UCAN** | delegation chains | no ZK, no revocation registry, dormant |
| **ERC-8004** | identity + reputation | who an agent *is*, not what it was *granted* |
| **Mosaic agent grants** | real, working grants | a **local ACL** — not portable, not third-party-verifiable, not delegatable |
| **HyperCycle** | execution + settlement | **no** consent/authority/revocation primitive at all |

So: nothing lets an agent prove to a stranger *"a human authorised me to do
this, within these limits, until this date"* — privately, revocably, and
without a directory lookup.

**Charter fills that hole, and it is the exact complement to Attestor.**
Attestor is execution evidence. Charter is authority evidence.

---

## How the three stacks divide the work

```
   Mosaic                     Charter                     HyperCycle
   ──────                     ───────                     ──────────
   principal signs   ──────▶  signed envelope  ──────▶    node verifies
   Vault holds the            scope + boundaries           before serving
   delegation                    │                         │
                                 │                         ▼
                                 │                    call allowed / refused
                                 ▼
   Phase 1: Midnight credential presentation
            (selective disclosure, revocation registry,
             holder binding — claim names unchanged)
```

- **Mosaic** — the issuing surface. A principal signs a Charter for an agent
  in its Vault. Mosaic stays the directory *and* becomes the root of trust for
  authority.
- **HyperCycle** — the enforcement surface. A node verifies the Charter
  before serving a call. Scope and budget are enforced at the node, so a
  delegation-bearing call is auditable in a way a payment proof is not.
- **Midnight** — the privacy and revocation engine (Phase 1). The claim names
  are already shaped to map onto Midnight's credential circuits:

  | Charter need | Midnight circuit |
  |---|---|
  | constraints committed, not public | `issuerScopeCommitment` |
  | principal → agent delegation chain | `assertValidSignerAuthorizationProof` |
  | only the delegatee can use it | `assertValidExplicitHolderBinding` |
  | revocation | `assertValidRegistryBoundStatusBinding` |

---

## Install

### As a dependency

```bash
npm install @mosaic/charter          # npmjs
npm install @desiremunga/charter     # GitHub Packages
```

> **Two names, one source.** GitHub Packages requires the package scope to
> match the owner of the repository that publishes it, and there is no
> `mosaic` org on this account — so the artifact published from this repo
> is scoped to the account owner, `@desiremunga/charter`. The npmjs name
> for the same source is `@mosaic/charter`; publishing that one needs an
> npm identity and a `mosaic` org, neither of which exists yet.

### From source

```bash
git clone https://github.com/desiremunga/charter.git
cd charter
npm test                        # 100 tests, 8 files
node scripts/watchdog-policy.test.mjs   # 19 tests - the watchdog's kill decision
node examples/demo.js
```

No dependencies. Node >= 20. Windows, Linux, macOS.

### Releases

Releases and their notes are on the
[releases page](https://github.com/desiremunga/charter/releases); the version
history is in [`CHANGELOG.md`](CHANGELOG.md), and the formal audit - every
defect found, its root cause and its regression coverage - is in
[`docs/AUDIT-REPORT.md`](docs/AUDIT-REPORT.md).

> `npm test` runs `test/run.js`, which discovers the test files and runs each
> one with an explicit path. `node --test "test/*.test.js"` only works from
> Node 21 onwards, so it is not used.

---

## Use

### Issue

```js
import { issueCharter, generateKeyPair } from '@mosaic/charter';

const principal = generateKeyPair();
const agent = generateKeyPair();

const charter = issueCharter({
  issuerPrivateKey: principal.privateKey,
  issuerDid: principal.did,
  principalDid: principal.did,
  delegateeDid: agent.did,
  scope: ['hypercycle://*/aim/*/mail/**'],
  boundaries: {
    maxSpend: { amount: 5000, currency: 'USDC' },
    maxCalls: 10,
  },
  instructions: 'Only send to the addresses on the whitelist.',
  ttlSeconds: 3600,
});
```

The envelope is ~900 bytes. `instructions` is **committed as a hash, never
carried** — the operator's private instructions travel out of band to the
delegatee only.

### Verify

```js
import { verifyCharter } from '@mosaic/charter';

const result = verifyCharter(charter);
// -> { ok: true, delegationId, chain, issuerDid, claims }
```

Verification is pure and offline: the issuer's `did:key` *is* the public key,
so no registry lookup is needed.

### Enforce (node side)

```js
import { createCharterGuard, BudgetLedger } from '@mosaic/charter/hypercycle';

const guard = createCharterGuard({
  authority: 'node-eu-1',
  priceOf: (path) => ({ amount: 100, currency: 'USDC' }),
  ledger: new BudgetLedger(),
  revoked,                       // Map of revoked delegation ids
  resolveParent,                 // (id) => parentCharter | null
});

const decision = guard(req);    // throws CharterError on refusal
```

### Call (agent side)

```js
import { CharterClient } from '@mosaic/charter/hypercycle';

const client = new CharterClient({
  node: 'http://node-eu-1:8000',
  delegateeKey: agent.privateKey,
  charter,
  privateKey: operatorKey,
  sender: operatorAddress,
});
client.useSigner((msg) => signMessage(operatorKey, msg));

await client.callAim({ slot: 0, actionPath: 'mail/envelope', payload: { bucket: 'b' } });
```

---

## The Mosaic add-on

Charter ships as a Mosaic tab: a glassmorphic operator dashboard with six
views (Dashboard, Issue, Verify, Simulate, Delegate, Audit) over the live
local service, plus an eight-tool MCP server so the agent can issue, verify,
delegate and revoke through the same policy engine.

```bash
npm run serve          # the local authority service on 127.0.0.1:4520
npm run addon:install  # register the add-on (backs up addon-state.json)
npm run mcp:setup      # register the MCP plugin (backs up mcp-plugins.json)
```

To make the service **durable** — started at every logon, hidden, and
restarted if it dies — install it as a scheduled task:

```bash
node scripts/install-service.mjs        # registers "Charter API" + a watchdog
node scripts/install-service.mjs --uninstall
```

The launcher goes through `wscript.exe` so the service owns no console: a
console app started from an interactive shell dies with that shell
(`CTRL_CLOSE_EVENT`, 0xC000013A), so a task that "worked while you watched
it" is dead the moment the window closes. The service runs with no console
of its own, logs to `data/service.log`, and a **watchdog** task re-checks it
every five minutes and restarts it if it stops answering. The watchdog only
kills a process it can positively identify as ours, using the store lock's
pid — it never kills "whatever is on the port", and a service that merely
**failed to answer** a probe is never killed on that basis at all. Its
decision is a pure function with its own regression suite
(`scripts/watchdog-policy.test.mjs`, 19 checks).

Then restart Mosaic (`npm run mosaic:restart`) so the app re-reads its
add-on registry from disk, and prove it end to end:

```bash
npm run mosaic:verify    # registered -> tabbed -> activated -> mounted
npm run mosaic:artwork   # the generated artwork loads and paints in the webview
npm run mosaic:live-ui   # click Issue in the REAL webview, prove the ledger grew,
                         # then read an allowed and a refused verdict
```

> **Mosaic serves an installed copy, not your working tree.** A `dev` add-on
> is copied into `%APPDATA%\mosaic-companion\addons\<id>` and the app serves
> *that*. After editing the renderer, run `npm run addon:install` again and
> reload the Charter tab — otherwise the app keeps running the old code
> while the repository holds the new code. `npm run mosaic:live-ui` checks
> which copy it is testing and fails loudly if it is stale.

---

## The wire format

Two headers ride along with an AIM Protocol V2 call:

```
tx-charter         base64url(canonical JSON of the Charter envelope)
tx-charter-holder  base64url(Ed25519 signature by the DELEGATEE)
```

Both are `tx-` prefixed, so AIM's `buildSignedHeaders` picks them up
**automatically** — the Charter is committed to by the caller's own Protocol V2
signature and cannot be swapped in flight. **No change to the HyperCycle
protocol is required.**

The holder attestation signs a *context* string (method, uri path, body hash,
nonce, charter id) rather than the signed-header set, which keeps it
non-circular.

### The claim set

Field names follow `draft-nelson-agent-delegation-receipts`, so a Charter is a
privacy-preserving profile of that draft rather than a competing spec.

```jsonc
{
  "version": "charter/1",
  "delegationId": "uuid",
  "issuedAt": 1767000000,
  "expiresAt": 1767600000,
  "principal": { "did": "did:key:z..." },
  "delegatee": { "did": "did:key:z..." },
  "issuer":    { "did": "did:key:z..." },
  "scope": ["hypercycle://*/aim/*/mail/**"],
  "boundaries": {
    "maxSpend": { "amount": 5000, "currency": "USDC" },
    "maxCalls": 10,
    "allowedMethods": ["POST"]
  },
  "scopeSchema": null,
  "toolSchemaHash": null,
  "instructionsHash": "sha256:...",     // instructions never in the envelope
  "parentDelegationId": null,            // delegation chains
  "authorityStateCommitment": null,      // Phase 1: revocation registry
  "metadata": null
}
```

### Scope grammar

```
<scheme>://<authority><path>[#<fragment>][#<METHOD>]

*    one path segment
**   zero or more path segments (last segment only)
```

```
hypercycle://*/aim/*/mail/**     every mail endpoint on any node
mcp://tool/payments#transfer     one MCP tool
mcp://tool/*#POST                any tool, POST only
```

---

## Security properties

Verified by the test suite (**100 tests across 8 files, all passing** — 60 original, 20 security regressions from the first independent audit, 9 CLI regressions, 8 renderer regressions, 3 currency-rule regressions):

| Property | Enforced by |
|---|---|
| A tampered charter is rejected | issuer signature over canonical claims |
| A forged issuer is rejected | `kid` must match the signing key |
| An expired charter is rejected | `expiresAt` (+ 30s skew allowance) |
| A revoked charter is rejected | signed revocation set |
| A **stranger cannot revoke** anyone's charter | revocation authority check |
| A revocation for the wrong charter is rejected | `delegationId` match |
| Out-of-scope calls are rejected | scope matcher at the node |
| A disallowed method is rejected | method constraint |
| **A method-restricted scope fails closed** when the call supplies no method | method constraint |
| A call above `maxSpend` is rejected | boundary check |
| **Cumulative** spend is capped | node-side budget ledger |
| The call count is capped | node-side budget ledger |
| A delegated charter cannot widen scope | attenuation enforced **at issuance** |
| A delegated charter cannot raise the spend cap | attenuation at issuance |
| A delegated charter cannot outlive its parent | expiry at issuance |
| A chain not issued by the parent's delegatee is rejected | chain validation |
| **A three-level chain is verified all the way up** | recursive chain verification |
| A broken grandparent link fails the whole chain | recursive chain verification |
| A cyclic parent resolver is stopped, not followed forever | chain depth limit |
| A chain with no parent resolver is rejected, not silently trusted | `chain_unverifiable` |
| **Another agent cannot reuse the Charter** | holder attestation over the request context |
| The Charter cannot be swapped in flight | Protocol V2 signature covers `tx-charter` |
| A revocation's `kid` always names its actual signing key | kid derived from the key |
| **The signed claims name the key that actually signed** | issuer binding at verification |
| **Revocation authority comes from the signing key**, never a self-asserted field | revocation authority check |
| A delegated charter cannot widen **any** boundary — including by *omitting* one | attenuation at issuance **and** verification |
| **Cumulative** spend is capped even without an explicit ledger | shared, bounded budget ledger |
| A non-numeric or negative cost is rejected | cost validation |
| A cost in a different currency than the cap is rejected | currency check |
| A path carrying `..` cannot escape its scope | path normalisation before the scope check |
| A multi-method scope pattern constrains the methods it names | scope parser |
| A bodiless call (GET/DELETE) verifies | the client hashes the body it actually sends |
| **The CLI cannot report a revoked charter as valid** | the revocation file is applied as a set |
| The CLI's revocation file is readable by the library | the `{record, signature}` shape |
| An unentitled revoker is refused by the CLI | self-check before writing |
| A generated private key never reaches stdout | the key goes to stderr |
| A hostile, deeply nested envelope fails as a charter error | canonicalisation depth limit |
| The signed-header order is locale-independent | UTF-16 code unit sort |
| **The service verifies only the charters it issued** | trust anchor in the engine |
| **A forged envelope cannot be laundered through the API** | a caller-supplied envelope is a pointer, never evidence |
| **The service's clock cannot be moved by the caller** | the server owns the clock and the skew |
| **The named revoker is the revoker that signs** | identity and entitlement are both checked |
| An empty method allow-list permits no method | the allow-list is honoured when present |
| A spend cap is evaluated even when the call states no cost | `cost_unknown` |
| The cost currency must match the cap's currency | one shared rule in the core, used by the library, the guard and the service |
| A charter's lifetime and scope list are bounded | 365 days, 64 entries |

### The independent audits

**Forty-three defects have been found and fixed.** Six came from the first
pass over the original design, **twenty-five** from **two** independent
read-only audits, three from the live end-to-end UI pass, one from installing
the published package into a clean directory, and three from exercising the
watchdog against a loaded service. The formal write-up is in
[`docs/AUDIT-REPORT.md`](docs/AUDIT-REPORT.md).

Twenty-five of those were found by **two** independent read-only
audits and are now fixed and regression-tested. The serious ones were
**forgeries**:

- the signed claims could name a **different issuer** than the key that signed
  them, so anyone with any key could mint a Charter impersonating anyone;
- revocation authority was read from a **self-asserted field** inside the
  signed bytes, so anyone could revoke anyone's Charter;
- the local service **verified whatever envelope a caller handed it**, so
  anyone could mint a self-signed "Charter" and have the service bless it;
- the request body was passed straight through as verification options, so a
  caller could **move the service's clock** and resurrect an expired Charter;
- a **named revoker was ignored**, so the service signed with whatever key it
  happened to hold.

Every finding was **reproduced with a proof script before anything was
changed**, and re-proven closed afterwards. The proof scripts live outside the
repository; the repository was verifiably clean throughout. A green unit suite
is not evidence of correctness — it is evidence that the tested cases pass.

The second audit aimed at the **service** rather than the library, and it
found the same class of defect in a different layer: the service had its own
copy of rules the library already enforced. The fix was to give the product
**one trust anchor, one resolver and one policy engine**, so that "the issuer
is bound to the key that signed" means the same thing in every place.

### The clean-install check

The package is also installed into a **fresh directory** and used the way a
consumer would use it: issue a Charter, verify it, revoke it, check a call
against it. That check earned its place — it is where **D40** was found.

A charter may carry a spend cap: *"you may spend at most 5000 USDC"*. The
cap has two halves, and the **published library enforced only the amount**.
The HyperCycle guard and the local service both refused a cost in the wrong
currency, but `checkScope()` — the function a consumer of `@mosaic/charter`
calls — compared the number and stopped. So 4000 EUR against a 5000 USDC
cap was admitted by the library and refused by the service.

The rule now lives in the core library as one function that all three
enforcement points call, and a regression asserts that none of them keeps a
second copy. The duplication, not the missing check, is what let it drift.

### The watchdog, and what it is not allowed to do

The service is started at logon by a scheduled task, and a second scheduled
task watches it. The watchdog exists so that a crash does not take the
Mosaic add-on and the MCP server down until the next logon.

It is the one component in this repository that can **kill a process**, so it
is the one that got the most scrutiny — and the scrutiny found two defects
that had been there since it was written.

**It killed a healthy service, twice.** The watchdog probed `/api/health`
with a 3-second timeout. The health endpoint took 3.8 to 11.2 seconds
because summarising the ledger re-read the whole store once per charter —
O(N²). The probe therefore timed out on a perfectly healthy service *every
time*, and the watchdog, which could not tell "did not answer" from
"answered and broken", terminated it and started a fresh one. One of those
kills landed inside the MCP conformance suite, which was talking to the
service it had just killed: **14 passed, 23 failed**, every failure
`fetch failed`. The service was not broken. It was *busy*, because the test
suite was hammering it. The watchdog turned load into an outage, precisely
when the system was doing something worth doing.

The fixes:

- the health endpoint is no longer O(N²) — one context per batch, and the
  probe itself reports cheap counters (**3 844 – 11 248 ms → 27 – 57 ms**);
- the probe timeout is now 15 seconds;
- a probe that does not get an answer is **inconclusive**, and inconclusive
  is never enough on its own to kill anything. Only a service that
  *answered* and reported itself broken is acted on at once;
- only after three consecutive inconclusive probes does the streak become
  evidence — and even then the pid has to be confirmed by the store lock;
- the decision lives in `scripts/watchdog-policy.mjs` as a pure function with
  **19 regression checks** of its own, because the watchdog had **no tests at
  all** until this was found.

The live proof: drive 240 concurrent requests through the service while the
watchdog runs, then assert the service's pid is unchanged and it is still
answering. It survives.

### The live UI pass

Then the product was driven **inside the running Mosaic app**, clicking the
real buttons in the real webview. Three more defects came out of it, none of
which any unit suite could see:

- a rendered verdict kept the panel's **empty-state class**, so a real result
  sat inside a "nothing here" frame;
- the app was serving an **installed copy** of the renderer, not the
  repository, so a fixed renderer could sit on disk while the app kept
  running the old one;
- the charter pickers **defaulted to the oldest grant** in an append-only
  ledger — a grant that had expired — and the verification gate was picking
  its test subject by the same sloppy match, so it was reporting a defect
  that did not exist.

The third one is the lesson worth keeping: **a gate that chooses its subject
by a fuzzy match is a gate people learn to ignore.** The picker now defaults
to the newest live charter, and the gate selects the charter it just issued,
by delegation id.

---

## What Phase 0 deliberately does NOT do

Being explicit about the boundary, because the claims above are strong:

- **The principal is visible.** The envelope names the principal. Phase 1
  (Midnight) is what hides it behind a selective-disclosure proof.
- **The whole scope is visible.** A presentation that discloses only the
  matched scope entry needs a ZK membership proof — that is Phase 1.
- **Revocation needs a registry.** Phase 0 revocations are signed records
  distributed out of band; the `authorityStateCommitment` field is the hook
  for Midnight's `assertValidRegistryBoundStatusBinding`.
- **The budget ledger is in-memory.** A real node persists it. The accounting
  semantics are identical.
- **No Compact contract.** Native `compactc` has no Windows build (Darwin and
  Linux-musl only), so custom Compact contracts must be authored in Linux CI.
  Phase 1's credential work belongs there.

---

## Continuous integration

The suite runs on **Node 20 and Node 22** across **Ubuntu and Windows**, plus a
live-service job (service, integrity, lock, watchdog and MCP conformance) and
a packaging job that installs the tarball into a clean project and runs it.
That is the release gate, and it is the part that can always be scheduled.

**macOS runs in its own workflow**, and the reason is specific rather than
decorative. This account is frequently given no macOS runner at all: a macOS
job that waits for one is cancelled before it starts, reports `cancelled`,
executes **zero steps** and is given no runner name. That is a
runner-capacity event, not a test result — and it cannot be neutralised
inside the job, because `continue-on-error` covers a job that *fails*, not one
that is *cancelled*. A separate workflow is the only arrangement in which a
capacity event cannot turn the release gate red.

The eviction window was **measured**, not assumed: a macOS job that never
receives a runner is cancelled by the platform after about **15 minutes** —
observed at 15m10s and at 15m03s — with zero steps executed and no runner
name. Raising the job's own `timeout-minutes` does not extend that window;
the limit is platform-side. Two settings make the suite run anyway: the two
Node versions **take turns** (`max-parallel: 1`) instead of queueing against
each other for the same scarce runner, and an evicted job is **re-queued**
with a fresh window, which is how a 2/2 macOS run is obtained.

Nothing is hidden. Every macOS run is listed with its real conclusion: when
the job was evicted the run says `cancelled` and executes nothing; when a
runner was available the suite runs in full, and it has passed every time it
has been given a runner. A green CI badge therefore does not imply macOS was
tested on that build — read the
[macOS workflow's job list](https://github.com/desiremunga/charter/actions/workflows/macos.yml)
for that.

There is deliberately no macOS badge in this README. A badge is red whenever
macOS could not be scheduled, which would say "this build is broken" about
something that is a capacity condition, not a fault. The badge above is the
release gate: the Ubuntu and Windows matrix, the live-service conformance
suite and the packaging check.

## Layout

```
src/
  charter.js          issue, verify, revoke, delegate, scope check
  scope.js            scope pattern parsing and matching
  canonical.js        RFC 8785 canonical JSON
  keys.js             Ed25519 sign/verify
  did.js              did:key encoding
  base58.js           base58btc
  hypercycle/
    transport.js      charter headers, holder attestation, scope URIs
    protocol.js       AIM Protocol V2 message construction
    guard.js          node-side enforcement + budget ledger
    client.js         Charter-aware AIM client
    secp256k1.js      EIP-191 (vendored from HyperMail)
    keccak.js         Keccak-256 (vendored from HyperMail)
bin/charter.js        CLI: issue | verify | scope | revoke | demo
examples/demo.js      the full story, end to end
test/                 100 tests across 8 files, run via test/run.js
service/              the local Charter service (HTTP API + operator UI host)
  lib/engine.js       the single policy engine - one implementation of the rules
  lib/store.js        atomic persistence; the issuer key lives here
  lib/lock.js         the single-instance store lock - one service, one trust anchor
  smoke.mjs           80 assertions against a live server
  integrity-probe.mjs 14 assertions across one charter's whole lifecycle
  lock.test.mjs       26 assertions on the single-instance store lock
addon/
  mosaic-addon/charter/  the Mosaic add-on (renderer + generated artwork)
  mcp/                the MCP server and its stdio conformance test
scripts/make-backgrounds.py  regenerates the artwork (PNG + WebP)
  charter-service.vbs          the detached launcher (wscript -> .bat)
  charter-service.bat          the actual command line
  charter-watchdog.mjs         restarts the service if it stops answering
  watchdog-policy.mjs          the watchdog's kill decision, as a pure function
  watchdog-policy.test.mjs     19 assertions on that decision
  install-service.mjs          registers the scheduled tasks
```

### One service, one authority plane

The service is the trust anchor: it holds the issuer private key and mints
delegatee keys. So exactly one instance may own a data directory. The service
enforces that with a store lock (`data/service.lock.json`) and says so in
words rather than failing with a socket error:

```
[charter] REFUSING TO START: another Charter service already owns this data
directory (pid 6156, port 4520, issuer did:key:z6MkuoaBN...). Stop it first, or
point this one at a different directory.
```

A lock whose process is gone is treated as stale and taken over, so a killed
service cannot leave the product unable to start. `npm run lock:test` pins the
semantics.

---

## Licence

MIT.
