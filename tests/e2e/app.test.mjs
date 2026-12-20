import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  ROOT,
  delay,
  electronPath,
  launchApp,
  closeApp,
  makeUserDataDir,
  removeDir,
  waitFor,
} from '../helpers/app-harness.mjs';

const EXPECTED_BUTTON_IDS = ['open-schedule', 'open-rules', 'hide-window', 'add-5', 'add-10'];

async function readUi(page) {
  return page.evaluate(() => ({
    hours: document.getElementById('hours').textContent,
    minutes: document.getElementById('minutes').textContent,
    seconds: document.getElementById('seconds').textContent,
    when: document.getElementById('shutdown-when').textContent,
    budget: document.getElementById('budget').textContent,
    add5Enabled: !document.getElementById('add-5').disabled,
    add10Enabled: !document.getElementById('add-10').disabled,
  }));
}

async function waitForUi(page, expected, timeout = 5000) {
  return waitFor(async () => {
    const ui = await readUi(page);
    for (const [key, value] of Object.entries(expected)) {
      if (ui[key] !== value) return false;
    }
    return ui;
  }, timeout);
}

async function telemetry(page) {
  return page.evaluate(() => window.dissonance.test.getTelemetry());
}

async function readState(userDataDir) {
  return JSON.parse(fs.readFileSync(path.join(userDataDir, 'state.json'), 'utf8'));
}

async function runIsolated(options, body) {
  const { app, page, userDataDir } = await launchApp(options);
  try {
    await body({ app, page, userDataDir });
  } finally {
    await closeApp(app, userDataDir);
  }
}

test('initial UI has only expected controls', async () => {
  await runIsolated({ now: '2026-12-20T20:55:00', frozen: true }, async ({ page }) => {
    assert.equal(await page.title(), 'Dissonance Timer');
    assert.equal(await page.textContent('.brand-name'), 'Dissonance Timer');

    const ui = await readUi(page);
    assert.equal(ui.hours, '00');
    assert.equal(ui.minutes, '05');
    assert.equal(ui.seconds, '00');
    assert.equal(ui.when, 'сегодня в 21:00');
    assert.equal(ui.budget, 'осталось 30 из 30 мин');
    assert.equal(ui.add5Enabled, true);
    assert.equal(ui.add10Enabled, true);

    assert.deepEqual(await page.locator('.label').allTextContents(), ['ЧАСЫ', 'МИНУТЫ', 'СЕКУНДЫ']);
    assert.deepEqual(await page.locator('.colon').allTextContents(), [':', ':']);
    assert.equal(await page.locator('#time-grid').getAttribute('aria-live'), 'off');
    assert.equal(await page.locator('#time-grid').getAttribute('aria-label'), 'До выключения 00:05:00');

    assert.equal(await page.locator('button').count(), 5);
    const ids = await page.locator('button').evaluateAll((buttons) => buttons.map((b) => b.id));
    assert.deepEqual(ids, EXPECTED_BUTTON_IDS);
    const types = await page.locator('button').evaluateAll((buttons) => buttons.map((b) => b.type));
    assert.deepEqual(types, ['button', 'button', 'button', 'button', 'button']);

    const bodyText = await page.evaluate(() => document.body.innerText);
    assert.doesNotMatch(bodyText, /▷/);
    assert.doesNotMatch(bodyText, /Nori/i);
    assert.doesNotMatch(bodyText, /стоп|пауза|отмен|останов|выход|запустить/i);

    const markup = await page.evaluate(() => document.documentElement.outerHTML);
    assert.doesNotMatch(markup, /Nori/i);
    assert.ok(!markup.includes('▷'));

    assert.equal(await page.locator('.play, .budget-dots').count(), 0);
    assert.equal(await page.locator('.budget-dots, [class*="play"]').count(), 0);
  });
});

