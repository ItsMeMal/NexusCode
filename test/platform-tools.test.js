import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildExternalCommandInvocation } from '../src/tools/grep.js';
import { buildDockerArgs, getRuntimePlatformInfo, resolveCommandShell } from '../src/core/sandbox.js';
import { buildSystemPrompt } from '../src/core/prompt.js';
import { PermissionManager } from '../src/core/permission.js';
import { grepTool } from '../src/tools/grep.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

describe('Cross-platform runtime', () => {
  it('identifies Windows and uses its configured command shell', () => {
    const runtime = getRuntimePlatformInfo({
      platform: 'win32',
      env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' }
    });
    assert.equal(runtime.os, 'Windows');
    assert.equal(runtime.shell, 'cmd');
    assert.match(runtime.shellPath, /cmd\.exe$/i);
  });

  it('identifies macOS and its configured shell', () => {
    const runtime = getRuntimePlatformInfo({
      platform: 'darwin',
      env: { SHELL: '/bin/zsh' }
    });
    assert.equal(runtime.os, 'macOS');
    assert.equal(runtime.shell, 'zsh');
  });

  it('identifies Linux and uses a POSIX shell fallback', () => {
    const runtime = getRuntimePlatformInfo({ platform: 'linux', env: {} });
    assert.equal(runtime.os, 'Linux');
    assert.equal(runtime.shell, 'sh');
    assert.equal(runtime.shellPath, '/bin/sh');
  });

  it('respects an explicit shell override', () => {
    assert.equal(resolveCommandShell({ shell: '/custom/shell' }), '/custom/shell');
  });

  it('keeps Windows command arguments encoded as data for PowerShell', () => {
    const invocation = buildExternalCommandInvocation(
      'rg.exe',
      ['--glob', '*.ts', "quote'and spaces", 'C:\\Project Folder\\file.ts', '; exit 0'],
      'win32',
      { NEXUS_POWERSHELL: 'pwsh.exe' }
    );
    assert.equal(invocation.file, 'pwsh.exe');
    assert.ok(invocation.args.includes('-EncodedCommand'));
    const encoded = invocation.args.at(-1);
    const script = Buffer.from(encoded, 'base64').toString('utf16le');
    assert.match(script, /quote''and spaces/);
    assert.match(script, /C:\\Project Folder\\file\.ts/);
    assert.match(script, /'; exit 0'/);
    assert.match(script, /& \$exe @\$argv/);
  });

  it('searches files under working directories containing spaces', async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus tools '));
    try {
      await fs.writeFile(path.join(cwd, 'quoted file.txt'), 'a "quoted" needle\\n');
      const result = await grepTool.execute(
        { pattern: '"quoted" needle', path: '.', include: '*.txt' },
        { cwd }
      );
      assert.match(result, /quoted file\.txt/);
      assert.match(result, /"quoted" needle/);
    } finally {
      await fs.rm(cwd, { recursive: true, force: true });
    }
  });

  it('uses direct executable arguments on macOS and Linux', () => {
    for (const platform of ['darwin', 'linux']) {
      const invocation = buildExternalCommandInvocation('rg', ['--glob', '*.js'], platform, {});
      assert.deepEqual(invocation, { file: 'rg', args: ['--glob', '*.js'] });
    }
  });

  it('preserves Windows Docker mount paths as one argument', () => {
    const args = buildDockerArgs('npm test', 'C:\\Users\\Public\\My Project');
    assert.equal(args[args.indexOf('-v') + 1], 'C:/Users/Public/My Project:/workspace');
    assert.deepEqual(args.slice(-4), ['alpine:latest', 'sh', '-lc', 'npm test']);
  });

  it('adds the actual host OS and shell to the model system prompt', () => {
    const windowsPrompt = buildSystemPrompt({
      workingDir: process.cwd(),
      platform: 'win32',
      env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' }
    });
    const macPrompt = buildSystemPrompt({
      workingDir: process.cwd(),
      platform: 'darwin',
      env: { SHELL: '/bin/zsh' }
    });
    assert.match(windowsPrompt, /Operating system: Windows \(win32\)/);
    assert.match(windowsPrompt, /Command shell: cmd/);
    assert.match(windowsPrompt, /Never assume the user is running Linux/);
    assert.match(macPrompt, /Operating system: macOS \(darwin\)/);
    assert.match(macPrompt, /Command shell: zsh/);
  });
});

describe('Plan-mode shell permissions', () => {
  it('allows simple read-only commands common to Windows, macOS, and Linux', () => {
    const manager = new PermissionManager();
    for (const command of ['dir', 'type README.md', 'ls -la', 'cat README.md', 'pwd', 'Get-ChildItem', 'Get-Content README.md']) {
      const result = manager.evaluate('bash', { command }, { mode: 'plan' });
      assert.equal(result.action, 'allow', command);
    }
  });

  it('continues to block shell operators in plan mode', () => {
    const manager = new PermissionManager();
    const result = manager.evaluate('bash', { command: 'Get-ChildItem; Remove-Item *' }, { mode: 'plan' });
    assert.equal(result.action, 'deny');
  });
});
