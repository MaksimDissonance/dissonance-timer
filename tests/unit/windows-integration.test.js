const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
  TASK_NAME,
  SHUTDOWN_ARGS,
  buildRegisterTaskCommand,
  createWindowsIntegration,
} = require('../../src/windows-integration.js');

const flush = () => new Promise((resolve) => setImmediate(resolve));

function makeLogger() {
  const warnings = [];
  const errors = [];
  return {
    warnings,
    errors,
    logger: {
      warn: (...args) => warnings.push(args),
      error: (...args) => errors.push(args),
    },
  };
}

test('buildRegisterTaskCommand escapes and pins inputs', () => {
  assert.equal(TASK_NAME, 'Dissonance Timer Shutdown');
  assert.deepEqual(SHUTDOWN_ARGS, ['/s', '/t', '0', '/f']);

  const executablePath = "C:\\Program Files\\Dissonance's Timer\\Dissonance Timer.exe";
  const dueAt = new Date(2026, 11, 20, 21, 5);
  const command = buildRegisterTaskCommand({ executablePath, dueAt });

  assert.equal(command.file, 'powershell.exe');
  assert.ok(Array.isArray(command.args));

  for (const flag of ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', '-WindowStyle', '-Command']) {
    assert.ok(command.args.includes(flag), `missing flag ${flag}`);
  }
  assert.equal(command.args[command.args.indexOf('-ExecutionPolicy') + 1], 'Bypass');
  assert.equal(command.args[command.args.indexOf('-WindowStyle') + 1], 'Hidden');
  assert.ok(command.args.includes('Bypass'));
  assert.ok(command.args.includes('Hidden'));

  const commandIndex = command.args.indexOf('-Command');
  assert.equal(commandIndex, command.args.length - 2);
  const script = command.args[commandIndex + 1];
  assert.equal(typeof script, 'string');

  assert.ok(
    script.includes(
      "New-ScheduledTaskAction -Execute 'C:\\Program Files\\Dissonance''s Timer\\Dissonance Timer.exe' -Argument '--scheduled-shutdown'"
    )
  );
  assert.ok(
    script.includes(
      `New-ScheduledTaskTrigger -Once -At ([datetime]'${dueAt.toISOString()}')`
    )
  );
  assert.ok(
    script.includes(
      '-AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable'
    )
  );
  assert.ok(
    script.includes(
      '-ExecutionTimeLimit (New-TimeSpan -Minutes 5) -MultipleInstances IgnoreNew'
    )
  );
  assert.ok(script.includes("Register-ScheduledTask -TaskName 'Dissonance Timer Shutdown'"));
  assert.ok(script.includes('-Force'));

  assert.equal(/[\r\n]/.test(script), false, 'script must be a single line');
  assert.equal(script.includes("Dissonance's Timer"), false, 'raw path must not be interpolated');
});

test('buildRegisterTaskCommand escapes a custom task name', () => {
  const command = buildRegisterTaskCommand({
    executablePath: 'C:\\Apps\\Dissonance Timer.exe',
    dueAt: new Date(2026, 11, 20, 21, 0),
    taskName: "Bob's Task",
  });

  const script = command.args[command.args.indexOf('-Command') + 1];
  assert.ok(script.includes("Register-ScheduledTask -TaskName 'Bob''s Task'"));
  assert.equal(script.includes("TaskName 'Bob's Task'"), false);
});

test('rescheduleFallback calls PowerShell hidden and serializes calls in order', async () => {
  const calls = [];
  const execFile = (file, args, options, callback) => {
    calls.push({ file, args, options, callback });
  };
  const { logger, warnings } = makeLogger();
  const integration = createWindowsIntegration({ execFile, logger });

  const t1 = new Date(2026, 11, 20, 21, 5);
  const t2 = new Date(2026, 11, 20, 21, 10);

  const first = integration.rescheduleFallback(t1);
  const second = integration.rescheduleFallback(t2);

  await flush();
  assert.equal(calls.length, 1);
  assert.ok(
    calls[0].args.at(-1).includes(`New-ScheduledTaskTrigger -Once -At ([datetime]'${t1.toISOString()}')`)
  );

  calls[0].callback(null);
  await flush();
  assert.equal(calls.length, 2);
  assert.ok(
    calls[1].args.at(-1).includes(`New-ScheduledTaskTrigger -Once -At ([datetime]'${t2.toISOString()}')`)
  );

  calls[1].callback(null);
  await Promise.all([first, second]);

  for (const call of calls) {
    assert.equal(call.file, 'powershell.exe');
    assert.deepEqual(call.options, { windowsHide: true, timeout: 30000 });
    assert.notEqual(call.options.shell, true);
  }
  assert.equal(warnings.length, 0);
});

