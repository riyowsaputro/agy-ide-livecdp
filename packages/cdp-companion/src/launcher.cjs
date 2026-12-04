'use strict';

const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const {
  getConfigDir,
  getStatusPath,
  getLogPath,
  appendCompanionLog,
  getIdeProfileDir,
  getDevToolsActivePortPath,
  getIdeExePath,
  getPipeName,
} = require('./paths.cjs');
const { MAX_STATUS_BYTES, readJsonSafe } = require('./atomic-store.cjs');

const DAEMON_RESTART_DELAY_MS = 3000;
const STRIPPED_ENV_KEYS = new Set([
  'ELECTRON_RUN_AS_NODE',
  'NODE_OPTIONS',
  'NODE_INSPECT_RESUME_ON_START',
]);

/**
 * Returns a clean environment object for launching the GUI `Antigravity IDE.exe`
 * with `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS`, and `NODE_INSPECT_RESUME_ON_START` stripped.
 */
function buildCleanEnv(baseEnv = process.env) {
  const cleaned = {};
  for (const [key, value] of Object.entries(baseEnv || {})) {
    if (STRIPPED_ENV_KEYS.has(key.toUpperCase())) {
      continue;
    }
    if (value !== undefined) {
      cleaned[key] = value;
    }
  }
  return cleaned;
}

/**
 * Builds the environment for spawning `daemon.cjs`.
 * Preserves `ELECTRON_RUN_AS_NODE=1` when `execPath` is an Electron binary (`Antigravity IDE.exe`).
 */
function buildDaemonEnv(baseEnv = process.env, execPath = process.execPath, configDir = getConfigDir()) {
  const env = buildCleanEnv(baseEnv);
  env.AGIDE_APPEARANCE_CONFIG_DIR = configDir;
  if (path.basename(execPath).toLowerCase().includes('antigravity')) {
    env.ELECTRON_RUN_AS_NODE = '1';
  }
  return env;
}

function parseCliArgs(argv = process.argv.slice(2)) {
  const flags = {
    mode: null,
    configDir: null,
    ideExe: null,
    restartDaemon: false,
    restartIde: false,
    extraIdeArgs: [],
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--launch' || arg === '--watch' || arg === '--stop' || arg === '--status') {
      flags.mode = arg.slice(2);
    } else if (arg === '--restart-daemon') {
      flags.restartDaemon = true;
    } else if (arg === '--restart-ide') {
      flags.restartIde = true;
    } else if (arg === '--config-dir' && argv[i + 1]) {
      flags.configDir = argv[++i];
    } else if (arg === '--ide-exe' && argv[i + 1]) {
      flags.ideExe = argv[++i];
    } else if (arg === '--') {
      flags.extraIdeArgs.push(...argv.slice(i + 1));
      break;
    }
  }

  if (!flags.mode) {
    if (flags.restartIde) {
      flags.mode = 'restart-ide';
    } else if (flags.restartDaemon) {
      flags.mode = 'restart-daemon';
    }
  }
  return flags;
}

function parseWin32ProcessJson(rawStdout) {
  const trimmed = typeof rawStdout === 'string' ? rawStdout.trim() : '';
  if (!trimmed) return [];
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      pid: Number(item.ProcessId),
      name: typeof item.Name === 'string' ? item.Name : '',
      commandLine: typeof item.CommandLine === 'string' ? item.CommandLine : '',
    }))
    .filter((item) => Number.isInteger(item.pid) && item.pid > 0);
}

function summarizeIdeProcesses(processes) {
  const list = Array.isArray(processes) ? processes : [];
  const hasDebugPort = list.some((p) =>
    /--remote-debugging-port(?:=|\s|$)/i.test(p.commandLine || '')
  );
  const running = list.length > 0;
  return {
    running,
    hasDebugPort,
    runningWithoutDebugPort: running && !hasDebugPort,
    processes: list,
  };
}

