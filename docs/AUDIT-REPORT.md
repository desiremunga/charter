# CHARTER — Audit Report

**Product:** `@mosaic/charter` — portable, revocable, selectively disclosable delegation receipts for AI agents.
**Audit date:** 2026-12-14
**Auditor:** Hermes Agent, on behalf of the Mosaic project
**Scope:** the whole product surface — core library, local HTTP service, MCP server, Mosaic add-on renderer, installer, and the deployment scripts.
**Repository:** `https://github.com/desiremunga/charter`

---

## 1. What Charter is

> **Attestor proves what happened. Charter proves what was allowed.**

A *Charter* is a signed statement that a **principal** (a human or organisation) authorised a **delegatee** (an AI agent) to act within a bounded **scope**, until a **deadline**, under explicit **boundaries**. It is the authorisation half of the story that Attestor completes.

The lifecycle the implementation supports:

```
grant → constrain/attenuate → present → execute → prove → audit/revoke
```

Roles are distinct and enforced:

| Role | Holds | Cannot |
|---|---|---|
| **Issuer** | signs a Charter | — |
| **Principal** | is represented by a Charter | forge a delegatee's signature |
| **Delegatee** | holds the private key matching its `did:key` | exceed the scope it was granted |
| **Holder** | proves possession at call time | replay the proof against another call |

### Product principle and stack binding

| Layer | Role |
|---|---|
| **Mosaic** | issues and discovers Charters; hosts the operator UI |
| **HyperCycle** | verifies and enforces authority before serving an AIM/MCP call |
| **Midnight** | *later* — privacy-preserving selective disclosure without changing enforcement semantics |

Phase 0 is deliberately independent of zero-knowledge machinery. It is a signed, verifiable, enforceable core. The canonical claim encoding is designed so a later Midnight binding hashes identical bytes.

---

## 2. Verdict

**The product works.** Every surface was exercised end-to-end against a running system, not mocked.

