const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSnapshot, createEmptyState } = require('../../src/schedule.js');
const { buildTrayTooltip, buildTrayMenuTemplate } = require('../../src/tray-menu.js');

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
