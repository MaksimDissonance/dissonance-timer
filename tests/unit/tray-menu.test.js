const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSnapshot, createEmptyState } = require('../../src/schedule.js');
const {
  buildTrayTooltip,
  buildTrayMenuTemplate,
  buildTrayMenuKey,
} = require('../../src/tray-menu.js');

const at = (y, mo, d, h = 0, mi = 0, s = 0, ms = 0) => new Date(y, mo - 1, d, h, mi, s, ms);

// 21:00 minus 2 h 14 min 05 s = 18:45:55.
function snapshotRemaining2h14m5s() {
  const now = at(2026, 12, 20, 18, 45, 55);
  return buildSnapshot(createEmptyState(now), now);
}

function snapshotAt(now, addedByDay = {}) {
  const state = { ...createEmptyState(now), addedByDay };
  return buildSnapshot(state, now);
}

function nonSeparatorItems(template) {
  return template.filter((item) => item.type !== 'separator');
}

test('buildTrayTooltip formats the countdown and the overdue state', () => {
  const before = snapshotRemaining2h14m5s();
  assert.equal(before.remainingMs, ((2 * 60 + 14) * 60 + 5) * 1000);
  assert.equal(before.overdue, false);
  assert.equal(buildTrayTooltip(before), 'Dissonance Timer · до выключения 02:14:05');

  const after = snapshotAt(at(2026, 12, 20, 21, 5));
  assert.equal(after.overdue, true);
  assert.equal(buildTrayTooltip(after), 'Dissonance Timer · выключение…');
});

test('buildTrayMenuKey follows the displayed second and menu-relevant state', () => {
  const TWO_H14M5S = ((2 * 60 + 14) * 60 + 5) * 1000;
  // 18:45:54.100 -> 2 h 14 min 5.900 s left; displayed countdown 02:14:05.
  const base = snapshotAt(at(2026, 12, 20, 18, 45, 54, 100));
  // 18:45:54.900 -> 2 h 14 min 5.100 s left; still displayed 02:14:05.
  const sameSecond = snapshotAt(at(2026, 12, 20, 18, 45, 54, 900));
  // 18:45:55.050 -> 2 h 14 min 4.950 s left; displayed countdown 02:14:04.
  const nextSecond = snapshotAt(at(2026, 12, 20, 18, 45, 55, 50));

  assert.equal(base.remainingMs, TWO_H14M5S + 900);
  assert.equal(sameSecond.remainingMs, TWO_H14M5S + 100);
  assert.equal(nextSecond.remainingMs, TWO_H14M5S - 50);

  // Same displayed second and state -> same key (no needless rebuild).
  assert.equal(buildTrayMenuKey(base), buildTrayMenuKey(sameSecond));
  // Displayed second ticked -> different key (menu must rebuild).
  assert.notEqual(buildTrayMenuKey(base), buildTrayMenuKey(nextSecond));

  // Overdue flip.
  const overdue = snapshotAt(at(2026, 12, 20, 21, 0, 0));
  assert.equal(overdue.overdue, true);
  assert.notEqual(buildTrayMenuKey(base), buildTrayMenuKey({ ...base, overdue: true }));
  assert.notEqual(
    buildTrayMenuKey(snapshotAt(at(2026, 12, 20, 20, 59, 59, 999))),
    buildTrayMenuKey(overdue)
  );
  // The overdue key is stable while overdue with the same state.
  assert.equal(
    buildTrayMenuKey(overdue),
    buildTrayMenuKey(snapshotAt(at(2026, 12, 20, 21, 30, 0)))
  );

  // Deadline / extension change.
  const extended = snapshotAt(at(2026, 12, 20, 18, 45, 54, 100), { '2026-12-20': 10 });
  assert.equal(extended.extensionMinutes, 10);
  assert.equal(extended.deadlineTime, '21:10');
  assert.notEqual(buildTrayMenuKey(base), buildTrayMenuKey(extended));
  assert.notEqual(
    buildTrayMenuKey(base),
    buildTrayMenuKey({
      ...base,
      deadlineAt: new Date(Date.parse(base.deadlineAt) + 60000).toISOString(),
    })
  );
  assert.notEqual(buildTrayMenuKey(base), buildTrayMenuKey({ ...base, extensionMinutes: 10 }));

  // Budget / spent change.
  const budgetChanged = snapshotAt(at(2026, 12, 20, 18, 45, 54, 100), { '2026-12-18': 25 });
  assert.equal(budgetChanged.spentMinutes, 25);
  assert.equal(budgetChanged.remainingBudget, 5);
  assert.notEqual(buildTrayMenuKey(base), buildTrayMenuKey(budgetChanged));
  assert.notEqual(buildTrayMenuKey(base), buildTrayMenuKey({ ...base, remainingBudget: 25 }));
  assert.notEqual(
    buildTrayMenuKey(base),
    buildTrayMenuKey({ ...base, spentMinutes: 5, remainingBudget: 25 })
  );

  // The status row renders the snapshot's current displayed countdown.
  const statusLabel = (snapshot) =>
    nonSeparatorItems(buildTrayMenuTemplate(snapshot, { onOpen() {}, onAdd() {} }))[0].label;
  assert.equal(statusLabel(base), 'До выключения: 02:14:05');
  assert.equal(statusLabel(sameSecond), 'До выключения: 02:14:05');
  assert.equal(statusLabel(nextSecond), 'До выключения: 02:14:04');
  assert.equal(statusLabel(overdue), 'Выключение…');
});

