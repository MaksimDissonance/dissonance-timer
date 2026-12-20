'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, Menu, Tray, ipcMain, powerMonitor, nativeImage } = require('electron');
const { StateStore } = require('./state-store.js');
const { createWindowsIntegration } = require('./windows-integration.js');
const { createTimerController } = require('./timer-controller.js');
const { buildSnapshot } = require('./schedule.js');
const { buildTrayTooltip, buildTrayMenuKey, buildTrayMenuTemplate } = require('./tray-menu.js');

const APP_USER_MODEL_ID = 'com.dissonance.timer';
const TICK_INTERVAL_MS = 250;
const SNAPSHOT_CHANNEL = 'timer:snapshot';

const isScheduledRun = process.argv.includes('--scheduled-shutdown');
const startHidden = process.argv.includes('--hidden');
const testMode = process.env.NORI_TEST_MODE === '1';

// Test mode redirects all persistent data into a throwaway directory before
// the single-instance lock (which lives in userData) is requested.
if (testMode && process.env.NORI_TEST_USER_DATA) {
  app.setPath('userData', process.env.NORI_TEST_USER_DATA);
}

app.setAppUserModelId(APP_USER_MODEL_ID);

const logger = console;
const testTelemetry = { shutdownCount: 0 };

function createClock() {
  if (!testMode) {
    return () => new Date();
  }
  const parsed = Date.parse(process.env.NORI_TEST_NOW || '');
  const baseNow = Number.isNaN(parsed) ? Date.now() : parsed;
  const frozen = process.env.NORI_TEST_FROZEN === '1';
  const startedAt = Date.now();
  // Frozen: constant time. Running: advances in real time from the test start.
  return () => new Date(frozen ? baseNow : baseNow + (Date.now() - startedAt));
}

const clock = createClock();

const integration = createWindowsIntegration({
  app,
  executablePath: process.execPath,
  testMode,
  testHooks: {
    onShutdown: () => {
      testTelemetry.shutdownCount += 1;
      if (!testMode) return;
      // Test-only side channel for the --scheduled-shutdown mode, which has
      // no window or IPC to read telemetry from.
      const markerPath = process.env.NORI_TEST_SHUTDOWN_MARKER;
      if (markerPath) {
        try {
          fs.appendFileSync(markerPath, 'shutdown\n', 'utf8');
        } catch (error) {
          logger.warn('Dissonance Timer: failed to write test marker:', error);
        }
      }
    },
  },
  logger,
});

let store = null;
let controller = null;
let mainWindow = null;
let tray = null;
let isQuitting = false;
let showRequested = false;
let lastTrayMenuKey = null;

function stateFilePath() {
  return path.join(app.getPath('userData'), 'state.json');
}

function safeTick() {
  if (!controller) return;
  try {
    controller.tick();
  } catch (error) {
    // A transient store error (e.g. a failed rollover write) must never kill
    // the periodic timer; the next tick retries against the current clock.
    logger.error('Dissonance Timer: tick failed:', error);
  }
}

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  showRequested = false;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

const trayMenuHandlers = {
  onOpen: showWindow,
  onAdd: (minutes) => {
    performAddTime(minutes);
  },
};

function handleSnapshot(snapshot) {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send(SNAPSHOT_CHANNEL, snapshot);
  }
  if (!tray) return;
  try {
    tray.setToolTip(buildTrayTooltip(snapshot));
    const key = buildTrayMenuKey(snapshot);
    if (key !== lastTrayMenuKey) {
      lastTrayMenuKey = key;
      tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate(snapshot, trayMenuHandlers)));
    }
  } catch (error) {
    logger.warn('Dissonance Timer: failed to update tray:', error);
  }
}

function performAddTime(minutes) {
  if (minutes !== 5 && minutes !== 10) {
    return { ok: false, reason: 'invalid_step' };
  }
  if (!controller) {
    return { ok: false, reason: 'not_ready' };
  }
  try {
    return controller.addTime(minutes);
  } catch (error) {
    logger.error('Dissonance Timer: addTime failed:', error);
    return { ok: false, reason: 'save_failed' };
  }
}

function setupIpc() {
  ipcMain.handle('timer:get-snapshot', () => controller.getSnapshot());
  ipcMain.handle('timer:add-time', (_event, minutes) => performAddTime(minutes));
  ipcMain.on('window:hide', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.hide();
    }
  });
  ipcMain.handle('test:get-telemetry', () => {
    if (!testMode) {
      throw new Error('Not available');
    }
    return { ...testTelemetry };
  });
}

