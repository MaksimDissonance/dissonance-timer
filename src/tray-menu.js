'use strict';

const { ADD_OPTIONS, formatCountdown } = require('./schedule.js');

const APP_NAME = 'Dissonance Timer';

function formatHms(remainingMs) {
  const { hours, minutes, seconds } = formatCountdown(remainingMs);
  return `${hours}:${minutes}:${seconds}`;
}

function buildTrayTooltip(snapshot) {
  if (snapshot.overdue) {
    return `${APP_NAME} · выключение…`;
  }
  return `${APP_NAME} · до выключения ${formatHms(snapshot.remainingMs)}`;
}

// Stable key describing everything the tray context menu renders: the
// displayed countdown (to the second) plus the fields that drive the labels
// and enabled states. Callers rebuild the native menu only when it changes.
function buildTrayMenuKey(snapshot) {
  const { hours, minutes, seconds } = formatCountdown(snapshot.remainingMs);
  return [
    hours,
    minutes,
    seconds,
    snapshot.deadlineAt,
    snapshot.deadlineTime,
    snapshot.overdue ? '1' : '0',
    snapshot.extensionMinutes,
    snapshot.spentMinutes,
    snapshot.remainingBudget,
  ].join('|');
}

// The tray menu only carries status, opening the window and the two allowed
// additions. There is intentionally no exit, pause or cancel entry.
function buildTrayMenuTemplate(snapshot, { onOpen = () => {}, onAdd = () => {} } = {}) {
  const overdue = Boolean(snapshot.overdue);
  const remainingBudget = Number(snapshot.remainingBudget) || 0;

  const statusItem = {
    label: overdue ? 'Выключение…' : `До выключения: ${formatHms(snapshot.remainingMs)}`,
    enabled: false,
  };

  const openItem = {
    label: `Открыть ${APP_NAME}`,
    enabled: true,
    click: () => onOpen(),
  };

  const addItems = ADD_OPTIONS.map((minutes) => {
    const enabled = !overdue && remainingBudget >= minutes;
    const item = { label: `+${minutes} минут`, enabled };
    if (enabled) {
      item.click = () => onAdd(minutes);
    }
    return item;
  });

  return [statusItem, { type: 'separator' }, openItem, { type: 'separator' }, ...addItems];
}

module.exports = {
  buildTrayTooltip,
  buildTrayMenuKey,
  buildTrayMenuTemplate,
};
