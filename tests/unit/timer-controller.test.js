const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { StateStore } = require('../../src/state-store.js');
const { createTimerController } = require('../../src/timer-controller.js');

const at = (y, mo, d, h = 0, mi = 0, s = 0, ms = 0) => new Date(y, mo - 1, d, h, mi, s, ms);

function setup(t, start) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dissonance-controller-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  let current = start;
  const now = () => current;
  const store = new StateStore({ filePath: path.join(dir, 'state.json'), now });
  const calls = { reschedules: [], shutdowns: 0 };
  const integration = {
    rescheduleFallback(dueAt) {
      calls.reschedules.push(dueAt.getTime());
      return Promise.resolve();
    },
    shutdownNow() {
      calls.shutdowns += 1;
      return Promise.resolve();
    },
  };
  const snapshots = [];
  const controller = createTimerController({
    store,
    integration,
    now,
    onSnapshot: (snapshot) => snapshots.push(snapshot),
  });

  return {
    controller,
    store,
    calls,
    snapshots,
    now,
    setTime(date) {
      current = date;
    },
  };
}

test("initialize schedules fallback at today's deadline and emits snapshot", (t) => {
  const { controller, calls, snapshots } = setup(t, at(2026, 12, 20, 20, 55));

  controller.initialize();

  assert.deepEqual(calls.reschedules, [at(2026, 12, 20, 21, 0).getTime()]);
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].deadlineTime, '21:00');
  assert.equal(snapshots[0].remainingMs, 300000);
  assert.equal(calls.shutdowns, 0);

  controller.tick();
  assert.equal(calls.reschedules.length, 1);
});

test('shutdown fires once at exact deadline', (t) => {
  const { controller, calls, snapshots, setTime } = setup(t, at(2026, 12, 20, 20, 59, 58));
  controller.initialize();

  setTime(at(2026, 12, 20, 20, 59, 59, 999));
  controller.tick();
  assert.equal(calls.shutdowns, 0);

  setTime(at(2026, 12, 20, 21, 0, 0, 0));
  const snapshot = controller.tick();
  assert.equal(calls.shutdowns, 1);
  assert.equal(snapshot.overdue, true);
  assert.equal(snapshot.remainingMs, 0);
  assert.equal(snapshots.at(-1).overdue, true);

  const reschedulesAtDeadline = calls.reschedules.length;
  setTime(at(2026, 12, 20, 21, 0, 0, 250));
  controller.tick();
  assert.equal(calls.shutdowns, 1);

  setTime(at(2026, 12, 20, 21, 1));
  controller.tick();
  assert.equal(calls.shutdowns, 1);
  assert.equal(calls.reschedules.length, reschedulesAtDeadline);
});

test('+10 reschedules fallback and moves shutdown', (t) => {
  const { controller, calls, setTime } = setup(t, at(2026, 12, 20, 20, 55));
  controller.initialize();

  const result = controller.addTime(10);
  assert.equal(result.ok, true);
  assert.equal(result.snapshot.deadlineTime, '21:10');
  assert.equal(result.snapshot.remainingMs, 900000);
  assert.equal(result.snapshot.remainingBudget, 20);
  assert.deepEqual(calls.reschedules, [
    at(2026, 12, 20, 21, 0).getTime(),
    at(2026, 12, 20, 21, 10).getTime(),
  ]);

  setTime(at(2026, 12, 20, 21, 0));
  controller.tick();
  assert.equal(calls.shutdowns, 0);

  setTime(at(2026, 12, 20, 21, 10, 0, 0));
  controller.tick();
  assert.equal(calls.shutdowns, 1);
  assert.equal(calls.reschedules.length, 2);
});

test('startup after deadline shuts down immediately', (t) => {
  const { controller, calls, setTime } = setup(t, at(2026, 12, 20, 21, 30));

  const snapshot = controller.initialize();
  assert.equal(calls.shutdowns, 1);
  assert.equal(snapshot.overdue, true);

  setTime(at(2026, 12, 20, 21, 31));
  controller.tick();
  setTime(at(2026, 12, 20, 22, 0));
  controller.tick();
  assert.equal(calls.shutdowns, 1);
});

test('add after deadline is rejected without reschedule', (t) => {
  const { controller, calls, setTime } = setup(t, at(2026, 12, 20, 20, 59, 59));
  controller.initialize();

  setTime(at(2026, 12, 20, 21, 0, 0, 0));
  assert.deepEqual(controller.addTime(5), { ok: false, reason: 'deadline_passed' });
  assert.equal(calls.reschedules.length, 1);
  assert.equal(calls.shutdowns, 0);

  controller.tick();
  assert.equal(calls.shutdowns, 1);
});