test('rescheduleFallback in test mode never execs', async () => {
  const calls = [];
  const execFile = (file, args, options, callback) => {
    calls.push({ file, args, options });
    callback(null);
  };
  const integration = createWindowsIntegration({ execFile, testMode: true });

  await integration.rescheduleFallback(new Date(2026, 11, 20, 21, 0));
  await integration.rescheduleFallback(new Date(2026, 11, 20, 21, 5));
  assert.equal(calls.length, 0);
});

test('scheduler errors are logged and do not reject', async () => {
  const { logger, warnings, errors } = makeLogger();
  let mode = 'callback-error';
  const execFile = (file, args, options, callback) => {
    if (mode === 'callback-error') {
      callback(new Error('schtasks failed'));
      return;
    }
    throw new Error('spawn failed');
  };
  const integration = createWindowsIntegration({ execFile, logger });

  await integration.rescheduleFallback(new Date(2026, 11, 20, 21, 5));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].map(String).join(' '), /schtasks failed/);

  mode = 'sync-throw';
  await integration.rescheduleFallback(new Date(2026, 11, 20, 21, 10));
  assert.equal(warnings.length, 2);
  assert.match(warnings[1].map(String).join(' '), /spawn failed/);
  assert.equal(errors.length, 0);
});

test('shutdownNow runs shutdown.exe with forced immediate args', async () => {
  const calls = [];
  const { logger, errors } = makeLogger();
  let nextError = null;
  const execFile = (file, args, options, callback) => {
    calls.push({ file, args, options, callback });
    callback(nextError);
  };
  const integration = createWindowsIntegration({
    execFile,
    logger,
    executablePath: 'C:\\Apps\\Dissonance Timer.exe',
    app: { isPackaged: true, setLoginItemSettings() {} },
  });

  await integration.shutdownNow();
  assert.equal(calls.length, 1);
  const expectedShutdown = path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'shutdown.exe'
  );
  assert.equal(calls[0].file, expectedShutdown);
  assert.match(calls[0].file, /System32\\shutdown\.exe$/);
  assert.deepEqual(calls[0].args, ['/s', '/t', '0', '/f']);
  assert.equal(calls[0].options.windowsHide, true);
  assert.notEqual(calls[0].options.shell, true);
  assert.equal(
    calls[0].args.some((arg) => String(arg).toLowerCase() === '/a'),
    false
  );
  assert.equal(errors.length, 0);

  nextError = new Error('shutdown failed');
  await integration.shutdownNow();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].args, ['/s', '/t', '0', '/f']);
  assert.equal(errors.length, 1);
  assert.match(errors[0].map(String).join(' '), /shutdown failed/);
});

test('shutdownNow in test mode uses hook and never execs', async () => {
  const calls = [];
  const execFile = (...args) => {
    calls.push(args);
  };
  let hookCalls = 0;
  const integration = createWindowsIntegration({
    execFile,
    testMode: true,
    testHooks: {
      onShutdown: () => {
        hookCalls += 1;
      },
    },
  });

  await integration.shutdownNow();
  assert.equal(calls.length, 0);
  assert.equal(hookCalls, 1);
});

test('enableAutoStart only for packaged non-test app', () => {
  const calls = [];
  const app = {
    isPackaged: true,
    setLoginItemSettings: (settings) => calls.push(settings),
  };
  const integration = createWindowsIntegration({
    execFile: () => {},
    app,
    executablePath: 'C:\\Apps\\Dissonance Timer.exe',
    testMode: false,
  });

  assert.equal(integration.enableAutoStart(), true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    openAtLogin: true,
    path: 'C:\\Apps\\Dissonance Timer.exe',
    args: ['--hidden'],
  });

  const unpackagedCalls = [];
  const unpackaged = createWindowsIntegration({
    execFile: () => {},
    app: {
      isPackaged: false,
      setLoginItemSettings: (settings) => unpackagedCalls.push(settings),
    },
    executablePath: 'C:\\Apps\\Dissonance Timer.exe',
  });
  assert.equal(unpackaged.enableAutoStart(), false);
  assert.equal(unpackagedCalls.length, 0);

  const testCalls = [];
  const testIntegration = createWindowsIntegration({
    execFile: () => {},
    app: {
      isPackaged: true,
      setLoginItemSettings: (settings) => testCalls.push(settings),
    },
    executablePath: 'C:\\Apps\\Dissonance Timer.exe',
    testMode: true,
  });
  assert.equal(testIntegration.enableAutoStart(), false);
  assert.equal(testCalls.length, 0);

  const missingApp = createWindowsIntegration({ execFile: () => {} });
  assert.equal(missingApp.enableAutoStart(), false);
});
