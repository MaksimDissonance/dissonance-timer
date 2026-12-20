const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../../src/schedule.js');
const at = (y, mo, d, h = 0, mi = 0, s = 0, ms = 0) => new Date(y, mo - 1, d, h, mi, s, ms);

test('exposes schedule constants', () => {
  assert.equal(S.SHUTDOWN_HOUR, 21);
  assert.equal(S.WEEKLY_LIMIT_MINUTES, 30);
  assert.deepEqual(S.ADD_OPTIONS, [5, 10]);
  assert.equal(S.STATE_VERSION, 1);
});

test('local keys and Monday week start', () => {
  assert.equal(S.localDateKey(at(2026, 1, 5, 9, 3)), '2026-01-05');
  assert.equal(S.localDateKey(at(2027, 1, 5, 9, 3)), '2027-01-05');
  assert.equal(S.localDateKey(at(2027, 1, 1)), '2027-01-01');

  assert.equal(S.localWeekStartKey(at(2026, 12, 20)), '2026-12-14');
  assert.equal(S.localWeekStartKey(at(2026, 12, 21)), '2026-12-21');
  assert.equal(S.localWeekStartKey(at(2027, 1, 1)), '2026-12-28');
});

test('base schedule before and at 21:00', () => {
  const empty = S.createEmptyState(at(2026, 12, 20, 12, 0));
  assert.deepEqual(empty, { version: 1, weekStart: '2026-12-14', addedByDay: {} });

  const before = S.getSchedule(empty, at(2026, 12, 20, 20, 59, 59));
  assert.equal(before.deadline.getTime(), at(2026, 12, 20, 21, 0, 0).getTime());
  assert.equal(before.remainingMs, 1000);
  assert.equal(before.overdue, false);
  assert.equal(before.extensionMinutes, 0);
  assert.equal(before.todayKey, '2026-12-20');
  assert.equal(before.weekStartKey, '2026-12-14');

  for (const now of [at(2026, 12, 20, 21, 0, 0), at(2026, 12, 20, 21, 0, 0, 500)]) {
    const reached = S.getSchedule(empty, now);
    assert.equal(reached.deadline.getTime(), at(2026, 12, 20, 21, 0, 0).getTime());
    assert.equal(reached.overdue, true);
    assert.equal(reached.remainingMs, 0);
  }
});

test('+5 and +10 move only today\'s deadline', () => {
  const empty = S.createEmptyState(at(2026, 12, 20, 12, 0));

  const plus5 = S.addTime(empty, at(2026, 12, 20, 20, 55), 5);
  assert.equal(plus5.ok, true);
  assert.equal(plus5.schedule.deadline.getTime(), at(2026, 12, 20, 21, 5).getTime());
  assert.equal(plus5.schedule.remainingMs, 600000);
  assert.equal(plus5.state.addedByDay['2026-12-20'], 5);
  assert.equal(S.spentMinutes(plus5.state), 5);
  assert.notEqual(plus5.state, empty);
  assert.equal(empty.addedByDay['2026-12-20'], undefined);

  const plus10 = S.addTime(empty, at(2026, 12, 20, 20, 50), 10);
  assert.equal(plus10.ok, true);
  assert.equal(plus10.schedule.deadline.getTime(), at(2026, 12, 20, 21, 10).getTime());
  assert.equal(plus10.schedule.remainingMs, 1200000);
  assert.equal(plus10.state.addedByDay['2026-12-20'], 10);
  assert.equal(S.spentMinutes(plus10.state), 10);
  assert.notEqual(plus10.state, empty);
  assert.equal(empty.addedByDay['2026-12-20'], undefined);
  assert.equal(S.extensionForDay(plus10.state, at(2026, 12, 20, 10, 0)), 10);
  assert.equal(S.extensionForDay(plus10.state, at(2026, 12, 21, 10, 0)), 0);

  const nextDay = S.getSchedule(plus10.state, at(2026, 12, 21, 20, 0));
  assert.equal(nextDay.deadline.getTime(), at(2026, 12, 21, 21, 0).getTime());
  assert.equal(nextDay.extensionMinutes, 0);
  assert.equal(nextDay.remainingMs, 3600000);
  assert.equal(S.spentMinutes(plus10.state), 10);
});