test('additions and weekly limit', async () => {
  await runIsolated({ now: '2026-12-20T20:55:00', frozen: true }, async ({ page, userDataDir }) => {
    await page.click('#add-5');
    let ui = await waitForUi(page, {
      hours: '00',
      minutes: '10',
      seconds: '00',
      when: 'сегодня в 21:05',
      budget: 'осталось 25 из 30 мин',
      add5Enabled: true,
      add10Enabled: true,
    });

    await page.click('#add-10');
    await waitForUi(page, {
      hours: '00',
      minutes: '20',
      seconds: '00',
      when: 'сегодня в 21:15',
      budget: 'осталось 15 из 30 мин',
      add5Enabled: true,
      add10Enabled: true,
    });

    await page.click('#add-10');
    ui = await waitForUi(page, {
      hours: '00',
      minutes: '30',
      seconds: '00',
      when: 'сегодня в 21:25',
      budget: 'осталось 5 из 30 мин',
      add5Enabled: true,
      add10Enabled: false,
    });
    assert.equal(
      await page.locator('#add-10').getAttribute('title'),
      'Осталось 5 мин до конца недели'
    );

    await page.click('#add-5');
    ui = await waitForUi(page, {
      hours: '00',
      minutes: '35',
      seconds: '00',
      when: 'сегодня в 21:30',
      budget: 'лимит исчерпан · сброс в пн',
      add5Enabled: false,
      add10Enabled: false,
    });
    assert.equal(
      await page.locator('#add-5').getAttribute('aria-label'),
      'Недельный лимит 30 минут исчерпан. Сброс в понедельник в 00:00'
    );

    const state = await readState(userDataDir);
    assert.equal(state.version, 1);
    assert.equal(state.weekStart, '2026-12-14');
    assert.equal(state.addedByDay['2026-12-20'], 30);

    const invalid = await page.evaluate(() => window.dissonance.addTime(15));
    assert.deepEqual(invalid, { ok: false, reason: 'invalid_step' });
    assert.deepEqual(await readUi(page), ui);
    assert.equal((await readState(userDataDir)).addedByDay['2026-12-20'], 30);
  });
});

test('persistence across restart', async () => {
  const userDataDir = makeUserDataDir();
  try {
    const first = await launchApp({ now: '2026-12-20T20:50:00', frozen: true, userDataDir });
    try {
      await first.page.click('#add-10');
      await waitForUi(first.page, {
        hours: '00',
        minutes: '20',
        seconds: '00',
        when: 'сегодня в 21:10',
        budget: 'осталось 20 из 30 мин',
      });
      await first.page.click('#add-5');
      await waitForUi(first.page, {
        hours: '00',
        minutes: '25',
        seconds: '00',
        when: 'сегодня в 21:15',
        budget: 'осталось 15 из 30 мин',
      });
    } finally {
      await first.app.close();
    }

    const second = await launchApp({ now: '2026-12-20T21:00:00', frozen: true, userDataDir });
    try {
      const ui = await waitForUi(second.page, {
        hours: '00',
        minutes: '15',
        seconds: '00',
        when: 'сегодня в 21:15',
        budget: 'осталось 15 из 30 мин',
        add5Enabled: true,
        add10Enabled: true,
      });
      assert.equal(ui.when, 'сегодня в 21:15');
      const state = await readState(userDataDir);
      assert.equal(state.addedByDay['2026-12-20'], 15);
      // 21:00 has passed for the base deadline, but the extension keeps it open.
      assert.equal((await telemetry(second.page)).shutdownCount, 0);
    } finally {
      await closeApp(second.app, null);
    }
  } finally {
    removeDir(userDataDir);
  }
});

test('Monday resets week', async () => {
  const userDataDir = makeUserDataDir();
  try {
    fs.writeFileSync(
      path.join(userDataDir, 'state.json'),
      JSON.stringify({ version: 1, weekStart: '2026-12-14', addedByDay: { '2026-12-20': 30 } }),
      'utf8'
    );
    const { app, page } = await launchApp({ now: '2026-12-21T00:00:00', frozen: true, userDataDir });
    try {
      await waitForUi(page, {
        hours: '21',
        minutes: '00',
        seconds: '00',
        when: 'сегодня в 21:00',
        budget: 'осталось 30 из 30 мин',
        add5Enabled: true,
        add10Enabled: true,
      });
      const state = await readState(userDataDir);
      assert.equal(state.weekStart, '2026-12-21');
      assert.deepEqual(state.addedByDay, {});
    } finally {
      await closeApp(app, null);
    }
  } finally {
    removeDir(userDataDir);
  }
});

test('after deadline shows zero, disables adding and records one shutdown', async () => {
  await runIsolated({ now: '2026-12-20T21:05:00', frozen: true }, async ({ page }) => {
    await waitForUi(page, {
      hours: '00',
      minutes: '00',
      seconds: '00',
      when: 'выключение…',
      budget: 'осталось 30 из 30 мин',
      add5Enabled: false,
      add10Enabled: false,
    });
    assert.equal(await page.locator('#add-5').getAttribute('title'), 'Время выключения наступило');
    assert.equal(await page.locator('#add-10').getAttribute('aria-label'), 'Время выключения наступило');

    await waitFor(async () => (await telemetry(page)).shutdownCount === 1);
    await delay(700);
    assert.equal((await telemetry(page)).shutdownCount, 1);
    // The window stays alive in test mode.
    assert.equal(await page.locator('#time-grid').isVisible(), true);
  });
});

