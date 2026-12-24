'use strict';

// Resolve Google's official CLI, including a freshly installed Windows CLI
// that is not yet visible in this process's inherited PATH. No FLUJO shim.
// FLUJO talks to it through `agy acp`, so the CLI must offer the ACP flags.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const minimumVersion = '1.5.22';
const requiredAcpFlags = ['--gemini-dir', '--agent', '--process-per-session', '--disable-telemetry', '--log-file', '--login'];
let installation;
let verified;
/** The identity of an older 1.x binary Google's installer already ran for; it is not run again for it. */
let updatedFrom;

function candidates(env = process.env, platform = process.platform, home = (platform === 'win32' ? undefined : env.HOME) || os.homedir()) {
  const name = platform === 'win32' ? 'agy.exe' : 'agy';
  const known = platform === 'win32'
    ? [path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'agy', 'bin', name)]
    : [path.join(home, '.local', 'bin', name), path.join(home, '.agy', 'bin', name)];
  return [...new Set([...known, ...(env.PATH || env.Path || '').split(path.delimiter)
    .filter(directory => path.isAbsolute(directory)).map(directory => path.join(directory, name))])];
}

function findBinary() {
  return candidates().find(file => { try { return fs.statSync(file).isFile(); } catch { return false; } });
}

function parse(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return match ? match.slice(1).map(Number) : undefined;
}

function supportedVersion(version) {
  const parts = parse(version);
  const minimum = parse(minimumVersion);
  return Boolean(parts && parts[0] === 1
    && (parts[1] > minimum[1] || (parts[1] === minimum[1] && parts[2] >= minimum[2])));
}

/** An older 1.x release FLUJO can bring up to date with Google's own installer. */
function olderRelease(version) {
  const parts = parse(version);
  return Boolean(parts && parts[0] === 1 && !supportedVersion(version));
}

function runtimeError(code, message, version) {
  return Object.assign(new Error(message), { code, ...(version ? { version } : {}) });
}

function versionError(version) {
  const parts = parse(version);
  if (!parts) return runtimeError('AGY_OUTDATED', `Update the official Antigravity CLI to a supported version (${minimumVersion} or newer in the 1.x series). Run "agy update", then retry.`);
  if (parts[0] > 1) {
    return runtimeError('AGY_UNSUPPORTED_MAJOR', `Antigravity CLI ${version} is newer than this FLUJO version supports (1.x from ${minimumVersion}). Update FLUJO, then retry.`, version);
  }
  return runtimeError('AGY_OUTDATED', `Antigravity CLI ${version} is too old for FLUJO. Run "agy update" to get ${minimumVersion} or newer in the 1.x series, then retry.`, version);
}

function identityOf(binary) {
  const stat = fs.statSync(binary, { bigint: true });
  return `${binary}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

async function qualify(binary) {
  const identity = identityOf(binary);
  if (verified?.identity === identity) return verified;
  const options = { timeout: 15000, maxBuffer: 256 * 1024, windowsHide: true,
    env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' } };
  // A large executable's first start after an update or a virus scan can be slow.
  const probe = args => run(binary, args, options).catch(error => {
    if (!error?.killed) throw error;
    return run(binary, args, { ...options, timeout: 60000 });
  });
  const version = (await probe(['--version'])).stdout.trim();
  if (!supportedVersion(version)) throw Object.assign(versionError(version), { identity });
  // agy prints its help to stderr and exits 0.
  const result = await probe(['acp', '--help']);
  const help = result.stdout + result.stderr;
  for (const flag of requiredAcpFlags) {
    if (!help.includes(flag)) throw runtimeError('AGY_INCOMPATIBLE', 'This Antigravity CLI does not support the required FLUJO integration. Update the CLI and FLUJO.');
  }
  verified = { identity, binary, version };
  return verified;
}

async function install() {
  const options = { timeout: 240000, maxBuffer: 1024 * 1024, windowsHide: true };
  // Only fixed vendor URLs and fixed commands; never interpolate request data.
  if (process.platform === 'win32') {
    await run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference = 'Stop'; irm https://antigravity.google/cli/install.ps1 | iex"], options);
  } else if (['linux', 'darwin'].includes(process.platform)) {
    await run('/bin/bash', ['-o', 'pipefail', '-c', 'curl -fsSL https://antigravity.google/cli/install.sh | bash'], options);
  } else {
    throw new Error('Antigravity CLI supports Windows, macOS and Linux.');
  }
}

/** One vendor install at a time, shared by every caller. */
function installOnce() {
  if (!installation) installation = install().finally(() => { installation = undefined; });
  return installation;
}

function startFailed(error) {
  if (/^AGY_/.test(error?.code ?? '')) return error;
  return runtimeError('AGY_START_FAILED', 'The official Antigravity CLI could not start. Repair its installation and retry.');
}

/**
 * Whether FLUJO may bring an older agy up to date. The person keeps their own
 * version with agy's switch `AGY_CLI_DISABLE_AUTO_UPDATE=true` (FLUJO only sets
 * it for the agy it starts, never for itself) or with FLUJO_ANTIGRAVITY_AUTO_UPDATE=0.
 */
function updatesAllowed(env = process.env) {
  return env.AGY_CLI_DISABLE_AUTO_UPDATE !== 'true' && env.FLUJO_ANTIGRAVITY_AUTO_UPDATE !== '0';
}

/**
 * The checked official binary and its version. With `install: false` Google's
 * installer never runs: a missing or older agy is reported instead. An older
 * agy the person pinned is reported too.
 */
async function resolveRuntime({ install = true } = {}) {
  let binary = findBinary();
  if (!binary && !install) throw runtimeError('AGY_MISSING', 'Antigravity CLI is not installed for the operating-system user running FLUJO. Install it from https://antigravity.google/cli, then retry.');
  if (!binary) {
    try { await installOnce(); } catch {
      throw runtimeError('AGY_MISSING', 'Could not install the official Antigravity CLI. Check internet access and installation permissions, then retry, or install it from https://antigravity.google/cli.');
    }
    binary = findBinary();
  }
  if (!binary) throw runtimeError('AGY_MISSING', 'Antigravity CLI was not found after installation. Install agy for the operating-system user running FLUJO, then retry.');
  try {
    const { version } = await qualify(binary);
    return { binary, version };
  } catch (error) {
    // An older 1.x cannot speak to FLUJO; Google's installer brings it to the latest release, once.
    if (!install || !updatesAllowed() || error?.code !== 'AGY_OUTDATED' || !olderRelease(error.version) || updatedFrom === error.identity) {
      throw startFailed(error);
    }
    updatedFrom = error.identity;
    await installOnce().catch(() => {});
    const updated = findBinary();
    if (!updated) throw versionError(error.version);
    try {
      const { version } = await qualify(updated);
      return { binary: updated, version };
    } catch (retry) {
      throw startFailed(retry);
    }
  }
}

async function resolveBinary() {
  return (await resolveRuntime()).binary;
}

/** Check the binary again on the next start, for example when agy reported a version other than the checked one. */
function forgetRuntime() {
  verified = undefined;
}

module.exports = {
  candidates, findBinary, resolveBinary, resolveRuntime, forgetRuntime, supportedVersion, minimumVersion, requiredAcpFlags, versionError,
};