test('week spanning the year boundary', () => {
  let state = S.createEmptyState(at(2026, 12, 28, 12, 0));
  assert.equal(state.weekStart, '2026-12-28');

  const additions = [
    [at(2026, 12, 31, 20, 0), 10],
    [at(2027, 1, 2, 20, 0), 10],
    [at(2027, 1, 3, 20, 0), 10],
  ];
  for (const [now, minutes] of additions) {
    const result = S.addTime(state, now, minutes);
    assert.equal(result.ok, true);
    state = result.state;
  }

  assert.equal(S.spentMinutes(state), 30);
  assert.deepEqual(Object.keys(state.addedByDay).sort(), ['2026-12-31', '2027-01-02', '2027-01-03']);
  assert.equal(S.normalizeState(state, at(2027, 1, 3, 23, 59, 59, 999)), state);

  const nextMonday = S.normalizeState(state, at(2027, 1, 4, 0, 0));
  assert.notEqual(nextMonday, state);
  assert.deepEqual(nextMonday, { version: 1, weekStart: '2027-01-04', addedByDay: {} });

  const futureKey = { version: 1, weekStart: '2026-12-28', addedByDay: { '2027-01-04': 5 } };
  assert.deepEqual(
    S.normalizeState(futureKey, at(2027, 1, 3, 12, 0)),
    { version: 1, weekStart: '2026-12-28', addedByDay: {} }
  );
});

test('weekly limit across days', () => {
  let state = S.createEmptyState(at(2026, 12, 14, 12, 0));

  for (const day of [14, 16, 19]) {
    const result = S.addTime(state, at(2026, 12, day, 20, 0), 10);
    assert.equal(result.ok, true);
    state = result.state;
  }

  assert.equal(S.spentMinutes(state), 30);
  const snapshot = S.buildSnapshot(state, at(2026, 12, 19, 20, 30));
  assert.equal(snapshot.spentMinutes, 30);
  assert.equal(snapshot.remainingBudget, 0);

  const before = JSON.stringify(state);
  const rejected = S.addTime(state, at(2026, 12, 20, 20, 0), 5);
  assert.deepEqual(rejected, { ok: false, reason: 'limit_exceeded' });
  assert.equal(rejected.state, undefined);
  assert.equal(JSON.stringify(state), before);
});

test('25 + 10 rejected, 25 + 5 accepted', () => {
  const now = at(2026, 12, 20, 20, 0);
  let state = S.createEmptyState(now);

  for (const step of [10, 10, 5]) {
    const result = S.addTime(state, now, step);
    assert.equal(result.ok, true);
    state = result.state;
  }
  assert.equal(S.spentMinutes(state), 25);

  const rejected = S.addTime(state, now, 10);
  assert.deepEqual(rejected, { ok: false, reason: 'limit_exceeded' });
  assert.equal(rejected.state, undefined);

  const accepted = S.addTime(state, now, 5);
  assert.equal(accepted.ok, true);
  assert.equal(S.spentMinutes(accepted.state), 30);
  assert.equal(S.buildSnapshot(accepted.state, now).remainingBudget, 0);

  const afterLimit = S.addTime(accepted.state, now, 10);
  assert.deepEqual(afterLimit, { ok: false, reason: 'limit_exceeded' });
  assert.equal(afterLimit.state, undefined);
});

test('invalid steps', () => {
  const now = at(2026, 12, 20, 20, 0);
  const empty = S.createEmptyState(now);

  for (const value of [0, 1, 4, 6, 15, -5, 5.5, '5', null, undefined, NaN]) {
    const result = S.addTime(empty, now, value);
    assert.deepEqual(result, { ok: false, reason: 'invalid_step' }, `step ${String(value)}`);
    assert.equal(result.state, undefined);
  }

  assert.deepEqual(empty.addedByDay, {});
  assert.equal(S.spentMinutes(empty), 0);
});

test('exact deadline forbids adding', () => {
  const empty = S.createEmptyState(at(2026, 12, 20, 12, 0));
  const atDeadline = S.addTime(empty, at(2026, 12, 20, 21, 0, 0), 5);
  assert.deepEqual(atDeadline, { ok: false, reason: 'deadline_passed' });
  assert.equal(atDeadline.state, undefined);

  const base = S.addTime(empty, at(2026, 12, 20, 20, 0), 10);
  assert.equal(base.ok, true);

  const at2105 = S.getSchedule(base.state, at(2026, 12, 20, 21, 5, 0));
  assert.equal(at2105.overdue, false);
  assert.equal(at2105.remainingMs, 300000);

  const extended = S.addTime(base.state, at(2026, 12, 20, 21, 5, 0), 5);
  assert.equal(extended.ok, true);
  assert.equal(extended.schedule.deadline.getTime(), at(2026, 12, 20, 21, 15).getTime());
  assert.equal(extended.schedule.extensionMinutes, 15);
  assert.equal(S.spentMinutes(extended.state), 15);

  const at2110 = S.getSchedule(base.state, at(2026, 12, 20, 21, 10, 0));
  assert.equal(at2110.overdue, true);
  assert.equal(at2110.remainingMs, 0);

  const pastDeadline = S.addTime(base.state, at(2026, 12, 20, 21, 10, 0), 5);
  assert.deepEqual(pastDeadline, { ok: false, reason: 'deadline_passed' });
  assert.equal(pastDeadline.state, undefined);
  assert.equal(S.spentMinutes(base.state), 10);
});