test('deadline triggers once with running clock', async () => {
  await runIsolated({ now: '2026-12-20T20:59:57', frozen: false }, async ({ page }) => {
    await waitFor(async () => (await telemetry(page)).shutdownCount === 1, 8000);
    await waitForUi(page, {
      hours: '00',
      minutes: '00',
      seconds: '00',
      when: 'выключение…',
      add5Enabled: false,
      add10Enabled: false,
    });
    await delay(700);
    assert.equal((await telemetry(page)).shutdownCount, 1);
  });
});

test('adding time postpones actual deadline', async () => {
  await runIsolated({ now: '2026-12-20T20:59:50', frozen: false }, async ({ page }) => {
    // Must land before 21:00; a disabled button fails the click instead of passing.
    await page.click('#add-5', { timeout: 5000 });
    await waitForUi(page, { when: 'сегодня в 21:05', minutes: '05' }, 3000);

    // Cross the original 21:00 deadline while the app keeps running.
    await delay(12000);

    assert.equal((await telemetry(page)).shutdownCount, 0);
    const snapshot = await page.evaluate(() => window.dissonance.getSnapshot());
    assert.equal(snapshot.overdue, false);
    assert.ok(snapshot.remainingMs > 0);

    const ui = await waitFor(async () => {
      const current = await readUi(page);
      if (!current.add5Enabled) return false;
      if (current.minutes !== '04' && current.minutes !== '05') return false;
      if (current.when !== 'сегодня в 21:05') return false;
      return current;
    }, 4000);
    assert.ok(ui.minutes === '04' || ui.minutes === '05');
  });
});

test('info popovers', async () => {
  await runIsolated({ now: '2026-12-20T20:55:00', frozen: true }, async ({ page }) => {
    const popover = page.locator('#info-popover');
    assert.equal(await popover.isVisible(), false);
    assert.equal(await page.locator('#open-schedule').getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('#open-rules').getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('#open-schedule').getAttribute('aria-controls'), 'info-popover');
    assert.equal(await page.locator('#open-rules').getAttribute('aria-controls'), 'info-popover');

    await page.click('#open-schedule');
    assert.equal(await popover.isVisible(), true);
    assert.equal(await page.textContent('#info-title'), 'Расписание');
    assert.equal(await page.locator('#info-list li').count(), 4);
    assert.deepEqual(await page.locator('#info-list li').allTextContents(), [
      'Каждый день в 21:00 по локальному времени.',
      'Кнопки «+5 мин» и «+10 мин» сдвигают только сегодняшнее выключение.',
      'Если компьютер спал или был выключен, при включении до полуночи он выключится сразу; после полуночи таймер дождётся следующих 21:00.',
      'В 21:00 Windows завершит работу сразу — отменить выключение из приложения нельзя.',
    ]);
    assert.equal(await page.locator('#info-version').isVisible(), false);
    assert.equal(await page.locator('#open-schedule').getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('#open-rules').getAttribute('aria-expanded'), 'false');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'info-popover');

    await page.click('#open-rules');
    assert.equal(await popover.isVisible(), true);
    assert.equal(await page.textContent('#info-title'), 'Правила');
    assert.equal(await page.locator('#info-list li').count(), 4);
    assert.deepEqual(await page.locator('#info-list li').allTextContents(), [
      'Лимит добавленного времени — 30 минут в календарную неделю, с понедельника 00:00.',
      'Добавлять можно только по 5 или 10 минут.',
      'Таймер работает постоянно: его нельзя поставить на паузу, отключить или остановить.',
      'Окно закрывается в трей, приложение запускается вместе с Windows.',
    ]);
    assert.equal(await page.locator('#info-version').isVisible(), true);
    assert.equal(await page.textContent('#info-version'), 'Dissonance Timer 1.0.0');
    assert.equal(await page.locator('#open-schedule').getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('#open-rules').getAttribute('aria-expanded'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'info-popover');

    await page.keyboard.press('Escape');
    assert.equal(await popover.isVisible(), false);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'open-rules');
    assert.equal(await page.locator('#open-rules').getAttribute('aria-expanded'), 'false');

    await page.click('#open-schedule');
    assert.equal(await popover.isVisible(), true);
    await page.mouse.click(30, 100);
    assert.equal(await popover.isVisible(), false);
    assert.equal(await page.locator('#open-schedule').getAttribute('aria-expanded'), 'false');

    const ui = await readUi(page);
    assert.equal(`${ui.hours}:${ui.minutes}:${ui.seconds}`, '00:05:00');
  });
});

