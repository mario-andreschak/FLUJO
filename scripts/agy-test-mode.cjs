'use strict';

const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const release = require('./agy-checked-release.json');

const DOWNLOADS = 'https://github.com/google-antigravity/antigravity-cli/releases/download';
const SYSTEMS = { linux: 'linux', darwin: 'mac', win32: 'windows' };

/**
 * Which agy a test may start, chosen with FLUJO_TEST_AGY.
 * - `checked`: the copy at the path it names, or with the word `checked` the release in
 *   agy-checked-release.json. On a GitHub-hosted runner that release is the choice when nothing is
 *   named, so a new agy never turns a pull request red.
 * - `newest`: Google's newest release, installed the way FLUJO installs it. Only on a GitHub-hosted
 *   runner that is thrown away after the run (newest-antigravity.yml).
 * - `skip`: anything else. `CI=1` alone never counts: people set it on their own computer,
 *   where installing or updating agy would change the agy they use themselves.
 */
function agyTestMode(env = process.env) {
  const hosted = env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted';
  if (env.FLUJO_TEST_AGY === 'newest') return hosted ? 'newest' : 'skip';
  return env.FLUJO_TEST_AGY || hosted ? 'checked' : 'skip';
}

/** The path of the agy to test with; the checked release is downloaded into `folder` and compared with its recorded SHA-256. */
function checkedAgy(folder, env = process.env) {
  const named = env.FLUJO_TEST_AGY;
  if (named && named !== 'checked') {
    if (!path.isAbsolute(named)) throw new Error('FLUJO_TEST_AGY must be the absolute path of a checked agy binary, or the word "checked".');
    return named;
  }
  const windows = process.platform === 'win32';
  const name = `agy_cli_${SYSTEMS[process.platform]}_${process.arch}.${windows ? 'zip' : 'tar.gz'}`;
  const archive = path.join(folder, name);
  execFileSync('curl', ['-fsSL', '--retry', '5', '--retry-all-errors', '-o', archive, `${DOWNLOADS}/${release.version}/${name}`], { stdio: 'inherit' });
  if (createHash('sha256').update(readFileSync(archive)).digest('hex') !== release.sha256[name]) {
    throw new Error(`${name} of Antigravity ${release.version} is not the file recorded in scripts/agy-checked-release.json; agy is not started.`);
  }
  // Windows' own tar reads the zip file; the one of Git Bash does not.
  execFileSync(windows ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar', ['-xf', archive, '-C', folder], { stdio: 'inherit' });
  return path.join(folder, windows ? 'antigravity.exe' : 'antigravity');
}

const AGY_TEST_SKIP_REASON = 'needs a checked agy: set FLUJO_TEST_AGY=checked (docs/features/models/antigravity-runtime.md)';

module.exports = { agyTestMode, checkedAgy, AGY_TEST_SKIP_REASON };