test('save failure returns save_failed without reschedule or emission', (t) => {
  const current = at(2026, 12, 20, 20, 55);
  const emptyState = { version: 1, weekStart: '2026-12-14', addedByDay: {} };
  const store = {
    getState: () => emptyState,
    addTime: () => {
      throw new Error('disk full');
    },
  };
  const calls = { reschedules: [], shutdowns: 0 };
  const integration = {
    rescheduleFallback(dueAt) {
      calls.reschedules.push(dueAt.getTime());
      return Promise.resolve();
    },
    shutdownNow() {
      calls.shutdowns += 1;
      return Promise.resolve();
    },
  };
  const snapshots = [];
  const controller = createTimerController({
    store,
    integration,
    now: () => current,
    onSnapshot: (snapshot) => snapshots.push(snapshot),
  });

  controller.initialize();
  snapshots.length = 0;
  const reschedulesBefore = [...calls.reschedules];

  assert.deepEqual(controller.addTime(5), { ok: false, reason: 'save_failed' });
  assert.deepEqual(calls.reschedules, reschedulesBefore);
  assert.equal(snapshots.length, 0);
});

test('integration failures do not break timer', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dissonance-controller-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  let current = at(2026, 12, 20, 20, 50);
  const now = () => current;
  const store = new StateStore({ filePath: path.join(dir, 'state.json'), now });
  let rescheduleAttempts = 0;
  let shutdownAttempts = 0;
  const integration = {
    rescheduleFallback() {
      rescheduleAttempts += 1;
      return Promise.reject(new Error('scheduler unavailable'));
    },
    shutdownNow() {
      shutdownAttempts += 1;
      throw new Error('shutdown failed');
    },
  };
  const controller = createTimerController({ store, integration, now });

  assert.doesNotThrow(() => controller.initialize());
  assert.equal(rescheduleAttempts, 1);

  const added = controller.addTime(10);
  assert.equal(added.ok, true);
  assert.equal(rescheduleAttempts, 2);

  current = at(2026, 12, 20, 21, 10, 0, 0);
  assert.doesNotThrow(() => controller.tick());
  assert.equal(shutdownAttempts, 1);

  await new Promise((resolve) => setImmediate(resolve));
});

test('new day after midnight does not shut down immediately', (t) => {
  const { controller, calls } = setup(t, at(2026, 12, 21, 0, 5));

  const snapshot = controller.initialize();
  assert.equal(calls.shutdowns, 0);
  assert.equal(snapshot.deadlineTime, '21:00');
  assert.equal(snapshot.weekStartKey, '2026-12-21');
  assert.equal(snapshot.remainingBudget, 30);
  assert.equal(snapshot.remainingMs, at(2026, 12, 21, 21, 0).getTime() - at(2026, 12, 21, 0, 5).getTime());
});

test('re-arms fallback when day changes while running', (t) => {
  const { controller, calls, setTime } = setup(t, at(2026, 12, 20, 20, 50));
  controller.initialize();
  assert.deepEqual(calls.reschedules, [at(2026, 12, 20, 21, 0).getTime()]);

  setTime(at(2026, 12, 21, 9, 0, 0));
  controller.tick();
  assert.equal(calls.shutdowns, 0);
  assert.deepEqual(calls.reschedules, [
    at(2026, 12, 20, 21, 0).getTime(),
    at(2026, 12, 21, 21, 0).getTime(),
  ]);

  setTime(at(2026, 12, 21, 9, 0, 1));
  controller.tick();
  assert.equal(calls.reschedules.length, 2);
});

test("retries once on next day's deadline if still alive", (t) => {
  const { controller, calls, setTime } = setup(t, at(2026, 12, 20, 20, 59, 59));
  controller.initialize();

  setTime(at(2026, 12, 20, 21, 0, 0, 0));
  controller.tick();
  assert.equal(calls.shutdowns, 1);

  setTime(at(2026, 12, 21, 20, 59, 59));
  controller.tick();
  assert.equal(calls.shutdowns, 1);
  assert.ok(calls.reschedules.includes(at(2026, 12, 21, 21, 0).getTime()));

  setTime(at(2026, 12, 21, 21, 0, 0, 0));
  controller.tick();
  assert.equal(calls.shutdowns, 2);

  setTime(at(2026, 12, 21, 21, 0, 1));
  controller.tick();
  assert.equal(calls.shutdowns, 2);
});