test('midnight and Monday rollover', () => {
  const sunday = at(2026, 12, 20, 20, 0);
  let state = S.createEmptyState(sunday);
  for (const step of [10, 10, 10]) {
    const result = S.addTime(state, sunday, step);
    assert.equal(result.ok, true);
    state = result.state;
  }
  assert.equal(S.spentMinutes(state), 30);

  const lateSunday = S.getSchedule(state, at(2026, 12, 20, 23, 59, 59, 999));
  assert.equal(lateSunday.deadline.getTime(), at(2026, 12, 20, 21, 30).getTime());
  assert.equal(lateSunday.overdue, true);
  assert.equal(lateSunday.remainingMs, 0);

  const monday = at(2026, 12, 21, 0, 0, 0);
  const mondaySchedule = S.getSchedule(state, monday);
  assert.equal(mondaySchedule.deadline.getTime(), at(2026, 12, 21, 21, 0, 0).getTime());
  assert.equal(mondaySchedule.overdue, false);
  assert.equal(mondaySchedule.remainingMs, 75600000);
  assert.equal(mondaySchedule.extensionMinutes, 0);
  assert.equal(mondaySchedule.todayKey, '2026-12-21');
  assert.equal(mondaySchedule.weekStartKey, '2026-12-21');

  const mondaySnapshot = S.buildSnapshot(state, monday);
  assert.equal(mondaySnapshot.spentMinutes, 0);
  assert.equal(mondaySnapshot.remainingBudget, 30);
  assert.equal(mondaySnapshot.overdue, false);
  assert.equal(mondaySnapshot.remainingMs, 75600000);
  assert.equal(mondaySnapshot.deadlineTime, '21:00');

  const normalized = S.normalizeState(state, monday);
  assert.notEqual(normalized, state);
  assert.equal(normalized.weekStart, '2026-12-21');
  assert.deepEqual(normalized.addedByDay, {});
  assert.deepEqual(normalized, { version: 1, weekStart: '2026-12-21', addedByDay: {} });
  assert.equal(state.weekStart, '2026-12-14');
  assert.equal(state.addedByDay['2026-12-20'], 30);

  const addedMonday = S.addTime(state, monday, 10);
  assert.equal(addedMonday.ok, true);
  assert.equal(addedMonday.schedule.deadline.getTime(), at(2026, 12, 21, 21, 10, 0).getTime());
  assert.equal(addedMonday.schedule.extensionMinutes, 10);
  assert.equal(S.spentMinutes(addedMonday.state), 10);
  assert.equal(addedMonday.state.weekStart, '2026-12-21');
});