function createWindow() {
  // Drop Electron's default menu (and its accelerators) app-wide, not just
  // the menu bar of this frameless window.
  Menu.setApplicationMenu(null);

  const indexPath = path.join(__dirname, 'renderer', 'index.html');
  const indexUrl = pathToFileURL(indexPath).toString();

  mainWindow = new BrowserWindow({
    width: 528,
    height: 272,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: 'Dissonance Timer',
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      devTools: testMode,
    },
  });

  mainWindow.removeMenu();
  mainWindow.loadFile(indexPath);

  mainWindow.once('ready-to-show', () => {
    if (isQuitting) return;
    // Honor a second-instance request that arrived before the window existed,
    // even when this instance was started hidden for autostart.
    if (!startHidden || showRequested) {
      showRequested = false;
      mainWindow.show();
    }
  });

  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    // The frame is frameless; Alt+F4 and window.close() hide to tray instead
    // of ending the process. OS shutdown (session-end/before-quit) is allowed.
    event.preventDefault();
    mainWindow.hide();
  });

  mainWindow.on('session-end', () => {
    isQuitting = true;
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  const { webContents } = mainWindow;
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  webContents.on('will-navigate', (event, url) => {
    if (url !== indexUrl) {
      event.preventDefault();
    }
  });
  webContents.on('before-input-event', (event, input) => {
    if (testMode) return;
    const key = String(input.key || '').toLowerCase();
    const ctrl = Boolean(input.control || input.meta);
    const blocked =
      key === 'f5' ||
      key === 'f12' ||
      (ctrl && key === 'r') ||
      (ctrl && input.shift && (key === 'i' || key === 'j' || key === 'c'));
    if (blocked) {
      event.preventDefault();
    }
  });
}

function createTray() {
  if (tray) return;
  try {
    const iconPath = path.join(__dirname, 'assets', 'tray.png');
    const icon = nativeImage.createFromPath(iconPath);
    tray = new Tray(icon.isEmpty() ? iconPath : icon);

    let snapshot = null;
    try {
      snapshot = controller.getSnapshot();
    } catch (error) {
      logger.warn('Dissonance Timer: failed to read initial snapshot for tray:', error);
    }
    if (snapshot) {
      tray.setToolTip(buildTrayTooltip(snapshot));
      lastTrayMenuKey = buildTrayMenuKey(snapshot);
      tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate(snapshot, trayMenuHandlers)));
    }

    tray.on('click', showWindow);
    tray.on('double-click', showWindow);
  } catch (error) {
    // A missing tray (e.g. no shell available) must never stop the timer.
    logger.warn('Dissonance Timer: tray is unavailable:', error);
    tray = null;
  }
}

function startPrimary() {
  store = new StateStore({ filePath: stateFilePath(), now: clock });
  controller = createTimerController({
    store,
    integration,
    now: clock,
    onSnapshot: handleSnapshot,
  });

  createWindow();
  setupIpc();
  createTray();

  try {
    integration.enableAutoStart();
  } catch (error) {
    logger.warn('Dissonance Timer: failed to enable autostart:', error);
  }

  try {
    controller.initialize();
  } catch (error) {
    logger.error('Dissonance Timer: initial tick failed:', error);
  }

  // The interval runs for the whole lifetime of the process and is never cleared.
  setInterval(safeTick, TICK_INTERVAL_MS);

  powerMonitor.on('resume', safeTick);
  powerMonitor.on('unlock-screen', safeTick);

  app.on('before-quit', () => {
    isQuitting = true;
  });
}

async function runScheduledShutdown() {
  await app.whenReady();
  const now = clock();
  let snapshot = null;
  try {
    const scheduledStore = new StateStore({ filePath: stateFilePath(), now: clock });
    snapshot = buildSnapshot(scheduledStore.getState(now), now);
  } catch (error) {
    logger.error('Dissonance Timer: scheduled shutdown check failed:', error);
    // Fail towards enforcing the schedule: an unreadable state falls back to
    // the base 21:00 deadline.
    try {
      snapshot = buildSnapshot(null, now);
    } catch (fallbackError) {
      logger.error('Dissonance Timer: fallback shutdown check failed:', fallbackError);
    }
  }

  // The shutdown call is isolated from state loading and its own try/catch so
  // a rejection can never trigger a second attempt.
  try {
    if (snapshot && snapshot.overdue) {
      await integration.shutdownNow();
    }
  } catch (error) {
    logger.error('Dissonance Timer: shutdown attempt failed:', error);
  } finally {
    // Graceful quit (not app.exit) so Chromium's utility processes are torn
    // down with us instead of lingering as orphans after this short-lived run.
    app.quit();
  }
}

if (isScheduledRun) {
  runScheduledShutdown().catch((error) => {
    logger.error('Dissonance Timer: scheduled shutdown run failed:', error);
    app.quit();
  });
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showRequested = true;
    showWindow();
  });
  // Closing the window only hides it; keep the timer process alive even if
  // the window is destroyed for an unexpected reason. app.quit() still exits.
  app.on('window-all-closed', () => {});
  app.whenReady().then(startPrimary).catch((error) => {
    logger.error('Dissonance Timer: failed to start:', error);
    app.quit();
  });
}
