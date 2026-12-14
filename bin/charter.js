#!/usr/bin/env node
/**
 * charter — issue, inspect and verify delegation receipts.
 *
 *   charter issue   --scope <pattern> [--scope <pattern> ...] --delegatee <did>
 *                    [--principal <did>] [--max-spend 5000 --currency USDC]
 *                    [--max-calls 10] [--ttl 3600] [--instructions "..."]
 *                    [--out charter.json]
 *
 *   charter verify  --file charter.json [--revoked revoked.json]
 *
 *   charter scope   --file charter.json --resource <uri> [--method POST]
 *
 *   charter revoke  --file charter.json --out revoked.json [--reason "..."]
 *
 *   charter demo    — runs the full issue -> delegate -> call -> refuse loop
 *                    against an in-process mock node.
 *
 * The issuer key is read from CHARTER_ISSUER_KEY (base64url Ed25519 seed) or
 * generated and printed. Keys are never written to disk by this tool.
 */

import fs from 'node:fs';
import process from 'node:process';
import {
  applyRevocation,
  checkScope,
  issueCharter,
  revokeCharter,
  verifyCharter,
} from '../src/charter.js';
import { generateKeyPair } from '../src/keys.js';

function parseArgs(argv) {
  const args = { scope: [], _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--scope') args.scope.push(argv[++i]);
    else if (a === '--delegatee') args.delegatee = argv[++i];
    else if (a === '--principal') args.principal = argv[++i];
    else if (a === '--max-spend') args.maxSpend = Number(argv[++i]);
    else if (a === '--currency') args.currency = argv[++i];
    else if (a === '--max-calls') args.maxCalls = Number(argv[++i]);
    else if (a === '--ttl') args.ttl = Number(argv[++i]);
    else if (a === '--instructions') args.instructions = argv[++i];
    else if (a === '--file') args.file = argv[++i];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--revoked') args.revoked = argv[++i];
    else if (a === '--resource') args.resource = argv[++i];
    else if (a === '--method') args.method = argv[++i];
    else if (a === '--reason') args.reason = argv[++i];
    else if (a === '--issuer-key') args.issuerKey = argv[++i];
    else args._.push(a);
  }
  return args;
}

function loadKey(args) {
  const raw = args.issuerKey ?? process.env.CHARTER_ISSUER_KEY;
  if (!raw) return null;
  const seed = Buffer.from(raw, 'base64url');
  if (seed.length !== 32) throw new Error('issuer key must be a 32-byte Ed25519 seed, base64url encoded');
  return seed;
}

function readJson(path) {
  return JSON.parse(fs.readFileSync(path, 'utf8'));
}

function writeJson(path, value) {
  fs.writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
}

function fail(message, detail) {
  process.stderr.write(`charter: ${message}\n`);
  if (detail) process.stderr.write(`${JSON.stringify(detail, null, 2)}\n`);
  process.exit(1);
}

