# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

The **formal audit** — every defect found, its root cause and its regression
coverage — lives in [`docs/AUDIT-REPORT.md`](docs/AUDIT-REPORT.md). This file
is the version history; that one is the evidence.

---

## [0.1.1] — 2026-12-15

### Fixed

- **The publish workflow could not run the MCP conformance suite.** The
  MCP server's dependencies live in the private `addon/package.json`, and
  the workflow did not install them, so the publish job died on
  `ERR_MODULE_NOT_FOUND` — a broken release pipeline, caught on the first
  real release. The workflow now installs the add-on's private dependencies
  before the conformance run.
- **The publish step is now idempotent.** It checks the registry first and
  skips a version that is already published, so a re-run cannot fail on a
  version that exists.
- **The publish step now verifies what it published.** A publish that
  reports success is not proof that the package is there, so the workflow
  reads the package back — through the registry, through the API, and by
  **installing it back and using it** — and fails the job if it is not
  public, not linked to the repository, or not usable.

### Changed

- **The macOS suite moved into its own workflow.** This account is
  frequently given no macOS runner at all: a macOS job that waits for one
  is cancelled before it starts, executing zero steps. `continue-on-error`
  does not help, because it covers a job that *fails*, not one that is
  *cancelled*. A separate workflow is the only arrangement in which a
  runner-capacity event cannot turn the release gate red - and the macOS
  outcome stays completely visible either way.
- The repository now presents itself: a description, a homepage, sixteen
  topics, a `LICENSE`, a `CHANGELOG.md`, and badges in the README.
- The audit report and the changelog now ship **inside** the package.

---

## [0.1.0] — 2026-12-15

The first release. A portable, revocable, selectively disclosable delegation
receipt for AI agents, plus the authority service, the MCP surface and the
Mosaic add-on that issue and enforce them.

> **Attestor proves what happened. Charter proves what was allowed.**

### Added

**Core library** (`@mosaic/charter`, zero runtime dependencies, Node >= 20)

- **Portable delegation receipts.** A Charter is a signed statement that a
  principal authorised a delegatee to act within a bounded scope, until a
  deadline, under explicit boundaries. Ed25519 and `did:key` give agents
  portable identities; any third party can verify a Charter without trusting
  the issuer, the agent or the network.
- **Scope grammar.** `*` matches one path segment, `**` matches zero or more
  remaining segments, with optional scheme, authority, path, fragment and
  method constraints. A missing method is a **denial**, never a permission,
  and an explicitly empty `allowedMethods` array denies every method.
- **Delegation chains.** A delegatee may delegate onward, but only by
  **attenuation** — scope, spend, call count and expiry may narrow, never
  widen. Every ancestor is verified recursively, chains are reported
  oldest-first, and depth is capped at 32. A child's issuer must equal its
  parent's delegatee, and its signature must cryptographically resolve to
  that delegatee's key.
- **Revocation with real authority.** Only the issuer, the principal or the
  delegatee may revoke, and that authority comes from the **actual signing
  key** — never from a self-asserted field inside the signed bytes. A named
  `revokerDid` must match the signing key *and* be entitled for that
  specific Charter.
- **Cumulative budgets.** Spend and call limits are enforced against a
  per-Charter cumulative ledger, so the cap cannot be reset by splitting
  calls. A spend-capped Charter requires a known finite cost **and** a
  matching currency, checked by one rule shared by the library, the
  HyperCycle guard and the service.
- **HyperCycle integration.** Charters travel in the `tx-charter` and
  `tx-charter-holder` headers, signed under AIM Protocol V2 with
  deterministic header ordering. Holder attestation signs a non-circular
  context derived from the method, the URI path, the body hash, the nonce and
  the Charter ID, so one agent cannot reuse another's grant.
- **Canonical JSON** before every hash and signature, with a depth limit and
  locale-independent ordering.
- **A hardened CLI** (`charter`): issue, verify, scope, delegate, revoke and
  audit. Private keys go to stderr, never stdout; the CLI cannot report a
  revoked Charter as valid.

**Local authority service**

- A **single policy engine** (`service/lib/engine.js`) behind both the HTTP
  API and the MCP server. The renderer has no authority of its own.
- **A protected local store**: atomic writes, owner-only ACLs, the issuer
  private key kept out of MCP configuration, renderer configuration, Vault
  entries, logs and source.
