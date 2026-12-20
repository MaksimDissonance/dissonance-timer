'use strict';

const SHUTDOWN_HOUR = 21;
const WEEKLY_LIMIT_MINUTES = 30;
const ADD_OPTIONS = Object.freeze([5, 10]);
const STATE_VERSION = 1;

const STEP_MINUTES = 5;
const DAYS_IN_WEEK = 7;
const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;

function pad2(value) {
  return String(value).padStart(2, '0');
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// Local calendar date as YYYY-MM-DD.
function localDateKey(date) {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = pad2(date.getMonth() + 1);
  const day = pad2(date.getDate());
  return `${year}-${month}-${day}`;
}

// Local Monday of the week containing date, as YYYY-MM-DD.
function localWeekStartKey(date) {
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const daysSinceMonday = (date.getDay() + 6) % 7;
  monday.setDate(monday.getDate() - daysSinceMonday);
  return localDateKey(monday);
}

function createEmptyState(now) {
  return {
    version: STATE_VERSION,
    weekStart: localWeekStartKey(now),
    addedByDay: {},
  };
}

function weekDateKeys(weekStart) {
  const [year, month, day] = weekStart.split('-').map(Number);
  const keys = new Set();
  for (let offset = 0; offset < DAYS_IN_WEEK; offset += 1) {
    keys.add(localDateKey(new Date(year, month - 1, day + offset)));
  }
  return keys;
}

// Returns the same object when valid, otherwise a fresh empty state for now's week.
function normalizeState(state, now) {
  if (!isPlainObject(state)) return createEmptyState(now);
  if (state.version !== STATE_VERSION) return createEmptyState(now);
  if (state.weekStart !== localWeekStartKey(now)) return createEmptyState(now);
  if (!isPlainObject(state.addedByDay)) return createEmptyState(now);

  const allowedKeys = weekDateKeys(state.weekStart);
  let total = 0;
  for (const key of Object.keys(state.addedByDay)) {
    const minutes = state.addedByDay[key];
    if (!allowedKeys.has(key)) return createEmptyState(now);
    if (typeof minutes !== 'number' || !Number.isInteger(minutes)) {
      return createEmptyState(now);
    }
    if (minutes <= 0 || minutes % STEP_MINUTES !== 0) return createEmptyState(now);
    total += minutes;
  }
  if (total > WEEKLY_LIMIT_MINUTES) return createEmptyState(now);

  return state;
}

function spentMinutes(state) {
  let total = 0;
  for (const minutes of Object.values(state.addedByDay)) {
    total += minutes;
  }
  return total;
}

function extensionForDay(state, date) {
  return state.addedByDay[localDateKey(date)] || 0;
}

function getSchedule(state, now) {
  const valid = normalizeState(state, now);
  const todayKey = localDateKey(now);
  const weekStartKey = localWeekStartKey(now);
  const extensionMinutes = extensionForDay(valid, now);
  const deadline = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    SHUTDOWN_HOUR,
    extensionMinutes,
    0,
    0
  );
  const remainingMs = Math.max(0, deadline.getTime() - now.getTime());
  const overdue = now.getTime() >= deadline.getTime();

  return { deadline, overdue, remainingMs, extensionMinutes, todayKey, weekStartKey };
}

function addTime(state, now, minutes) {
  if (!ADD_OPTIONS.includes(minutes)) {
    return { ok: false, reason: 'invalid_step' };
  }

  const valid = normalizeState(state, now);
  const schedule = getSchedule(valid, now);
  if (schedule.overdue) {
    return { ok: false, reason: 'deadline_passed' };
  }
  if (spentMinutes(valid) + minutes > WEEKLY_LIMIT_MINUTES) {
    return { ok: false, reason: 'limit_exceeded' };
  }

  const todayKey = schedule.todayKey;
  const addedToday = (valid.addedByDay[todayKey] || 0) + minutes;
  const nextState = {
    version: STATE_VERSION,
    weekStart: valid.weekStart,
    addedByDay: { ...valid.addedByDay, [todayKey]: addedToday },
  };

  return { ok: true, state: nextState, schedule: getSchedule(nextState, now) };
}

// Rounds down to whole seconds; hours are total hours, not modulo 24.
function formatCountdown(ms) {
  const totalSeconds = Math.floor(Math.max(0, ms) / MS_PER_SECOND);
  const hours = Math.floor(totalSeconds / SECONDS_PER_HOUR);
  const minutes = Math.floor((totalSeconds % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);
  const seconds = totalSeconds % SECONDS_PER_MINUTE;
  return { hours: pad2(hours), minutes: pad2(minutes), seconds: pad2(seconds) };
}

function formatClockTime(date) {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function buildSnapshot(state, now) {
  const valid = normalizeState(state, now);
  const schedule = getSchedule(valid, now);
  const spent = spentMinutes(valid);

  return {
    deadlineAt: schedule.deadline.toISOString(),
    deadlineTime: formatClockTime(schedule.deadline),
    remainingMs: schedule.remainingMs,
    overdue: schedule.overdue,
    extensionMinutes: schedule.extensionMinutes,
    spentMinutes: spent,
    remainingBudget: Math.max(0, WEEKLY_LIMIT_MINUTES - spent),
    todayKey: schedule.todayKey,
    weekStartKey: schedule.weekStartKey,
  };
}

module.exports = {
  SHUTDOWN_HOUR,
  WEEKLY_LIMIT_MINUTES,
  ADD_OPTIONS,
  STATE_VERSION,
  localDateKey,
  localWeekStartKey,
  createEmptyState,
  normalizeState,
  spentMinutes,
  extensionForDay,
  getSchedule,
  addTime,
  formatCountdown,
  formatClockTime,
  buildSnapshot,
};
