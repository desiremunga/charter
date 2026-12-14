/**
 * A Charter-aware mock HyperCycle node, used by the test suite.
 *
 * It performs the same verification a real node does:
 *   1. tx-protocol must be "2"
 *   2. tx-nonce must be the most recently issued nonce (single use)
 *   3. the Protocol V2 signature must verify and recover to tx-sender
 *   4. hash-body must equal sha256 of the received body
 *   5. the Charter must authorise the call (enforceCharter)
 *
 * Step 5 is what a stock node does not do — that is the point of Charter.
 */

import http from 'node:http';
import crypto from 'node:crypto';
import { addressFromPrivateKey, publicKeyFromPrivate, verifyPersonal } from '../../src/hypercycle/secp256k1.js';
import { keccak256 } from '../../src/hypercycle/keccak.js';
import { buildProtocol2Message, buildSignedHeaders, hashBody } from '../../src/hypercycle/protocol.js';
import { BudgetLedger, enforceCharter, normaliseHeaders } from '../../src/hypercycle/guard.js';
import { CharterError } from '../../src/charter.js';

export function createMockCharterNode({
  operatorPrivateKey = null,
  slot = 0,
  authority = 'mock-node',
  currencyType = 'USDC',
  priceOf = () => ({ amount: 100, currency: currencyType }),
  revoked = null,
  resolveParent = null,
  requireHolderAttestation = true,
  requireCharter = true,
  ledger = new BudgetLedger(),
} = {}) {
  operatorPrivateKey = operatorPrivateKey ?? ('0x' + crypto.randomBytes(32).toString('hex'));
  const operatorAddress = addressFromPrivateKey(operatorPrivateKey);
  const operatorPublicKey = publicKeyFromPrivate(operatorPrivateKey);

  let currentNonce = null;
  const usedNonces = new Set();
  const calls = [];
  const rejected = [];
  const mailboxes = new Map();

  function send(res, status, body) {
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload),
    });
    res.end(payload);
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const url = new URL(req.url, `http://${req.headers.host}`);
      const route = url.pathname;
      const headers = normaliseHeaders(req.headers);

      if (req.method === 'GET' && route === '/info') {
        return send(res, 200, {
          protocol_version: '2',
          tm: { address: operatorAddress, driver: 'ethereum', network: 'mainnet' },
          aim: {
            aims: [{
              slot,
              image_name: 'Mock Charter Node',
              image_tag: '0.1.0',
              manifest: {
                name: 'Mock Charter Node',
                short_name: 'mock',
                endpoints: [
                  { uri: '/mail/envelope', methods: ['POST'] },
                  { uri: '/mail/envelope/read', methods: ['POST'] },
                  { uri: '/payments/transfer', methods: ['POST'] },
                ],
              },
              uri_cost: { '/mail/envelope': { [currencyType]: { fixed: 100 } }, default: { [currencyType]: { fixed: 100 } } },
            }],
          },
        });
      }

      if (req.method === 'GET' && route === '/nonce') {
        currentNonce = crypto.randomBytes(16).toString('hex');
        usedNonces.clear();
        return send(res, 200, { nonce: currentNonce });
      }

      if (req.method === 'GET' && route === '/balance') {
        return send(res, 200, { balance: '1000000', currency: currencyType });
      }

      if (req.method === 'POST' && route.startsWith('/aim/')) {
        // --- Protocol V2 verification ---
        if (headers['tx-protocol'] !== '2') return send(res, 400, { error: 'unsupported protocol version' });

        const nonce = headers['tx-nonce'];
        if (!nonce || nonce !== currentNonce || usedNonces.has(nonce)) {
          return send(res, 401, { error: 'Invalid nonce detected' });
        }
        const signature = headers['tx-signature'];
        if (!signature) return send(res, 401, { error: 'missing tx-signature' });

        const actualHash = hashBody(raw);
        const receivedHash = headers['hash-body'];
        if (receivedHash && receivedHash !== actualHash) {
          return send(res, 400, { error: 'hash-body mismatch' });
        }

        // The signed-header set includes every tx-* header, so the Charter
        // headers are committed to by the caller's signature.
        const authHeaders = {};
        for (const [k, v] of Object.entries(headers)) {
          if (k.startsWith('tx-') || k === 'currency-type') authHeaders[k] = v;
        }
        const signedHeaders = buildSignedHeaders(authHeaders, actualHash);
        const message = buildProtocol2Message({ method: req.method, uriPath: route, signedHeaders });

        const signerAddress = recoverAddress(message, signature, operatorPublicKey);
        if (!signerAddress) return send(res, 401, { error: 'signature does not verify' });
        if (signerAddress.toLowerCase() !== String(headers['tx-sender']).toLowerCase()) {
          return send(res, 401, { error: 'tx-sender does not match the signature' });
        }

        usedNonces.add(nonce);

        // --- Charter enforcement ---
        if (requireCharter && !headers['tx-charter']) {
          rejected.push({ route, reason: 'missing_charter' });
          return send(res, 403, { error: 'charter required', code: 'missing_charter' });
        }

        const price = priceOf(route);
        try {
          const decision = enforceCharter({
            method: req.method,
            uriPath: route,
            body: raw,
            headers,
            resourceUri: `hypercycle://${authority}${route}`,
            cost: price?.amount ?? null,
            costCurrency: price?.currency ?? null,
            ledger,
            revoked,
            resolveParent,
            requireHolderAttestation,
          });
          calls.push({ route, body: raw ? JSON.parse(raw) : {}, signerAddress, delegationId: decision.delegationId, matchedScope: decision.matchedScope });
        } catch (err) {
          const code = err instanceof CharterError ? err.code : 'charter_rejected';
          rejected.push({ route, reason: code, message: err.message });
          return send(res, 403, { error: err.message, code });
        }

        // --- endpoint handling ---
        const body = raw ? JSON.parse(raw) : {};
        if (route.endsWith('/read')) {
          const bucket = body.bucket ?? 'hypermail';
          return send(res, 200, { items: mailboxes.get(bucket) ?? [] });
        }
        const bucket = body.bucket ?? 'hypermail';
        const envelope = body.envelope ?? body;
        const record = {
          id: 'env_' + crypto.randomBytes(8).toString('hex'),
          digest: crypto.createHash('sha256').update(JSON.stringify(envelope)).digest('hex'),
          payload: envelope,
          receivedAt: new Date().toISOString(),
        };
        if (!mailboxes.has(bucket)) mailboxes.set(bucket, []);
        mailboxes.get(bucket).push(record);
        return send(res, 200, { id: record.id, digest: record.digest });
      }

      return send(res, 404, { error: 'not found' });
    });
  });

  return {
    server,
    operatorAddress,
    operatorPrivateKey,
    ledger,
    state: { calls, rejected, mailboxes },
    seed(bucket, envelope) {
      const record = { id: 'env_seed', digest: 'seed', payload: envelope, receivedAt: new Date().toISOString() };
      if (!mailboxes.has(bucket)) mailboxes.set(bucket, []);
      mailboxes.get(bucket).push(record);
      return record;
    },
    listen(port = 0, host = '127.0.0.1') {
      return new Promise((resolve) => {
        server.listen(port, host, () => {
          resolve({
            port: server.address().port,
            url: `http://${host}:${server.address().port}`,
            close: () => new Promise((r) => server.close(r)),
          });
        });
      });
    },
  };
}

function recoverAddress(message, signature, knownPublicKey) {
  if (!verifyPersonal(knownPublicKey, message, signature)) return null;
  const buf = Buffer.from(knownPublicKey.slice(2), 'hex');
  const hash = keccak256(Buffer.concat([buf.subarray(1, 33), buf.subarray(33, 65)]));
  return '0x' + hash.subarray(12).toString('hex');
}
