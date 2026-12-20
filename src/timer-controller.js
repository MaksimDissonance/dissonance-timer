'use strict';

const { buildSnapshot, formatCountdown } = require('./schedule.js');

function createTimerController({
  store,
  integration,
  now = () => new Date(),
  onSnapshot = () => {},
}) {
  const attemptedDeadlines = new Set();
  let scheduledDeadlineMs = null;
  let lastSignature = null;

  function emit(snapshot, force = false) {
    const signature = [
      snapshot.deadlineAt,
      snapshot.overdue,
      snapshot.extensionMinutes,
      snapshot.spentMinutes,
      snapshot.remainingBudget,
      ...Object.values(formatCountdown(snapshot.remainingMs)),
    ].join('|');

    if (force || signature !== lastSignature) {
      lastSignature = signature;
      onSnapshot(snapshot);
    }
    return snapshot;
  }

  function currentSnapshot(t) {
    return buildSnapshot(store.getState(t), t);
  }

  function scheduleFallback(deadline) {
    const ms = deadline.getTime();
    if (scheduledDeadlineMs === ms) return;
    scheduledDeadlineMs = ms;
    try {
      Promise.resolve(integration.rescheduleFallback(new Date(ms))).catch(() => {});
    } catch (_) {
      // Integration errors must never stop the in-app timer.
    }
  }

  function tick() {
    const t = now();
    const snapshot = currentSnapshot(t);
    scheduleFallback(new Date(snapshot.deadlineAt));

    if (snapshot.overdue && !attemptedDeadlines.has(snapshot.deadlineAt)) {
      attemptedDeadlines.add(snapshot.deadlineAt);
      try {
        Promise.resolve(integration.shutdownNow()).catch(() => {});
      } catch (_) {
        // Integration errors must never stop the in-app timer.
      }
    }

    return emit(snapshot);
  }

  function initialize() {
    const t = now();
    const snapshot = currentSnapshot(t);
    scheduleFallback(new Date(snapshot.deadlineAt));
    return tick();
  }

  function addTime(minutes) {
    const t = now();
    let result;
    try {
      result = store.addTime(minutes, t);
    } catch (_) {
      return { ok: false, reason: 'save_failed' };
    }
    if (!result.ok) return result;

    scheduleFallback(new Date(result.schedule.deadline));
    const snapshot = emit(buildSnapshot(result.state, t));
    return { ok: true, snapshot };
  }

  function getSnapshot() {
    const t = now();
    return currentSnapshot(t);
  }

  return { initialize, tick, addTime, getSnapshot };
}

module.exports = { createTimerController };