function inspectIdeProcessesWin32(exeBasename = 'Antigravity IDE.exe', execFileImpl = execFile) {
  if (process.platform !== 'win32') {
    return Promise.resolve(summarizeIdeProcesses([]));
  }
  const psCommand =
    'Get-CimInstance Win32_Process | Where-Object { $_.Name -eq $env:AGIDE_INSPECT_PROC_NAME } | ' +
    'Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress';
  return new Promise((resolve) => {
    execFileImpl(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psCommand],
      {
        env: { ...process.env, AGIDE_INSPECT_PROC_NAME: exeBasename },
        timeout: 4000,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
      },
      (err, stdout) => {
        if (err) {
          resolve(summarizeIdeProcesses([]));
          return;
        }
        resolve(summarizeIdeProcesses(parseWin32ProcessJson(stdout)));
      }
    );
  });
}

function closeIdeGracefullyWin32(exeBasename = 'Antigravity IDE.exe', execFileImpl = execFile) {
  if (process.platform !== 'win32') {
    return Promise.resolve({ closed: true });
  }
  const psCommand = [
    '$targetName = $env:AGIDE_INSPECT_PROC_NAME;',
    '$procs = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq $targetName });',
    'if ($procs.Count -eq 0) { return }',
    'foreach ($p in $procs) {',
    '  $gp = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue;',
    '  if ($null -ne $gp -and $gp.MainWindowHandle -ne [IntPtr]::Zero) { $null = $gp.CloseMainWindow() }',
    '}',
    '$deadline = (Get-Date).AddSeconds(8);',
    'while ((Get-Date) -lt $deadline) {',
    '  $remaining = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq $targetName });',
    '  if ($remaining.Count -eq 0) { break }',
    '  Start-Sleep -Milliseconds 250;',
    '}',
    '$leftover = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq $targetName });',
    'foreach ($p in $leftover) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }',
  ].join(' ');
  return new Promise((resolve) => {
    execFileImpl(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psCommand],
      {
        env: { ...process.env, AGIDE_INSPECT_PROC_NAME: exeBasename },
        timeout: 15000,
        windowsHide: true,
      },
      () => resolve({ closed: true })
    );
  });
}

function deleteStaleDevToolsActivePort(ideProfileDir = getIdeProfileDir(), logPath = null) {
  const portFile = getDevToolsActivePortPath(ideProfileDir);
  try {
    if (fs.existsSync(portFile)) {
      fs.rmSync(portFile, { force: true });
      if (logPath) {
        appendCompanionLog(logPath, `[launcher] Removed stale DevToolsActivePort: ${portFile}`);
      }
      return true;
    }
  } catch (err) {
    if (logPath) {
      appendCompanionLog(logPath, '[launcher] Failed removing DevToolsActivePort:', err);
    }
  }
  return false;
}

/**
 * Sends a single newline-delimited JSON command to an active supervisor named pipe.
 */
function sendPipeCommand(pipeName, commandObj, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(pipeName);
    let buffer = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new Error(`Named pipe command "${commandObj.command}" timed out`));
    }, timeoutMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    const finish = (err, data) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve(data);
    };

    socket.on('connect', () => {
      socket.write(JSON.stringify(commandObj) + '\n');
    });

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const nl = buffer.indexOf('\n');
      if (nl !== -1) {
        const line = buffer.slice(0, nl).trim();
        try {
          finish(null, JSON.parse(line));
        } catch (err) {
          finish(err);
        }
      }
    });

    socket.on('error', (err) => finish(err));
    socket.on('end', () => {
      if (!settled) {
        finish(new Error('Named pipe closed before response'));
      }
    });
  });
}

function launchIdeProcess(ideExe, extraArgs = [], env = process.env) {
  if (!fs.existsSync(ideExe)) {
    throw new Error(`Antigravity IDE executable not found: "${ideExe}"`);
  }
  const child = spawn(
    ideExe,
    ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', ...extraArgs],
    {
      env: buildCleanEnv(env),
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    }
  );
  child.unref();
  return child.pid;
}