test('normalization accepts valid and rejects malformed', () => {
  const now = at(2026, 12, 20, 12, 0);
  const valid = {
    version: 1,
    weekStart: '2026-12-14',
    addedByDay: { '2026-12-14': 10, '2026-12-20': 15 },
  };
  const out = S.normalizeState(valid, now);
  assert.equal(out, valid);
  assert.equal(S.spentMinutes(valid), 25);

  const malformed = [
    null,
    undefined,
    'state',
    [],
    { version: 2, weekStart: '2026-12-14', addedByDay: {} },
    { version: 1, weekStart: '2026-12-13', addedByDay: {} },
    { version: 1, weekStart: '2026-12-07', addedByDay: { '2026-12-10': 5 } },
    { version: 1, weekStart: '2026-12-14', addedByDay: [] },
    { version: 1, weekStart: '2026-12-14', addedByDay: null },
    { version: 1, weekStart: '2026-12-14', addedByDay: { '2026-12-20': 7 } },
    { version: 1, weekStart: '2026-12-14', addedByDay: { '2026-12-20': -5 } },
    { version: 1, weekStart: '2026-12-14', addedByDay: { '2026-12-20': 0 } },
    { version: 1, weekStart: '2026-12-14', addedByDay: { '2026-12-20': 2.5 } },
    { version: 1, weekStart: '2026-12-14', addedByDay: { '2026-12-20': '10' } },
    { version: 1, weekStart: '2026-12-14', addedByDay: { '2026-12-14': 30, '2026-12-15': 5 } },
    { version: 1, weekStart: '2026-12-14', addedByDay: { '2026-12-13': 5 } },
    { version: 1, weekStart: '2026-12-14', addedByDay: { '2026-12-21': 5 } },
    { version: 1, weekStart: '2026-12-14', addedByDay: { 'не-дата': 5 } },
  ];

  for (const candidate of malformed) {
    const result = S.normalizeState(candidate, now);
    assert.deepEqual(result, { version: 1, weekStart: '2026-12-14', addedByDay: {} });
    assert.equal(S.spentMinutes(result), 0);
    assert.equal(result.weekStart, S.localWeekStartKey(now));

    const schedule = S.getSchedule(candidate, now);
    assert.equal(schedule.deadline.getTime(), at(2026, 12, 20, 21, 0, 0).getTime());
    assert.equal(schedule.overdue, false);
    assert.equal(schedule.extensionMinutes, 0);
    assert.equal(schedule.remainingMs, 32400000);
  }
});

test('countdown formatting', () => {
  const cases = [
    [-5000, '00:00:00'],
    [0, '00:00:00'],
    [999, '00:00:00'],
    [1000, '00:00:01'],
    [59999, '00:00:59'],
    [60000, '00:01:00'],
    [3599999, '00:59:59'],
    [3600000, '01:00:00'],
    [75600000, '21:00:00'],
    [75661000, '21:01:01'],
  ];

  for (const [ms, expected] of cases) {
    const out = S.formatCountdown(ms);
    assert.deepEqual(Object.keys(out).sort(), ['hours', 'minutes', 'seconds']);
    assert.equal(typeof out.hours, 'string');
    assert.equal(typeof out.minutes, 'string');
    assert.equal(typeof out.seconds, 'string');
    assert.match(out.hours, /^\d{2,}$/);
    assert.match(out.minutes, /^\d{2}$/);
    assert.match(out.seconds, /^\d{2}$/);
    assert.equal(`${out.hours}:${out.minutes}:${out.seconds}`, expected, `ms=${ms}`);
  }
});

test('clock time and snapshot', () => {
  assert.equal(S.formatClockTime(at(2026, 12, 20, 21, 5)), '21:05');
  assert.equal(S.formatClockTime(at(2026, 12, 20, 0, 7)), '00:07');

  const empty = S.createEmptyState(at(2026, 12, 20, 20, 55));
  const emptySnapshot = S.buildSnapshot(empty, at(2026, 12, 20, 20, 55));
  assert.deepEqual(emptySnapshot, {
    deadlineAt: at(2026, 12, 20, 21, 0).toISOString(),
    deadlineTime: '21:00',
    remainingMs: 300000,
    overdue: false,
    extensionMinutes: 0,
    spentMinutes: 0,
    remainingBudget: 30,
    todayKey: '2026-12-20',
    weekStartKey: '2026-12-14',
  });
  assert.equal(new Date(emptySnapshot.deadlineAt).getTime(), at(2026, 12, 20, 21, 0).getTime());

  const added = S.addTime(empty, at(2026, 12, 20, 20, 55), 10);
  assert.equal(added.ok, true);
  const addedSnapshot = S.buildSnapshot(added.state, at(2026, 12, 20, 20, 55));
  assert.deepEqual(addedSnapshot, {
    deadlineAt: at(2026, 12, 20, 21, 10).toISOString(),
    deadlineTime: '21:10',
    remainingMs: 900000,
    overdue: false,
    extensionMinutes: 10,
    spentMinutes: 10,
    remainingBudget: 20,
    todayKey: '2026-12-20',
    weekStartKey: '2026-12-14',
  });

  const overdueSnapshot = S.buildSnapshot(empty, at(2026, 12, 20, 21, 0, 0));
  assert.equal(overdueSnapshot.overdue, true);
  assert.equal(overdueSnapshot.remainingMs, 0);
  assert.equal(overdueSnapshot.deadlineTime, '21:00');
  assert.equal(overdueSnapshot.spentMinutes, 0);
  assert.equal(overdueSnapshot.remainingBudget, 30);
});
