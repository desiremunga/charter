/**
 * A Charter-aware HyperCycle AIM client.
 *
 * Extends the reference Protocol V2 client with the two Charter headers and
 * the holder attestation. Because both headers are `tx-` prefixed, AIM's
 * `buildSignedHeaders` picks them up automatically — the Charter is committed
 * to by the caller's own Protocol V2 signature.
 *
 * The Charter envelope and the holder attestation are produced by:
 *   - the principal (Ed25519 issuer key), at issue time
 *   - the delegatee (Ed25519 holder key), at call time
 *
 * A HyperCycle node operator authenticates with secp256k1 (EIP-191); the
 * Charter layer is deliberately orthogonal to that, and rides alongside it.
 */

import crypto from 'node:crypto';
import {
  CHARTER_HEADER,
  HOLDER_HEADER,
  bodyHash,
  encodeCharterHeader,
  signHolderAttestation,
} from './transport.js';
import { buildProtocol2Message, buildSignedHeaders, hashBody, nodeBaseUrl } from './protocol.js';

export const DEFAULT_CURRENCY = 'USDC';
export const DEFAULT_TX_DRIVER = 'ethereum';

export class CharterClient {
  /**
   * @param {object} opts
   * @param {string|object} opts.node       node ref or base URL
   * @param {Buffer} opts.delegateeKey      Ed25519 seed of the agent holding the Charter
   * @param {object} opts.charter           the Charter envelope
   * @param {string} [opts.privateKey]      operator wallet key (0x hex) for Protocol V2
   * @param {string} [opts.sender]
   * @param {string} [opts.currencyType]
   * @param {string} [opts.txDriver]
   * @param {number} [opts.timeoutMs]
   */
  constructor({
    node,
    delegateeKey,
    charter,
    privateKey = null,
    sender = null,
    currencyType = DEFAULT_CURRENCY,
    txDriver = DEFAULT_TX_DRIVER,
    timeoutMs = 30000,
  } = {}) {
    if (!delegateeKey) throw new Error('CharterClient requires the delegatee Ed25519 key');
    if (!charter) throw new Error('CharterClient requires a charter');
    this.baseUrl = nodeBaseUrl(node);
    this.delegateeKey = delegateeKey;
    this.charter = charter;
    this.privateKey = privateKey;
    this.sender = sender ?? null;
    this.currencyType = currencyType;
    this.txDriver = txDriver;
    this.timeoutMs = timeoutMs;
  }

  async getNonce() {
    const headers = {
      sender: this.sender,
      'tx-sender': this.sender,
      'tx-origin': this.sender,
      'tx-protocol': '2',
      'currency-type': this.currencyType,
      'tx-driver': this.txDriver,
      'hypc-program': '',
      'Content-Type': 'application/json',
    };
    const res = await this.#fetch(`${this.baseUrl}/nonce`, { method: 'GET', headers });
    if (!res.ok) throw new Error(`node /nonce failed: ${res.status} ${await res.text()}`);
    const data = await res.json();
    if (!data || typeof data.nonce !== 'string') throw new Error('node /nonce returned no nonce');
    return data.nonce;
  }

  /**
   * Call an AIM endpoint, presenting the Charter.
   *
   * @param {object} args
   * @param {number} args.slot
   * @param {string} args.actionPath
   * @param {string} [args.method]
   * @param {object} [args.payload]
   * @param {object} [args.extraHeaders]
   */
  async callAim({ slot, actionPath, method = 'POST', payload = {}, extraHeaders = {} }) {
    const uriPath = `/aim/${slot}/${String(actionPath).replace(/^\/+/, '')}`;
    const url = `${this.baseUrl}${uriPath}`;
    if (!this.privateKey) throw new Error('callAim requires an operator private key to sign the request');

    let lastError;
    for (let attempt = 0; attempt < 2; attempt++) {
      const nonce = await this.getNonce();
      const bodyString = JSON.stringify(payload);
      // Hash the body that is ACTUALLY SENT.
      //
      // A GET or DELETE carries no body, so the node hashes the empty body
      // it received. Hashing `bodyString` for those methods commits the
      // signature to a hash the node will never reproduce, and every
      // charter call on a bodiless method fails to verify.
      const sendsBody = method === 'POST' || method === 'PUT';
      const hashedBody = hashBody(sendsBody ? bodyString : '');

      const headers = {
        'tx-sender': this.sender,
        'tx-origin': this.sender,
        'tx-nonce': nonce,
        'tx-protocol': '2',
        'currency-type': this.currencyType,
        'tx-driver': this.txDriver,
        'hypc-program': '',
        'Content-Type': 'application/json',
        Accept: 'application/json',
        [CHARTER_HEADER]: encodeCharterHeader(this.charter),
      };

      for (const [k, v] of Object.entries(extraHeaders)) {
        if (!headers[k]) headers[k] = v;
      }

      // The holder attestation signs a context derived from values both the
      // client and the node know independently.
      const holderSig = signHolderAttestation(this.delegateeKey, {
        method,
        uriPath,
        bodyHash: hashedBody,
        nonce,
        charterId: this.charter.claims.delegationId,
      });
      headers[HOLDER_HEADER] = holderSig;

      const signedHeaders = buildSignedHeaders(headers, hashedBody);
      const message = buildProtocol2Message({ method, uriPath, signedHeaders });
      headers['tx-signature'] = this.signProtocolMessage(message);

      const res = await this.#fetch(url, {
        method,
        headers,
        body: sendsBody ? bodyString : undefined,
      });

      const text = await res.text();
      if (res.ok) {
        let data;
        try { data = text ? JSON.parse(text) : null; } catch { data = text; }
        return { status: res.status, data, raw: res };
      }

      if (res.status === 402) {
        const error = new Error(`node requires payment: ${text}`);
        error.status = 402;
        error.costData = text;
        throw error;
      }
      if ((res.status === 400 || res.status === 401) && text.toLowerCase().includes('nonce') && attempt === 0) {
        lastError = new Error(`stale nonce: ${text}`);
        continue;
      }
      const error = new Error(`node call failed: ${res.status} ${text}`);
      error.status = res.status;
      error.body = text;
      throw error;
    }
    throw lastError ?? new Error('node call failed');
  }

  /**
   * Protocol V2 signature hook. The reference client signs with a secp256k1
   * operator wallet; a caller can override this to use a different scheme.
   */
  signProtocolMessage(message) {
    if (typeof this._signer === 'function') return this._signer(message);
    throw new Error('CharterClient has no Protocol V2 signer; call useSigner(fn)');
  }

  /** Install the Protocol V2 message signer (EIP-191 personal_sign). */
  useSigner(fn) {
    this._signer = fn;
    return this;
  }

  async #fetch(url, init) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Build a Charter-aware client from the reference client's pieces.
 * Convenience for callers that already have a secp256k1 signer.
 */
export function createCharterClient({ node, delegateeKey, charter, signer, sender, currencyType, txDriver }) {
  const client = new CharterClient({ node, delegateeKey, charter, sender, currencyType, txDriver });
  if (signer) client.useSigner(signer);
  return client;
}

export { bodyHash, crypto };