test('hide to tray keeps app alive and can be shown again', async () => {
  await runIsolated({ now: '2026-12-20T20:55:00', frozen: true }, async ({ app, page }) => {
    const isVisible = () =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible());
    const windowCount = () =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

    assert.equal(await isVisible(), true);
    await page.click('#hide-window');
    await waitFor(async () => (await isVisible()) === false);
    assert.equal(await windowCount(), 1);

    await app.evaluate(({ app: electronApp }) => {
      electronApp.emit('second-instance');
    });
    await waitFor(async () => (await isVisible()) === true);
    assert.equal(await windowCount(), 1);
    // The timer keeps rendering after the round-trip through the tray.
    const ui = await readUi(page);
    assert.equal(`${ui.hours}:${ui.minutes}:${ui.seconds}`, '00:05:00');
  });
});

test('window close hides to tray and the timer process stays alive', async () => {
  await runIsolated({ now: '2026-12-20T20:55:00', frozen: true }, async ({ app, page }) => {
    const isVisible = () =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible());
    const windowCount = () =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].close();
    });
    await waitFor(async () => (await isVisible()) === false);
    assert.equal(await windowCount(), 1);
    // The process, IPC and countdown still work after the close attempt.
    assert.deepEqual(await telemetry(page), { shutdownCount: 0 });
    assert.equal((await readUi(page)).minutes, '05');

    await app.evaluate(({ app: electronApp }) => {
      electronApp.emit('second-instance');
    });
    await waitFor(async () => (await isVisible()) === true);
  });
});

test('second launch shows the running instance instead of starting another one', async () => {
  await runIsolated({ now: '2026-12-20T20:55:00', frozen: true, args: ['--hidden'] }, async ({ app, userDataDir }) => {
    const isVisible = () =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible());
    assert.equal(await isVisible(), false);

    const secondCode = await new Promise((resolve, reject) => {
      const child = spawn(electronPath, [ROOT], {
        cwd: ROOT,
        env: {
          ...process.env,
          NORI_TEST_MODE: '1',
          NORI_TEST_NOW: '2026-12-20T20:55:00',
          NORI_TEST_FROZEN: '1',
          NORI_TEST_USER_DATA: userDataDir,
        },
        stdio: 'ignore',
        windowsHide: true,
      });
      const guard = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // Ignore kill failures.
        }
        reject(new Error('second instance did not exit'));
      }, 15000);
      child.on('error', (error) => {
        clearTimeout(guard);
        reject(error);
      });
      child.on('exit', (code) => {
        clearTimeout(guard);
        resolve(code);
      });
    });

    assert.equal(secondCode, 0);
    await waitFor(async () => (await isVisible()) === true, 6000);
    assert.equal(
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
      1
    );
  });
});

test('save failure keeps the previous deadline and shows a temporary error', async () => {
  const { app, page, userDataDir } = await launchApp({ now: '2026-12-20T20:55:00', frozen: true });
  const stateFile = path.join(userDataDir, 'state.json');
  const budgetState = () =>
    page.evaluate(() => ({
      text: document.getElementById('budget').textContent,
      className: document.getElementById('budget').className,
    }));
  try {
    await page.click('#add-5');
    await waitForUi(page, {
      minutes: '10',
      when: 'сегодня в 21:05',
      budget: 'осталось 25 из 30 мин',
    });

    fs.chmodSync(stateFile, 0o444);
    await page.click('#add-10');

    await waitFor(async () => (await budgetState()).text === 'не удалось сохранить', 4000);
    const during = await budgetState();
    assert.match(during.className, /\bis-error\b/);
    const ui = await readUi(page);
    assert.equal(ui.minutes, '10');
    assert.equal(ui.when, 'сегодня в 21:05');
    // Adding is not blocked by the error state.
    assert.equal(ui.add5Enabled, true);
    assert.equal(ui.add10Enabled, true);
    assert.equal((await readState(userDataDir)).addedByDay['2026-12-20'], 5);

    // The error text is temporary and the normal budget text comes back.
    await waitFor(async () => {
      const current = await budgetState();
      return current.text === 'осталось 25 из 30 мин' && !/\bis-error\b/.test(current.className);
    }, 4500);

    // Once the disk is writable again the same action succeeds.
    fs.chmodSync(stateFile, 0o666);
    await page.click('#add-10');
    await waitForUi(page, {
      minutes: '20',
      when: 'сегодня в 21:15',
      budget: 'осталось 15 из 30 мин',
    });
    assert.equal((await readState(userDataDir)).addedByDay['2026-12-20'], 15);
  } finally {
    try {
      fs.chmodSync(stateFile, 0o666);
    } catch {
      // The file may not exist if the app failed before the first save.
    }
    await closeApp(app, userDataDir);
  }
});