test('buildTrayMenuTemplate labels contain no exit/stop/cancel', () => {
  const before = snapshotRemaining2h14m5s();
  assert.equal(before.remainingBudget, 30);
  const calls = { open: 0, added: [] };
  const template = buildTrayMenuTemplate(before, {
    onOpen: () => {
      calls.open += 1;
    },
    onAdd: (minutes) => calls.added.push(minutes),
  });

  assert.ok(Array.isArray(template));
  const items = nonSeparatorItems(template);
  assert.equal(items.length, 4);
  assert.deepEqual(
    items.map(({ label, enabled }) => ({ label, enabled })),
    [
      { label: 'До выключения: 02:14:05', enabled: false },
      { label: 'Открыть Dissonance Timer', enabled: true },
      { label: '+5 минут', enabled: true },
      { label: '+10 минут', enabled: true },
    ]
  );
  // Separators sit between status, open and add items; there is no fifth item.
  assert.equal(template.length, 6);
  assert.equal(template[1].type, 'separator');
  assert.equal(template[3].type, 'separator');

  const overdue = snapshotAt(at(2026, 12, 20, 21, 5));
  const overdueItems = nonSeparatorItems(buildTrayMenuTemplate(overdue, { onOpen() {}, onAdd() {} }));
  assert.equal(overdueItems.length, 4);
  assert.equal(overdueItems[0].label, 'Выключение…');
  assert.equal(overdueItems[0].enabled, false);
  assert.equal(overdueItems[1].label, 'Открыть Dissonance Timer');
  assert.equal(overdueItems[1].enabled, true);
  assert.equal(overdueItems[2].label, '+5 минут');
  assert.equal(overdueItems[2].enabled, false);
  assert.equal(overdueItems[3].label, '+10 минут');
  assert.equal(overdueItems[3].enabled, false);

  const allLabels = [...items, ...overdueItems].map((item) => item.label).join(' | ');
  assert.doesNotMatch(allLabels, /выход|закрыть|quit|exit|стоп|останов|пауза|отмен/i);
});

test('enabled states follow budget', () => {
  const now = at(2026, 12, 20, 20, 55);
  const byLabel = (snapshot) => {
    const items = nonSeparatorItems(buildTrayMenuTemplate(snapshot, { onOpen() {}, onAdd() {} }));
    return Object.fromEntries(items.map((item) => [item.label, item.enabled]));
  };

  // 25 minutes spent -> 5 remaining: only +5 fits.
  const fiveLeft = snapshotAt(now, { '2026-12-20': 25 });
  assert.equal(fiveLeft.remainingBudget, 5);
  const fiveLeftItems = byLabel(fiveLeft);
  assert.equal(fiveLeftItems['+5 минут'], true);
  assert.equal(fiveLeftItems['+10 минут'], false);

  const allSpent = snapshotAt(now, { '2026-12-20': 30 });
  assert.equal(allSpent.remainingBudget, 0);
  const allSpentItems = byLabel(allSpent);
  assert.equal(allSpentItems['+5 минут'], false);
  assert.equal(allSpentItems['+10 минут'], false);

  // 5 minutes spent -> 25 remaining: both steps fit.
  const twentyFiveLeft = snapshotAt(now, { '2026-12-18': 5 });
  assert.equal(twentyFiveLeft.remainingBudget, 25);
  const twentyFiveLeftItems = byLabel(twentyFiveLeft);
  assert.equal(twentyFiveLeftItems['+5 минут'], true);
  assert.equal(twentyFiveLeftItems['+10 минут'], true);

  // 20 spent -> 10 remaining: both steps still fit exactly.
  const tenLeftItems = byLabel(snapshotAt(now, { '2026-12-20': 20 }));
  assert.equal(tenLeftItems['+5 минут'], true);
  assert.equal(tenLeftItems['+10 минут'], true);

  // Overdue with the full budget: both additions are disabled.
  const overdueItems = byLabel(snapshotAt(at(2026, 12, 20, 21, 0)));
  assert.equal(overdueItems['Выключение…'], false);
  assert.equal(overdueItems['+5 минут'], false);
  assert.equal(overdueItems['+10 минут'], false);
});

test('callbacks work', () => {
  const snapshot = snapshotRemaining2h14m5s();
  const calls = { open: 0, added: [] };
  const items = nonSeparatorItems(
    buildTrayMenuTemplate(snapshot, {
      onOpen: () => {
        calls.open += 1;
      },
      onAdd: (minutes) => calls.added.push(minutes),
    })
  );
  const [status, open, add5, add10] = items;

  assert.equal(status.click, undefined);
  assert.equal(typeof open.click, 'function');
  open.click();
  assert.equal(calls.open, 1);

  add5.click();
  add10.click();
  assert.deepEqual(calls.added, [5, 10]);

  // Disabled entries either have no handler or a handler that is safe to call.
  for (const item of [status]) {
    assert.equal(item.enabled, false);
    if (typeof item.click === 'function') item.click();
  }
  assert.equal(calls.open, 1);
  assert.deepEqual(calls.added, [5, 10]);
});

test('disabled add entries are safe even if a click handler is invoked', () => {
  const snapshot = snapshotAt(at(2026, 12, 20, 20, 55), { '2026-12-20': 25 });
  const calls = { open: 0, added: [] };
  const items = nonSeparatorItems(
    buildTrayMenuTemplate(snapshot, {
      onOpen: () => {
        calls.open += 1;
      },
      onAdd: (minutes) => calls.added.push(minutes),
    })
  );
  const [, , add5, add10] = items;
  assert.equal(add5.enabled, true);
  assert.equal(add10.enabled, false);

  assert.equal(typeof add5.click, 'function');
  // A disabled item must not add time even if its handler gets invoked.
  if (typeof add10.click === 'function') add10.click();
  assert.deepEqual(calls.added, []);
  add5.click();
  assert.deepEqual(calls.added, [5]);
});
