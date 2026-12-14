/**
 * Node-side Charter enforcement.
 *
 * This is the piece that turns a Charter from a document into a control. A
 * HyperCycle node calls `enforceCharter(...)` before it serves an AIM call.
 * If the Charter does not authorise the call, the node refuses — no wallet,
 * no signature and no payment overrides a scope violation.
 *
 * Checks performed, in order:
 *   1. Charter envelope parses and its issuer signature verifies
 *   2. Charter is unexpired
 *   3. Charter is not revoked
 *   4. Delegation chain is intact (if the charter has a parent)
 *   5. The call's resource URI and method fall inside the charter's scope
 *   6. The call's cost fits inside the charter's boundaries
 *   7. The caller holds the delegatee key (holder attestation)
 *   8. The charter's spend/call budget has not been exhausted
 *
 * Steps 1-4 and 6 are pure Charter semantics and work identically for a
 * Phase 0 (Ed25519) charter and a Phase 1 (Midnight credential) charter.
 */

import { checkScope, CharterError, verifyCharter } from '../charter.js';
import { bodyHash, decodeCharterHeader, verifyHolderAttestation } from './transport.js';

/**
 * A budget ledger tracks consumption per delegation id.
 *
 * The ledger is intentionally in-memory and injectable: a real node would
 * persist it, but the accounting semantics are the same.
 */
export class BudgetLedger {
  constructor() {
    /** @type {Map<string, { spent: Map<string, number>, calls: number, daily: Map<string, number> }>} */
    this.entries = new Map();
  }

  #entry(delegationId) {
    if (!this.entries.has(delegationId)) {
      this.entries.set(delegationId, { spent: new Map(), calls: 0, daily: new Map() });
    }
    return this.entries.get(delegationId);
  }

  /** Spend recorded against a charter, by currency. */
  spent(delegationId, currency) {
    return this.#entry(delegationId).spent.get(currency) ?? 0;
  }

  /** Calls recorded against a charter. */
  calls(delegationId) {
    return this.#entry(delegationId).calls;
  }

  /** Record a consumption. Returns the updated totals. */
  record(delegationId, { amount = 0, currency = null, day = null } = {}) {
    const e = this.#entry(delegationId);
    e.calls += 1;
    if (amount && currency) {
      e.spent.set(currency, (e.spent.get(currency) ?? 0) + amount);
      if (day) e.daily.set(`${currency}:${day}`, (e.daily.get(`${currency}:${day}`) ?? 0) + amount);
    }
    return { spent: Object.fromEntries(e.spent), calls: e.calls };
  }

  /** Snapshot for auditing. */
  snapshot(delegationId) {
    const e = this.#entry(delegationId);
    return { spent: Object.fromEntries(e.spent), calls: e.calls, daily: Object.fromEntries(e.daily) };
  }
}

/**
 * @typedef {object} EnforcementContext
 * @property {string} method
 * @property {string} uriPath
 * @property {string} body                 raw request body string
 * @property {object} headers              lowercased request headers
 * @property {string} resourceUri          the scope URI of the call
 * @property {number} [cost]               the price of the call, if known
 * @property {string} [costCurrency]
 * @property {BudgetLedger} [ledger]
 * @property {Map|Set} [revoked]
 * @property {(id: string) => object|null} [resolveParent]
 * @property {number} [now]
 * @property {boolean} [requireHolderAttestation]
 */

/**
 * Enforce a Charter against an inbound AIM call.
 *
 * @param {EnforcementContext} ctx
 * @returns {{ ok: true, charter: object, delegationId: string, matchedScope: string, spent: object }}
 * @throws {CharterError}
 */
