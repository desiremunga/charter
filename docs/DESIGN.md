# Charter — design notes

## Why the wire format is what it is

**Two headers, not a body field.** A Charter travels as `tx-charter` and
`tx-charter-holder`. Both are `tx-` prefixed, so AIM Protocol V2's
`buildSignedHeaders` (which selects every `tx-*` header except
`tx-signature`/`tx-id`/`tx-value`, plus `currency-type`) includes them in the
signed message *without any protocol change*. The caller therefore commits to
the exact Charter bytes it presented.

This was verified end-to-end: swapping `tx-charter` after signing makes the
node return `401 signature does not verify`
(`test/hypercycle-integration.test.js`, "the charter headers are covered by the
protocol v2 signature").

**The holder attestation signs a context, not the signed-header set.** If the
delegatee signed the signed-header string, the signature would be circular —
adding the signature changes the string being signed. Instead it signs
`{method, uriPath, bodyHash, nonce, charterId}`, which both sides derive
independently. A mismatch in any of those invalidates it.

**Instructions are committed, not carried.** `instructionsHash` is in the
signed claims; the plaintext never enters the envelope. The operator's private
instructions go to the delegatee out of band. This keeps the envelope ~900
bytes and means a node that logs headers is not logging instructions.

## Why Ed25519 `did:key` for Phase 0

- Node's `crypto` has native Ed25519 — no dependency, no pure-JS curve code.
- A `did:key` **is** the public key, so verification is offline and needs no
  directory. That is the property that makes a delegation receipt portable.
- Midnight's `did:midnight:` keys are a different role (the principal's
  identity) from the issuer key (the authority that granted). Phase 1 puts a
  Midnight DID in `principal.did` and keeps the Ed25519 issuer key as the
  on-chain-verifiable anchor, or replaces both with a credential presentation
  — the claim names do not change either way.

## Why the delegatee is bound, not the issuer

A charter is a bearer artefact: whoever holds it can present it. Without a
holder binding, agent A's charter can be lifted and replayed by agent B. The
`tx-charter-holder` attestation closes this — the delegatee's private key must
sign the specific request context. A test presents a valid charter from the
wrong agent and the node refuses with `holder_binding_violation`.

## Why revocation requires authority

An earlier draft of `applyRevocation` accepted any well-signed revocation.
That is a denial-of-service on the whole delegation layer: anyone could revoke
anyone's charter. It now requires the charter and checks that the revoker is
the issuer, the principal or the delegatee, and that the revocation targets
that exact `delegationId`. Tests cover the stranger case and the
mismatched-target case.

The revocation's `kid` is **derived from the signing key**, not copied from
the charter. Copying it produced a record that was either unverifiable or
verifiable against the wrong key — and a caller could pass a mismatched
`issuerDid` to make a signature look like it came from someone else.

## Fail closed on every permission you cannot check

Two of the first-draft bugs were the same shape: a permission was **not
checked** and the call was **admitted**.

- A scope pattern that pins a method (`...#POST`) matched a call that
  supplied **no** method, because the method check was guarded by `&& method`.
- An `allowedMethods` boundary behaved the same way.

Both now fail closed: a permission that cannot be checked is not satisfied.
The general rule — *absence is not permission* — is the same one that makes
`Number('') === 0` dangerous in a spend cap.

## The chain must be walked, not sampled

`verifyCharter` originally verified the **immediate** parent only, and built
the chain id list from a helper that returned one id. A three-level chain
reported two ids, and a broken **grandparent** link was never checked — the
chain verified as sound while its root was missing.

It now recurses through `resolveParent`, reports the full chain oldest
first, and stops a resolver that returns a cycle with `chain_too_deep`. The
depth limit matters: `resolveParent` is caller-supplied, so a resolver that
returns the same charter forever is a real input, not a theoretical one.

## Why attenuation is enforced at issuance

A delegated charter is issued by a delegatee, who is itself an untrusted
party. Checking attenuation only at verification time would mean a node has to
resolve the whole chain before it can trust anything. Enforcing it at issuance
means an over-broad sub-charter *cannot exist*. Verification re-checks it
anyway (defence in depth), but the chain is short and cheap.

`issueCharter` also **inherits** the parent's spend cap when the child omits
one. Omitting a cap must not mean "unlimited".

## Scope matching notes

- The resource's own fragment is split off **before** path parsing, so
  `mcp://tool/payments#transfer` yields the path segment `payments` and the
  fragment `transfer` separately. (This was a real bug — the first
  implementation compared the fragment but matched the path against a segment
  that still had `#transfer` glued to it.)
- `**` matches zero or more segments and must be the last pattern segment.
- A trailing `#POST` is a **method** constraint, not a fragment. This is
  ambiguous in the general URI grammar; it is resolved here in favour of
  methods because the method is what needs enforcing.
- `attenuateScope` keeps only patterns present in the parent, so a delegated
  scope is a strict subset by construction.

## Budget accounting

The ledger is keyed by `delegationId` and tracks cumulative spend per
currency, total calls, and per-day spend. Two distinct checks matter:

1. **Per-call** — `cost > maxSpend` is refused outright.
2. **Cumulative** — `alreadySpent + cost > maxSpend` is refused.

A per-call check alone would let an agent drain the budget in `maxSpend/cost`
calls. The cumulative check is what makes `maxSpend` mean what it says.

## Phase 1 (Midnight) — the planned seam

Nothing in Phase 1 requires changing the enforcement rules or the claim
names. The work is:

1. **Author a Compact contract** in Linux CI (native `compactc` has no
   Windows build — Darwin and Linux-musl only). Reuse the patterns in
   `@midnightntwrk/midnight-vc-passport@1.0.0`: `issuerScopeCommitment`,
   `assertValidExplicitHolderBinding`, `assertValidRegistryBoundStatusBinding`.
2. **Replace the issuer signature** with a credential presentation. The
   `scope` becomes a committed scope; `instructionsHash` becomes committed
   private state; the revocation set becomes the status registry.
3. **Add selective disclosure** — a presentation that discloses only the
   matched scope entry and the budget it is inside, without revealing the
   principal or the sibling scopes. This is the capability the IETF draft
   explicitly puts out of scope.
4. **Keep `enforceCharter` unchanged.** It should be able to consume either a
   Phase 0 envelope or a Phase 1 presentation. The claim names are the
   contract between the two.

Verified on this host while building: `midnight-vc-passport@1.0.0` loads on
Windows, its managed contract instantiates, and all 75 circuits are exposed —
but the published build exposes them as `pureCircuits` with an empty
`expectedVk`, so proof artefacts come from a CI runner or a remote proof
server, while *verification* runs here.
