/**
 * HyperCycle integration for Charter.
 *
 *   transport.js  Charter headers, holder attestation, scope URIs
 *   protocol.js   AIM Protocol V2 message construction
 *   guard.js      node-side enforcement + budget ledger
 *   client.js     Charter-aware AIM client
 *   secp256k1.js  EIP-191 signing (vendored, for the Protocol V2 leg)
 *   keccak.js     Keccak-256 (vendored, for Ethereum address derivation)
 */

export {
  CHARTER_HEADER,
  HOLDER_HEADER,
  aimResourceUri,
  bodyHash,
  decodeCharterHeader,
  encodeCharterHeader,
  holderContext,
  signHolderAttestation,
  verifyHolderAttestation,
} from './transport.js';

export {
  DEFAULT_CURRENCY,
  DEFAULT_TX_DRIVER,
  buildProtocol2Message,
  buildSignedHeaders,
  hashBody,
  nodeBaseUrl,
} from './protocol.js';

export {
  BudgetLedger,
  createCharterGuard,
  enforceCharter,
  normaliseHeaders,
} from './guard.js';

export { CharterClient, createCharterClient } from './client.js';