export function enforceCharter(ctx) {
  const {
    method,
    uriPath,
    body = '',
    headers = {},
    resourceUri,
    cost = null,
    costCurrency = null,
    ledger = new BudgetLedger(),
    revoked = null,
    resolveParent = null,
    now = Math.floor(Date.now() / 1000),
    requireHolderAttestation = true,
  } = ctx;

  const headerValue = headers['tx-charter'] ?? headers['Tx-Charter'];
  if (!headerValue) {
    throw new CharterError('missing_charter', 'the request carries no tx-charter header');
  }

  let charter;
  try {
    charter = decodeCharterHeader(headerValue);
  } catch (err) {
    throw new CharterError('malformed_charter', `tx-charter header is unreadable: ${err.message}`);
  }

  // 1-4: signature, expiry, revocation, chain.
  const verified = verifyCharter(charter, { now, revoked, resolveParent });

  // 5: scope and method.
  const scopeResult = checkScope({ claims: verified.claims }, {
    resourceUri,
    method,
    cost: null,
  });

  // 6: the cost of THIS call must fit the boundary (checked separately from
  // cumulative spend, which is checked below against the ledger).
  const boundaries = verified.claims.boundaries ?? {};
  if (cost !== null && cost !== undefined && boundaries.maxSpend) {
    if (cost > boundaries.maxSpend.amount) {
      throw new CharterError('budget_violation', 'the call cost exceeds the charter maxSpend', {
        cost,
        maxSpend: boundaries.maxSpend,
      });
    }
  }

  // 7: the caller must hold the delegatee key.
  if (requireHolderAttestation) {
    const holderSig = headers['tx-charter-holder'] ?? headers['Tx-Charter-Holder'];
    try {
      verifyHolderAttestation(charter, holderSig, {
        method,
        uriPath,
        bodyHash: bodyHash(body),
        nonce: headers['tx-nonce'] ?? null,
        charterId: verified.delegationId,
      });
    } catch (err) {
      throw new CharterError('holder_binding_violation', `holder attestation rejected: ${err.message}`);
    }
  }

  // 8: cumulative budget.
  const delegationId = verified.delegationId;
  if (boundaries.maxSpend && costCurrency) {
    const already = ledger.spent(delegationId, costCurrency);
    if (already + (cost ?? 0) > boundaries.maxSpend.amount) {
      throw new CharterError('budget_exhausted', 'the charter spend budget is exhausted', {
        spent: already,
        cost,
        maxSpend: boundaries.maxSpend,
      });
    }
  }
  if (boundaries.maxCalls !== undefined) {
    const already = ledger.calls(delegationId);
    if (already + 1 > boundaries.maxCalls) {
      throw new CharterError('call_budget_exhausted', 'the charter call budget is exhausted', {
        calls: already,
        maxCalls: boundaries.maxCalls,
      });
    }
  }
  if (boundaries.dailySpend && costCurrency) {
    const day = new Date((now * 1000)).toISOString().slice(0, 10);
    const key = `${costCurrency}:${day}`;
    const entry = ledger.entries.get(delegationId);
    const already = entry?.daily?.get(key) ?? 0;
    if (already + (cost ?? 0) > boundaries.dailySpend.amount) {
      throw new CharterError('daily_budget_exhausted', 'the charter daily spend budget is exhausted', {
        spentToday: already,
        cost,
        dailySpend: boundaries.dailySpend,
      });
    }
  }

  const recorded = cost !== null && cost !== undefined && costCurrency
    ? ledger.record(delegationId, { amount: cost, currency: costCurrency, day: new Date(now * 1000).toISOString().slice(0, 10) })
    : ledger.record(delegationId, {});

  return {
    ok: true,
    charter,
    claims: verified.claims,
    delegationId,
    matchedScope: scopeResult.matchedScope,
    spent: recorded,
  };
}

/**
 * A middleware factory for an Express-style or raw http server.
 *
 * @param {object} opts
 * @param {string} opts.authority  the node's identity used in scope URIs
 * @param {(path: string) => { amount: number, currency: string }|null} [opts.priceOf]
 * @param {BudgetLedger} [opts.ledger]
 * @param {Map|Set} [opts.revoked]
 * @param {(id: string) => object|null} [opts.resolveParent]
 * @param {boolean} [opts.requireHolderAttestation]
 */
export function createCharterGuard(opts = {}) {
  const {
    authority,
    priceOf = () => null,
    ledger = new BudgetLedger(),
    revoked = null,
    resolveParent = null,
    requireHolderAttestation = true,
    now = undefined,
  } = opts;

  if (!authority) throw new Error('createCharterGuard requires an authority');

  return function guard(req) {
    const method = req.method;
    const uriPath = req.path ?? req.url;
    const body = req.bodyString ?? '';
    const headers = normaliseHeaders(req.headers);

    const price = priceOf(uriPath);
    const resourceUri = `hypercycle://${authority}${uriPath.startsWith('/') ? '' : '/'}${uriPath}`;

    return enforceCharter({
      method,
      uriPath,
      body,
      headers,
      resourceUri,
      cost: price?.amount ?? null,
      costCurrency: price?.currency ?? null,
      ledger,
      revoked,
      resolveParent,
      requireHolderAttestation,
      ...(now !== undefined ? { now } : {}),
    });
  };
}

/** Lowercase header names so lookups are case-insensitive. */
export function normaliseHeaders(headers = {}) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    out[String(k).toLowerCase()] = Array.isArray(v) ? v[0] : v;
  }
  return out;
}