function attachStreamLogger(stream, prefix, logPath) {
  if (!stream || typeof stream.on !== 'function') return;
  let pending = '';
  stream.on('data', (chunk) => {
    pending += chunk.toString('utf8');
    let nl = pending.indexOf('\n');
    while (nl !== -1) {
      const line = pending.slice(0, nl).trimEnd();
      pending = pending.slice(nl + 1);
      nl = pending.indexOf('\n');
      if (line) {
        appendCompanionLog(logPath, prefix, line);
      }
    }
  });
  stream.on('end', () => {
    const tail = pending.trim();
    if (tail) {
      appendCompanionLog(logPath, prefix, tail);
    }
    pending = '';
  });
}

function startSupervisor(options = {}) {
  const configDir = options.configDir || getConfigDir();
  const ideExe = options.ideExe || getIdeExePath();
  const ideProfileDir = options.ideProfileDir || getIdeProfileDir();
  const pipeName = getPipeName(configDir);
  const logPath = options.logPath || getLogPath(configDir);
  const daemonPath = options.daemonPath || path.join(__dirname, 'daemon.cjs');
  const launchOnStart = Boolean(options.launchOnStart);
  const extraIdeArgs = options.extraIdeArgs || [];
  const exitOnStop = options.exitOnStop !== false;
  const inspectIdeFn = options.inspectIdeFn || (() => inspectIdeProcessesWin32(path.basename(ideExe)));
  const closeIdeFn = options.closeIdeFn || (() => closeIdeGracefullyWin32(path.basename(ideExe)));
  const launchIdeFn = options.launchIdeFn || launchIdeProcess;
  const spawnImpl = options.spawnImpl || spawn;

  let daemonChild = null;
  let restartTimer = null;
  let stopping = false;
  let ideLaunches = 0;

  function spawnDaemon() {
    if (stopping) return;
    appendCompanionLog(logPath, `[launcher] Spawning daemon: ${daemonPath}`);
    const child = spawnImpl(process.execPath, [daemonPath, '--config-dir', configDir], {
      env: buildDaemonEnv(process.env, process.execPath, configDir),
      stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    });
    daemonChild = child;
    attachStreamLogger(child.stdout, '[daemon:stdout]', logPath);
    attachStreamLogger(child.stderr, '[daemon:stderr]', logPath);

    child.on('error', (err) => {
      appendCompanionLog(logPath, '[launcher] Daemon process error:', err);
    });

    child.on('exit', (code, signal) => {
      appendCompanionLog(logPath, `[launcher] Daemon exited (code=${code}, signal=${signal})`);
      if (daemonChild === child) {
        daemonChild = null;
      }
      if (!stopping) {
        restartTimer = setTimeout(() => {
          restartTimer = null;
          spawnDaemon();
        }, DAEMON_RESTART_DELAY_MS);
      }
    });
  }

  async function stopDaemonGracefully() {
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    const child = daemonChild;
    if (!child) return;

    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };

      const killTimer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
        finish();
      }, 3000);

      child.once('exit', () => {
        clearTimeout(killTimer);
        finish();
      });

      try {
        if (child.connected) {
          child.send({ type: 'shutdown' });
        }
      } catch {
        // ignore IPC error
      }
      try {
        if (child.stdin && !child.stdin.destroyed) {
          child.stdin.end();
        }
      } catch {
        // ignore stdin error
      }
    });
    daemonChild = null;
  }

  async function handlePipeRequest(req, socket) {
    const cmd = req && req.command;
    if (cmd === 'ping') {
      socket.write(JSON.stringify({ ok: true, pid: process.pid }) + '\n');
      return;
    }
    if (cmd === 'status') {
      socket.write(
        JSON.stringify({
          ok: true,
          pid: process.pid,
          daemonPid: daemonChild ? daemonChild.pid : null,
          ideLaunches,
          pipeName,
        }) + '\n'
      );
      return;
    }
    if (cmd === 'restart' || cmd === 'restart-daemon') {
      appendCompanionLog(logPath, '[launcher] Pipe command: restart daemon');
      await stopDaemonGracefully();
      spawnDaemon();
      socket.write(
        JSON.stringify({
          ok: true,
          restarted: true,
          pid: process.pid,
          daemonPid: daemonChild ? daemonChild.pid : null,
        }) + '\n'
      );
      return;
    }
    if (cmd === 'launch') {
      try {
        if (req.restartIde) {
          appendCompanionLog(logPath, '[launcher] Pipe command: launch with --restart-ide');
          await closeIdeFn();
          deleteStaleDevToolsActivePort(ideProfileDir, logPath);
          await stopDaemonGracefully();
          spawnDaemon();
          const spawnedPid = launchIdeFn(ideExe, extraIdeArgs, process.env);
          ideLaunches++;
          appendCompanionLog(logPath, `[launcher] Spawned Antigravity IDE (PID ${spawnedPid}) after restart`);
          socket.write(
            JSON.stringify({
              ok: true,
              launched: true,
              restartedIde: true,
              restartedDaemon: true,
              idePid: spawnedPid,
              daemonPid: daemonChild ? daemonChild.pid : null,
            }) + '\n'
          );
          return;
        }

        const ideState = await inspectIdeFn();
        if (ideState.runningWithoutDebugPort) {
          const warning =
            'Antigravity IDE.exe is already running without --remote-debugging-port. Close it or pass --restart-ide / -RestartIde to enable live CDP appearance.';
          appendCompanionLog(logPath, '[launcher] WARNING:', warning);
          socket.write(
            JSON.stringify({
              ok: true,
              ideRunningWithoutDebugPort: true,
              launched: false,
              warning,
              daemonPid: daemonChild ? daemonChild.pid : null,
            }) + '\n'
          );
          return;
        }

        const spawnedPid = launchIdeFn(ideExe, extraIdeArgs, process.env);
        ideLaunches++;
        appendCompanionLog(logPath, `[launcher] Spawned Antigravity IDE (PID ${spawnedPid})`);
        socket.write(JSON.stringify({ ok: true, launched: true, idePid: spawnedPid }) + '\n');
      } catch (err) {
        appendCompanionLog(logPath, '[launcher] Launch error:', err);
        socket.write(JSON.stringify({ ok: false, error: err.message }) + '\n');
      }
      return;
    }
    if (cmd === 'stop') {
      appendCompanionLog(logPath, '[launcher] Pipe command: stop');
      socket.write(JSON.stringify({ ok: true, stopping: true }) + '\n');
      shutdown().catch(() => {
        if (exitOnStop) process.exit(1);
      });
      return;
    }
    socket.write(JSON.stringify({ ok: false, error: `Unknown command: ${cmd}` }) + '\n');
  }

  const server = net.createServer((socket) => {
    let buffer = '';
    let chain = Promise.resolve();
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf('\n');
        if (!line) continue;

        let req;
        try {
          req = JSON.parse(line);
        } catch {
          socket.write(JSON.stringify({ ok: false, error: 'Invalid JSON' }) + '\n');
          continue;
        }

        chain = chain
          .then(() => handlePipeRequest(req, socket))
          .catch((err) => {
            appendCompanionLog(logPath, '[launcher] Pipe request error:', err);
            try {
              socket.write(JSON.stringify({ ok: false, error: err.message }) + '\n');
            } catch {
              // ignore socket write error
            }
          });
      }
    });
  });

  async function shutdown() {
    if (stopping) return;
    stopping = true;
    appendCompanionLog(logPath, '[launcher] Supervisor shutting down');
    await stopDaemonGracefully();
    await new Promise((resolve) => {
      server.close(() => resolve());
    });
    if (exitOnStop) {
      process.exit(0);
    }
  }

  if (exitOnStop) {
    process.on('SIGINT', () => shutdown());
    process.on('SIGTERM', () => shutdown());
  }

  return new Promise((resolve, reject) => {
    server.on('error', (err) => {
      appendCompanionLog(logPath, '[launcher] Supervisor pipe server error:', err);
      reject(err);
    });
    server.listen(pipeName, () => {
      appendCompanionLog(logPath, `[launcher] Supervisor listening on ${pipeName}`);
      spawnDaemon();
      if (launchOnStart) {
        try {
          const spawnedPid = launchIdeFn(ideExe, extraIdeArgs, process.env);
          ideLaunches++;
          appendCompanionLog(logPath, `[launcher] Spawned Antigravity IDE on start (PID ${spawnedPid})`);
        } catch (err) {
          appendCompanionLog(logPath, '[launcher] Failed spawning IDE on start:', err);
          shutdown().finally(() => reject(err));
          return;
        }
      }
      resolve({ server, pipeName, shutdown });
    });
  });
}

