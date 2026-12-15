/**
 * The watchdog's decision, as a pure function.
 *
 * This is separated from the watchdog's I/O for one reason: the watchdog
 * kills a process, and a kill decision that cannot be tested is a decision
 * nobody can reason about. Everything that decides whether to kill lives
 * here, and `scripts/watchdog-policy.test.mjs` exercises every branch.
 *
 * The rule the policy encodes came from a real incident (D42): the watchdog
 * killed a perfectly healthy service because ONE health probe timed out
 * while the machine was busy, and the probe timeout was shorter than the
 * service's actual health latency. So:
 *
 *   - "the probe did not answer" is NOT the same as "the service is
 *     unhealthy". A timeout is INCONCLUSIVE. An inconclusive result is
 *     never enough on its own to kill anything.
 *   - Only a service that ANSWERED and said it is not ok is treated as
 *     definitively unhealthy.
 *   - Even a definitively unhealthy service is only killed when the store
 *     lock and the listening socket name the SAME pid. Otherwise the
 *     watchdog refuses to act, because something else has the port.
 */

/** What the watchdog should do. */
export const ACTION = {
  /** Leave everything alone. */
  NONE: 'none',
  /** The process is gone: start a new one. */
  START: 'start',
  /** The process is alive but broken: terminate it and start a new one. */
  RESTART: 'restart',
  /** Something is wrong that the watchdog must not guess about. */
  REFUSE: 'refuse',
  /** Not enough evidence to act. Look again next time. */
  WAIT: 'wait',
};

/** How many consecutive inconclusive probes it takes to act on one. */
export const INCONCLUSIVE_THRESHOLD = 3;

/**
 * @param {object} probe
 * @param {'ok'|'unhealthy'|'inconclusive'} probe.health - the classification
 *   of the health probe. 'ok' = the service answered and said it is fine.
 *   'unhealthy' = the service answered and said it is not fine.
 *   'inconclusive' = the probe did not get an answer at all.
 * @param {boolean} probe.portOpen - is something listening on the port?
 * @param {number|null} probe.ownerPid - the pid that owns the listening socket.
 * @param {number|null} probe.lockPid - the pid the store lock names.
 * @param {number} [probe.consecutiveInconclusive] - how many probes in a row
 *   have now come back inconclusive.
 * @returns {{action: string, reason: string}}
 */
export function decide({ health, portOpen, ownerPid, lockPid, consecutiveInconclusive = 0 }) {
  const identified = Number.isInteger(ownerPid) && Number.isInteger(lockPid) && ownerPid === lockPid;

  if (health === 'ok') {
    return { action: ACTION.NONE, reason: 'the service is healthy - nothing to do' };
  }

  if (!portOpen) {
    // Nothing is listening. Whether the probe timed out or the service said
    // it was broken, the remedy is the same: start it. A second instance
    // over the same data directory is refused by the store lock, so this
    // cannot create two authority planes.
    return { action: ACTION.START, reason: 'the port is closed - the process is gone. Starting it.' };
  }

  if (health === 'unhealthy') {
    // The service is alive, it ANSWERED, and it said it is broken. That is
    // a real failure, and the process has to be replaced.
    if (identified) {
      return {
        action: ACTION.RESTART,
        reason: `port is held by our wedged service (pid ${ownerPid}) - terminating it`,
      };
    }
    return {
      action: ACTION.REFUSE,
      reason:
        `the service answered but is not healthy, and the lock does not identify our ` +
        `service (ownerPid=${ownerPid ?? 'none'}, lockPid=${lockPid ?? 'none'}). ` +
        'Refusing to kill an unidentified process - investigate by hand.',
    };
  }

  // health === 'inconclusive' and the port is open. The service is probably
  // alive and just too busy to answer a probe in time - that is what
  // happened in D42, and killing it there took down a healthy service.
  if (consecutiveInconclusive >= INCONCLUSIVE_THRESHOLD) {
    if (identified) {
      return {
        action: ACTION.RESTART,
        reason:
          `the service has not answered ${consecutiveInconclusive} probes in a row and the ` +
          `port is held by our own process (pid ${ownerPid}) - terminating it`,
      };
    }
    return {
      action: ACTION.REFUSE,
      reason:
        `the service has not answered ${consecutiveInconclusive} probes in a row, and the lock ` +
        `does not identify our service (ownerPid=${ownerPid ?? 'none'}, ` +
        `lockPid=${lockPid ?? 'none'}). Refusing to kill an unidentified process.`,
    };
  }

  return {
    action: ACTION.WAIT,
    reason:
      `the probe did not get an answer (inconclusive ${consecutiveInconclusive} of ` +
      `${INCONCLUSIVE_THRESHOLD}). A timeout is not proof that the service is broken - ` +
      'not killing a process that may be perfectly healthy.',
  };
}

/**
 * Classify the result of one health request.
 *
 * @param {{ok?: boolean, answered?: boolean, error?: string}} result
 * @returns {'ok'|'unhealthy'|'inconclusive'}
 */
export function classify(result) {
  if (result?.answered === true) {
    return result.ok === true ? 'ok' : 'unhealthy';
  }
  return 'inconclusive';
}