- **A trust anchor**: the service verifies only the Charters it issued; a
  caller-supplied envelope is a *pointer* to a service-issued record, never
  evidence. The service owns the verification clock and the skew allowance.
- **One service, one authority plane.** Two instances over one data
  directory would be two authority planes over one set of files, so the
  second launch is refused in words — with the offending pid, port and
  issuer DID — rather than failing with a socket error. A lock whose process
  is gone is treated as stale and taken over.

**Mosaic add-on and MCP surface**

- A six-tab **glassmorphic renderer** (Overview, Charters, Issue, Verify,
  Simulate, Audit) with generated aurora/hexagonal artwork, a revocation
  modal that demands a reason, and copyable short IDs that resolve to the
  full delegation ID.
- **Eight MCP tools** speaking real stdio JSON-RPC, exposing exactly the
  same semantics as the HTTP API.
- Installation into the live Mosaic app: registered, tabbed, activated,
  mounted, rendering, and serving MCP — each stage proven separately.

**Durability**

- A **Windows scheduled task** (`Charter API`) starts the service at logon
  through a hidden launcher that gives it no console, so closing a terminal
  cannot kill it with `STATUS_CONTROL_C_EXIT`. A **watchdog** task
  (`Charter API Watchdog`) restarts it if it stops answering. The watchdog
  kills only a process it can positively identify from the store lock, and a
  service that merely failed to answer a probe is never killed on that basis.

### Fixed

**43 defects** were found and fixed, each reproduced before the fix and
re-proven closed afterwards. They fell into five groups:

- **6** from the first pass over the original design.
- **25** from **two** independent read-only audits of the library and then
  of the service, MCP server, installer and renderer — the serious ones were
  **forgeries**: signed claims that could name a different issuer than the
  key that signed them, revocation authority read from a self-asserted
  field, and a service that verified whatever envelope a caller handed it.
- **3** from the live end-to-end UI pass in the real Mosaic webview.
- **1** from installing the published package into a clean directory and
  using it the way a consumer would — which found that the **published
  library** enforced a spend cap's amount but not its currency, while the
  service enforced both.
- **3** from exercising the watchdog against a loaded service — including
  the watchdog **killing a healthy service twice** because a single timed-out
  health probe was read as proof that it was wedged, and because the health
  endpoint it probed was O(N²) over the ledger and took 3.8 to 11.2 seconds.

### Published

- **Release `v0.1.1`** — <https://github.com/desiremunga/charter/releases/tag/v0.1.1>,
  with the npm tarball attached. `v0.1.0` remains published as the earlier
  release.
- **GitHub Packages** — `@desiremunga/charter`, published from the repo by a
  workflow that runs the full test suite and the service/MCP conformance
  suites *before* publishing, and then **reads the package back** — through
  the registry, through the API, and by installing it and using it. It is
  public and linked to the repository, so it appears on the repo's Packages
  tab.
- The npmjs name for the same source is `@mosaic/charter`; publishing that one
  needs an npm identity and a `mosaic` org, neither of which exists yet.

### Verification

| Suite | Result |
|---|---|
| Core library | 100/100 across 8 files |
| Service smoke (live HTTP) | 80/80 |
| Service integrity probe | 14/14 |
| Single-instance lock | 26/26 |
| MCP conformance (real stdio JSON-RPC) | 37/37 |
| Watchdog kill decision | 19/19 |
| Live Mosaic webview, end to end | 13/13 |
| Live artwork | 14/14 |
| Clean `npm pack` → install → use | pass |
| CI (Node 20 + 22 on Ubuntu/Windows/macOS) | 8/8 jobs green |

### Known limitations

- **Not published to npmjs.** The tarball builds, installs, imports and runs
  correctly from a clean consumer project, and it **is** published to GitHub
  Packages, but publishing to npmjs needs an npm identity that does not
  exist yet.
- **Native Compact compilation is unavailable** in this environment, so
  Phase 1's proof generation has not been exercised locally.
- **The local service is a high-value authority broker.** It holds the
  issuer key and minted delegatee keys. It is loopback-only with owner-only
  ACLs and must not be exposed off-loopback without authenticated transport.

[0.1.1]: https://github.com/desiremunga/charter/releases/tag/v0.1.1
[0.1.0]: https://github.com/desiremunga/charter/releases/tag/v0.1.0
