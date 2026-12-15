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
 *   - the port is OPEN but the service ANSWERED and said it is broken
 *                                 -> the process is alive but wedged.
 *     Starting a second copy would be refused by the store lock AND would
 *     hide the problem, so the watchdog instead terminates the wedged
 *     process - after checking that the pid really IS our server, using the
 *     store lock, which records the owning pid - and starts a fresh one.
 *   - the port is OPEN and the probe did NOT get an answer
 *                                 -> INCONCLUSIVE. The service may simply
 *     be busy. This is not evidence of anything, and it is never enough on
 *     its own to kill a process.
 *   - the port is OPEN and healthy   -> do nothing.
 *
 * That last distinction came from a real incident (D42): the watchdog's
 * probe timeout was shorter than the service's health latency, so it timed
 * out on a healthy service, decided it was wedged, and killed it - twice,
 * during a test run. The decision itself lives in `watchdog-policy.mjs`,
 * which has its own test suite, because a kill decision that cannot be
 * tested is a decision nobody can reason about.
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
import { ACTION, classify, decide } from './watchdog-policy.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DATA_DIR = path.join(ROOT, 'data');
const LOCK_PATH = path.join(DATA_DIR, 'service.lock.json');
const VBS_PATH = path.join(HERE, 'charter-service.vbs');
const WSCRIPT = 'C:\\WINDOWS\\System32\\wscript.exe';

const PORT = Number(process.env.CHARTER_PORT || 4520);
const HOST = '127.0.0.1';
const STATUS_ONLY = process.argv.includes('--status');
const STATE_PATH = path.join(DATA_DIR, 'watchdog-state.json');

/**
 * How long ONE health request may take.
 *
 * This must comfortably exceed the service's real health latency. It used
 * to be 3 seconds while the endpoint took 3.8 to 11.2 seconds (D41), so
 * the probe timed out on a healthy service every single time.
 */
const PROBE_TIMEOUT_MS = Number(process.env.CHARTER_PROBE_TIMEOUT_MS || 15000);
/** How many probes to make before giving up on this run. */
const PROBE_ATTEMPTS = 3;
/** How long to wait between probes. */
const PROBE_GAP_MS = 1500;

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

/**
 * One health request.
 *
 * The result says whether the service ANSWERED, so that a timeout can be
 * told apart from a service that reported itself broken. That difference
 * is the whole point of D42.
 */
async function probeHealth() {
  try {
    const r = await fetch(`http://${HOST}:${PORT}/api/health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    const j = await r.json();
    return {
      answered: true,
      ok: j?.ok === true,
      service: j?.service ?? null,
      version: j?.version ?? null,
      error: j?.ok === true ? null : 'health payload reported not ok',
    };
  } catch (e) {
    return { answered: false, ok: false, error: e.message };
  }
}

/**
 * Probe until the service answers or the attempts run out.
 *
 * One inconclusive probe is not evidence, so the watchdog tries a few times
 * before concluding anything: a busy service answers on the second attempt.
 */
async function probeWithRetries() {
  let last = null;
  for (let i = 0; i < PROBE_ATTEMPTS; i += 1) {
    if (i > 0) await new Promise((r) => setTimeout(r, PROBE_GAP_MS));
    last = await probeHealth();
    if (last.answered) return last;
  }
  return last ?? { answered: false, ok: false, error: 'no attempt was made' };
}

/** The number of consecutive inconclusive probes, across runs. */
function readConsecutiveInconclusive() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    return Number.isInteger(s.consecutiveInconclusive) ? s.consecutiveInconclusive : 0;
  } catch {
    return 0;
  }
}

function writeConsecutiveInconclusive(n) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(
      STATE_PATH,
      JSON.stringify({ consecutiveInconclusive: n, updatedAt: new Date().toISOString() }, null, 2),
    );
  } catch { /* never break the watchdog over bookkeeping */ }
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
    const after = await probeHealth();
    if (after.answered && after.ok) {
      log(`service is back: ${after.service} v${after.version}`);
      return true;
    }
  }
  log('the service did not come back - check data\\service.log');
  return false;
}

async function main() {
  const probe = await probeWithRetries();
  const health = classify(probe);
  const open = await portOpen();
  const owner = portOwnerPid();
  const locked = lockHolderPid();

  // An inconclusive probe is remembered across runs: only a run of them
  // adds up to evidence.
  let consecutive = readConsecutiveInconclusive();
  consecutive = health === 'inconclusive' ? consecutive + 1 : 0;
  writeConsecutiveInconclusive(consecutive);

  log(
    `probe: health=${health}${probe.error ? `(${probe.error})` : ''} port=${open ? 'open' : 'closed'} ` +
    `ownerPid=${owner ?? 'none'} lockPid=${locked ?? 'none'} inconclusiveStreak=${consecutive}`,
  );

  const decision = decide({
    health,
    portOpen: open,
    ownerPid: owner,
    lockPid: locked,
    consecutiveInconclusive: consecutive,
  });
  log(`decision: ${decision.action} - ${decision.reason}`);

  if (decision.action === ACTION.NONE) {
    log(`service is healthy${probe.service ? ` (${probe.service} v${probe.version})` : ''} - nothing to do`);
    return 0;
  }

  if (decision.action === ACTION.WAIT) {
    // Not enough evidence to act. Deliberately a non-zero exit so the
    // scheduled task's result shows that something needs attention.
    return 1;
  }

  if (STATUS_ONLY) {
    log('--status: not healthy, but status-only mode means no restart');
    return 1;
  }

  if (decision.action === ACTION.START) {
    startViaLauncher();
    return (await waitForHealth()) ? 0 : 1;
  }

  if (decision.action === ACTION.RESTART) {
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

  log('refusing to act - investigate by hand');
  return 1;
}

process.exit(await main());