test('window.open, external navigation and the application menu are denied', async () => {
  await runIsolated({ now: '2026-12-20T20:55:00', frozen: true }, async ({ app, page }) => {
    const csp = await page.getAttribute('meta[http-equiv="Content-Security-Policy"]', 'content');
    assert.equal(
      csp,
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
    );

    const opened = await page.evaluate(() => window.open('https://example.com/'));
    assert.equal(opened, null);
    assert.equal(
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
      1
    );

    const before = page.url();
    await page.evaluate(() => {
      window.location.href = 'https://example.com/';
    });
    await delay(500);
    assert.equal(page.url(), before);
    assert.equal((await readUi(page)).minutes, '05');
    assert.equal(await app.evaluate(({ Menu }) => Menu.getApplicationMenu() === null), true);
  });
});

test('--hidden starts without showing the window until second instance', async () => {
  await runIsolated({ now: '2026-12-20T20:55:00', frozen: true, args: ['--hidden'] }, async ({ app, page }) => {
    const isVisible = () =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible());
    const ui = await readUi(page);
    assert.equal(`${ui.hours}:${ui.minutes}:${ui.seconds}`, '00:05:00');
    assert.equal(await isVisible(), false);
    await app.evaluate(({ app: electronApp }) => {
      electronApp.emit('second-instance');
    });
    await waitFor(async () => (await isVisible()) === true);
  });
});

test('test telemetry returns a copy of the shutdown counter', async () => {
  await runIsolated({ now: '2026-12-20T20:55:00', frozen: true }, async ({ page }) => {
    const first = await telemetry(page);
    assert.deepEqual(first, { shutdownCount: 0 });
    first.shutdownCount = 99;
    assert.deepEqual(await telemetry(page), { shutdownCount: 0 });
  });
});

function runScheduledMode(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(electronPath, [ROOT, '--scheduled-shutdown'], {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: 'ignore',
      windowsHide: true,
    });
    const guard = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Ignore kill failures.
      }
      reject(new Error('--scheduled-shutdown run timed out'));
    }, 20000);
    child.on('error', (error) => {
      clearTimeout(guard);
      reject(error);
    });
    child.on('exit', (code) => {
      clearTimeout(guard);
      resolve(code);
    });
  });
}

test('--scheduled-shutdown fires only when the actual deadline is overdue', async () => {
  const dir = makeUserDataDir();
  try {
    const profile = path.join(dir, 'profile');
    const marker = path.join(dir, 'shutdown-marker.txt');
    const baseEnv = {
      NORI_TEST_MODE: '1',
      NORI_TEST_FROZEN: '1',
      NORI_TEST_USER_DATA: profile,
      NORI_TEST_SHUTDOWN_MARKER: marker,
    };
    const markerLines = () =>
      fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').trim().split('\n').filter(Boolean).length : 0;

    // Before the deadline: exits cleanly, no shutdown attempt.
    assert.equal(await runScheduledMode({ ...baseEnv, NORI_TEST_NOW: '2026-12-20T20:55:00' }), 0);
    assert.equal(markerLines(), 0);

    // After the base deadline: exactly one shutdown attempt.
    assert.equal(await runScheduledMode({ ...baseEnv, NORI_TEST_NOW: '2026-12-20T21:05:00' }), 0);
    assert.equal(markerLines(), 1);

    // Simulate +10 minutes for today (Dec 20 is in the week of Dec 14).
    // A stale 21:00 task must not shut down when the real deadline is 21:10.
    fs.writeFileSync(
      path.join(profile, 'state.json'),
      JSON.stringify({ version: 1, weekStart: '2026-12-14', addedByDay: { '2026-12-20': 10 } }),
      'utf8'
    );
    assert.equal(await runScheduledMode({ ...baseEnv, NORI_TEST_NOW: '2026-12-20T20:59:00' }), 0);
    assert.equal(await runScheduledMode({ ...baseEnv, NORI_TEST_NOW: '2026-12-20T21:05:00' }), 0);
    assert.equal(markerLines(), 1);

    // At the postponed deadline it fires.
    assert.equal(await runScheduledMode({ ...baseEnv, NORI_TEST_NOW: '2026-12-20T21:10:00' }), 0);
    assert.equal(markerLines(), 2);
  } finally {
    removeDir(dir);
  }
});
