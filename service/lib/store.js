/**
 * File-backed store for the Charter service.
 *
 * Deliberately tiny and dependency-free: three JSON/JSONL files under the
 * project's `data/` directory. Everything is written with an atomic
 * write-then-rename so a crash mid-write cannot leave a half-written file
 * that the loader then refuses to parse.
 *
 * The issuer's private key is stored here too, because a service that
 * cannot re-issue after a restart is not a service. It is written with
 * owner-only ACLs on Windows and is excluded from git. Phase 1 replaces
 * this with an OS keychain / Midnight-hosted issuer.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { generateKeyPair } from '../../src/keys.js';
import { charterId } from '../../src/charter.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = process.env.CHARTER_DATA_DIR || path.resolve(HERE, '..', '..', 'data');

const CHARTERS_FILE = path.join(DATA_DIR, 'charters.json');
const REVOCATIONS_FILE = path.join(DATA_DIR, 'revocations.json');
const AUDIT_FILE = path.join(DATA_DIR, 'audit.jsonl');
const ISSUER_KEY_FILE = path.join(DATA_DIR, 'issuer.key');
const DELEGATEES_FILE = path.join(DATA_DIR, 'delegatees.json');

/**
 * Restrict a file to the current user.
 *
 * Windows gets an explicit ACL; POSIX gets mode 0600. Best effort: if the
 * platform tool is missing the file is still gitignored, so the failure mode
 * is "key readable by other local users", not "key leaked in git".
 */
function restrictToOwner(file) {
  try {
    if (process.platform === 'win32') {
      execFileSync(
        'icacls',
        [file, '/inheritance:r', '/grant:r', `${process.env.USERNAME || ''}:(F)`],
        { stdio: 'ignore' },
      );
    } else {
      fs.chmodSync(file, 0o600);
    }
  } catch { /* best effort */ }
}

/** Write a file atomically: temp file in the same directory, then rename. */
function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

