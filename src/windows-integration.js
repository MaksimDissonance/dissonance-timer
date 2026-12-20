'use strict';

const path = require('node:path');

const TASK_NAME = 'Dissonance Timer Shutdown';
const SHUTDOWN_ARGS = Object.freeze(['/s', '/t', '0', '/f']);
// A hung PowerShell must not stall the serialized fallback queue forever.
const FALLBACK_REGISTER_TIMEOUT_MS = 30000;

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

// Builds the single-line PowerShell command that registers a one-shot
// fallback task firing the app itself with --scheduled-shutdown.
function buildRegisterTaskCommand({ executablePath, dueAt, taskName = TASK_NAME }) {
  const iso = new Date(dueAt).toISOString();
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$action = New-ScheduledTaskAction -Execute ${psQuote(executablePath)} -Argument '--scheduled-shutdown'`,
    `$trigger = New-ScheduledTaskTrigger -Once -At ([datetime]${psQuote(iso)})`,
    '$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -MultipleInstances IgnoreNew',
    `Register-ScheduledTask -TaskName ${psQuote(taskName)} -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null`,
  ].join('; ');

  return {
    file: 'powershell.exe',
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-WindowStyle',
      'Hidden',
      '-Command',
      script,
    ],
  };
}

function createWindowsIntegration({
  execFile,
  app,
  executablePath,
  testMode = false,
  testHooks = {},
  logger = console,
} = {}) {
  const execFileImpl = execFile || require('node:child_process').execFile;
  const hooks = testHooks || {};
  let queue = Promise.resolve();

  // Serializes fallback registrations so a later deadline is always written
  // after an earlier one, even while the previous PowerShell call is in flight.
  // Test mode never touches the real Task Scheduler.
  function rescheduleFallback(dueAt) {
    if (testMode) {
      return Promise.resolve();
    }

    const command = buildRegisterTaskCommand({ executablePath, dueAt });
    queue = queue.then(
      () =>
        new Promise((resolve) => {
          const done = (error) => {
            if (error) {
              logger.warn('Dissonance Timer: failed to register fallback shutdown task:', error);
            }
            resolve();
          };

          try {
            execFileImpl(
              command.file,
              command.args,
              { windowsHide: true, timeout: FALLBACK_REGISTER_TIMEOUT_MS },
              done
            );
          } catch (error) {
            logger.warn('Dissonance Timer: failed to register fallback shutdown task:', error);
            resolve();
          }
        })
    );
    return queue;
  }

  function enableAutoStart() {
    if (testMode || !app || !app.isPackaged) {
      return false;
    }

    app.setLoginItemSettings({
      openAtLogin: true,
      path: executablePath,
      args: ['--hidden'],
    });
    return true;
  }

  function shutdownNow() {
    if (testMode) {
      if (typeof hooks.onShutdown === 'function') {
        hooks.onShutdown();
      }
      return Promise.resolve();
    }

    const shutdownExe = path.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'shutdown.exe'
    );

    return new Promise((resolve) => {
      const done = (error) => {
        if (error) {
          logger.error('Dissonance Timer: failed to invoke shutdown.exe:', error);
        }
        resolve();
      };

      try {
        execFileImpl(shutdownExe, SHUTDOWN_ARGS, { windowsHide: true }, done);
      } catch (error) {
        logger.error('Dissonance Timer: failed to invoke shutdown.exe:', error);
        resolve();
      }
    });
  }

  return { rescheduleFallback, enableAutoStart, shutdownNow };
}

module.exports = {
  TASK_NAME,
  SHUTDOWN_ARGS,
  buildRegisterTaskCommand,
  createWindowsIntegration,
};
