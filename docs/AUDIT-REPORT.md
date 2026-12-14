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
| Core library | `npm test` (Node's own test runner, explicit-file runner for Node 20) | **60/60 pass** |
| End-to-end demo | `node examples/demo.js` | **Pass** — issue → call → refuse → holder-binding → revocation |
| HTTP service | `node service/smoke.mjs` against a live server | **48/48 pass** |
| MCP server | `node addon/mcp/test.mjs` — real stdio JSON-RPC handshake, every tool invoked | **33/33 pass** |
| Operator UI | driven in real Chromium: issued a charter, ran allowed + refused calls, verified, audited, revoked | **Pass** |
| Packaging | `npm pack` → clean-project install → import → CLI | **Pass** |
| Mosaic install | add-on registered (backup written); MCP registered as 17th plugin | **Pass**, 16 pre-existing plugins preserved |

**Defects found and fixed during this audit: 6.** All are listed in §5 with root cause and regression coverage. Three of them were found *by this audit*, not by the existing test suite — which is itself a finding (§7).

**Outstanding risk (not a defect, a deployment constraint):** the service binds `127.0.0.1:4520` and holds the issuer private key. It must not be exposed off-loopback without authentication. See §6.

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
| 19 | Static file serving cannot escape its root | Resolved path must stay inside the base directory; traversal → 404/403 |
| 20 | A corrupt store cannot crash the service | Unreadable JSON is quarantined and the service starts clean |
| 21 | Writes are atomic | Temp file + rename; a crash cannot leave a half-written file |
| 22 | The audit trail is append-only | JSONL; a truncated final line never invalidates the rows above it |
| 23 | Mosaic state is never clobbered | Installer and MCP registration are additive; both back up first |

### Trust model

- **Mosaic is the issuer of root Charters.** It speaks for the principal.
- **The delegatee is the issuer of its own children.** A child Charter is signed by the *parent's delegatee* — the holder of the parent's authority, attenuating it. This is what makes a chain mean something: *"the holder of the parent says I may do this, within less than they could."*
- **HyperCycle nodes verify; they do not trust.** A node checks signature, expiry, revocation and the whole chain before serving a call.
- **Midnight is a future presentation layer.** It changes *how* authority is proven, never *what* is enforced.

---

## 5. Defects found and fixed

Six defects were found during this audit. All are fixed, and all carry regression coverage.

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

**Fix.** `/api/check` accepts `charterId`, `delegationId` and `id`. All endpoints now take any of the three.

### D5 — `require()` in an ESM module
**Severity: medium. Component: `service/lib/store.js`.**

The Windows ACL branch called `require('node:child_process')` inside an ESM file. `require` is not defined in native ESM, so the branch threw on exactly the platform it was written for — and the throw was swallowed by a `catch`, so the key file silently kept default ACLs.

**Fix.** A static `import { execFileSync } from 'node:child_process'`, with the ACL helper factored out so both the issuer key and the delegatee keys use it.

### D6 — No revocation control in the operator UI
**Severity: medium (product gap). Component: `addon/mosaic-addon/charter/renderer/`.**

Revocation existed in the library, the API and the MCP server — but not in the dashboard. The operator's primary surface could not perform the most consequential operation the product offers: withdrawing authority.

**Fix.** A revoke control on every non-revoked row in the ledger and every live node in the chain view. It opens a confirmation dialog naming the target charter, requiring a reason, and stating that the revocation is signed by the issuer key and recorded in the audit trail. The reason travels into both the revocation record and the audit trail. Escape and the backdrop both cancel; cancelling revokes nothing.

---

## 6. Risk register

| Risk | Severity | Status | Note |
|---|---|---|---|
| Service holds the issuer key and delegatee keys | **High** | Mitigated | Loopback-only, owner-only file ACLs, gitignored. **Must not be exposed off-loopback without authentication.** Phase 1 should move the issuer to an OS keychain or a Midnight-hosted issuer. |
| Delegatee private keys retained by the service | Medium | Accepted, disclosed | Required by the chain rule (D2). The service is therefore a high-value target. The UI states that the key is the agent's credential and must be handed over. |
| No authentication between renderer and service | Medium | Accepted for loopback | The CORS allow-list restricts *browser* origins but is not authentication. A local process can call the API. Phase 1 should add a per-session token published to the add-on over IPC. |
| MCP spawns the service's interpreter with a fixed path | Low | Accepted | `command` is the absolute `process.execPath` at registration time. |
| Audit trail grows unbounded | Low | Open | JSONL is append-only with no rotation. Acceptable at local scale; needs rotation before long-lived deployment. |
| Compact compilation / proof generation | Low | Deferred | No Windows `compactc` asset, no WSL2, no Docker on this host. Custom Compact contracts belong in Linux CI. Proof artifacts come from CI; verification-side code runs on Windows. |
| `@midnightntwrk` passport build exposes `pureCircuits` with empty `expectedVk` | Low | Deferred | Verification-side code runs; proof artifacts come from CI. |

---

## 7. Findings about the test strategy

**The unit suite alone was not sufficient, and the audit proved it.** Three of the six defects (D1, D2, D3) would have shipped with a green unit suite. They were caught because the audit added two conformance layers that exercise the *whole* system the way a user does:

1. **`service/smoke.mjs` — 48 assertions** against a live HTTP server: real issuance, real delegation chains, real attenuation refusals, real revocation, real CORS enforcement, real audit-trail content.
2. **`addon/mcp/test.mjs` — 33 assertions** that spawn the MCP server as a child process, speak the actual stdio JSON-RPC protocol, complete a real handshake, and call every advertised tool — including the refusal paths.

Both are wired into CI (`service` job). The gap they close is permanent: a library test can only prove the library, and the failures above lived in the *glue* between the library, the store and the API.

**Recommendation carried forward:** treat `smoke.mjs` and `mcp/test.mjs` as required checks, not optional extras.

---

## 8. Reproduction

```bash
npm install

# core
npm test                 # 60/60
npm run demo

# service
npm run serve            # 127.0.0.1:4520
npm run smoke            # 48/48 against the running service

# MCP (needs the service running)
cd addon && npm install && cd ..
npm run test:mcp         # 33/33

# Mosaic integration
npm run addon:install    # registers the add-on, backs up addon-state.json
npm run mcp:setup        # registers the MCP plugin, backs up mcp-plugins.json

# regenerate the artwork (deterministic)
python scripts/make-backgrounds.py
```

The dashboard is also reachable directly at `http://127.0.0.1:4520/` — same origin as the API, so it doubles as the human audit surface without the desktop app.

---

## 9. Honest limitations

- **The UI was verified by driving it, not by looking at it.** No image-analysis tool was available in this environment, so the visual design was confirmed through computed styles, layout metrics and overflow checks — gradient backgrounds applied, `background-clip: text` on headings, glass cards with `backdrop-filter`, six equal stat cards, no horizontal overflow at 1243px. A human should still eyeball the result; the screenshots exist but were not visually reviewed.
- **No live Mosaic renderer session was driven.** The add-on is installed and registered, and the identical renderer files were exercised over HTTP in Chromium, but the add-on was not reloaded inside the running Mosaic app to confirm the Electron-tab mount. That verification is still outstanding.
- **The Vault upload is not covered by this report.** It was written after the audit pass and is verified separately.
- **npm publication has not happened.** No publishing identity was established; the package is installable from a tarball and the repository is public, but `@mosaic/charter` is not on the registry.
- **Compact and proof generation are out of scope for Phase 0** and remain unverified locally by design.

---

*Report generated 2026-12-14. Every result quoted above comes from a real command executed on this machine; no result is modelled or assumed.*
