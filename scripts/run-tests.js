import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testDirectory = path.join(repositoryRoot, 'test');
const testFiles = fs.readdirSync(testDirectory, { withFileTypes: true })
  .filter(entry => entry.isFile() && entry.name.endsWith('.test.js'))
  .map(entry => path.join(testDirectory, entry.name))
  .sort();

if (testFiles.length === 0) {
  process.stderr.write('No *.test.js files found in the test directory.\\n');
  process.exitCode = 1;
} else {
  // Expand the suite in Node instead of relying on shell glob expansion,
  // which differs between CMD, PowerShell, and POSIX shells.
  const result = spawnSync(process.execPath, ['--test', ...testFiles], {
    cwd: repositoryRoot,
    stdio: 'inherit',
    windowsHide: true
  });

  if (result.error) {
    process.stderr.write(`Could not start test runner: ${result.error.message}\\n`);
    process.exitCode = 1;
  } else {
    process.exitCode = result.status ?? 1;
  }
}