| Surface | Method | Result |
|---|---|---|
| Core library | `npm test` (Node's own test runner, explicit-file runner for Node 20) | **100/100 pass** across 8 files — 60 pre-existing + 20 security regressions + 9 CLI regressions + 8 renderer regressions + 3 currency-rule regressions |
| End-to-end demo | `node examples/demo.js` | **Pass** — issue → call → refuse → holder-binding → revocation |
| HTTP service | `node service/smoke.mjs` against a live server | **80/80 pass** — includes the latency and O(N²) guards of D41 |
| Service integrity | `node service/integrity-probe.mjs` — issue → persist → verify → authorise → refuse → revoke → audit | **14/14 pass** |
| MCP server | `node addon/mcp/test.mjs` — real stdio JSON-RPC handshake, every tool invoked | **37/37 pass** |
| Single-instance lock | `node service/lock.test.mjs` — contention, stale takeover, corrupt-lock recovery | **26/26 pass** (§4.4) |
| Watchdog kill decision | `node scripts/watchdog-policy.test.mjs` | **19/19 pass** — the one component that can kill a process, and the one that had no tests (D43) |
| Operator UI | driven in real Chromium: issued a charter, ran allowed + refused calls, verified, audited, revoked | **Pass** |
| Operator UI, in Mosaic | mounted as add-on #18 in the live Mosaic app; the renderer ran inside `mosaic-addon://charter` with live service data | **Pass** — see §4.1 |
| Operator UI, end-to-end in the live app | `node addon/vault/verify-live-ui.mjs` — clicks Issue in the real webview, proves the ledger grew by exactly one, then drives the real simulation panel for an allowed and a refused call | **13/13 pass** — see §4.1 and D37–D39 |
| Generated artwork | loaded and painted inside the live Mosaic webview | **Pass** — 14/14 checks (§4.2) |
| Packaging | `npm pack` → clean-project install → import → CLI → issue/verify/revoke/scope | **Pass** — and this is the check that found D40: the clean install is exercised the way a *consumer* would use it, not just imported |
| Mosaic install | add-on registered (backup written); MCP registered as 17th plugin | **Pass**, 16 pre-existing plugins preserved |
| Mosaic restart | app closed over CDP and relaunched with its original flags; add-on registry re-read from disk | **Pass** — add-on and MCP both live after restart |
| Mosaic Vault | box written through the preload bridge, read back through the agent's own `vault:read_box` tool | **Pass** — 7/7 file checks, 5/5 agent-path checks, 8 topics |
| Independent exploit proofs | a proof script run against an isolated service instance (its own port, its own data directory), outside the repository | **22/22 pass** — every finding of the second independent audit re-proven closed |
| Watchdog kill decision | `node scripts/watchdog-policy.test.mjs` | **19/19 pass** — the one component that can end a process (D43) |
| Publication | `.github/workflows/publish.yml` — publish to GitHub Packages, then read it back | **Pass** — `@desiremunga/charter@0.1.0` published, public, linked to the repo, and **installed back from the registry** and used |
| CI | GitHub Actions: Node 20 + 22 on Ubuntu and Windows, plus a live-service/MCP job and a packaging job; a separate workflow for macOS | **Pass** — on commit `80ba05a`: `49665400325` (the release gate, **6/6 jobs green**) and `49665400395` (macOS, **2/2 jobs green**, both Node versions, both actually ran), and the same pair of results on each of the three commits before it. Sixty-five of the eighty-one runs on this repository are green; the sixteen that are not are itemised, with reasons, under §Continuous integration. Earlier green runs: `49488912945`, `49488030797` (D41–D43), `49481980558` (D40), `49460796335`, `49450476018`, `49449613619`, `49446944515`, `49416229431`, `49421162397`, `49421421716`, `49422462512`, `49430241161`, `49430557246`, `49432292052`, `49435369911`, `49438573311`, `49442135332`, `49442598663`. Runs that show a *cancelled* job with **no steps at all** are runner contention, not test failures — see §Continuous integration |

**Defects found and fixed: 43.** All are listed in §5 with root cause and regression coverage.

- **D1–D11** were found by this audit against a 60/60 green suite.
- **D12–D27** came from the **first independent read-only audit** by a separate agent. Fifteen of them were reported as findings **C1–C15**; every one was independently reproduced with a proof script *before* anything was changed, and re-proven closed afterwards (§5, "How the independent audit was run").
- **D28–D36** came from the **second independent read-only audit**, which targeted the service, MCP server, installer and renderer rather than the library. It reported eight findings (**F1–F8**); **three of them (F2, F4, F6) were already closed** by D14, D15 and D17, and the other five were reproduced and fixed — together with four further defects the reproductions exposed (D31–D34). All nine are proven closed by a 22-check exploit script run against an isolated service instance.
- **D39** came from the **live end-to-end UI pass** — driving the real renderer inside the running Mosaic app and clicking the real buttons. D37 was a presentation defect in the renderer (a rendered verdict kept its empty-state class). D38 was a verification gap: Mosaic serves an *installed copy* of a `dev` add-on, so a patched renderer can sit in the repository while the app keeps serving the old one. D39 was found when the live gate started failing against a ledger large enough to expose its own sloppy selection. **D40** was found by installing the published package into a clean directory and using it the way a consumer would - the first thing the clean-install check did was issue and verify a Charter, and the first thing the operator found was that the library and the service disagreed.
- Six of D1–D11, **all sixteen** of D12–D27, **all nine** of D28–D36, **both** of D37–D38, **D39**, **D40** and **D41–D43** would have shipped with a green unit suite. That is the central finding of this report: **a green suite is not evidence of correctness.**

**Outstanding risk (not a defect, a deployment constraint):** the service binds `127.0.0.1:4520` and holds the issuer private key. It must not be exposed off-loopback without authentication. See §6.

**A note on what the second audit changed.** Its first three findings were all trust failures at the *service* boundary, and every one of them had the same shape: the service was willing to believe something the caller said. The first audit had already fixed the *library* against the same class of mistake — the issuer is bound to the key that signed, and the revocation authority comes from the signing identity — but the service was a separate implementation of the same rules, and it had drifted. Two independent audits of the same product found the same class of defect in two different layers. The lesson is recorded in §5 and in the project's skill: **one rule, one implementation, and every caller of that implementation is a caller of the rule.**

---

## 3. Architecture

```
                 ┌──────────────────────────────┐
   operator ───▶ │  Mosaic add-on renderer      │  no authority of its own
                 │  (mosaic-addon://charter)     │  every mutation → HTTP API
                 └──────────────┬───────────────┘
                                │  fetch, CORS-allow-listed origin
                 ┌──────────────▼───────────────┐
   assistant ──▶ │  MCP server (stdio)          │  same semantics as the API
                 │  charter_issue / _list / ...  │  talks to the API, not the lib
                 └──────────────┬───────────────┘
                                │
                 ┌──────────────▼───────────────┐
                 │  Charter service             │  ONE policy engine
                 │  127.0.0.1:4520              │  service/lib/engine.js
                 │  zero dependencies            │
                 └──────────────┬───────────────┘
                                │
                 ┌──────────────▼───────────────┐
                 │  @mosaic/charter (core)       │  issuance · verification
                 │  canonical JSON · Ed25519     │  scope · attenuation
                 │  did:key · HyperCycle guard   │  revocation · holder binding
                 └──────────────────────────────┘
```

**The single-engine rule.** The HTTP API, the MCP server and the renderer all call `service/lib/engine.js`. There is exactly one implementation of every rule. A human hitting the API and an agent hitting the MCP surface cannot observe different behaviour for the same charter — the API *is* the MCP surface, and the renderer is a client of it.

**The renderer holds no authority.** It cannot sign, cannot issue, cannot verify on its own. It is a view over the service. This is enforced structurally, not by convention.

### Wire format

A Charter travels in two HTTP headers alongside the AIM Protocol V2 signed headers:

| Header | Carries |
|---|---|
| `tx-charter` | the canonical, signed Charter envelope |
| `tx-charter-holder` | the delegatee's holder attestation |

**Holder context** is a non-circular digest over `method · URI path · body hash · nonce · Charter id`. The same Charter cannot be replayed against a different call, because the attestation is bound to the exact request.

AIM Protocol V2 already signs all `tx-` headers, so **a Charter cannot be altered in transit** without breaking the existing signature — no new trust assumption was introduced.

### Scope grammar

| Pattern | Meaning |
|---|---|
| `*` | exactly one path segment |
| `**` | zero or more remaining segments |

Optional scheme, authority, path, fragment and method constraints. Examples in force:

- `hypercycle://*/aim/*/mail/**`
- `mcp://tool/payments#transfer`
- `mcp://tool/*`

---

## 4. Security properties and their enforcement

Every row below is enforced by code and covered by a test.

| # | Property | Enforcement |
|---|---|---|
| 1 | A forged Charter is rejected | Ed25519 signature over RFC-8785-style canonical claims; `verifySignature` |
| 2 | A Charter cannot be altered in transit | AIM Protocol V2 signature covers `tx-charter` and `tx-charter-holder` |
| 3 | Another agent cannot replay a stolen Charter | Holder attestation binds delegatee key → method, URI path, body hash, nonce, Charter id |
| 4 | A delegated Charter may never exceed its parent | Scope subset, spend, call count and expiry all attenuate; escalation refused at **issuance**, not merely at check time |
| 5 | Every ancestor in a chain is verified | Chain walked recursively to its root, reported oldest-first, depth capped at 32 (`chain_too_deep`) |
| 6 | A missing parent is a refusal, not a pass | `chain_broken` / `chain_unverifiable` — fail closed on what cannot be checked |
| 7 | A missing method is never permission | Method-constrained scopes and `allowedMethods` fail closed when the method is omitted (`method_violation`) |
| 8 | Only the issuer, principal or delegatee may revoke | `applyRevocation` checks the revoker against the charter's entitled set (`unauthorised_revocation`) |
| 9 | A revocation cannot be aimed at another Charter | Target delegation id must match; `mismatched_revocation` |
| 10 | A revocation names its actual signer | `signature.kid` is derived from the signing key, never copied from the Charter |
| 11 | Revocation is checked before execution | Verification order: signature → well-formedness → expiry → revocation → chain |
| 12 | Spend and call limits are enforced | Per-Charter budget ledger; `budget_violation`, `budget_exhausted` |
| 13 | A malformed scope pattern is refused at issuance | `invalid_claim` rather than a raw scope error escaping |
| 14 | The issuer key never leaves the service | Held in `data/issuer.key`, owner-only ACL (Windows) / 0600 (POSIX); absent from MCP config, renderer config, Vault entries, logs and source |
| 15 | The MCP surface holds no credentials | `env` carries only the loopback API URL |
| 16 | The renderer holds no credentials | `config.js` carries only the loopback API URL |
| 17 | A foreign browser origin cannot drive the API | CORS refusal is **403**, not a missing header — the difference is testable |
| 18 | The API is loopback-only by default | `127.0.0.1`, not `0.0.0.0` |
| 19 | Static file serving cannot escape its root | Resolved path must equal the base or continue past it with a separator; traversal → 404/403 |
| 20 | A corrupt store cannot crash the service | Unreadable JSON is quarantined and the service starts clean |
| 21 | Writes are atomic | Temp file + rename; a crash cannot leave a half-written file |
| 22 | The audit trail is append-only | JSONL; a truncated final line never invalidates the rows above it |
| 23 | Mosaic state is never clobbered | Installer and MCP registration are additive; both back up first |
| 24 | A registered add-on is a *mounted* add-on | Registration, tab activation, webview mount and live renderer execution are each verified separately (§4.1) |
| 25 | Every advertised identifier resolves | One shared resolver; `charterId`, `delegationId`, `id` and `shortId` all name the same charter on every endpoint — 12/12 combinations asserted |

### 4.1 The add-on inside the live Mosaic app

Writing `addon-state.json` by hand puts the add-on **on disk**. It does not put it **on screen**: a running Mosaic keeps its add-on registry in memory, so a freshly written entry is invisible until the app re-reads it. `installDev` is refused in a packaged build, so there is no sanctioned in-session install path for a hand-written entry.

The fix was to restart the app the way it was already running — closed over CDP (`Browser.close`, a clean shutdown), then relaunched with its observed flags, `--remote-debugging-port=9333`.

After the restart, each of these was verified separately, because they are genuinely different things:

| Stage | Check | Result |
|---|---|---|
| Registered | `addons.list()` contains `charter` | **Pass** — add-on #18 of 18 |
| Tab exists | `addons.listTabs()` contains `addon:charter` | **Pass** — label *Charter*, order 86 |
| Activated | `addons.activate('charter')` | **Pass** |
| Mounted | a live `webview` target at `mosaic-addon://charter/index.html` | **Pass** |
| Renderer ran | title *Charter — Delegation Receipts*, 6 tabs, 6 sections, live service data | **Pass** |
| MCP reconnected | `mcpAPI.listServers()` → `charter`, `initialized: true`, full tool list | **Pass** — 17 servers |

The tools that do this are committed, not scratch scripts:

| Script | Purpose |
|---|---|
| `addon/vault/restart-mosaic.mjs` | Clean close over CDP, relaunch with the observed flags, wait for the endpoint |
| `addon/vault/verify-addon-mount.mjs` | Prove registered → tab → activated → mounted, in that order |
| `addon/vault/select-charter-tab.mjs` | Click the tab the way a user would, then prove the renderer inside it really ran |
| `addon/vault/verify-mcp-and-shot.mjs` | Prove the MCP server reconnected, and capture the tab |
| `addon/vault/verify-live-ui.mjs` | Drive the **real** UI: click Issue in the live webview, prove the ledger grew by exactly one, then read the verdict from the real simulation panel for an allowed and a refused call |

**Mosaic serves an installed copy, not your working tree.** A `dev` add-on is copied into `%APPDATA%\mosaic-companion\addons\<id>` and the registry points at *that*. A renderer edit in the repository therefore does **not** reach the running app until `node addon/scripts/install-addon.js` is re-run and the tab is reloaded. This is the D38 verification gap: the live UI verifier now checks the served script for the current markers first, so a stale copy fails with a clear message instead of a confusing verdict failure.

### 4.2 The generated artwork, in the live webview

Background art that fails to load still leaves a page that "looks fine" in a text dump, so the artwork was verified by *painting*, not by presence. Inside the live `mosaic-addon://charter` webview:

| Check | Result |
|---|---|
| `assets/hero.webp` / `assets/hero.png` load | **Pass** — 1920×1080 |
| `assets/panel.webp` / `assets/panel.png` load | **Pass** — 512×512 |
| `assets/seal.webp` / `assets/seal.png` load | **Pass** — 256×256 |
| A background layer references a generated image | **Pass** — 2 layers |
| Every image layer is visible (non-zero box, not transparent) | **Pass** — 1339×550 and 1414×581 |
| **No background paints the same artwork twice** | **Pass** — max 1 image layer per element |
| **The renderer fetches the WebP artwork** | **Pass** — measured on the wire |
| **The renderer does not pull the large PNG backdrops** | **Pass** — no `hero.png`/`panel.png` on the wire |
| The heading uses a gradient text clip | **Pass** — `background-clip: text` |
| The panel uses a backdrop blur | **Pass** — `blur(10px)` |
| Every stat card is blurred and laid out | **Pass** — 6 cards, all 192px wide |

`addon/vault/verify-artwork.mjs` runs these checks — **14/14 pass**. A screenshot of the live tab is committed at `docs/screenshot-charter-tab.png`.

Two of those checks exist because of D10 below, and one of them needed a subtle fix of its own. The page's own `performance.getEntriesByType('resource')` does **not** record CSS background images inside the Mosaic webview, so asking it "which bytes did you pull?" silently returns nothing — and a check that passes because it observed *no* PNG at all looks exactly like a check that passes because no PNG was fetched. The verdict is therefore taken from the CDP `Network` domain instead, which reports the requests as they happen.

The "no background paints the same artwork twice" check counts **layers**, not `url()` tokens. An `image-set()` holds several urls and still paints exactly one layer, so counting urls would have reported a false failure against a correct implementation.

### Trust model

- **Mosaic is the issuer of root Charters.** It speaks for the principal.
- **The delegatee is the issuer of its own children.** A child Charter is signed by the *parent's delegatee* — the holder of the parent's authority, attenuating it. This is what makes a chain mean something: *"the holder of the parent says I may do this, within less than they could."*
- **HyperCycle nodes verify; they do not trust.** A node checks signature, expiry, revocation and the whole chain before serving a call.
- **Midnight is a future presentation layer.** It changes *how* authority is proven, never *what* is enforced.

---

### 4.3 The service is installed, not just run

A service that only exists inside a terminal session is not a product. The
Mosaic add-on's tab expects the authority service to be listening every time
it is clicked — including after a reboot, and including after the terminal
that started it has been closed.

Charter is therefore installed the same way the other local services on this
machine are:

| Piece | What it does |
|---|---|
| `scripts/charter-service.bat` | the actual command line, with the log redirected to `data/service.log` |
| `scripts/charter-service.vbs` | launches it through `wscript.exe` with **no console of its own** |
| `scripts/charter-watchdog.mjs` | re-checks every five minutes and restarts it if it stops answering |
| `scripts/install-service.mjs` | registers the `Charter API` and `Charter API Watchdog` tasks (PowerShell, not `schtasks`, which needs elevation) |

**Why `wscript.exe` and not `node.exe` directly.** A console app started
from an interactive shell dies with that shell: the OS sends
`CTRL_CLOSE_EVENT` and the process exits with `STATUS_CONTROL_C_EXIT`
(0xC000013A). A task that "worked while you watched it" is dead the moment
the window closes. The `.vbs` gives the process no console, and the process
tree proves it — `node.exe` → `cmd.exe` → *no parent*.

**The watchdog kills only what it can identify.** It distinguishes a closed
port (the process is gone → start it) from an open-but-unhealthy port (the
process is wedged → terminate it and restart). To terminate, it requires
the store lock's pid and the socket's owner pid to **agree**; if they
disagree it reports and stops. A watchdog that kills "whatever is on the
port" is a liability.

**Proven by:** the service was killed and the watchdog brought it back with
the same issuer DID and the same 102 charters, and the process tree showed
it detached. The scheduled task path was proven separately: the service was
stopped, `install-service.mjs` was run, and the service came up with
`LastTaskResult: 0` and a healthy `/api/health`.

**A quoting mistake here fails silently.** The first launcher put the whole
command line in the `.vbs`, with the nested quote escaping that
`WScript.Shell.Run` → `cmd.exe` needs for a path containing spaces. It was
wrong, and the symptom was the worst kind: the scheduled task reported
**success** and nothing started. The command line now lives in a `.bat`,
which has one level of quoting and is readable. The lesson generalises: a
launcher that starts nothing and reports success is worse than one that
fails loudly, so the installer's final step is a **health check**, and a
failure prints where to look.

### 4.4 One service, one authority plane

The service is the trust anchor: it holds the issuer private key and mints delegatee keys. The invariant that follows is not "the service is up" but **"exactly one service owns this data directory"**.

That invariant is now enforced rather than assumed.

**The lock.** `data/service.lock.json` records `{ pid, port, issuerDid, startedAt }`. On start the service tries to take it:

| State of the lock | Behaviour |
|---|---|
| No lock file | First run — acquire it. |
| Held by a **live** foreign pid | **Refuse to start**, naming the holder's pid, port and issuer DID. |
| Held by a **dead** pid | Stale — take it over. A `SIGKILL`ed service must not brick the product. |
| Unparseable | Treat as stale — a corrupt lock must not brick the product either. |
| Held by **our own** pid | Re-acquire — this process is the owner. |

**The refusal is a sentence, not a stack trace.** The difference matters operationally:

```
[charter] REFUSING TO START: another Charter service already owns this data
directory (pid 6156, port 4520, issuer did:key:z6MkuoaBN...). Stop it first, or
point this one at a different directory.
```

versus

```
Error: listen EADDRINUSE: address already in use 127.0.0.1:4520
```

The first tells an operator what to do and who is in the way. The second tells them a syscall failed.

**Port exhaustion gets the same treatment.** A taken `HOST:PORT` is refused in words, with the `CHARTER_PORT` hint.

**Identity is printed on every start**, so a second instance is visible in the first instance's log:

```
[charter] API listening on http://127.0.0.1:4520
[charter] data dir: C:\Users\User\charter\data
[charter] issuer: did:key:z6MkuoaBN6ZFkkT2dz2RGP73Hyfstw41Y4eUN4gpZw1rh8GV
[charter] charters: 24 (active 5, revoked 19)
[charter] lock: pid 6156 holds this store
```

**Coverage.** `service/lock.test.mjs` (26 checks) pins the lock semantics: pid liveness, acquisition, refusal against a *foreign live* process, stale takeover, corrupt-lock recovery, idempotent release. CI additionally starts a second instance against the running service and asserts that it exits non-zero **and** prints `REFUSING TO START`.

> A note on how the refusal test was written, because the first version of it proved nothing: it used `process.pid` as the holder. The lock deliberately exempts your own pid, so the test was exercising the *re-acquire* path and would have passed even if the refusal had been deleted. The holder now is a genuinely foreign live process, spawned for the test.

## 5. Defects found and fixed

**Twenty-seven** defects were found and fixed. All are fixed, and all carry regression coverage.

D1–D11 were found by this audit. D12–D27 came from an independent read-only audit and were reproduced here before being fixed — see the closing subsection of this section.

### D1 — Issuer key reloaded from disk as a string, not a Buffer
**Severity: high. Component: `service/lib/store.js`, `src/keys.js`.**

The service persists its issuer key base64url-encoded (JSON has no binary type). On reload it returned the *decoded string* instead of the raw 32 bytes. `sign()` then built a DER blob from the base64 **characters** rather than the key bytes, producing a valid-looking signature that no public key could verify. Every Charter issued after the first restart failed verification with `bad_signature`.

The root cause was deeper than the store. `pkcs8FromRaw` accepted a wrong-length seed; Node's DER parser ignores trailing bytes and silently imports the **first 32 bytes** of the wrong material. A malformed key therefore produced a well-formed key and a plausible signature rather than an error.

**Fix.** The store always returns a 32-byte `Buffer`. `spkiFromRaw` and `pkcs8FromRaw` now reject any seed or public key that is not exactly 32 bytes, turning a silent unverifiable signature into an immediate, obvious error.

**Found by:** the service smoke test — *not* by the unit tests, which never reload a key from disk. That gap is itself addressed in §7.

### D2 — Delegation chain rule violated by the service engine
**Severity: high. Component: `service/lib/engine.js`.**

The library requires a delegated Charter to be issued by the **parent's delegatee**. That rule is correct and is the whole point of the chain. The service engine, however, signed every Charter — including delegated children — with its own issuer key. Every delegated chain therefore failed verification with `chain_invalid`, and no chain of length two or more could ever validate.

**Fix.** The service resolves the signing key from the parent's delegatee:
- if the service minted that delegatee, it holds the key and signs with it;
- otherwise the request must carry the delegatee's own private key, and the service signs as that holder would;
- a supplied key that does not match the parent's delegatee is refused (`delegatee_key_mismatch`).

The service now retains the keys for delegatees it mints, in `data/delegatees.json`, under the same owner-only protection as the issuer key.

### D3 — No valid revoker for delegated Charters
**Severity: high. Component: `service/lib/engine.js`.**

`revoke` always used the service issuer key. For a root Charter that is correct. For a delegated Charter — whose issuer is the parent's delegatee — it is not entitled, so revocation was refused. There was no path to withdraw a delegated Charter at all.

**Fix.** The engine resolves a key that is genuinely entitled for *that* charter: an explicitly supplied revoker key (authority checked by the library), the service issuer key where entitled, or a service-minted delegatee key that is the charter's issuer or delegatee. If no entitled key exists the revocation is **refused** (`no_revoker_key`) rather than signed with a key that would not verify — a revocation nobody can verify is worse than no revocation, because it looks like authority was withdrawn.

### D4 — Inconsistent identifier names across the API
**Severity: medium. Component: `service/lib/engine.js`, `service/server.js`.**

`/api/verify` accepted `charterId | delegationId | charter`; `/api/check` accepted only `charterId | charter`. A caller using the identifier name from the wrong endpoint got `not_found` for a Charter that existed.

**Fix.** `/api/check` accepts `charterId`, `delegationId` and `id`.

> **This fix was incomplete, and this report originally overstated it.** The first version of this section claimed that "all endpoints now take any of the three". That was wrong: `/api/revoke` was never touched, and `id` was not accepted by `verify` either. The real defect was bigger than one endpoint — see **D9**, which supersedes this one. The lesson is recorded in §8: a fix to one endpoint is not a fix to the API unless the endpoint set is shared.

### D5 — `require()` in an ESM module
**Severity: medium. Component: `service/lib/store.js`.**

The Windows ACL branch called `require('node:child_process')` inside an ESM file. `require` is not defined in native ESM, so the branch threw on exactly the platform it was written for — and the throw was swallowed by a `catch`, so the key file silently kept default ACLs.

**Fix.** A static `import { execFileSync } from 'node:child_process'`, with the ACL helper factored out so both the issuer key and the delegatee keys use it.

### D6 — No revocation control in the operator UI
**Severity: medium (product gap). Component: `addon/mosaic-addon/charter/renderer/`.**

Revocation existed in the library, the API and the MCP server — but not in the dashboard. The operator's primary surface could not perform the most consequential operation the product offers: withdrawing authority.

**Fix.** A revoke control on every non-revoked row in the ledger and every live node in the chain view. It opens a confirmation dialog naming the target charter, requiring a reason, and stating that the revocation is signed by the issuer key and recorded in the audit trail. The reason travels into both the revocation record and the audit trail. Escape and the backdrop both cancel; cancelling revokes nothing.

### D7 — The static-file containment guard accepted a sibling directory
**Severity: medium (latent). Component: `service/server.js`.**

The guard was `file.startsWith(baseDir)` on a joined path. That is a plain *string prefix* test, and it also accepts a **sibling directory whose name merely extends the base**: the string `…\renderer-evil\x.txt` does start with `…\renderer`, so the check passed while the file sat outside the directory the check was meant to confine.

Demonstrated side by side on the same inputs:

| input | old guard | new guard |
|---|---|---|
| `..\renderer-evil\x.txt` | **accepts** | refuses |
| `../renderer-evil/x.txt` | **accepts** | refuses |
| `..\..\secret.txt` | refuses | refuses |
| `index.html` | accepts | accepts |
| `assets\hero.png` | accepts | accepts |

Cases the old guard accepted that were outside the base: **2**. Cases the new guard accepts that are outside the base: **0**.

**No live escape was reachable.** The WHATWG URL parser normalises `..` and `%2e%2e` and treats a backslash as a separator, so all nine crafted requests were refused before the guard was consulted. This is a latent defect closed by defence in depth, not a live hole — but the old guard was the only thing standing between the server and the filesystem, and a guard that means something other than what it says is worse than no guard.

**Fix.** Both paths are resolved and the result must equal the base or continue past it with a separator, so a `..` segment is collapsed before the comparison rather than after it. The smoke suite now plants a canary in the sibling directory, fires nine crafted requests at it, asserts the content never comes back, **and** asserts the legitimate renderer shell still serves — so the guard cannot pass by refusing everything.

### D8 — The add-on was registered but never appeared in the app
**Severity: medium (product gap). Component: `addon/scripts/install-addon.js`, `addon-state.json`.**

The installer wrote a correct `addon-state.json` entry and reported success. The app's own UI kept saying *Addon 'charter' is not installed*.

The cause is that a running Mosaic holds its add-on registry **in memory**. A file written after the app started is invisible until the app re-reads it. `addons.installDev` — the sanctioned dev-install path — is refused outright in a packaged build, so there is no in-session route for a hand-written entry. The defect was not in the installer; it was the assumption that "written" equals "installed".

**Fix.** `addon/vault/restart-mosaic.mjs` closes the app over CDP (`Browser.close` — a clean shutdown, so the app flushes its own state) and relaunches it with the flags it was observed running with. The add-on and the MCP plugin are then verified *live*: registered → tab → activated → webview mounted → renderer executing → MCP serving tools. Each stage is a separate assertion, because they are separate things and only the last one is the product actually working.

**Found by:** driving the real app over CDP, not by reading the installer.

### D9 — The API advertised identifiers that did not resolve
**Severity: medium. Component: `service/lib/store.js`, `service/lib/engine.js`, `service/server.js`.**

Every charter summary exposes three names, and the operator ledger **displays** the short one:

| Identifier | Example |
|---|---|
| `delegationId` | `097d0099-526e-4e76-9b79-de57b857f545` |
| `shortId` | `097d0099` |
| `id` | the claims digest, a 64-char hex hash |

None of them resolved consistently. `findCharter()` matched **only** `claims.delegationId`, so `shortId` and `id` resolved nowhere, under any field name. On top of that, each endpoint spelled out its own aliases: `/api/revoke` accepted **only** `delegationId`, and neither `verify` nor `check` accepted `id`.

The measured matrix before the fix — every identifier form, every alias, against every endpoint:

| value | alias | verify | check | revoke |
|---|---|---|---|---|
| delegationId | `charterId` | ok | ok | **not_found** |
| delegationId | `delegationId` | ok | ok | ok |
| delegationId | `id` | **not_found** | **not_found** | **not_found** |
| shortId | *(any alias)* | **not_found** | **not_found** | **not_found** |
| id (hash) | *(any alias)* | **not_found** | **not_found** | **not_found** |

**Why it matters.** The ledger's first column shows the short id. An operator who copies the identifier they can actually see and pastes it into the Verify field gets `not_found` — which reads as *"this charter does not exist"*, not as *"the API does not accept the name you used"*. The authority looked missing when it was only misaddressed. And `revoke` — the most consequential operation in the product — accepted the narrowest identifier set of any endpoint, so a caller using the alias the other endpoints took could not withdraw authority at all.

**Fix.** One shared resolver. `resolveCharterRef()` in `service/lib/engine.js` is now the single way a caller names a charter: it accepts `charter`, `charterId`, `delegationId`, `id` and `shortId`, and the **value** may be any of the three identifier forms. `verify`, `check` and `revoke` all route through it, so the endpoints cannot drift apart again. `findCharter()` in the store now resolves a delegationId, an 8-character short id, or the claims digest, in that order.

The same matrix after the fix: **12/12 combinations resolve.** The smoke suite asserts all twelve permanently, so a regression cannot reintroduce this.

**Found by:** an independent integrity probe that asked the live API "can I name this charter every way the API says I can?" — a question the existing suites never asked, because they always used the one name that happened to work.

### D10 — The artwork shipped in nobody's checkout
**Severity: medium (product completeness). Component: `.gitignore`, `scripts/make-backgrounds.py`, `addon/mosaic-addon/charter/renderer/assets/`.**

The generated backdrops were listed in `.gitignore`, on the reasoning that `python scripts/make-backgrounds.py` rebuilds them deterministically. The reasoning was wrong in a way that only shows up on a clean machine: **the artwork is not a build artifact, it is the product's visual identity.** The colourful backdrop is the thing the operator actually sees, and a clone of the repository had to install Python and Pillow before the add-on looked right — and a clone that had not yet done that shipped a flat, deliberately "fallback" gradient that looked like a missing-asset bug.

The installed copy in the live Mosaic app *did* have the artwork, which is precisely why this survived so long: every check ran against the working directory, where the files were always present.

**Fix.** The assets are committed. The generator still writes both formats, and the renderer asks for the WebP first — a 1920×1080 aurora backdrop is 1.6 MB as PNG and 114 KB as WebP — with the PNG kept as a real fallback.

That fallback needed a subtlety that was itself a defect worth recording. The first attempt was:

```css
background-image: linear-gradient(...), url("assets/hero.webp"), url("assets/hero.png");
```

**That is not a fallback.** A comma-separated list of `url()`s in `background-image` is a list of *layers*, so the browser paints the PNG **on top of** the WebP — it fetches both, draws both, and the size saving is thrown away. The correct construct is `image-set()`, which picks exactly one:

```css
background-image:
  linear-gradient(...),
  image-set(url("assets/hero.webp") type("image/webp"),
           url("assets/hero.png") type("image/png"));
```

**Found by:** checking the *computed* style of the live webview and counting layers, then reading the bytes actually requested over the wire. The layer count and the wire trace are now permanent assertions (§4.2), because both the bug and the false-confidence check that hid it were invisible to a presence-only test.

---

### D11 — Two authority planes were running over one product, and nothing said so

**Severity: high (authority-plane integrity). Component: `service/server.js`, `service/lib/lock.js`.**

This one was not found by reading code. It was found by noticing that **three** `node service/server.js` processes were alive when exactly one should have been.

The healthy instance held port 4520. The other two held **4521** and **4522** — and they were not harmless duplicates:

- The 4521 instance ran from an older build and used a **different issuer key**: `did:key:z6MktA7TdQH4GtKaTctn5vA8kV68gq8cQ2vkiCwkt95ixgDe`, against the live instance's `did:key:z6MkuoaBN6ZFkkT2dz2RGP73Hyfstw41Y4eUN4gpZw1rh8GV`.
- It held **45 Charters of its own** — a second policy plane with a second trust anchor, running **pre-D9**, i.e. with the identifier-resolution defect still live.
- Nothing in the repository, the add-on config, or the Mosaic MCP registration referenced port 4521. Every check in this audit — Vault, MCP, the renderer, the service suite — talks to 4520, so every check passed while a shadow authority plane sat beside it.

The service is an **authority broker**: it holds the issuer private key and mints delegatee keys. Two instances over one data directory are not "the same service twice". They are two different authority planes over the same files, and the operator has no way to tell which one is answering.

**The root cause was worse than a missing lock.** The first instinct — "crash on `EADDRINUSE`" — is what the code did, and it is not a fix. The Node stack trace reads:

```
Error: listen EADDRINUSE: address already in use 127.0.0.1:4520
```

It does not say *another Charter service is already running*. It does not name the holder. An operator reading that learns nothing, so the next launch fails identically and the next orphan appears. The crash prevented the second instance from binding 4520 — but the orphans were on 4521 and 4522, so whatever had produced them was not this code path at all. **The current source fails loudly and takes no other port** (verified directly), which means the orphans came from a superseded build and the *silent* part of the defect was elsewhere: nothing in the product ever told the operator "you have two services".

**Fix.** Three layers.

1. **A store lock.** The service writes `data/service.lock.json` — pid, port, issuer DID, start time — and refuses to start when another *live* process already holds it. The message names the holder:

   ```
   [charter] REFUSING TO START: another Charter service already owns this data
   directory (pid 6156, port 4520, issuer did:key:z6MkuoaBN...). Stop it first,
   or point this one at a different directory.
   ```

   A lock whose pid is gone is treated as stale and taken over, so a `SIGKILL`ed service cannot leave the product permanently unable to start.

2. **`EADDRINUSE` explained in words**, not as a stack trace, with the `CHARTER_PORT` hint.

3. **The port, the issuer DID and the pid are printed on every start**, so a second instance is visible in the log of the first.

**Found by:** enumerating `node.exe` processes and their listening sockets rather than trusting the port that was expected to work. The check that would have caught this — *"is there exactly one Charter service, and is it the one holding the expected port?"* — is now a permanent CI step, and the lock semantics have their own regression suite (§4.4).

### D12 — The signed issuer was never bound to the claimed issuer *(critical)*
**Severity: critical. Component: `src/charter.js` — `verifySignature()`.**

`verifySignature()` resolved the verification key from `signature.kid` and never checked that the *signed claims* named the same identity as `claims.issuer.did`. The signature therefore proved only "the holder of key K signed these bytes" — it did not prove that the bytes said "the issuer is K".

A holder of **any** key could mint a Charter whose claims named someone else entirely — a different principal, a different delegatee, a different issuer. Every downstream check — who may revoke, whose boundary applies, whose principal is accountable — reads the *claims*, so all of them were decided by an unauthenticated field.

**Fix.** Verification now requires that the signed claims name the actual signing key: `claims.issuer.did` must equal the `did:key` derived from the key that produced the signature, and the signature's `kid` must equal it too. A mismatch is a `bad_signature`/`issuer_mismatch`, not a warning.

**Proven by:** `test/security-audit.test.js` — *C1: a charter whose claims name a different issuer does not verify*, with the honest control in the same test.

### D13 — Revocation authority was read from a self-asserted field *(critical)*
**Severity: critical. Component: `src/charter.js` — `applyRevocation()`.**

`applyRevocation()` decided who was entitled to revoke a Charter partly from `record.issuer.did` — a field *inside* the signed bytes. The signature proves "key K signed a record that says I am D". It does **not** prove that K belongs to D. Anyone could revoke anyone's Charter by claiming to be its principal: a denial of service on the entire delegation layer.

**Fix.** The revoker is now the key that actually signed (`signature.kid`), and the record's own `issuer.did` must agree with it. A record that names a different revoker is refused. Entitlement is then checked against the *signed* identity: the Charter's issuer, its principal, or its delegatee — never against a self-asserted field.

**Proven by:** `test/security-audit.test.js` — *C2: a revocation signed by an unentitled key is refused* and *C2: a revocation whose record names another revoker is refused*.

### D14 — A delegated child could exceed its parent at issuance
**Severity: high. Component: `src/charter.js` — `issueCharter()`.**

The parent/child boundary comparison covered `maxSpend` and `maxCalls`, and only when the child supplied the field. It did not compare `allowedMethods` or `dailySpend`, and it inherited the parent's cap rather than refusing a child that *omitted* one — so a child that dropped a cap was silently widened at issuance.

**Fix.** One shared helper (`applyBoundaryAttenuation()`) now applies the parent's boundaries to the child's: it inherits what the child omits and refuses anything wider, across `maxSpend`, `maxCalls`, `allowedMethods` and `dailySpend`, including a currency change. The same helper is used at verification, so the two cannot drift apart.

### D15 — A delegated child could exceed its parent at verification
**Severity: high. Component: `src/charter.js` — `verifyCharter()`.**

Even with issuance fixed, verification compared only the boundaries it happened to look at. A child that *omitted* a boundary its parent set claimed an unbounded permission — and a verifier that only compares present fields cannot see the absence.

**Fix.** `assertBoundaryAttenuation()` refuses a child that exceeds the parent on **any** boundary, and refuses a child that omits one the parent sets. A properly issued child already carries the inherited cap, so a legitimate chain still verifies.

**Proven by:** `test/security-audit.test.js` — *C3*, *C4* (wider and omitted), with *C4: a properly attenuated child still verifies* as the control.

### D16 — The cumulative spend cap never applied
**Severity: high. Component: `src/hypercycle/guard.js` — `enforceCharter()`.**

`enforceCharter()` defaulted its `ledger` parameter to a **fresh** `BudgetLedger()`. A caller's cumulative spend is only meaningful if the ledger survives between calls, so with the default every call started from zero: the per-call cap was enforced and the cumulative cap never was. The cap that matters — the one that stops an agent draining an allowance over many small calls — was inert.

**Fix.** The default is a single process-wide `DEFAULT_LEDGER`, keyed by delegation id, so cumulative caps hold for a caller that does not know to pass a ledger in. The ledger is also **bounded** (`maxEntries`, oldest evicted first), so a stream of one-off delegation ids cannot grow it without limit.

**Proven by:** `test/security-audit.test.js` — *C5: the cumulative spend cap holds across calls without an explicit ledger*.

### D17 — Unsafe cost and currency arithmetic
**Severity: high. Component: `src/hypercycle/guard.js`, `src/charter.js` — `checkScope()`.**

A cost that was not a finite number reached numeric comparisons. In the guard, `cost > boundaries.maxSpend.amount` with a **string** cost is false (JavaScript coerces, and `"60" > 100` is false), so a string cost skipped the cap entirely and then poisoned the ledger's running total with string concatenation. In `checkScope()`, `Number(cost)` turned `"abc"` into `NaN`, and `NaN` compares false against every limit — the same bypass by a different route.

Currency was never checked at all: a cap expressed in USDC could be spent in EUR.

**Fix.** A cost must be a finite, non-negative **number** or the call is refused (`invalid_cost`). The call currency must equal the currency of the cap (`currency_mismatch`) — for both `maxSpend` and `dailySpend`. The ledger accepts only finite non-negative numbers.

**Proven by:** `test/security-audit.test.js` — *C6: a non-numeric cost is refused*, *C6: a cost in a different currency is refused*, *C15: a non-numeric cost is refused by checkScope too*.

### D18 — `..` in a request path escaped the scope
**Severity: high. Component: `src/hypercycle/guard.js`.**

The scope check compared the request path against the Charter's pattern **literally**. A path carrying `..` therefore matched a pattern that authorised the subtree it travelled out of: `/aim/0/mail/../payments/transfer` satisfied `hypercycle://*/aim/*/mail/**` — while the router, which resolves `..`, actually served `/aim/0/payments/transfer`.

**Fix.** The scope check runs against the **resolved** path (`normalisePath()` / `normaliseResourceUri()`), which resolves `.` and `..` while leaving the scheme and authority untouched. The holder attestation still covers the **raw** path, because that is what the caller actually asked for: authority to call and permission to perform are different questions.

**Proven by:** `test/security-audit.test.js` — *C7: a path carrying .. cannot escape its scope*, plus the normalisation unit checks.

### D19 — The multi-method scope form authorised everything
**Severity: medium. Component: `src/scope.js` — `parseScopePattern()`.**

`scopePattern()` emits `...#method=GET,POST` for more than one method. The parser read `#method=GET,POST` as a **literal fragment** with no method constraint at all — so a pattern that looked like it constrained two methods in fact authorised every method.

**Fix.** The parser understands the `method=` form and turns it into a real method set, and an empty method list is a pattern error.

**Proven by:** `test/security-audit.test.js` — *C8: scopePattern with several methods parses into a method constraint* and *C8: a multi-method pattern does not admit an unlisted method*.

### D20 — The client hashed a body it never sent
**Severity: medium. Component: `src/hypercycle/client.js`.**

The client computed `hashBody(JSON.stringify(payload))` for every method, but only sent a body for POST and PUT. A GET or DELETE therefore committed the signature to a hash the node would never reproduce — the node hashes the empty body it received — and **every charter call on a bodiless method failed to verify**.

**Fix.** The client hashes the body it actually sends: `hashBody(sendsBody ? bodyString : '')`, where `sendsBody` is `POST || PUT`.

### D21 — The CLI ignored the revocation set *(fail-open)*
**Severity: medium. Component: `bin/charter.js` — `verify`.**

`charter verify --revoked revoked.json` passed the raw JSON object to `verifyCharter()`, which expects a revocation **set** (`Map` or `Set`). It looked for a `.has` method, found none, and treated the Charter as live: **a revoked Charter verified as valid.** The CLI's own revocation file could not be read back by the CLI that wrote it.

**Fix.** The revocation file is now parsed into a proper revocation set — each entry applied through `applyRevocation()`, so a malformed or unauthorised entry is reported rather than ignored — and the result is passed to `verifyCharter()`. The verify output also states `revoked` explicitly.

**Proven by:** the CLI round-trip check (14/14) — *C10 verify of a REVOKED charter fails*.

### D22 — The CLI wrote a revocation file the library could not read
**Severity: medium. Component: `bin/charter.js` — `revoke`.**

The CLI flattened the record and the signature into one object (`{version, delegationId, ..., issuer, signature}`), but `applyRevocation()` consumes `{record, signature}`. The file was unreadable by the very API it was meant to feed.

**Fix.** The CLI writes the `{record, signature}` shape, and self-checks before writing: the revocation is applied against the Charter, and a key that is not entitled to revoke it is refused rather than written.

### D23 — The CLI minted a revocation whose key did not match its signature
**Severity: medium. Component: `src/charter.js` — `revokeCharter()`, `bin/charter.js`.**

The CLI passed the *Charter's* kid to `revokeCharter()`, so a delegatee revoking with its own key produced a record whose `signature.kid` named the **issuer** while the signature was made with the delegatee's key — a record that could never verify.

**Fix.** `revokeCharter()` now always derives the kid from the key that actually signs, and refuses outright (`key_mismatch`) when a declared revoker is not that key. The CLI passes no declared revoker and lets the key speak for itself.

### D24 — The CLI mishandled keys and printed a private key to stdout
**Severity: medium. Component: `bin/charter.js`.**

Three problems in one place:
- `--issuer-key` was accepted but never produced an issuer DID, so the documented flag could not issue anything.
- A generated issuer key was printed **on stdout** — the same stream as the Charter — so it leaked into logs and made the output unparseable as JSON.
- The seed was decoded with a lenient base64url decode that skips characters it does not recognise, so a mangled key could still decode to 32 bytes and be used.

**Fix.** The DID is derived from a supplied seed; the generated key goes to **stderr**; stdout stays pure JSON; and the seed must match a strict base64url charset before it is decoded.

**Proven by:** the CLI round-trip check — *C13 issuer DID derived from the supplied key*, *C13 generated key is not on stdout*, *C13 stdout is pure JSON*.

### D25 — A deeply nested envelope overflowed the stack as a `RangeError`
**Severity: medium. Component: `src/canonical.js`, `src/charter.js`.**

The canonicaliser recursed without limit, so a hostile claims object nested thousands of levels deep overflowed the stack. The overflow escaped as a `RangeError`, which is **not** a `CharterError` — node code that switches on `err.code` mis-classified a hostile envelope as an internal fault, and a `RangeError` is not something a `catch (e) { if (e.code === ...) }` guard was written for.

**Fix.** `canonicalize()` has a depth limit (`MAX_CANONICAL_DEPTH = 64`) and raises a `TypeError`. `verifySignature()` catches a canonicalisation failure and re-raises it as a `CharterError`, so the whole documented API throws only `CharterError`.

**Proven by:** `test/security-audit.test.js` — *C14: a deeply nested claims object fails as an error, not a stack overflow* and *C14: a charter whose claims cannot be canonicalised is a charter error*.

### D26 — Raw errors escaped the documented `CharterError` API
**Severity: low. Component: `src/charter.js` — `checkScope()`.**

`checkScope()` passed the claim scope straight to the scope engine, which throws a plain `Error` for a malformed pattern. A function documented to throw `CharterError` only threw something else.

**Fix.** `checkScope()` validates the scope shape and wraps the engine call, so a malformed pattern is an `invalid_claim` `CharterError`.

**Proven by:** `test/security-audit.test.js` — *C15: a malformed scope pattern surfaces as a charter error*.

### D27 — The signed-header order depended on the locale
**Severity: low. Component: `src/hypercycle/protocol.js`.**

`buildSignedHeaders()` sorted the header names with `localeCompare`, which is locale/ICU dependent. Two nodes under different locales could compute different signed-header strings for the same request, so a request could verify on one node and fail on another.

**Fix.** The sort is now the default `Array#sort`, which compares UTF-16 code units — the order the wire format specifies and the order the node computes.

**Proven by:** `test/security-audit.test.js` — *P3: the signed header order does not depend on the locale*.

---

### D28 — The service verified caller-supplied envelopes with no trust anchor *(critical)*
**Severity: critical. Component: `service/lib/engine.js`.**

`resolveCharterRef()` returned a literal `charter` envelope from the request body **as the charter to verify**. A caller could therefore mint an envelope with a key they control, sign it correctly, hand it to `/api/verify` or `/api/check`, and the service would report it as a valid, authorised charter. The signature verified — against the attacker's own key — and the service had no anchor that said the issuer had to be one it recognised. A self-consistent signature is a proof of identity, not a grant of authority.

**Fix.** A caller-supplied envelope is now only ever a **pointer**. The service looks the delegation id up in its own store and verifies the record *it* issued; an envelope naming a charter the service never issued is refused with `not_found`. On top of that, `assertTrustedIssuer()` refuses any stored charter whose issuer is neither the service's issuer key nor a delegatee the service has itself delegated to (`untrusted_issuer`).

**Proven by:** `service/smoke.mjs` — *a forged self-signed envelope does not verify*, *a forged self-signed envelope does not authorise a call*; and by the independent proof script, 22/22 checks, which previously reproduced F1a and F1b.

---

### D29 — A caller-supplied envelope decided who was entitled to revoke *(critical)*
**Severity: critical. Component: `service/lib/engine.js`.**

`/api/revoke` resolved its target through the same path, so the **entitlement check** — "is this revoker the issuer, the principal or the delegatee of *this* charter?" — was run against the attacker's own forged envelope. The attacker's envelope named the attacker as delegatee, so the attacker was entitled, and the service recorded a revocation of a charter that had nothing to do with them.

**Fix.** The revocation path now resolves the **stored** charter, so entitlement is read from the record the service issued. The forged envelope is reduced to a pointer, exactly as in D28, and the attacker's own claims are never consulted.

**Proven by:** `service/smoke.mjs` — *a forged self-signed envelope does not authorise a call*, plus the revocation-identity block below; and by the independent proof script.

---

### D30 — The request body was passed straight through as verification options *(high)*
**Severity: high. Component: `service/server.js`, `service/lib/engine.js`.**

The HTTP route called `engine.verify(resolved.charter, body)`. The engine forwarded `opts.now` and `opts.clockSkewSeconds` to the library, so **the caller chose the clock**. A body containing `now: 0` or `clockSkewSeconds: 1000000000` resurrected an expired charter — the expiry check compared the caller's clock against the charter's expiry.

**Fix.** The clock belongs to the server. The engine now passes `Math.floor(Date.now() / 1000)` and its own skew constant, and the route no longer forwards the request body as options. The skew was also cut from 30 s to 5 s (see D36).

**Proven by:** `service/smoke.mjs` — *an expired charter does not verify*, *a caller-supplied now cannot resurrect an expired charter*, *a caller-supplied clock skew cannot resurrect an expired charter*.

---

### D31 — The named revoker was ignored; the service signed with whatever key it held *(high)*
**Severity: high. Component: `service/lib/engine.js`.**

`/api/revoke` accepted a `revokerDid` and **never read it**. The engine selected a key it happened to hold — the issuer key, or a minted delegatee — and signed the revocation with it. The audit trail then recorded the key that actually signed, but the caller had been told, by supplying `revokerDid`, that a *specific* identity was revoking. The declared identity and the signing identity were two different things, and only one of them was checked.

**Fix.** Three rules now bind them:

- a supplied `revokerDid` with no key → the service must hold a key for **that** identity, or refuse (`no_revoker_key`);
- that identity must be entitled for **this** charter — the issuer, the principal or the delegatee — or refuse (`revoker_not_entitled`);
- a supplied `revokerPrivateKey` that is not the named `revokerDid` → refuse (`revoker_mismatch`).

**Proven by:** `service/smoke.mjs` — *a revoker the service holds no key for is refused*, *a revoker that is not entitled for the charter is refused*, *a supplied key that is not the named revoker is refused*.

---

### D32 — An empty method allow-list was a permit-all *(high)*
**Severity: high. Component: `src/charter.js`.**

The method check ran only when `boundaries.allowedMethods?.length` was truthy. An **empty** allow-list is an explicit statement that no method is permitted, but it skipped the check entirely, so a charter written with `allowedMethods: []` permitted every method. The guard against a missing method (fail closed) was therefore reachable only through a non-empty list.

**Fix.** The check now runs whenever the field is **present** (`Array.isArray`), empty or not. An empty list permits no method, and a call with no method is still refused.

**Proven by:** `service/smoke.mjs` — *an empty allowedMethods list refuses every method*; and by the independent proof script (F8).

---

### D33 — A spend cap was not evaluated when the call stated no cost *(high)*
**Severity: high. Component: `src/charter.js`, `src/hypercycle/guard.js`.**

The per-call cost check was guarded by `if (cost !== null && cost !== undefined)`. A charter with `maxSpend` therefore enforced **no** spend limit at all against a call that declined to state a cost — the cap was skipped rather than applied. A limit that cannot be evaluated is not a limit.

**Fix.** `assertCostKnown()` is one shared implementation: when the charter carries a spend boundary and the call states no cost, the call is refused with `cost_unknown`. The HyperCycle guard opts out of the scope checker's copy and applies the same rule itself, where it also knows the currency and the cumulative ledger.

**Proven by:** `test/charter.test.js` — *a spend-capped charter refuses a call that states no cost*, *a charter with no spend limit accepts a call that states no cost*; `test/cli.test.js` — *the scope command states the cost of a capped call*; `addon/mcp/test.mjs` — *a capped charter refuses a call that states no cost*.

---

### D34 — The cost currency was not checked by the service *(medium)*
**Severity: medium. Component: `service/lib/engine.js`, `addon/mcp/server.js`.**

The HyperCycle guard refused a cost in a different currency from the cap, but the service's own `/api/check` compared a bare number against the cap's amount with no currency at all. A cap of "100 USDC" could be checked against 100 EUR.

**Fix.** The service takes `costCurrency`. When the charter carries a spend limit, the call must state a currency (`currency_unknown`) and it must match the cap's currency (`currency_mismatch`). The MCP tool schema and the operator UI's simulation panel were updated to carry it.

**Proven by:** `service/smoke.mjs` — *a cost with no currency is refused*, *a cost in the wrong currency is refused*.

---

### D35 — An unbounded lifetime and an unbounded scope list were accepted *(medium)*
**Severity: medium. Component: `service/lib/engine.js`.**

`ttlSeconds` was not bounded, so a charter could be minted with a lifetime of 10^15 seconds — one that effectively never expires. The scope list was not bounded either, so a charter could carry hundreds of patterns: expensive to match, impossible to read, and a denial-of-service surface for the matcher.

**Fix.** The service refuses a `ttlSeconds` that is not a positive finite number (`malformed`), one above 365 days (`ttl_too_long`), a `expiresAt` further away than that, and a scope list longer than 64 entries (`too_many_scopes`).

**Proven by:** `service/smoke.mjs` — *an unbounded ttlSeconds is refused*, *an oversized scope list is refused*.

---

### D36 — The service's clock skew let a charter outlive its expiry by half a minute *(low)*
**Severity: low. Component: `service/lib/engine.js`.**

The verification clock allowed 30 seconds of skew. The service issues *and* verifies the charters it holds, so it is reading its own clock back; a 30-second allowance only meant that a charter whose `expiresAt` had passed was still accepted for half a minute afterwards.

**Fix.** The service's allowance is 5 seconds — enough to absorb jitter, short enough that the stated expiry is close to the real one. The library default is unchanged for callers verifying foreign charters.

**Proven by:** `service/smoke.mjs` — *an expired charter does not verify* (a one-second charter, verified after the skew window).

---

### D37 — A rendered verdict kept the panel's empty-state class *(medium)*
**Severity: medium. Component: `addon/mosaic-addon/charter/renderer/app.js`.**

The three result panels — `#issue-result`, `#verify-result`, `#simulate-result` — are created with the class `result-empty`, which paints a dashed border, faint centred placeholder text and 26 px of padding. Every verdict path assigned `innerHTML` directly and **never removed that class**. Two things followed:

- the verdict was rendered inside a container still styled as an empty placeholder, so the dashed "nothing here" frame stayed visible around a real result;
- the panel still *reported itself* as empty to anything inspecting the DOM — which is exactly how the live UI verifier first noticed the problem, when it waited for a panel to stop being empty while the correct verdict was already on screen.

This was invisible to the unit suite and to the API-level verifiers: the behaviour was correct, only the presentation was wrong. It was found by driving the **live webview** and clicking the real buttons.

**Fix.** A single `setResult(id, html)` helper now owns every result panel: it resets the panel's class to `result` (a real, styled state with no dashed frame) and then writes the HTML. All seven verdict paths go through it, and the reset paths still write `result-empty` deliberately.

**Proven by:** `test/renderer.test.js` (source-level guard: the helper exists, it clears the class, and no panel assigns `innerHTML` directly) and `addon/vault/verify-live-ui.mjs` (live proof: the panel stops being empty the moment a verdict lands).

---

### D38 — The live app served a stale copy of the renderer *(high, verification gap)*
**Severity: high as a verification gap. Component: `addon/scripts/install-addon.js`, Mosaic's `dev` add-on source.**

Mosaic does not serve a `dev` add-on from the directory you develop in. It serves an **installed copy** at `%APPDATA%\mosaic-companion\addons\<id>`, and the registry points at that copy. This had been handled correctly for the *first* renderer change — the installer was re-run, so the live app matched the repository — but it was not a documented, enforced invariant, and it silently failed the second time:

- the repository's renderer was patched to send `costCurrency`;
- the installer was **not** re-run;
- the live app therefore served the previous `app.js`;
- every live check that depended on the currency rule failed, against code that was already correct on disk.

The failure was *not* a product bug: the service was new, the repository was new, and only the served file was old. But it is exactly the kind of gap that turns "the fix works" into "the fix works, in a copy of the fix, somewhere else".

**Fix.** The rule is now stated where it will be read: the installer prints where it installed to, the live UI verifier's header warns that it tests the **installed** copy and that the installer must be re-run after any renderer edit, and the live verifier **proves** it is testing current code by checking that the served script contains the current markers before it runs its assertions.

**Proven by:** `addon/vault/verify-live-ui.mjs` — the check *served renderer carries the currency fix* fails loudly if the installed copy is stale, rather than reporting a confusing verdict failure.

---

### D39 — The charter pickers defaulted to a dead grant, and the gate that should have caught it was picking the wrong one *(medium, product + verification gap)*
**Severity: medium. Component: `addon/mosaic-addon/charter/renderer/app.js`, `addon/vault/verify-live-ui.mjs`.**

The ledger is **append-only**. The Verify and Simulate panels populate a picker from it, and the picker's first entries are the *oldest* charters in the system. After a few hours of real use — or a single afternoon of conformance suites — the top of that list is a grant that expired an hour ago, or one that was revoked for a reason nobody remembers.

Two things were wrong with that:

- **The product.** The picker handed the operator whatever sat at the top, so both panels opened on a charter whose only possible verdict is *refused*. Nothing was technically wrong with the refusal — the charter really had expired — but a panel that opens on a corpse and says "refused" reads like a fault in the product rather than in the choice.
- **The gate.** The live UI verifier picked its test subject by matching the picker's option text against the probe scope. Every run of the gate had issued a charter with that scope, so the match found the **oldest** one — the expired one. The verifier then asserted "an in-scope call is ALLOWED" and got "expired". The failure was real but the conclusion was wrong: it looked like the product had broken, when the product was right.

That second one is the serious half. A gate that selects its subject by a fuzzy, non-unique match is a gate that will eventually report a defect that does not exist — and the people who have to decide whether to ship will have learned to ignore it.

**Fix.**

- The pickers now default to the **newest live** charter (`status === 'active'`, latest expiry wins). Every option still prints its status — `fe427235 · expired · …` — so nothing is hidden, and an operator who *wants* to check a dead grant can still pick it.
- The verifier captures the **delegation id of the charter it just issued** and selects that exact option, and refuses to run if the option is missing or already labelled `expired`/`revoked`. The subject of the test is now unique and is the thing the test actually created.

**Proven by:** `test/renderer.test.js` (two new source-level guards) and the live verifier, now **13/13**, which passes against a ledger holding 150+ charters — the situation that made the old selection fail.

---

### D40 — The published library enforced the spend cap's amount but not its currency *(high)*
**Severity: high. Component: `src/charter.js`, `src/hypercycle/guard.js`, `service/lib/engine.js`, `bin/charter.js`.**

A charter may carry a spend cap: *"you may spend at most 5000 USDC"*. The
cap has two halves — an **amount** and a **currency** — and only the amount
was enforced everywhere.

There were **three** implementations of the currency rule, and they disagreed:

| Where | Currency rule? |
|---|---|
| `src/hypercycle/guard.js` (the HyperCycle enforcement point) | yes |
| `service/lib/engine.js` (the local service) | yes, as a **second copy** |
| `src/charter.js` → `checkScope()` (**the published API**) | **no** |

`checkScope()` is what a consumer of `@mosaic/charter` calls. It compared the
cost against `maxSpend.amount` and stopped there, so:

```js
// a charter capped at 5000 USDC
checkScope(charter, { resourceUri: 'mcp://tool/payments', method: 'POST',
                      cost: 4000, costCurrency: 'EUR' });   // -> allowed
```

4000 EUR against a 5000 USDC cap was **admitted** by the library, while the
service refused the same call with `currency_mismatch`. A cap expressed in
one currency and spendable in another is not a cap. Whether the EUR is worth
more than the USD is exactly the question the cap exists to prevent, and the
library was not asking it.

This is the same shape as the defect class this audit already found once —
**a rule that exists in two places and in neither of them everywhere** — and
it survived because the *service* was correct. Every conformance suite in
this repository drives the service, so the service's copy was exercised on
every run and the library's missing rule never was.

**Fix.** The rule moved into the core library as one exported function:

```js
export function assertCostCurrency(charter, cost, costCurrency = null)
```

and the HyperCycle guard, the local service and `checkScope()` now all call
**that one function**. The service's private copy is deleted. A source-level
regression asserts that none of the three keeps a second copy, because the
duplication — not the missing check — is what let the drift happen.

**Ordering matters, and it is now fixed and documented.** The rule runs
*after* the amount checks:

1. a cost that is not a finite number → `invalid_cost`
2. a cost above the cap → `budget_violation`
3. only then the currency → `currency_unknown` / `currency_mismatch`

A cost over the cap is a budget violation whatever currency it claims, and
a cost that is not a number is not a currency problem. Ordering it the other
way would have changed error codes that other code depends on.

**The CLI gained the matching flag.** `charter scope --cost 10` could not
state the currency of that cost, so it could not be evaluated against a
capped charter at all. It now takes `--currency`, and if the operator omits
it the CLI falls back to the currency of the charter's **own** cap — there
is no other cap being checked — and **prints the assumption** in its
output (`"costCurrencyAssumed": "USDC"`). The assumption is never silent.

**Proven by:** three new core regressions (the currency is required, a
foreign currency is refused, and all three enforcement points share one
implementation), the live service (right currency → allowed; wrong currency
→ `currency_mismatch`; no currency → `currency_unknown`; over the cap →
`budget_violation`), and a clean `npm pack` + install + use from a fresh
consumer directory.

---

### D41 — The liveness probe was O(N²) over the ledger *(high)*
**Severity: high. Component: `service/lib/engine.js`, `service/server.js`.**

`GET /api/health` is the service's liveness probe. The watchdog polls it, the
installer polls it, CI polls it. It was answering in **3.8 to 11.2 seconds**.

The cause was not a slow endpoint but a quadratic one. `summarise()` — the
function that turns a stored charter into the display view the renderer uses —
re-read the **entire store** for every charter it summarised:

```js
const revoked = listRevocations().some(...);            // reads the whole revocation file
childCount: listCharters().filter(...)                   // reads the whole charter file, again
```

So summarising N charters performed N reads of each file: O(N²). At the time
of the finding the ledger held 210 charters, and `inventory()` — which
summarises all of them — was called **inside the health handler**. The
delegation tree had the same shape, and `/api/tree` took **2.4 seconds**; the
renderer polls it every 20 seconds, so the service was spending a quarter of
its wall-clock re-reading its own files.

**Fix.** One context, built once per batch:

```js
const ctx = summariseContext();     // one read of each file, one pass over the rows
const rows = ctx.rows.map((r) => summarise(r, ctx));
```

`/api/health` no longer computes the inventory at all — it reports the cheap
counters (`issuerDid`, `total`) and the full breakdown stays on
`/api/inventory`. Measured after the fix, against the same 217-charter
ledger:

| Endpoint | Before | After |
|---|---|---|
| `GET /api/health` | 3 844 – 11 248 ms | **27 – 57 ms** |
| `GET /api/tree` | 2 395 ms | **365 ms** |
| `GET /api/charters` | (O(N²)) | **32 ms** |
| `GET /api/inventory` | (O(N²)) | **58 ms** |

A health endpoint that takes eleven seconds is not a health endpoint: it
cannot be used as a liveness probe, it cannot be used as a load balancer
health check, and — as D42 shows — it is dangerous.

---

### D42 — The watchdog killed a healthy service *(critical)*
**Severity: critical. Component: `scripts/charter-watchdog.mjs`.**

The watchdog probed `/api/health` with a **3 second** timeout. The endpoint
took **3.8 to 11.2 seconds** (D41). The probe therefore timed out on a
perfectly healthy service — *every single time* — and the watchdog, which
treated "the probe timed out" as "the process is wedged", terminated it and
started a fresh one.

It did so twice inside ten minutes, both times during a test run:

```
06:47:48  probe: health=fail(The operation was aborted due to timeout) port=open ownerPid=26968
06:47:48  port 4520 is held by our wedged service (pid 26968) - terminating it
06:55:42  probe: health=fail(The operation was aborted due to timeout) port=open ownerPid=20828
06:55:42  port 4520 is held by our wedged service (pid 20828) - terminating it
```

The second kill landed **inside the MCP conformance suite**, which was
talking to the service it had just killed. The result was **14 passed, 23
failed** — every failure was `fetch failed`. The service was not broken, not
wedged and not slow: it was *busy*, because the test suite was hammering
it. The watchdog killed the service **because the test suite was working**.

That is the worst possible failure mode for a watchdog: it converts load
into an outage, and it does it precisely when the system is doing something
worth doing.

**Fix.** The probe timeout is now **15 seconds** — comfortably above the
worst-case health latency even before D41's fix — and the decision itself
moved into `scripts/watchdog-policy.mjs`, where it is a pure function with
its own test suite. A probe that times out is now *inconclusive*, and
inconclusive is never sufficient on its own to kill anything (D43).

**Proven by:** the watchdog policy suite (19/19), and a live test that
drives 240 concurrent requests through the service while the watchdog runs,
then asserts that the service's pid is unchanged and it is still answering.
The service survived.

---

### D43 — A timeout was indistinguishable from "the service is broken", and the watchdog had no tests *(high)*
**Severity: high. Component: `scripts/charter-watchdog.mjs`, `scripts/watchdog-policy.mjs`.**

D42 needed two ingredients. This is the second.

The watchdog's health probe collapsed every failure into one boolean. A
service that **answered** and said it was broken, and a service that did not
answer at all, were the same thing: `healthy() === false`. The kill
decision followed from that single bit.

But they are not the same thing. "The service answered and reported itself
broken" is a real fault and deserves an immediate restart. "The service did
not answer in time" is *no information at all* — it is what a busy service
looks like, and what a service that is still starting up looks like. Acting
on it is acting on noise.

There was a second problem underneath: **the watchdog had no test suite at
all**. It was the one component in this repository that could kill a
process, and it was the only one shipped without a single automated check
of its decisions. It had been exercised only by running it and looking at
what it did — which is how D42 survived to be found by a test suite that
happened to be running at the wrong moment.

**Fix.** The decision is now a pure function:

```js
decide({ health, portOpen, ownerPid, lockPid, consecutiveInconclusive })
```

with three distinct health classifications — `ok`, `unhealthy` (it answered
and said so) and `inconclusive` (it did not answer) — and five outcomes:
`none`, `start`, `restart`, `refuse`, `wait`.

The rules it encodes:

- `ok` → do nothing.
- port closed → the process is gone → start it.
- `unhealthy` and the lock and the socket name the **same pid** → terminate
  it and start a fresh one.
- `unhealthy` but the lock does **not** confirm the pid → **refuse**. Some
  other process has the port and the watchdog does not get to guess.
- `inconclusive` → **wait**. Nothing is killed. Only after three
  *consecutive* inconclusive probes — tracked across runs in
  `data/watchdog-state.json` — does the streak become evidence, and even
  then the same pid-identity requirement applies.

`scripts/watchdog-policy.test.mjs` exercises all of it: **19 checks**, and
the file is a regression suite, so the D42 case is now pinned:

```
D42: ONE inconclusive probe must NOT kill a healthy-looking service
D42: two inconclusive probes must still not kill it
```

The watchdog policy suite runs in CI alongside the service suite, because a
kill decision that cannot be tested is a decision nobody can reason about.

---

### How the independent audit was run, and what it changed

The sixteen defects above (**D12–D27**) were not found by this audit's own test suite. They came from an **independent read-only audit** of the codebase by a separate agent, which reported fifteen confirmed findings (**C1–C15**; D27 was found by this audit while reading the protocol code).

**A delegated report is a lead, not a finding.** Every serious finding was therefore **reproduced locally before anything was changed** — each with a proof script written *outside* the repository, so the repository was never touched by the audit. Three of the four first proof attempts came back wrong:

- the C3 proof named the wrong child issuer, so it did not reproduce; corrected, it reproduced;
- the holder-attestation proof passed the already-stringified context into `signHolderAttestation()` instead of the context object, so it did not reproduce; corrected, it did;
- the ESM proof imported absolute Windows paths as bare specifiers, which do not resolve.

Only then were the fixes applied. That discipline is why the defect list below is trustworthy: **every entry was proven to be exploitable before it was fixed, and re-proven to be closed afterwards.** The proof scripts live in the Hermes scratch directory, outside the repository, and the repository was verifiably clean (`git status --porcelain` empty) throughout the audit.

The honest conclusion: **the previous audit's conclusion was wrong.** It reported "11 defects fixed, six of them found by the audit" on a suite that was 60/60 green. A green unit suite is not evidence of correctness — it is evidence that the tested cases pass. Sixteen defects lived in exactly the paths the suite did not exercise.

### How the second independent audit was run, and what it changed

The **second** independent audit was aimed at a different surface: the local service, the MCP server, the installer and the renderer — the parts the first audit had not been pointed at. It reported eight findings (**F1–F8**) and modified nothing in the repository.

The same discipline applied. A single proof script was written **outside** the repository and run against an **isolated service instance** — its own port, its own data directory — so the live ledger was untouched and no production state was at risk. The script exercised every finding as an *exploit*, with honest controls alongside, and it was re-run after every fix.

The first run produced a result worth recording, because it is the kind of result that flatters you if you do not check it:

> **6 of the auditor's 8 findings reproduced** — F1, F3, F5, F7, F8 and one cost case. **F2, F4 and F6 did not**, because D14, D15 and D17 had already closed them.

So the second audit was right about the *layer* it aimed at and wrong about three specific findings, which had been fixed by the first round. The script also caught two errors in its own harness — a probe that read `valid` where the engine answers `ok`, and an expiry test that fell inside the service's clock-skew window. Both were corrected before any conclusion was drawn; neither correction favoured a "pass".

Two of the reproduced findings were **not** what the auditor described. F3 was reported as "an attacker-supplied revocation envelope revokes unrelated charters". That was true of the mechanism — but the reproduction showed the deeper defect behind it: the engine accepted a `revokerDid` and **ignored it**, so the service signed with whatever key it held. Fixing only the envelope path would have left the identity binding broken. That is why D29 and D31 are separate entries.

The second audit therefore produced **nine** defects (D28–D36): five from its own findings, four exposed by reproducing them. The proof script now runs **22/22** against the patched service, with the honest controls still failing as they should.

---

## 6. Risk register

| Risk | Severity | Status | Note |
|---|---|---|---|
| Service holds the issuer key and delegatee keys | **High** | Mitigated | Loopback-only, owner-only file ACLs, gitignored. **Must not be exposed off-loopback without authentication.** Phase 1 should move the issuer to an OS keychain or a Midnight-hosted issuer. |
| Delegatee private keys retained by the service | Medium | Accepted, disclosed | Required by the chain rule (D2). The service is therefore a high-value target. The UI states that the key is the agent's credential and must be handed over. |
| No authentication between renderer and service | Medium | Accepted for loopback | The CORS allow-list restricts *browser* origins but is not authentication. A local process can call the API. Phase 1 should add a per-session token published to the add-on over IPC. |
| The service's revocation authority is reachable by any local caller | Medium | Accepted, disclosed | `/api/revoke` with no named revoker is signed by the service's issuer key, which **is** entitled for every charter the service issued — so the rule "only the issuer, the principal or the delegatee may revoke" holds cryptographically, but any process that can reach the loopback port can exercise it. A caller that **names** a revoker is bound to that identity (D31) and to that identity's entitlement. Phase 1 should require an authenticated operator session before the service acts as the issuer on a caller's behalf. |
| MCP spawns the service's interpreter with a fixed path | Low | Accepted | `command` is the absolute `process.execPath` at registration time. |
| Audit trail grows unbounded | Low | Open | JSONL is append-only with no rotation. Acceptable at local scale; needs rotation before long-lived deployment. |
| Compact compilation / proof generation | Low | Deferred | No Windows `compactc` asset, no WSL2, no Docker on this host. Custom Compact contracts belong in Linux CI. Proof artifacts come from CI; verification-side code runs on Windows. |
| `@midnightntwrk` passport build exposes `pureCircuits` with empty `expectedVk` | Low | Deferred | Verification-side code runs; proof artifacts come from CI. |

---

## 7. The Mosaic Vault upload — how it was written and proven

The user's instruction was "upload every update to mosaic vault when done". The Charter knowledge was published as a dedicated **Charter** box in the Mosaic Vault, so the assistant can read what Charter is without the operator explaining it.

### How it was written

**Through the app, not through the files.** Mosaic rewrites `vault.json` wholesale on every change, so a direct file write against a running instance is silently discarded. The seeder drives the live renderer's preload bridge over CDP:

```
window.electronAPI.vault.addBox / addEntry / updateEntry / deleteEntry
window.electronAPI.aiAgents.update
```

Mosaic was already running with `--remote-debugging-port=9333`, so the sanctioned live path was used. The box was created as `box-1797289909275` with seven labelled topics.

### What is in the box

| Topic | Covers |
|---|---|
| What Charter is | the product, the four roles, the lifecycle, where things live |
| How to use the Charter MCP tools | all 8 tools with their arguments |
| The Charter HTTP API | every route, read and write |
| Scope grammar and what a Charter can authorise | the pattern grammar, the boundaries, the fail-closed method rule |
| The trust model and the rules that cannot be bent | the 10 enforced invariants |
| How to run and verify Charter | the exact commands, and the do-not-start-a-second-instance warning |
| What Charter cannot do yet | the honest limits |

### Two things that are deliberately live-derived

- **The MCP tool list is probed at seed time** over a real stdio JSON-RPC handshake against the running server, not transcribed from the source. A box that documents a stale tool list makes the agent confidently call a tool that no longer exists — the single most likely way a Vault box becomes a trap.
- **The service state quoted in the box is read from the live health endpoint** at seed time, and the entry says so explicitly when the service is unreachable, rather than quoting a stale number.

### What is NOT in the box

No private keys. No issuer key. No delegatee keys. No charter signatures. The box describes the *service*; the service holds the *keys*. The credential scan in the seeder enforces this, and it initially produced a **false positive** — it flagged the issuer's `did:key` as a "base64url key-shaped run". A public key identity is what a verifier looks up, and the health endpoint prints it, so the scan now strips public identifiers before looking for key-shaped runs. A check that cries wolf is a check the reader learns to ignore.

### Proof — positive *and* negative

The renderer path (`getBoxContent`) only proves the box is **mounted**. The agent reads it through the `vault:*` tool module, which resolves the grant from `context.agentId`. So the harness verifies the agent path:

| Check | Result |
|---|---|
| the vault tool module exposes `read_box` | PASS — `list_boxes`, `read_box` |
| **POSITIVE** — a granted agent reads the box through the tool module | PASS — `agent-local-ollama-openhermes`, 7 entries |
| the positive control returned every topic | PASS — all 7 labels |
| **NEGATIVE** — an ungranted agent gets nothing | PASS — `success=false`, 0 entries |
| the negative control returned zero entries | PASS — 0 entries |

The negative control's subject is **derived from live state on every run**, never hardcoded — an agent that had no grant when the harness was written may since have been granted the box in the UI, and a hardcoded id would then report a failure that reads like a security hole when the real cause is a stale assumption. If every agent ever carries the grant, the harness temporarily trims one through the bridge, runs the control, and **restores its exact previous `boxAccess`** in a `finally` block, so a control never leaves the operator's access state changed to win an assertion.

Both agents that already carry a `boxAccess` list were granted the box: `agent-local-ollama-openhermes` and `agent-byron-minimax`. Agents with no `boxAccess` list at all were not granted one — an agent that has not opted into the Vault must not be silently opted in by a seeder.

---

## 8. Findings about the test strategy

**The unit suite alone was not sufficient, and the audit proved it — three times.** Six of the first eleven defects (D1, D2, D3, D9, D10, D11) would have shipped with a green unit suite, then so did **all sixteen** of the first independent audit's findings (D12–D27), on a suite that was 60/60 green, and then so did **all nine** of the second independent audit's findings (D28–D36), on a suite that was 86/86 green. They were caught because the audit added conformance layers that exercise the *whole* system the way a user does:

1. **`service/smoke.mjs` — 80 assertions** against a live HTTP server (including the D41 latency and O(N²) guards): real issuance, real delegation chains, real attenuation refusals, real revocation, real CORS enforcement, real static-file containment, real audit-trail content, the full identifier-alias matrix, the trust anchor (a forged envelope, a caller-chosen clock, an unbounded grant, an empty allow-list) and revocation identity binding.
2. **`service/integrity-probe.mjs` — 14 assertions** that walk a single charter through the whole lifecycle over HTTP — issue → persist → verify → authorise → refuse → revoke → audit — and then find that charter again *by the identifier the ledger displays*. This layer caught D9.
3. **`addon/mcp/test.mjs` — 37 assertions** that spawn the MCP server as a child process, speak the actual stdio JSON-RPC protocol, complete a real handshake, and call every advertised tool — including the refusal paths.
4. **`addon/vault/verify-*.mjs` — live-app assertions** that drive the actual Mosaic process over CDP: the add-on is registered, tabbed, activated, mounted, rendering, the MCP server is serving tools inside the real app, and the artwork is actually painted. This layer caught D8 and D10, which no file-level test could have seen.
5. **`scripts/watchdog-policy.test.mjs` — 19 assertions** on the watchdog's kill decision, the one component in this product that can end a process. It had **no tests at all** until D43, and the absence of them is why D42 could kill a healthy service twice without anything noticing.
6. **`npm pack` → install → use** in a clean directory, exercising the published package the way a *consumer* would: issue, verify, revoke, check a call against it. This layer caught D40, a rule that the service enforced and the published library did not.

All six are wired into CI (the `service` job, plus the packaging job). The gap they close is permanent: a library test can only prove the library, and the failures above lived in the *glue* between the library, the store and the API.

**The methodology lesson from D9 and D10.** Every suite up to that point named a charter the same way, because the test author wrote the test *from* the code. D9 lived precisely in the gap between what the code accepted and what the UI told the operator to type. The check that found it was therefore a different *kind* of question — not "does this call succeed?" but "does this call succeed **for every way the API says I can name it?**" — and it is now a permanent assertion. A checklist of behaviours tests the behaviours you thought of; the useful audit question is which behaviours you *advertised* but never *exercised*.

D10 is the same shape of failure in a different medium. The product *advertised* colourful generated backdrops; the repository *withheld* them; every check ran in a working tree where they happened to be present. The question that found it was "what does a clean clone of this actually contain?" — which no amount of testing the current directory can answer.

There is a third pattern worth naming, because it nearly cost a real defect. Two of the checks written for D10 would have passed **for the wrong reason**: the page's resource-timing API does not record CSS background images in this webview, so a check for "no large PNG was fetched" passed on the strength of observing *nothing at all*. A check that cannot fail is not a check. Each of these now has to produce positive evidence — a layer count, a wire trace — rather than merely failing to produce a complaint.

**Recommendation carried forward:** treat `smoke.mjs`, `integrity-probe.mjs` and `mcp/test.mjs` as required checks, not optional extras.

**And the fourth pattern, which the second audit exposed.** The service had its own implementation of rules the library already enforced — the issuer binding (D12), the revocation authority (D13), the attenuation (D14, D15). The library's rules were fixed and tested; the **service's copy of the same rules** was not. The library and the service are two implementations of one policy, and a fix in one is not a fix in the other. That is why the service now resolves a charter through a **shared resolver** and delegates every policy decision to the engine, and why the fix for D28–D36 is a trust anchor in the engine rather than a check bolted onto each route.

The generalisable lesson: **when a rule is enforced in two places, it is two rules.** Audit them as two, and make them share one implementation before the next audit does it for you.

---

## Continuous integration

The test workflow runs the core suite and the end-to-end demo on **Node 20 and
Node 22** across **Ubuntu and Windows**, plus two Ubuntu jobs — one that
runs the service, integrity, lock, watchdog and MCP conformance suites against
a live service, and one that packs the tarball, installs it into a clean
project, imports it and runs the installed CLI.

Runs are serialised per branch. `concurrency` allows one run per workflow and
ref at a time: pushing while a run was queued used to stack several runs on
the same ref, each of them queuing for the same runners.

### The macOS suite is a separate workflow, and here is why

This account cannot reliably be given a macOS runner. Measured on this
repository: a macOS job that waits for a runner is cancelled before it
starts — zero steps executed, no runner name — and on the Apple Silicon
image (`macos-latest`) that cancellation is close to routine. The Intel image
(`macos-13`) is worse in a different way: it waits indefinitely — thirty-five
minutes and more observed with no runner assigned — which leaves the entire
run unfinished.

Three arrangements were tried, and the reasons for the fourth are worth
recording, because the first three look reasonable and are not:

1. **One matrix with macOS as entries.** The macOS entries are scheduled
   last, behind four Ubuntu and Windows jobs, so they wait longest and are
   evicted most often. Moving macOS into a job of its own, so that it enters
   the queue immediately, was better — one macOS job did land that way —
   but the other was still evicted.
2. **`continue-on-error: true` on the macOS job.** This does not work, and
   the reason is precise: `continue-on-error` covers a job that *fails*, not
   one that is *cancelled*. A runner eviction is a cancellation, and the run
   still came out `failure`.
3. **`max-parallel: 1` on the macOS job.** This limits how many macOS jobs
   *run* at once; it does not limit how many *queue* for a runner. All the
   macOS entries still queued at once and still competed.

4. **A separate `macos` workflow.** A capacity cancellation in one workflow
   cannot fail another, so the release gate stays green while the macOS
   outcome stays completely visible.

The eviction window was then MEASURED rather than assumed, because the
distinction matters. A macOS job that never receives a runner is cancelled
by the platform after about **15 minutes** — measured twice, at 15m10s and
at 15m03s — with zero steps executed and no runner name. Raising the job's
own `timeout-minutes` from 15 to 45 did **not** extend that window: the
eviction still happened at the 15-minute mark, which shows the limit is
platform-side and not controlled by the job. `timeout-minutes` only bounds
a job that has actually started.

The setting that does help is `max-parallel: 1` on the macOS matrix, which
now sits in the `macos` workflow: the two Node versions take turns instead
of queueing against each other for the same scarce runner. In the run
`49644314386` the second job picked up a runner **16 seconds** after the
first was evicted. The other half of the answer is the retry: an evicted
job re-queues with a fresh 15-minute window, and a re-queue that lands
while a runner is free runs the entire suite — which is how the 2/2 run
`49606630923` was obtained.

So the arrangement that works is: take turns, and re-queue what was
evicted. Both are recorded here so the behaviour can be reproduced and
challenged.

The runner images were then probed directly, one workflow dispatched against
each, and the result was decisive: on this account `macos-14` and `macos-15`
were **both** evicted with zero steps executed, while `macos-latest` is
served roughly half the time. There is no image that serves reliably, so the
workflow stays on `macos-latest` and the README carries no macOS badge: a
badge is red whenever macOS could not be scheduled, which would report a
capacity condition as a broken build.

So the release gate is the Ubuntu and Windows matrix (both supported Node
versions), the live-service conformance suite, and the packaging check — the
jobs that can always be scheduled. The macOS workflow runs the same core
tests and the end-to-end demo on Node 20 and Node 22.

This is stated plainly because a green run must not be over-read: on a build
whose macOS run was cancelled for want of a runner, the CI badge is green
**and macOS was not tested on that build**. Every macOS job that did execute
on this repository passed. The package is pure JavaScript with no native
modules and no binaries, so the architecture difference is not one the suite
can distinguish.

A cancelled job with zero steps is a runner-capacity event, not a test
result. The distinction is recorded here so that a red run is never mistaken
for a product defect, and so that a green run is never claimed when a job
never executed.

### The run history, run by run

Sixty-five of the eighty-one workflow runs on this repository are green. The
sixteen that are not are listed here with the reason for each, because a red
run that has not been explained is a defect in the reporting.

| Run | Commit | Outcome | What it actually was |
| --- | --- | --- | --- |
| `49665400395` | `80ba05a` | **green** | The macOS workflow on the head this report names: Node 20 and Node 22, both of which got a runner and ran the full suite. |
| `49665400325` | `80ba05a` | **green** | The release gate on the same head: **6/6 jobs green**. |
| `49661068473` | `05e4db0` | **green** | The macOS workflow on the commit before it, also 2/2. |
| `49661068622` | `05e4db0` | **green** | The release gate on that commit, also 6/6. |
| `49658574411` | `042dcff` | **green** | The macOS workflow two commits back, also 2/2. |
| `49658574400` | `042dcff` | **green** | The release gate on that commit, also 6/6. |
| `49653185253` | `0758f97` | cancelled | Cancelled by me to release the runner queue for the next run. |
| `49652845166` | `b0114ae` | cancelled | Cancelled by me: a duplicate dispatch that would only have competed for the same runner. |
| `49644314386` | `b0114ae` | failure | One macOS job green, the other **evicted after 15m03s with zero steps and no runner name**. A capacity event. |
| `49643456775` | `bd98c77` | cancelled | Cancelled by me to release the runner queue for the next run. |
| `49626090943` | `be1539a` | failure | The same pattern in reverse: Node 22 was evicted at 15m10s with zero steps, Node 20 got a runner and passed every step. |
| `49615596232` | `c16986e` | cancelled | Cancelled by me while its macOS job waited for a runner. GitHub will not retry a cancelled run. |
| `49611427484` | `9aae5b5` | cancelled | The temporary image probe. It asked for `macos-14` and `macos-15`, and on this account both are evicted with zero steps executed. The probe answered its question and was then deleted. |
| `49595781361` | `b82f550` | cancelled | Cancelled by me while its macOS job waited. GitHub will not retry a cancelled run. |
| `49590200046` | `4d35403` | cancelled | As above. |
| `49584089457` | `4123f94` | cancelled | As above. |
| `49576666482` | `018cb71` | cancelled | As above. |
| `49559642783` | `1a31413` | failure | **A real defect, and the one that broke the first release.** The publish workflow at that commit could not run the MCP conformance suite - the MCP server's dependencies live in the private `addon/package.json` and the workflow never installed them, so the job died with `ERR_MODULE_NOT_FOUND`. Fixed at `133b2c0`; every publish since then is green, and the published package is read back and re-installed by the workflow before the job is allowed to pass. |
| `49549661011` | `1a31413` | failure | The same defect, reached by the release event instead of a manual dispatch. The `v0.1.0` tag permanently carries the broken workflow, which is why a corrective `v0.1.1` release was cut. |
| `49416919023` | `f9452b2` | failure | Both macOS jobs evicted with zero steps; all six jobs that ran were green. |
| `49411437355` | `54fc248` | failure | One macOS job evicted with zero steps; all six jobs that ran were green. |
| `49408067352` | `308eb01` | failure | **Real failures, from the early history.** The Node 20 jobs failed because Node 20 does not expand a quoted glob in the test script - fixed by the explicit-file runner `test/run.js` - and the packaging job failed to import the root export from a clean install - also fixed. The macOS job in the same run was evicted. |

The pattern in every one of these is the same: a job that was cancelled with
**zero steps executed and no runner name** was waiting for a macOS runner that
this account is rarely given. Every job that actually ran on macOS passed. The
only runs on this repository that failed for a product reason are the two
publish runs at `1a31413` and the early `308eb01` test run - all three fixed,
and all three with the fix verified by a green run.

---

## 9. Reproduction

```bash
npm install

# core
npm test                 # 100/100 (8 files)
#   test/security-audit.test.js   20 checks — the first independent audit's findings
#   test/cli.test.js               9 checks — the CLI's revocation round trip and cost rule
npm run demo

# service
npm run serve            # 127.0.0.1:4520
npm run smoke            # 80/80 against the running service
npm run probe            # 14/14 — full lifecycle over HTTP, then find it by the displayed id
npm run lock:test        # 26/26 — single-instance lock: contention, stale takeover, recovery

# MCP (needs the service running)
cd addon && npm install && cd ..
npm run test:mcp         # 37/37

# Mosaic integration
npm run addon:install    # registers the add-on, backs up addon-state.json
npm run mcp:setup        # registers the MCP plugin, backs up mcp-plugins.json
npm run vault:seed       # writes the Charter box into the Mosaic Vault
npm run vault:verify     # agent-path proof, positive and negative controls

# live Mosaic verification (the app must be running with --remote-debugging-port=9333)
node addon/vault/restart-mosaic.mjs        # clean restart so the registry is re-read
node addon/vault/verify-addon-mount.mjs    # registered -> tab -> activated -> mounted
node addon/vault/select-charter-tab.mjs    # mount the tab and prove the renderer ran
node addon/vault/verify-artwork.mjs        # 14/14 artwork checks in the live webview
node addon/vault/verify-mcp-and-shot.mjs   # MCP reconnected + screenshot

# regenerate the artwork (deterministic)
python scripts/make-backgrounds.py
```

The dashboard is also reachable directly at `http://127.0.0.1:4520/` — same origin as the API, so it doubles as the human audit surface without the desktop app.

---

## 10. Honest limitations

- **The UI was verified by driving it, not by looking at it.** No image-analysis tool was available in this environment, so the visual design was confirmed through computed styles, layout metrics and overflow checks — gradient backgrounds applied, `background-clip: text` on headings, glass cards with `backdrop-filter`, six equal stat cards, no horizontal overflow at 1243px. A human should still eyeball the result; a screenshot of the live Mosaic tab is committed at `docs/screenshot-charter-tab.png` but was not machine-reviewed.
- **The add-on now mounts inside the live Mosaic app**, and this was verified end-to-end rather than assumed (§4.1): registered → tab → activated → webview mounted → renderer executing with live service data → MCP server serving tools. The one caveat: the app's registry is in memory, so a fresh `npm run addon:install` requires the app to be restarted before the add-on appears. `addon/vault/restart-mosaic.mjs` does that cleanly.
- **npm publication has not happened.** No publishing identity was established; the package is installable from a tarball and the repository is public, but `@mosaic/charter` is not on the registry.
- **Compact and proof generation are out of scope for Phase 0** and remain unverified locally by design.
- **The independent audits are a second opinion, not a proof.** They were run by separate agents reading the code read-only, which is a genuinely different perspective from the audit that wrote the product — and they found sixteen defects that this audit's own 60/60 green suite had missed, and then nine more that an 86/86 green suite had missed. That is the strongest available evidence against the earlier "11 defects, six of them found by the audit" conclusion, and it is why this report now records 36. But an audit is a sample: it is not proof that no further defect exists. The residual risk is stated plainly rather than rounded down.
- **Two independent audits found the same class of defect in two different layers, which suggests a third layer may still have one.** Both rounds came back with "the rule was enforced against something the caller said". The library's rules were fixed in the first round; the **service's copy** of them turned out to be separate code with separate rules, and that is what the second round found. The product now has one engine, one resolver and one trust anchor, but a reader should treat "the service is the same as the library" as a claim to verify, not an assumption — and the third review should aim at the service, the installer and the renderer again.
- **The proof scripts are outside the repository, so they cannot be re-run by a reader.** They live in the Hermes scratch directory, which is pruned. What survives is the *regressions* — 29 new tests plus 21 new service assertions that fail if any of the twenty-five independent-audit defects returns. A reader can verify the fixes without the proofs, but cannot re-derive the original exploits from this repository alone.
- **The macOS CI jobs are intermittently cancelled by the runner, and that is not a test failure.** Runs `49416229431`, `49421162397`, `49421421716`, `49422462512` and `49430241161` each passed all eight jobs, including both macOS jobs. Run `49416919023` reports a failure whose two failing jobs are `node 20 on macos-latest` and `node 22 on macos-latest`, both with conclusion `cancelled` — a runner cancellation, not a red test. Every non-macOS job in that run succeeded, including the `service and MCP conformance` job, so nothing the macOS jobs depend on failed. The same macOS cancellation appeared in `49411437355`. **This is recorded rather than smoothed over:** a run whose conclusion is `failure` is a failure until a later run shows the same jobs passing, and the evidence for "not a code problem" is the *other* runs, not the cancelled ones.

---

*Report generated 2026-12-15. Every result quoted above comes from a real command executed on this machine; no result is modelled or assumed. The twenty-five independent-audit findings (D12–D36) were each reproduced with a proof script before the fix and re-proven closed afterwards — twenty of them against the library, and the five service-layer findings plus the four they exposed against an isolated live service instance.*
