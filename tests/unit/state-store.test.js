const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const S = require('../../src/schedule.js');
const { StateStore } = require('../../src/state-store.js');
const at = (y, mo, d, h = 0, mi = 0, s = 0, ms = 0) => new Date(y, mo - 1, d, h, mi, s, ms);
function tempStateFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dissonance-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'nested', 'state.json');
}

const SUNDAY = at(2026, 12, 20, 20, 0);
const MONDAY = at(2026, 12, 21, 0, 0);
const EMPTY_STATE = { version: 1, weekStart: '2026-12-14', addedByDay: {} };

test('load creates and persists empty state', (t) => {
  const filePath = tempStateFile(t);
  const store = new StateStore({ filePath, now: () => SUNDAY });

  assert.equal(fs.existsSync(filePath), false);
  assert.deepEqual(store.load(), EMPTY_STATE);
  assert.equal(fs.existsSync(filePath), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(filePath, 'utf8')), EMPTY_STATE);
});

test('adds time and persists across instances', (t) => {
  const filePath = tempStateFile(t);
  const first = new StateStore({ filePath, now: () => SUNDAY });

  const plus10 = first.addTime(10, at(2026, 12, 20, 20, 0));
  assert.equal(plus10.ok, true);
  const plus5 = first.addTime(5, at(2026, 12, 20, 20, 1));
  assert.equal(plus5.ok, true);
  const more10 = first.addTime(10, at(2026, 12, 20, 20, 1, 30));
  assert.equal(more10.ok, true);

  const second = new StateStore({ filePath, now: () => at(2026, 12, 20, 20, 2) });
  assert.equal(S.spentMinutes(second.getState()), 25);

  const rejected = second.addTime(10, at(2026, 12, 20, 20, 2));
  assert.deepEqual(rejected, { ok: false, reason: 'limit_exceeded' });

  const accepted = second.addTime(5, at(2026, 12, 20, 20, 2));
  assert.equal(accepted.ok, true);
  const onDisk = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  assert.equal(S.spentMinutes(onDisk), 30);
  assert.equal(S.spentMinutes(second.getState(at(2026, 12, 20, 20, 2))), 30);
});

test('persists extended deadline and clears on next day', (t) => {
  const filePath = tempStateFile(t);
  const first = new StateStore({ filePath, now: () => SUNDAY });
  const added = first.addTime(10, at(2026, 12, 20, 20, 0));
  assert.equal(added.ok, true);

  const later = at(2026, 12, 20, 20, 30);
  const second = new StateStore({ filePath, now: () => later });
  const state = second.getState();
  const schedule = S.getSchedule(state, later);
  assert.equal(schedule.deadline.getTime(), at(2026, 12, 20, 21, 10).getTime());
  assert.equal(schedule.extensionMinutes, 10);

  const mondayState = second.getState(MONDAY);
  assert.deepEqual(mondayState, { version: 1, weekStart: '2026-12-21', addedByDay: {} });
  assert.deepEqual(JSON.parse(fs.readFileSync(filePath, 'utf8')), {
    version: 1,
    weekStart: '2026-12-21',
    addedByDay: {},
  });
});

test('corrupt json and wrong schema reset safely', (t) => {
  const corruptFile = tempStateFile(t);
  fs.mkdirSync(path.dirname(corruptFile), { recursive: true });
  fs.writeFileSync(corruptFile, '{oops', 'utf8');
  const corruptStore = new StateStore({ filePath: corruptFile, now: () => SUNDAY });
  assert.deepEqual(corruptStore.load(), EMPTY_STATE);
  assert.deepEqual(JSON.parse(fs.readFileSync(corruptFile, 'utf8')), EMPTY_STATE);

  const wrongSchemaFile = tempStateFile(t);
  fs.mkdirSync(path.dirname(wrongSchemaFile), { recursive: true });
  fs.writeFileSync(
    wrongSchemaFile,
    JSON.stringify({ version: 99, weekStart: '2026-12-14', addedByDay: { '2026-12-20': 30 } }),
    'utf8'
  );
  const wrongSchemaStore = new StateStore({ filePath: wrongSchemaFile, now: () => SUNDAY });
  assert.deepEqual(wrongSchemaStore.load(), EMPTY_STATE);
  assert.equal(S.spentMinutes(wrongSchemaStore.getState(SUNDAY)), 0);
  const deadline = S.getSchedule(wrongSchemaStore.getState(SUNDAY), SUNDAY).deadline;
  assert.equal(deadline.getTime(), at(2026, 12, 20, 21, 0, 0).getTime());
  assert.deepEqual(JSON.parse(fs.readFileSync(wrongSchemaFile, 'utf8')), EMPTY_STATE);
});

