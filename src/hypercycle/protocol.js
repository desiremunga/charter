/**
 * AIM Protocol V2 message construction.
 *
 * Vendored from the HyperMail node implementation so that Charter is a
 * standalone package, with one deliberate addition: `buildSignedHeaders`
 * treats the Charter headers as ordinary `tx-` headers, so they are signed
 * automatically. No change to the protocol is needed for a Charter to be
 * committed to by the caller's signature.
 *
 * Wire format:
 *   body        = JSON.stringify(payload)
 *   hashedBody  = sha256(body) as lowercase hex
 *   signedHdrs  = every `tx-*` header (except tx-signature/tx-id/tx-value)
 *                 plus currency-type, sorted by key, rendered "key: value",
 *                 joined by "\n", with "\nhash-body: {hashedBody}" appended
 *   message     = "AIM ProtocolV2 Signature:\n{method}\n{uriPath}\n{signedHdrs}"
 *   tx-signature = EIP-191 personal_sign of that message
 */

import crypto from 'node:crypto';

export const DEFAULT_CURRENCY = 'USDC';
export const DEFAULT_TX_DRIVER = 'ethereum';

/** Build the signed-headers string exactly as the node expects it. */
export function buildSignedHeaders(headers, hashedBody) {
  const excluded = ['tx-signature', 'tx-id', 'tx-value'];
  const keys = Object.keys(headers).filter(
    (k) => (k.startsWith('tx-') || k === 'currency-type') && !excluded.includes(k),
    // UTF-16 code unit order, NOT localeCompare.
    //
    // localeCompare is locale/ICU dependent, so two nodes under different
    // locales can compute different signed-header strings for the same
    // request. Default Array#sort compares UTF-16 code units, which is
    // what the wire format specifies and what the node does.
  ).sort();
  let out = keys.map((k) => `${k}: ${headers[k]}`).join('\n');
  if (hashedBody) out += `\nhash-body: ${hashedBody}`;
  return out;
}

/** The exact string that gets signed. */
export function buildProtocol2Message({ method, uriPath, signedHeaders }) {
  return `AIM ProtocolV2 Signature:\n${method}\n${uriPath}\n${signedHeaders}`;
}

/** sha256 of the body, lowercase hex. */
export function hashBody(bodyString) {
  return crypto.createHash('sha256').update(bodyString, 'utf8').digest('hex');
}

/** Normalise a node reference into a base URL. */
export function nodeBaseUrl(node) {
  if (typeof node === 'string') {
    if (/^https?:\/\//i.test(node)) return node.replace(/\/+$/, '');
    return `http://${node}`;
  }
  if (node.baseUrl) return String(node.baseUrl).replace(/\/+$/, '');
  if (node.url && /^https?:\/\//i.test(node.url)) return String(node.url).replace(/\/+$/, '');
  const host = node.apiHost ?? node.host ?? node.hostname ?? '127.0.0.1';
  const port = node.apiPort ?? node.port ?? '8000';
  const scheme = node.scheme ?? 'http';
  return `${scheme}://${host}:${port}`;
}
