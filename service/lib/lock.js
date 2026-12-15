/**
 * Single-instance guard for the Charter service.
 *
 * Why this exists
 * ---------------
 * The service holds the issuer private key and mints delegatee keys. Two
 * instances sharing one data directory is not "the same service twice" - it
 * is two different authority planes over one set of files, and the operator
 * has no way to tell which one is answering.
 *
 * It is not a hypothetical. During the build of this product, two orphan
 * instances were found running on ports 4521 and 4522 while the real one
 * held 4520. The orphans were launched by a background-process manager that
 * could not bind the port it wanted, and they sat there holding an OLD
 * issuer key and an OLD copy of the policy code - invisible to every check,
 * because every check talked to 4520.
 *
 * A crash on EADDRINUSE is not a fix. The Node stack trace does not tell an
 * operator that another instance exists, so the next launch fails the same
 * way and the next orphan appears. This lock makes the second instance say
 * what is actually wrong, in words.
 */
import fs from 'node:fs';
import path from 'node:path';

/**
 * Is a process id still alive?
 *
 * `process.kill(pid, 0)` sends no signal - it only performs the permission
 * and existence checks. On Windows it throws ESRCH when the process is gone
 * and EPERM when it exists but belongs to another user, so a failure is
 * only treated as "dead" when the error says so.
 */
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

/**
 * Acquire the lock for a data directory.
 *
 * Returns `{ ok: true, release }` when this process now owns the store, or
 * `{ ok: false, holder }` when a live instance already owns it. A lock
 * whose process is gone is stale and is taken over - otherwise a crash
 * would leave the service permanently unable to start.
 */
export function acquireStoreLock(dataDir, { port, issuerDid }) {
  const lockPath = path.join(dataDir, 'service.lock.json');

  const read = () => {
    try {
      return JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    } catch {
      return null;
    }
  };

  const existing = read();
  if (existing && existing.pid !== process.pid && pidAlive(existing.pid)) {
    return {
      ok: false,
      holder: existing,
      reason:
        `another Charter service already owns this data directory ` +
        `(pid ${existing.pid}, port ${existing.port}, issuer ${existing.issuerDid}). ` +
        `Stop it first, or point this one at a different directory.`,
    };
  }

  const payload = {
    pid: process.pid,
    port,
    issuerDid,
    startedAt: new Date().toISOString(),
  };

  const write = () => {
    fs.mkdirSync(dataDir, { recursive: true });
    // Write-then-rename so a reader never sees a half-written lock.
    const tmp = `${lockPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, lockPath);
  };

  write();

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      // Only remove the lock if it is still ours.
      const current = read();
      if (!current || current.pid === process.pid) fs.rmSync(lockPath, { force: true });
    } catch {
      /* the lock is best-effort; never block shutdown on it */
    }
  };

  return { ok: true, holder: payload, release };
}

/**
 * Describe the current holder of a store lock, for diagnostics.
 */
export function describeStoreLock(dataDir) {
  try {
    const holder = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'service.lock.json'), 'utf8'),
    );
    return { ...holder, alive: pidAlive(holder.pid) };
  } catch {
    return null;
  }
}