const USAGE = `charter — issue, inspect and verify delegation receipts.

  charter issue   --scope <pattern> [--scope <pattern> ...] --delegatee <did>
                   [--principal <did>] [--max-spend 5000 --currency USDC]
                   [--max-calls 10] [--ttl 3600] [--instructions "..."]
                   [--out charter.json]

  charter verify  --file charter.json [--revoked revoked.json]

  charter scope   --file charter.json --resource <uri> [--method POST]

  charter revoke  --file charter.json --out revoked.json [--reason "..."]

  charter demo    — runs the full issue -> delegate -> call -> refuse loop
                   against an in-process mock node.

The issuer key is read from CHARTER_ISSUER_KEY (base64url Ed25519 seed) or
generated and printed. Keys are never written to disk by this tool.`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0];

  if (!command || command === '--help' || command === '-h' || command === 'help') {
    process.stdout.write(`${USAGE}\n`);
    return;
  }

  switch (command) {
    case 'issue': {
      if (args.scope.length === 0) fail('issue requires at least one --scope');
      if (!args.delegatee) fail('issue requires --delegatee <did>');

      const seed = loadKey(args);
      let issuerPrivateKey = seed;
      let issuerDid = null;
      let generated = null;
      if (!issuerPrivateKey) {
        generated = generateKeyPair();
        issuerPrivateKey = generated.privateKey;
        issuerDid = generated.did;
      }

      const principalDid = args.principal ?? issuerDid ?? generated?.did;
      const boundaries = {};
      if (args.maxSpend !== undefined) boundaries.maxSpend = { amount: args.maxSpend, currency: args.currency ?? 'USDC' };
      if (args.maxCalls !== undefined) boundaries.maxCalls = args.maxCalls;

      const charter = issueCharter({
        issuerPrivateKey,
        issuerDid: issuerDid ?? undefined,
        principalDid,
        delegateeDid: args.delegatee,
        scope: args.scope,
        boundaries,
        instructions: args.instructions ?? null,
        ttlSeconds: args.ttl ?? 3600,
      });

      if (args.out) {
        writeJson(args.out, charter);
        process.stdout.write(`wrote ${args.out}\n`);
      } else {
        process.stdout.write(JSON.stringify(charter, null, 2) + '\n');
      }
      if (generated) {
        process.stdout.write(`\n# generated issuer key (store it, it is not saved):\n# issuer_did: ${generated.did}\n# issuer_key: ${generated.privateKey.toString('base64url')}\n`);
      }
      break;
    }

    case 'verify': {
      if (!args.file) fail('verify requires --file');
      const charter = readJson(args.file);
      const revoked = args.revoked ? readJson(args.revoked) : null;
      try {
        const res = verifyCharter(charter, { revoked });
        process.stdout.write(JSON.stringify({
          valid: true,
          delegationId: res.delegationId,
          issuer: res.issuerDid,
          principal: res.claims.principal.did,
          delegatee: res.claims.delegatee.did,
          scope: res.claims.scope,
          boundaries: res.claims.boundaries,
          expiresAt: res.claims.expiresAt,
          chain: res.chain,
        }, null, 2) + '\n');
      } catch (err) {
        fail(`charter is not valid: ${err.message}`, err.detail ?? { code: err.code });
      }
      break;
    }

    case 'scope': {
      if (!args.file) fail('scope requires --file');
      if (!args.resource) fail('scope requires --resource');
      const charter = readJson(args.file);
      try {
        const res = checkScope(charter, { resourceUri: args.resource, method: args.method ?? null });
        process.stdout.write(JSON.stringify({ allowed: true, matchedScope: res.matchedScope }, null, 2) + '\n');
      } catch (err) {
        fail(`call is not authorised: ${err.message}`, err.detail ?? { code: err.code });
      }
      break;
    }

    case 'revoke': {
      if (!args.file) fail('revoke requires --file');
      const charter = readJson(args.file);
      const seed = loadKey(args);
      if (!seed) fail('revoke requires --issuer-key or CHARTER_ISSUER_KEY');
      const revocation = revokeCharter(charter, seed, charter.signature.kid, args.reason ?? 'revoked');
      const record = { ...revocation.record, signature: revocation.signature };
      if (args.out) {
        writeJson(args.out, record);
        process.stdout.write(`wrote ${args.out}\n`);
      } else {
        process.stdout.write(JSON.stringify(record, null, 2) + '\n');
      }
      break;
    }

    case 'demo': {
      const { runDemo } = await import('../examples/demo.js');
      await runDemo();
      break;
    }

    default:
      process.stdout.write(`${USAGE}\n`);
      fail(`unknown command: ${command}`);
  }
}

main().catch((err) => {
  process.stderr.write(`charter: ${err.message}\n`);
  if (err.detail) process.stderr.write(`${JSON.stringify(err.detail, null, 2)}\n`);
  process.exit(1);
});