function readJson(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    if (!raw.trim()) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    // A corrupt store is worse than an empty one: keep the bad file for
    // forensics and start clean rather than crashing the service.
    const quarantine = `${file}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(file, quarantine);
      console.error(`[charter] ${path.basename(file)} was unreadable; moved to ${path.basename(quarantine)}`);
    } catch { /* best effort */ }
    return fallback;
  }
}

function writeJson(file, value) {
  writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

/* ------------------------------------------------------------------ charters */

/** @returns {Array<object>} every issued charter record, newest last. */
export function listCharters() {
  const rows = readJson(CHARTERS_FILE, []);
  return Array.isArray(rows) ? rows : [];
}

/**
 * Find a charter by ANY of the identifiers the API advertises.
 *
 * The summary of every charter exposes three names, and the operator ledger
 * displays the short one:
 *
 *   delegationId  the uuid, e.g.  097d0099-526e-4e76-9b79-de57b857f545
 *   shortId       the first 8    e.g.  097d0099
 *   id            the claims digest (a 64-char hex hash)
 *
 * All three name the same charter, so all three must resolve. Matching only
 * the delegationId - as this did - meant that copying the identifier an
 * operator can actually see out of the ledger produced `not_found` from every
 * endpoint.
 *
 * @param {string} id a delegationId, shortId or claims digest
 */
export function findCharter(id) {
  if (typeof id !== 'string' || id === '') return null;
  const needle = id.trim();
  const rows = listCharters();
  // Exact delegationId first - it is unambiguous and the common case.
  const byDelegation = rows.find((r) => r.charter?.claims?.delegationId === needle);
  if (byDelegation) return byDelegation;
  // Then the short id, which is a prefix of the delegationId.
  const byShort = rows.find((r) => {
    const did = r.charter?.claims?.delegationId;
    return typeof did === 'string' && did.slice(0, 8) === needle;
  });
  if (byShort) return byShort;
  // Then the claims digest.
  return (
    rows.find((r) => {
      const claims = r.charter?.claims;
      if (!claims) return false;
      try {
        return charterId(r.charter) === needle;
      } catch {
        return false;
      }
    }) ?? null
  );
}

/**
 * Insert or replace a charter record.
 * The record is keyed by delegationId so a re-issue of the same id replaces
 * rather than duplicates.
 */
export function putCharter(record) {
  const rows = listCharters();
  const idx = rows.findIndex((r) => r.charter?.claims?.delegationId === record.charter?.claims?.delegationId);
  if (idx >= 0) rows[idx] = record;
  else rows.push(record);
  writeJson(CHARTERS_FILE, rows);
  return record;
}

export function removeCharter(delegationId) {
  const rows = listCharters();
  const kept = rows.filter((r) => r.charter?.claims?.delegationId !== delegationId);
  writeJson(CHARTERS_FILE, kept);
  return rows.length - kept.length;
}

/* --------------------------------------------------------------- revocations */

/** @returns {Array<object>} revocation records. */
export function listRevocations() {
  const rows = readJson(REVOCATIONS_FILE, []);
  return Array.isArray(rows) ? rows : [];
}

export function putRevocation(record) {
  const rows = listRevocations();
  const idx = rows.findIndex((r) => r.record?.delegationId === record.record?.delegationId);
  if (idx >= 0) rows[idx] = record;
  else rows.push(record);
  writeJson(REVOCATIONS_FILE, rows);
  return record;
}

/** A revocation set in the shape `verifyCharter` expects. */
export function revocationSet() {
  const map = new Map();
  for (const r of listRevocations()) {
    if (r.record?.delegationId) map.set(r.record.delegationId, r.record);
  }
  return map;
}

/* --------------------------------------------------------------------- audit */

/**
 * Append one audit row. The log is append-only JSONL: one JSON object per
 * line, so a partially written final line never invalidates the rows above
 * it.
 */
export function audit(event) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const row = { at: new Date().toISOString(), ...event };
  fs.appendFileSync(AUDIT_FILE, `${JSON.stringify(row)}\n`);
  return row;
}

export function listAudit(limit = 200) {
  let raw = '';
  try {
    raw = fs.readFileSync(AUDIT_FILE, 'utf8');
  } catch {
    return [];
  }
  const rows = [];
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      rows.push(JSON.parse(t));
    } catch {
      // A truncated final line is expected after a crash; skip it.
    }
  }
  return rows.slice(-limit).reverse();
}

/* ---------------------------------------------------------------- issuer key */

/**
 * The service's issuer key.
 *
 * Written once on first use, then reused. On Windows the ACL is restricted
 * to the current user; on POSIX the file is chmod 0600.
 *
 * The private key is ALWAYS returned as a 32-byte Buffer. The file holds it
 * base64url-encoded because JSON has no binary type, and returning the
 * decoded string by mistake would make `sign()` build a DER blob from the
 * base64 CHARACTERS rather than the key bytes — producing a valid-looking
 * signature that no public key can verify. That bug shipped once and was
 * caught by the service smoke test, not by the unit tests, because the unit
 * tests never reload a key from disk.
 */
export function loadIssuerKey() {
  fs.mkdirSync(DATA_DIR, { recursive: true });

  if (fs.existsSync(ISSUER_KEY_FILE)) {
    const raw = fs.readFileSync(ISSUER_KEY_FILE, 'utf8').trim();
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    if (parsed?.privateKey && parsed?.did) {
      const privateKey = Buffer.from(parsed.privateKey, 'base64url');
      const publicKey = parsed.publicKey
        ? Buffer.from(parsed.publicKey, 'base64url')
        : Buffer.from(parsed.did.split(':').pop(), 'base64');
      if (privateKey.length === 32) {
        return { privateKey, publicKey, did: parsed.did };
      }
      console.error('[charter] stored issuer key is malformed; generating a new one');
    }
  }

  const kp = generateKeyPair();
  const payload = JSON.stringify({
    privateKey: kp.privateKey.toString('base64url'),
    publicKey: kp.publicKey.toString('base64url'),
    did: kp.did,
    createdAt: new Date().toISOString(),
  });
  writeAtomic(ISSUER_KEY_FILE, payload);
  restrictToOwner(ISSUER_KEY_FILE);
  return {
    privateKey: Buffer.from(kp.privateKey),
    publicKey: Buffer.from(kp.publicKey),
    did: kp.did,
  };
}

export function issuerKeyPath() {
  return ISSUER_KEY_FILE;
}

/* ------------------------------------------------------------ delegatee keys */

/**
 * Delegatee private keys the service minted.
 *
 * Delegation has a rule the issuer key alone cannot satisfy: a child
 * charter must be signed by the PARENT's delegatee, because the delegatee
 * is the party that holds the authority and passes it on. That is the whole
 * point of the chain — the child says "the holder of the parent says I may
 * do this, within less than they could".
 *
 * So the service keeps the private keys for delegatees it created. A
 * delegatee whose key the service did NOT mint cannot be delegated to by
 * the service: the request must carry that delegatee's own private key, and
 * the service signs with it, exactly as a real holder would.
 */
export function saveDelegateeKey(did, privateKeyB64) {
  const rows = readJson(DELEGATEES_FILE, {});
  rows[did] = { privateKey: privateKeyB64, createdAt: new Date().toISOString() };
  writeJson(DELEGATEES_FILE, rows);
  restrictToOwner(DELEGATEES_FILE);
  return true;
}

/** @returns {Buffer|null} the 32-byte seed for a service-minted delegatee. */
export function findDelegateeKey(did) {
  const rows = readJson(DELEGATEES_FILE, {});
  const rec = rows?.[did];
  if (!rec?.privateKey) return null;
  const buf = Buffer.from(rec.privateKey, 'base64url');
  return buf.length === 32 ? buf : null;
}

export function dataDir() {
  return DATA_DIR;
}
