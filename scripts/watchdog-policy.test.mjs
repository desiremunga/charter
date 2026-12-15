#!/usr/bin/env node
/**
 * Regression suite for the watchdog's kill decision.
 *
 * The watchdog kills processes. Until D42 it had NO tests at all, and the
 * day it got an end-to-end exercise it turned out to kill a perfectly
 * healthy service - twice - because a single health probe timed out while
 * the machine was busy.
 *
 * The decision is a pure function in `watchdog-policy.mjs`, so every branch
 * is testable without a running service, without a port and without a
 * process that could be killed by accident.
 *
 * Run: node scripts/watchdog-policy.test.mjs
 */
import { ACTION, INCONCLUSIVE_THRESHOLD, classify, decide } from './watchdog-policy.mjs';

let passed = 0;
let failed = 0;
const failures = [];

function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed += 1;
  } else {
    failed += 1;
    failures.push(`${name}\n     expected: ${e}\n     actual:   ${a}`);
  }
}

const P = { ownerPid: 4242, lockPid: 4242 };

/* --------------------------------------------------------------- healthy */

check(
  'a healthy service is left alone',
  decide({ health: 'ok', portOpen: true, ...P }).action,
  ACTION.NONE,
);

check(
  'a healthy service reports why it did nothing',
  decide({ health: 'ok', portOpen: true, ...P }).reason,
  'the service is healthy - nothing to do',
);

/* -------------------------------------------------------------- the gap */

check(
  'a closed port means the process is gone: start it',
  decide({ health: 'inconclusive', portOpen: false, ownerPid: null, lockPid: null }).action,
  ACTION.START,
);

check(
  'a closed port means the process is gone: start it (even if the probe answered)',
  decide({ health: 'unhealthy', portOpen: false, ownerPid: null, lockPid: null }).action,
  ACTION.START,
);

/* --------------------------------------- D42: a timeout is not a verdict */

check(
  'D42: ONE inconclusive probe must NOT kill a healthy-looking service',
  decide({ health: 'inconclusive', portOpen: true, ...P, consecutiveInconclusive: 1 }).action,
  ACTION.WAIT,
);

check(
  'D42: two inconclusive probes must still not kill it',
  decide({ health: 'inconclusive', portOpen: true, ...P, consecutiveInconclusive: 2 }).action,
  ACTION.WAIT,
);

check(
  'D42: an inconclusive probe on its own is not evidence',
  decide({ health: 'inconclusive', portOpen: true, ...P, consecutiveInconclusive: 0 }).action,
  ACTION.WAIT,
);

check(
  'a run of inconclusive probes eventually becomes evidence',
  decide({ health: 'inconclusive', portOpen: true, ...P, consecutiveInconclusive: INCONCLUSIVE_THRESHOLD }).action,
  ACTION.RESTART,
);

check(
  'the inconclusive threshold is 3',
  INCONCLUSIVE_THRESHOLD,
  3,
);

check(
  'a service that ANSWERED and said it is broken is acted on at once',
  decide({ health: 'unhealthy', portOpen: true, ...P, consecutiveInconclusive: 0 }).action,
  ACTION.RESTART,
);

/* ------------------------------------------- never kill an unknown pid */

check(
  'an unhealthy service whose pid the lock does not confirm is NOT killed',
  decide({ health: 'unhealthy', portOpen: true, ownerPid: 111, lockPid: 222 }).action,
  ACTION.REFUSE,
);

check(
  'an unhealthy service with no lock at all is NOT killed',
  decide({ health: 'unhealthy', portOpen: true, ownerPid: 111, lockPid: null }).action,
  ACTION.REFUSE,
);

check(
  'an unhealthy service with no socket owner is NOT killed',
  decide({ health: 'unhealthy', portOpen: true, ownerPid: null, lockPid: 222 }).action,
  ACTION.REFUSE,
);

check(
  'a run of inconclusive probes on an unidentified pid is NOT killed',
  decide({ health: 'inconclusive', portOpen: true, ownerPid: 111, lockPid: 222, consecutiveInconclusive: 9 }).action,
  ACTION.REFUSE,
);

/* ------------------------------------------------------------ classify */

check('an answer of ok is "ok"', classify({ answered: true, ok: true }), 'ok');
check('an answer of not-ok is "unhealthy"', classify({ answered: true, ok: false }), 'unhealthy');
check('no answer is "inconclusive"', classify({ answered: false }), 'inconclusive');
check('a missing answer is "inconclusive"', classify({}), 'inconclusive');
check(
  'a timeout is "inconclusive", not "unhealthy"',
  classify({ answered: false, error: 'The operation was aborted due to timeout' }),
  'inconclusive',
);

/* ---------------------------------------------------------------- report */

for (const f of failures) console.log(`  FAIL  ${f}`);
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
