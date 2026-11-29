import { exec, execFile } from 'node:child_process';

export function getRuntimePlatformInfo({ platform = process.platform, env = process.env } = {}) {
  const os = platform === 'win32' ? 'Windows'
    : platform === 'darwin' ? 'macOS'
      : platform === 'linux' ? 'Linux'
        : platform;
  const shellPath = env.NEXUS_SHELL || env.SHELL ||
    (platform === 'win32' ? env.ComSpec || 'cmd.exe' : '/bin/sh');
  const shell = platform === 'win32'
    ? shellPath.split(/[\\/]/).pop().replace(/\.exe$/i, '')
    : shellPath.split('/').pop();
  return { platform, os, shell, shellPath };
}

export function resolveCommandShell(ctx = {}) {
  return ctx.shell || process.env.NEXUS_SHELL || process.env.SHELL ||
    (process.platform === 'win32' ? process.env.ComSpec || 'cmd.exe' : '/bin/sh');
}

export function buildDockerArgs(command, cwd) {
  const mountPath = String(cwd).replace(/\\/g, '/');
  return [
    'run', '--rm', '--network', 'none',
    '-v', `${mountPath}:/workspace`,
    '-w', '/workspace',
    'alpine:latest', 'sh', '-lc', String(command)
  ];
}

function killProcessTree(pid) {
  if (!pid) return;

  if (process.platform === 'win32') {
    exec('taskkill /pid ' + pid + ' /T /F', () => {});
    return;
  }

  // Find descendants as well as the shell process. Killing only the shell can
  // leave grandchildren holding stdout/stderr open, so exec() never settles.
  exec('ps -eo pid=,ppid=', (error, stdout) => {
    if (!error && stdout) {
      const children = new Map();
      for (const line of stdout.trim().split(/\r?\n/)) {
        const [rawPid, rawParent] = line.trim().split(/\s+/);
        const childPid = Number(rawPid);
        const parentPid = Number(rawParent);
        if (!Number.isInteger(childPid) || !Number.isInteger(parentPid)) continue;
        const entries = children.get(parentPid) || [];
        entries.push(childPid);
        children.set(parentPid, entries);
      }

      const descendants = [];
      const visit = (parentPid) => {
        for (const childPid of children.get(parentPid) || []) {
          visit(childPid);
          descendants.push(childPid);
        }
      };
      visit(pid);
      for (const childPid of descendants) {
        try { process.kill(childPid, 'SIGKILL'); } catch {}
      }
    }

    // Also kill the process group when this command was started detached.
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try { process.kill(pid, 'SIGKILL'); } catch {}
    }
  });
}

export async function isDockerAvailable() {
  return new Promise((resolve) => {
    execFile('docker', ['--version'], { windowsHide: true }, (err) => {
      resolve(!err);
    });
  });
}

export function buildDockerCommand(command, cwd) {
  // Mount working dir to /workspace, no network, read-write.
  const escapedCwd = cwd.replace(/\\/g, '/');
  return `docker run --rm --network none -v "${escapedCwd}:/workspace" -w /workspace alpine:latest sh -c ${JSON.stringify(command)}`;
}

export async function executeBash(command, ctx = {}) {
  const cwd = ctx.cwd || process.cwd();
  const timeout = ctx.timeout || 60000;
  const signal = ctx.abortSignal;
  const useDocker = ctx.sandbox === 'docker' || process.env.NEXUS_BASH_SANDBOX === 'docker';

  if (signal?.aborted) return 'Error: Command cancelled by user.';

  let dockerEnabled = false;
  if (useDocker) {
    dockerEnabled = await isDockerAvailable();
    if (signal?.aborted) return 'Error: Command cancelled by user.';
  }

  return new Promise((resolve) => {
    let timedOut = false;
    let cancelled = false;
    let timer = null;
    let child;

    const onAbort = () => {
      cancelled = true;
      if (child?.pid) killProcessTree(child.pid);
    };
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    const execOptions = {
      cwd: dockerEnabled ? process.cwd() : cwd,
      timeout,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      detached: process.platform !== 'win32'
    };
    const onComplete = (err, stdout, stderr) => {
        cleanup();
        const out = (stdout || '').replace(/\x1B\[[0-9;]*m/g, '').trim();
        const errOutput = (stderr || '').trim();

        if (cancelled) {
          let msg = 'Error: Command cancelled by user.';
          if (out) msg += '\n[stdout before cancellation]:\n' + out;
          if (errOutput) msg += '\n[stderr before cancellation]:\n' + errOutput;
          resolve(msg);
          return;
        }
        if (timedOut || (err && (err.killed || err.signal === 'SIGTERM' || err.signal === 'SIGKILL'))) {
          let msg = 'Error: Command timed out after ' + timeout + 'ms and was killed.';
          if (out) msg += '\n[stdout before timeout]:\n' + out;
          resolve(msg);
          return;
        }
        if (err) {
          let msg = 'Command failed: ' + err.message;
          if (out) msg += '\n[stdout]:\n' + out;
          if (errOutput) msg += '\n[stderr]:\n' + errOutput;
          resolve(msg);
          return;
        }
        if (!out && !errOutput) {
          resolve('(Command finished with no output)');
          return;
        }
        if (out && errOutput) {
          resolve(out + '\n[stderr]:\n' + errOutput);
          return;
        }
        resolve(out || errOutput);
      };

    // Docker is launched with argv instead of a shell command. This avoids
    // cmd.exe quoting/drive-letter problems on Windows and preserves spaces.
    child = dockerEnabled
      ? execFile('docker', buildDockerArgs(command, cwd), execOptions, onComplete)
      : exec(command, { ...execOptions, shell: resolveCommandShell(ctx) }, onComplete);

    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();

    timer = setTimeout(() => {
      timedOut = true;
      if (child?.pid) killProcessTree(child.pid);
    }, timeout + 500);
  });
}