test('write failure leaves memory and disk unchanged', (t) => {
  const filePath = tempStateFile(t);
  const seed = new StateStore({ filePath, now: () => SUNDAY });
  seed.load();

  const failingFs = {
    ...fs,
    renameSync() {
      throw new Error('disk full');
    },
  };
  const store = new StateStore({ filePath, now: () => SUNDAY, fsImpl: failingFs });
  assert.deepEqual(store.load(), EMPTY_STATE);

  assert.throws(() => store.addTime(5, at(2026, 12, 20, 20, 0)), /disk full/);
  assert.equal(S.spentMinutes(store.getState(at(2026, 12, 20, 20, 0))), 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(filePath, 'utf8')), EMPTY_STATE);
});

test('failed rollover write adopts the new week in memory and never throws', (t) => {
  const filePath = tempStateFile(t);
  const sunday = at(2026, 12, 20, 20, 0);
  const monday = at(2026, 12, 21, 0, 0);
  let failWrites = false;
  let renameAttempts = 0;
  const fsImpl = {
    ...fs,
    renameSync(from, to) {
      renameAttempts += 1;
      if (failWrites) throw new Error('disk full');
      return fs.renameSync(from, to);
    },
  };
  const store = new StateStore({ filePath, now: () => sunday, fsImpl });
  for (let i = 0; i < 3; i += 1) {
    assert.equal(store.addTime(10, sunday).ok, true);
  }
  assert.equal(S.spentMinutes(store.getState(sunday)), 30);

  const newWeek = { version: 1, weekStart: '2026-12-21', addedByDay: {} };
  failWrites = true;
  renameAttempts = 0;

  const mondayState = store.getState(monday);
  assert.deepEqual(mondayState, newWeek);
  assert.equal(S.spentMinutes(mondayState), 0);
  assert.equal(30 - S.spentMinutes(mondayState), 30);
  // Exactly one best-effort write attempt was made for the rollover.
  assert.equal(renameAttempts, 1);

  // Repeated getState calls are stable and neither re-throw nor re-write.
  assert.deepEqual(store.getState(at(2026, 12, 21, 9, 0)), newWeek);
  assert.deepEqual(store.getState(at(2026, 12, 21, 20, 59)), newWeek);
  assert.equal(renameAttempts, 1);

  // addTime still writes first and throws on failure, leaving memory unchanged.
  assert.throws(() => store.addTime(5, at(2026, 12, 21, 9, 0)), /disk full/);
  assert.equal(renameAttempts, 2);
  assert.deepEqual(store.getState(at(2026, 12, 21, 9, 0)), newWeek);
  assert.equal(S.spentMinutes(store.getState(at(2026, 12, 21, 9, 0))), 0);
  // Disk still holds the old week because the rollover write failed.
  assert.deepEqual(JSON.parse(fs.readFileSync(filePath, 'utf8')), {
    version: 1,
    weekStart: '2026-12-14',
    addedByDay: { '2026-12-20': 30 },
  });

  // Once writes work again, addTime persists the full new-week state and heals disk.
  failWrites = false;
  const healed = store.addTime(5, at(2026, 12, 21, 9, 1));
  assert.equal(healed.ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(filePath, 'utf8')), {
    version: 1,
    weekStart: '2026-12-21',
    addedByDay: { '2026-12-21': 5 },
  });
  assert.equal(S.spentMinutes(store.getState(at(2026, 12, 21, 9, 2))), 5);
});

test('rollover while open normalizes and persists', (t) => {
  const filePath = tempStateFile(t);
  const store = new StateStore({ filePath, now: () => at(2026, 12, 20, 23, 59) });
  for (let i = 0; i < 3; i += 1) {
    const result = store.addTime(10, at(2026, 12, 20, 20, 0));
    assert.equal(result.ok, true);
  }
  assert.equal(S.spentMinutes(store.getState(at(2026, 12, 20, 23, 59))), 30);

  const mondayState = store.getState(MONDAY);
  assert.deepEqual(mondayState, { version: 1, weekStart: '2026-12-21', addedByDay: {} });
  assert.equal(S.spentMinutes(mondayState), 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(filePath, 'utf8')), {
    version: 1,
    weekStart: '2026-12-21',
    addedByDay: {},
  });
});
