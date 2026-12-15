#!/usr/bin/env node
/**
 * Charter service watchdog.
 *
 * The logon task ("Charter API") starts the service once per logon. If the
 * process dies afterwards - a crash, an OOM kill, a stray `taskkill` - the
 * Mosaic add-on's tab and the MCP server are dead until the next logon, and
 * the add-on reports "cannot reach the service" for no visible reason. This
 * closes that gap: it checks on a short interval and brings the service
 * back if it is not answering.
 *
 * It distinguishes failure modes that need OPPOSITE responses:
 *
 *   - the port is CLOSED            -> the process is gone. Start it.
 *   - the port is OPEN but unhealthy -> the process is alive but wedged.
 *     Starting a second copy would be refused by the store lock AND would
 *     hide the problem, so the watchdog instead terminates the wedged
 *     process - after checking that the pid really IS our server, using the
 *     store lock, which records the owning pid - and starts a fresh one.
 *   - the port is OPEN and healthy   -> do nothing.
 *
 * It never kills a process it cannot positively identify as ours. If the
 * lock is missing or names a pid that does not own the port, it reports and
 * stops. A watchdog that kills "whatever is on the port" is a liability.
 *
 * Usage:
 *   node scripts/charter-watchdog.mjs            check, and restart if needed
 *   node scripts/charter-watchdog.mjs --status   report only, never restart
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DATA_DIR = path.join(ROOT, 'data');
const LOCK_PATH = path.join(DATA_DIR, 'service.lock.json');
const VBS_PATH = path.join(HERE, 'charter-service.vbs');
const WSCRIPT = 'C:\\WINDOWS\\System32\\wscript.exe';

const PORT = Number(process.env.CHARTER_PORT || 4520);
const HOST = '127.0.0.1';
const STATUS_ONLY = process.argv.includes('--status');

function log(line) {
  const stamp = new Date().toISOString();
  console.log(`${stamp}  ${line}`);
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.appendFileSync(path.join(DATA_DIR, 'watchdog.log'), `${stamp}  ${line}\n`);
  } catch { /* logging must never break the watchdog */ }
}

/** The port answers at all. */
function portOpen(timeoutMs = 1500) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: HOST, port: PORT });
    const done = (v) => { socket.destroy(); resolve(v); };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

/** The service answers AND says it is healthy. */
async function healthy() {
  try {
    const r = await fetch(`http://${HOST}:${PORT}/api/health`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return { ok: false, error: `HTTP ${r.status}` };
    const j = await r.json();
    return j.ok === true
      ? { ok: true, service: j.service, version: j.version, issuerDid: j.inventory?.issuerDid }
      : { ok: false, error: 'health payload reported not ok' };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/** The pid that owns the listening socket, or null. */
function portOwnerPid() {
  try {
    const out = execFileSync('netstat.exe', ['-ano'], { encoding: 'utf8' });
    const re = new RegExp(`^\\s*TCP\\s+127\\.0\\.0\\.1:${PORT}\\s+.*LISTENING\\s+(\\d+)\\s*$`);
    for (const line of out.split('\n')) {
      const m = line.match(re);
      if (m) return Number(m[1]);
    }
  } catch { /* fall through */ }
  return null;
}

/** The pid the store lock says owns the data directory. */
function lockHolderPid() {
  try {
    const lock = JSON.parse(fs.readFileSync(LOCK_PATH, 'utf8'));
    return Number.isInteger(lock.pid) ? lock.pid : null;
  } catch {
    return null;
  }
}

function startViaLauncher() {
  execFileSync(WSCRIPT, [VBS_PATH], { stdio: 'ignore' });
  log(`started the service through ${WSCRIPT}`);
}

async function waitForHealth() {
  for (let i = 0; i < 20; i += 1) {
    await new Promise((r) => setTimeout(r, 1500));
    const after = await healthy();
    if (after.ok) {
      log(`service is back: ${after.service} v${after.version}`);
      return true;
    }
  }
  log('the service did not come back - check data\\service.log');
  return false;
}

async function main() {
  const h = await healthy();
  const open = await portOpen();
  const owner = portOwnerPid();
  const locked = lockHolderPid();

  log(`probe: health=${h.ok ? 'ok' : `fail(${h.error})`} port=${open ? 'open' : 'closed'} ownerPid=${owner ?? 'none'} lockPid=${locked ?? 'none'}`);

  if (h.ok) {
    log(`service is healthy (${h.service} v${h.version}) - nothing to do`);
    return 0;
  }

  if (STATUS_ONLY) {
    log('--status: not healthy, but status-only mode means no restart');
    return 1;
  }

  if (!open) {
    log('port is closed - the process is gone. Starting it.');
    startViaLauncher();
    return (await waitForHealth()) ? 0 : 1;
  }

  // The port is OPEN but the service is not healthy: it is wedged.
  //
  // Only kill it when the store lock and the socket agree on the same pid.
  // If they disagree, something else has the port and we must not touch it.
  if (owner && locked && owner === locked) {
    log(`port ${PORT} is held by our wedged service (pid ${owner}) - terminating it`);
    try {
      execFileSync('taskkill.exe', ['/F', '/PID', String(owner)], { stdio: 'ignore' });
    } catch (e) {
      log(`could not terminate pid ${owner}: ${e.message}`);
      return 1;
    }
    await new Promise((r) => setTimeout(r, 2000));
    log('starting a fresh instance');
    startViaLauncher();
    return (await waitForHealth()) ? 0 : 1;
  }

  log(
    `port ${PORT} is open but the lock does not identify our service ` +
    `(ownerPid=${owner ?? 'none'}, lockPid=${locked ?? 'none'}). ` +
    'Refusing to kill an unidentified process - investigate by hand.',
  );
  return 1;
}

process.exit(await main());
