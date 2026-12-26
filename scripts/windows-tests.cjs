#!/usr/bin/env node
/**
 * Runs the tests that behave differently on Windows: those that start or stop programs, or work with files, folders,
 * links and locks. The nightly full check runs them on Windows (windows-files-and-programs in verify-full.yml).
 *
 * There is no list to keep: a test belongs here because of its folder, its name or what it imports, so a new one is in
 * by itself. See docs/corrections/tests-about-programs-and-files-also-run-on-windows.md.
 *
 *   node scripts/windows-tests.cjs --list
 *   node scripts/windows-tests.cjs [Jest options, for example --shard=1/3]
 */
const { spawnSync } = require('node:child_process');
const { readdirSync, readFileSync } = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

/** Every test in these folders is about programs, files, locks, starting or stopping. */
const FOLDERS = ['__tests__/process/', '__tests__/storage/', '__tests__/newVersions/', '__tests__/earlierFiles/'];

/** What a test takes when it starts programs itself, or checks FLUJO's own help for programs, files and locks. */
const IMPORTS = [
  /['"](node:)?child_process['"]/,
  /['"]@\/utils\/process\//,
  /['"]@\/utils\/(copyChangingFile|durableSave|privateFileMode|readPlainFile|readStableFile|realpath|transientFileRetry)['"]/,
  /['"]@\/utils\/encryption\/keyFileCopies['"]/,
  /['"]@\/backend\/services\/workspace\/unfinishedFolders['"]/,
  /['"]@\/backend\/(init|launcher)['"]/,
];

/** Tests that say so in their name, such as runtimeLockFolder, executionRestartProcess or sandboxShutdownPaths. */
const NAMES = /(Lock|Lease|Process|Program|Restart|Shutdown)\w*\.test\.tsx?$/;

/** Everything in it is only for Mac and Linux: each test stands behind a skip on Windows, and nothing starts without one. */
const NOT_FOR_WINDOWS = /process\.platform === 'win32' \? (describe|it|test)\.skip : \1\b/;
const TEST_FOR_ALL = /^(describe|it|test)\b/m;
const TEST_FOR_WINDOWS = /process\.platform === 'win32' \? (describe|it|test) :/;
const skipsWindows = (source) => NOT_FOR_WINDOWS.test(source) && !TEST_FOR_ALL.test(source) && !TEST_FOR_WINDOWS.test(source);

const isWindowsTest = (file, source) => !skipsWindows(source) && (FOLDERS.some((folder) => file.startsWith(folder)) || NAMES.test(file) || IMPORTS.some((pattern) => pattern.test(source)));

function windowsTests() {
  return readdirSync(path.join(root, '__tests__'), { recursive: true })
    .map((file) => `__tests__/${file.split(path.sep).join('/')}`)
    .filter((file) => /\.test\.tsx?$/.test(file) && isWindowsTest(file, readFileSync(path.join(root, file), 'utf8')))
    .sort();
}

module.exports = { isWindowsTest, windowsTests };

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes('--list')) {
    console.log(windowsTests().join('\n'));
  } else {
    const { status } = spawnSync(process.execPath, [path.join(__dirname, 'run-local-jest.cjs'), ...args, '--runTestsByPath', ...windowsTests()],
      { cwd: root, stdio: 'inherit' });
    process.exitCode = status ?? 1;
  }
}
