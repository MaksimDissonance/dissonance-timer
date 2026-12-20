// Launches the real Electron app in test mode for E2E tests and UI captures.
// NORI_TEST_MODE=1 makes shutdown, Task Scheduler and autostart harmless.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

export const electronPath = require('electron');
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function makeUserDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dissonance-e2e-'));
}

export async function launchApp({
  now = '2026-12-20T20:55:00',
  frozen = true,
  userDataDir = makeUserDataDir(),
  args = [],
  env = {},
} = {}) {
  const { _electron: electron } = require('playwright-core');
  const app = await electron.launch({
    executablePath: electronPath,
    args: [ROOT, ...args],
    cwd: ROOT,
    env: {
      ...process.env,
      ...env,
      // Safety invariants are placed last so callers cannot override them;
      // extra variables such as NORI_TEST_SHUTDOWN_MARKER still pass through.
      NORI_TEST_MODE: '1',
      NORI_TEST_NOW: now,
      NORI_TEST_FROZEN: frozen ? '1' : '0',
      NORI_TEST_USER_DATA: userDataDir,
    },
  });

  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(() => Boolean(window.dissonance));
  if (!args.includes('--hidden')) {
    // `ready-to-show` fires shortly after the DOM is ready; wait for it so
    // visibility assertions are not racing the first paint.
    await waitFor(() =>
      app.evaluate(({ BrowserWindow }) => {
        const windows = BrowserWindow.getAllWindows();
        return windows.length > 0 && windows[0].isVisible();
      })
    );
  }
  return { app, page, userDataDir };
}

export async function closeApp(app, userDataDir) {
  try {
    await app.close();
  } catch {
    // The app may already be gone; cleanup below still runs.
  }
  if (userDataDir) {
    removeDir(userDataDir);
  }
}

export function removeDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows may briefly keep a Chromium file locked; best-effort cleanup.
  }
}

export async function waitFor(predicate, timeout = 5000, interval = 50) {
  const startedAt = Date.now();
  let lastError = null;
  for (;;) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() - startedAt >= timeout) {
      const detail = lastError ? ` (last error: ${lastError.message})` : '';
      throw new Error(`waitFor timed out after ${timeout} ms${detail}`);
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}

export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