test('week rollover in running controller', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dissonance-controller-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const start = at(2026, 12, 20, 20, 0);
  let current = start;
  const now = () => current;
  const store = new StateStore({ filePath: path.join(dir, 'state.json'), now });
  for (let i = 0; i < 3; i += 1) {
    assert.equal(store.addTime(10, start).ok, true);
  }

  const calls = { reschedules: [], shutdowns: 0 };
  const integration = {
    rescheduleFallback(dueAt) {
      calls.reschedules.push(dueAt.getTime());
      return Promise.resolve();
    },
    shutdownNow() {
      calls.shutdowns += 1;
      return Promise.resolve();
    },
  };
  const snapshots = [];
  const controller = createTimerController({
    store,
    integration,
    now,
    onSnapshot: (snapshot) => snapshots.push(snapshot),
  });

  controller.initialize();
  assert.deepEqual(calls.reschedules, [at(2026, 12, 20, 21, 30).getTime()]);
  const emittedBeforeRollover = snapshots.length;

  current = at(2026, 12, 21, 0, 0, 0);
  const snapshot = controller.tick();
  assert.equal(snapshot.spentMinutes, 0);
  assert.equal(snapshot.remainingBudget, 30);
  assert.equal(snapshot.deadlineTime, '21:00');
  assert.equal(snapshot.overdue, false);
  assert.equal(calls.shutdowns, 0);
  assert.deepEqual(calls.reschedules, [
    at(2026, 12, 20, 21, 30).getTime(),
    at(2026, 12, 21, 21, 0).getTime(),
  ]);
  assert.equal(snapshots.length, emittedBeforeRollover + 1);
});

test('failed weekly-rollover write does not freeze the timer or suppress shutdown', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dissonance-controller-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  let current = at(2026, 12, 20, 20, 0);
  const now = () => current;
  let failWrites = false;
  const fsImpl = {
    ...fs,
    renameSync(from, to) {
      if (failWrites) throw new Error('disk full');
      return fs.renameSync(from, to);
    },
  };
  const store = new StateStore({ filePath: path.join(dir, 'state.json'), now, fsImpl });
  const calls = { reschedules: [], shutdowns: 0 };
  const integration = {
    rescheduleFallback(dueAt) {
      calls.reschedules.push(dueAt.getTime());
      return Promise.resolve();
    },
    shutdownNow() {
      calls.shutdowns += 1;
      return Promise.resolve();
    },
  };
  const snapshots = [];
  const controller = createTimerController({
    store,
    integration,
    now,
    onSnapshot: (snapshot) => snapshots.push(snapshot),
  });

  controller.initialize();
  assert.deepEqual(calls.reschedules, [at(2026, 12, 20, 21, 0).getTime()]);
  assert.equal(calls.shutdowns, 0);
  assert.equal(snapshots.at(-1).weekStartKey, '2026-12-14');

  // From now on every disk write fails, including the Monday rollover write.
  failWrites = true;

  current = at(2026, 12, 21, 9, 0, 0);
  let snapshot;
  assert.doesNotThrow(() => {
    snapshot = controller.tick();
  });
  assert.equal(snapshot.weekStartKey, '2026-12-21');
  assert.equal(snapshot.spentMinutes, 0);
  assert.equal(snapshot.remainingBudget, 30);
  assert.equal(snapshot.deadlineTime, '21:00');
  assert.equal(snapshot.overdue, false);
  assert.equal(calls.shutdowns, 0);
  assert.deepEqual(calls.reschedules, [
    at(2026, 12, 20, 21, 0).getTime(),
    at(2026, 12, 21, 21, 0).getTime(),
  ]);
  assert.equal(snapshots.at(-1).weekStartKey, '2026-12-21');
  assert.equal(snapshots.at(-1).remainingBudget, 30);

  current = at(2026, 12, 21, 9, 0, 1);
  assert.deepEqual(controller.addTime(5), { ok: false, reason: 'save_failed' });
  assert.equal(controller.getSnapshot().spentMinutes, 0);
  assert.equal(controller.getSnapshot().remainingBudget, 30);

  current = at(2026, 12, 21, 21, 0, 0, 0);
  let atDeadline;
  assert.doesNotThrow(() => {
    atDeadline = controller.tick();
  });
  assert.equal(calls.shutdowns, 1);
  assert.equal(atDeadline.overdue, true);
  assert.equal(atDeadline.remainingMs, 0);
  assert.equal(snapshots.at(-1).overdue, true);
});

test('emits only when displayed state changes', (t) => {
  const { controller, snapshots, setTime, now } = setup(t, at(2026, 12, 20, 20, 50, 0));
  controller.initialize();
  assert.equal(snapshots.length, 1);

  controller.tick();
  assert.equal(snapshots.length, 1);

  setTime(new Date(now().getTime() + 1000));
  controller.tick();
  assert.equal(snapshots.length, 2);

  controller.addTime(5);
  assert.equal(snapshots.length, 3);
});

test('getSnapshot reflects current time without emitting', (t) => {
  const { controller, snapshots, setTime, now } = setup(t, at(2026, 12, 20, 20, 50, 0));
  controller.initialize();
  const before = controller.getSnapshot().remainingMs;

  setTime(new Date(now().getTime() + 10000));
  assert.equal(controller.getSnapshot().remainingMs, before - 10000);
  assert.equal(snapshots.length, 1);
});