async function waitForPipeClosed(pipeName, maxWaitMs = 3000) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    try {
      await sendPipeCommand(pipeName, { command: 'ping' }, 350);
    } catch {
      return true;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

async function runCli() {
  const flags = parseCliArgs();
  const configDir = flags.configDir ? path.resolve(flags.configDir) : getConfigDir();
  const ideExe = flags.ideExe ? path.resolve(flags.ideExe) : getIdeExePath();
  const ideProfileDir = getIdeProfileDir();
  const pipeName = getPipeName(configDir);
  const statusPath = getStatusPath(configDir);
  const logPath = getLogPath(configDir);

  if (!flags.mode) {
    console.error('Usage: launcher.cjs <--launch|--watch|--stop|--status|--restart-daemon|--restart-ide> [--config-dir <dir>] [--ide-exe <path>]');
    process.exit(2);
  }

  if (flags.mode === 'status') {
    let pipeStatus = null;
    try {
      pipeStatus = await sendPipeCommand(pipeName, { command: 'status' }, 1500);
    } catch {
      pipeStatus = null;
    }
    const cdpStatus = await readJsonSafe(statusPath, MAX_STATUS_BYTES);
    console.log(
      JSON.stringify(
        {
          running: Boolean(pipeStatus && pipeStatus.ok),
          pipeName,
          supervisor: pipeStatus,
          cdpStatus,
        },
        null,
        2
      )
    );
    return;
  }

  if (flags.mode === 'stop') {
    try {
      const res = await sendPipeCommand(pipeName, { command: 'stop' }, 5000);
      appendCompanionLog(logPath, '[launcher] CLI --stop succeeded');
      console.log(JSON.stringify(res));
    } catch {
      appendCompanionLog(logPath, '[launcher] CLI --stop: already stopped');
      console.log(JSON.stringify({ ok: true, alreadyStopped: true, pipeName }));
    }
    return;
  }

  if (flags.mode === 'restart-daemon') {
    try {
      const res = await sendPipeCommand(pipeName, { command: 'restart' }, 5000);
      if (res && res.ok) {
        console.log(JSON.stringify(res));
        return;
      }
      // Older supervisor without `restart` command: stop and respawn detached watcher
      await sendPipeCommand(pipeName, { command: 'stop' }, 3000).catch(() => {});
      await waitForPipeClosed(pipeName, 3000);
      const respawnArgs = [__filename, '--watch', '--config-dir', configDir, '--ide-exe', ideExe];
      const child = spawn(process.execPath, respawnArgs, {
        env: buildDaemonEnv(process.env, process.execPath, configDir),
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
      appendCompanionLog(logPath, `[launcher] Replaced legacy supervisor with new watcher (PID ${child.pid})`);
      console.log(JSON.stringify({ ok: true, restarted: true, replacedSupervisor: true, pid: child.pid }));
      return;
    } catch {
      appendCompanionLog(logPath, '[launcher] CLI --restart-daemon: no running supervisor');
      console.log(JSON.stringify({ ok: true, restarted: false, alreadyStopped: true, pipeName }));
      return;
    }
  }

  if (flags.mode === 'watch') {
    if (flags.restartDaemon) {
      try {
        const res = await sendPipeCommand(pipeName, { command: 'restart' }, 5000);
        if (res && res.ok) {
          console.log(JSON.stringify({ alreadyWatching: true, restartedDaemon: true, ...res }));
          return;
        }
        await sendPipeCommand(pipeName, { command: 'stop' }, 3000).catch(() => {});
        await waitForPipeClosed(pipeName, 3000);
      } catch {
        // Start supervisor in watch-only mode below
      }
    } else {
      try {
        const existing = await sendPipeCommand(pipeName, { command: 'ping' }, 1500);
        console.log(JSON.stringify({ alreadyWatching: true, ...existing }));
        return;
      } catch {
        // Start supervisor in watch-only mode below
      }
    }
    await startSupervisor({
      configDir,
      ideExe,
      ideProfileDir,
      launchOnStart: false,
      extraIdeArgs: flags.extraIdeArgs,
    });
    return;
  }

  if (flags.mode === 'launch' || flags.mode === 'restart-ide') {
    const wantRestartIde = flags.restartIde || flags.mode === 'restart-ide';
    const wantRestartDaemon = flags.restartDaemon || wantRestartIde;
    let shouldRestartAfterStop = false;

    try {
      if (wantRestartDaemon) {
        const restartRes = await sendPipeCommand(pipeName, { command: 'restart' }, 5000);
        if (!restartRes || !restartRes.ok) {
          await sendPipeCommand(pipeName, { command: 'stop' }, 3000).catch(() => {});
          await waitForPipeClosed(pipeName, 3000);
          shouldRestartAfterStop = true;
        }
      }
      if (!shouldRestartAfterStop) {
        const existing = await sendPipeCommand(
          pipeName,
          { command: 'launch', restartIde: wantRestartIde },
          wantRestartIde ? 15000 : 5000
        );
        console.log(JSON.stringify({ reusedSupervisor: true, restartedDaemon: wantRestartDaemon, ...existing }));
        return;
      }
    } catch {
      // No supervisor running yet; start one in this process
    }

    if (wantRestartIde) {
      appendCompanionLog(logPath, '[launcher] CLI --restart-ide: closing running Antigravity IDE.exe');
      await closeIdeGracefullyWin32(path.basename(ideExe));
      deleteStaleDevToolsActivePort(ideProfileDir, logPath);
      await startSupervisor({
        configDir,
        ideExe,
        ideProfileDir,
        launchOnStart: true,
        extraIdeArgs: flags.extraIdeArgs,
      });
      console.log(JSON.stringify({ ok: true, launched: true, restartedIde: true, restartedDaemon: wantRestartDaemon }));
      return;
    }

    const ideState = await inspectIdeProcessesWin32(path.basename(ideExe));
    if (ideState.runningWithoutDebugPort) {
      const warning =
        'Antigravity IDE.exe is already running without --remote-debugging-port. Close it or pass --restart-ide / -RestartIde to enable live CDP appearance.';
      appendCompanionLog(logPath, '[launcher] WARNING:', warning);
      console.warn('[cdp-companion launcher] WARNING:', warning);
      await startSupervisor({
        configDir,
        ideExe,
        ideProfileDir,
        launchOnStart: false,
        extraIdeArgs: flags.extraIdeArgs,
      });
      console.log(
        JSON.stringify({
          ok: true,
          ideRunningWithoutDebugPort: true,
          launched: false,
          warning,
        })
      );
      return;
    }

    await startSupervisor({
      configDir,
      ideExe,
      ideProfileDir,
      launchOnStart: true,
      extraIdeArgs: flags.extraIdeArgs,
    });
    console.log(JSON.stringify({ ok: true, launched: true }));
  }
}

if (require.main === module) {
  runCli().catch((err) => {
    try {
      const flags = parseCliArgs();
      const configDir = flags.configDir ? path.resolve(flags.configDir) : getConfigDir();
      appendCompanionLog(getLogPath(configDir), '[launcher] fatal error:', err);
    } catch {
      // ignore logging error
    }
    console.error('[cdp-companion launcher]', err.message);
    process.exit(1);
  });
}

module.exports = {
  DAEMON_RESTART_DELAY_MS,
  STRIPPED_ENV_KEYS,
  getPipeName,
  buildCleanEnv,
  buildDaemonEnv,
  parseCliArgs,
  parseWin32ProcessJson,
  summarizeIdeProcesses,
  inspectIdeProcessesWin32,
  closeIdeGracefullyWin32,
  deleteStaleDevToolsActivePort,
  sendPipeCommand,
  launchIdeProcess,
  startSupervisor,
};
