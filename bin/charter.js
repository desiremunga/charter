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
 *   charter scope   --file charter.json --resource <uri> [--method POST] [--cost 10] [--currency USDC] [--cost 10]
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
  verifySignature,
} from '../src/charter.js';
import { didFromPrivateKey, generateKeyPair } from '../src/keys.js';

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
    else if (a === '--cost') args.cost = Number(argv[++i]);
    else if (a === '--reason') args.reason = argv[++i];
    else if (a === '--issuer-key') args.issuerKey = argv[++i];
    else args._.push(a);
  }
  return args;
}

function loadKey(args) {
  const raw = args.issuerKey ?? process.env.CHARTER_ISSUER_KEY;
  if (!raw) return null;
  const trimmed = String(raw).trim();
  // base64url decoding in Node is lenient: it skips characters it does not
  // recognise, so a mangled key can still decode to 32 bytes and be used.
  // Reject anything that is not strict base64url before decoding.
  if (!/^[A-Za-z0-9_-]+$/.test(trimmed)) {
    throw new Error('issuer key must be base64url encoded (A-Z a-z 0-9 - _)');
  }
  const seed = Buffer.from(trimmed, 'base64url');
  if (seed.length !== 32) throw new Error('issuer key must be a 32-byte Ed25519 seed, base64url encoded');
  return seed;
}

/**
 * Build a revocation SET from a revocation file.
 *
 * The file may hold one revocation, or a list of them, in the
 * `{record, signature}` shape that applyRevocation consumes.
 */
function buildRevocationSet(path, charter) {
  const raw = readJson(path);
  const entries = Array.isArray(raw) ? raw : [raw];
  const set = new Map();
  for (const entry of entries) {
    // A bare record with no signature cannot be verified, so it is not a
    // revocation - it is ignored rather than silently treated as one.
    if (!entry?.record || !entry?.signature) continue;
    applyRevocation(entry, set, charter);
  }
  return set;
}

function readJson(path) {
  return JSON.parse(fs.readFileSync(path, 'utf8'));
}

function writeJson(path, value) {
  fs.writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
}

function fail(message, detail, code = null) {
  process.stderr.write(`charter: ${message}\n`);
  // The error CODE is part of the answer: a caller scripting the CLI has
  // to be able to tell "the call is out of scope" from "the cost is
  // unknown" without parsing prose.
  const body = { ...(detail && typeof detail === 'object' ? detail : {}), ...(code ? { code } : {}) };
  if (Object.keys(body).length) process.stderr.write(`${JSON.stringify(body, null, 2)}\n`);
  process.exit(1);
}

const USAGE = `charter — issue, inspect and verify delegation receipts.

  charter issue   --scope <pattern> [--scope <pattern> ...] --delegatee <did>
                   [--principal <did>] [--max-spend 5000 --currency USDC]
                   [--max-calls 10] [--ttl 3600] [--instructions "..."]
                   [--out charter.json]

  charter verify  --file charter.json [--revoked revoked.json]

  charter scope   --file charter.json --resource <uri> [--method POST] [--cost 10]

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
      } else {
        // A supplied seed still has an identity. Derive it, so --issuer-key
        // is usable: without this the issuer DID was left null and the
        // documented flag could never issue anything.
        issuerDid = didFromPrivateKey(issuerPrivateKey);
      }

      // The issuer is the principal unless the caller names another one.
      const principalDid = args.principal ?? issuerDid ?? generated?.did;
      if (!principalDid) fail('issue requires --principal <did>');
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
        // The key goes to STDERR, not stdout.
        //
        // stdout is the charter: it is redirected into files and piped into
        // other tools, so a private key on stdout both leaks into logs and
        // makes the output unparseable as JSON.
        process.stderr.write(
          `\n# generated issuer key (store it, it is not saved):\n` +
          `# issuer_did: ${generated.did}\n` +
          `# issuer_key: ${generated.privateKey.toString('base64url')}\n`,
        );
      }
      break;
    }

    case 'verify': {
      if (!args.file) fail('verify requires --file');
      const charter = readJson(args.file);
      // The revocation file must be turned into a revocation SET.
      //
      // Passing the raw JSON object straight through made verifyCharter
      // look for a `.has` method, find none, and treat the charter as
      // live - so a revoked charter verified as valid.
      let revoked = null;
      if (args.revoked) {
        try {
          revoked = buildRevocationSet(args.revoked, charter);
        } catch (err) {
          fail(`the revocation file could not be applied: ${err.message}`, err.detail ?? { code: err.code });
        }
      }
      try {
        const res = verifyCharter(charter, { revoked });
        process.stdout.write(JSON.stringify({
          valid: true,
          revoked: revoked?.has?.(res.delegationId) ?? false,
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
        fail(`charter is not valid: ${err.message}`, err.detail ?? null, err.code);
      }
      break;
    }

    case 'scope': {
      if (!args.file) fail('scope requires --file');
      if (!args.resource) fail('scope requires --resource');
      const charter = readJson(args.file);
      try {
        // A charter with a spend limit cannot be evaluated without the
        // cost of the call, so --cost states it.
        //
        // The currency of that cost matters too: a cap of "100 USDC" that
        // can be spent as 100 EUR is not a cap. --currency states it. If
        // the operator does not say, the CLI falls back to the currency of
        // the charter's OWN cap - there is no other cap being checked - and
        // SAYS SO in the output, so the assumption is never silent.
        const boundaries = charter?.claims?.boundaries ?? {};
        const cap = boundaries.maxSpend ?? boundaries.dailySpend ?? null;
        const assumed = !args.currency && cap?.currency ? cap.currency : null;
        const costCurrency = args.currency ?? assumed;
        const res = checkScope(charter, {
          resourceUri: args.resource,
          method: args.method ?? null,
          cost: Number.isFinite(args.cost) ? args.cost : null,
          costCurrency,
        });
        const out = { allowed: true, matchedScope: res.matchedScope };
        if (assumed) out.costCurrencyAssumed = assumed;
        process.stdout.write(JSON.stringify(out, null, 2) + '\n');
      } catch (err) {
        fail(`call is not authorised: ${err.message}`, err.detail ?? null, err.code);
      }
      break;
    }

    case 'revoke': {
      if (!args.file) fail('revoke requires --file');
      const charter = readJson(args.file);
      const seed = loadKey(args);
      if (!seed) fail('revoke requires --issuer-key or CHARTER_ISSUER_KEY');

      // The kid must come from the key that ACTUALLY signs, not from the
      // charter. Passing the charter's kid meant a delegatee revoking with
      // its own key produced a record whose signature.kid named the ISSUER
      // - a signature that could not verify against the key that made it.
      const revocation = revokeCharter(charter, seed, null, args.reason ?? 'revoked');

      // The written shape is `{record, signature}`, which is exactly what
      // applyRevocation consumes. The old flat shape merged the signature
      // into the record, so the file could not be applied.
      const document = { record: revocation.record, signature: revocation.signature };

      // Self-check: refuse to write a revocation that does not apply.
      try {
        applyRevocation(document, new Map(), charter);
      } catch (err) {
        fail(`this key is not entitled to revoke this charter: ${err.message}`, err.detail ?? { code: err.code });
      }

      if (args.out) {
        writeJson(args.out, document);
        process.stdout.write(`wrote ${args.out}\n`);
      } else {
        process.stdout.write(JSON.stringify(document, null, 2) + '\n');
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
