// Captures the real Electron window in test mode for visual review.
// Writes PNGs (528x272, transparent corners) into artifacts/ and copies the
// best one to docs/ui-preview.png. Never runs without NORI_TEST_MODE=1.
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { ROOT, launchApp, closeApp, waitFor } from '../tests/helpers/app-harness.mjs';

const ARTIFACTS = path.join(ROOT, 'artifacts');
const PREVIEW = path.join(ROOT, 'docs', 'ui-preview.png');

async function ui(page) {
  return page.evaluate(() => ({
    hours: document.getElementById('hours').textContent,
    minutes: document.getElementById('minutes').textContent,
    seconds: document.getElementById('seconds').textContent,
    when: document.getElementById('shutdown-when').textContent,
    budget: document.getElementById('budget').textContent,
  }));
}

async function waitUi(page, expected) {
  return waitFor(async () => {
    const current = await ui(page);
    for (const [key, value] of Object.entries(expected)) {
      if (current[key] !== value) return false;
    }
    return current;
  }, 5000);
}

async function shot(page, name) {
  const file = path.join(ARTIFACTS, name);
  await page.screenshot({ path: file, omitBackground: true });
  const meta = await sharp(file).metadata();
  console.log(`${name}: ${meta.width}x${meta.height} (${meta.channels} channels, alpha=${Boolean(meta.hasAlpha)})`);
  return file;
}

async function main() {
  await fs.mkdir(ARTIFACTS, { recursive: true });

  const { app, page, userDataDir } = await launchApp({ now: '2026-12-20T20:55:00', frozen: true });
  try {
    await waitUi(page, { minutes: '05', seconds: '00', when: 'сегодня в 21:00' });
    const initialFile = await shot(page, 'ui-initial.png');

    await page.click('#open-schedule');
    await waitFor(() => page.locator('#info-popover').isVisible());
    await shot(page, 'ui-schedule.png');

    await page.click('#open-rules');
    await waitFor(async () => (await page.textContent('#info-title')) === 'Правила');
    await shot(page, 'ui-rules.png');
    await page.keyboard.press('Escape');

    await page.click('#add-5');
    await waitUi(page, { minutes: '10', when: 'сегодня в 21:05', budget: 'осталось 25 из 30 мин' });
    await shot(page, 'ui-added.png');

    await page.click('#add-10');
    await waitUi(page, { minutes: '20', budget: 'осталось 15 из 30 мин' });
    await page.click('#add-10');
    await waitUi(page, { minutes: '30', budget: 'осталось 5 из 30 мин' });
    await page.click('#add-5');
    await waitUi(page, { minutes: '35', when: 'сегодня в 21:30', budget: 'лимит исчерпан · сброс в пн' });
    await shot(page, 'ui-limit.png');

    await fs.copyFile(initialFile, PREVIEW);
    console.log(`Copied ui-initial.png -> ${path.relative(ROOT, PREVIEW)}`);
  } finally {
    await closeApp(app, userDataDir);
  }

  const overdueRun = await launchApp({ now: '2026-12-20T21:05:00', frozen: true });
  try {
    await waitUi(overdueRun.page, { minutes: '00', when: 'выключение…' });
    await shot(overdueRun.page, 'ui-overdue.png');
  } finally {
    await closeApp(overdueRun.app, overdueRun.userDataDir);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
