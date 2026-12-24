#!/usr/bin/env node
// Runs `npm run smoke:mcp-artifacts` on several Node versions at the same time, each with the Node that
// actions/setup-node put into the machine's tool folder. Every run uses folders and ports of its own.
//
//   node scripts/smoke-on-each-node.mjs 22.23.4 24.22.1
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = /^\d+\.\d+\.\d+$/;
const windows = process.platform === 'win32';
/** How long a finished command's last output may still arrive; a program it left running keeps the output open for ever. */
const LAST_OUTPUT_MS = 10_000;

/** The folder with `node` and `npm` of one installed version. */
export function nodeFolder(version, { toolCache = process.env.RUNNER_TOOL_CACHE, arch = process.arch, exists = existsSync } = {}) {
  if (!toolCache) throw new Error('RUNNER_TOOL_CACHE is not set: this runs on a GitHub machine, after actions/setup-node.');
  const folder = path.join(toolCache, 'node', version, arch, ...(windows ? [] : ['bin']));
  if (!exists(path.join(folder, windows ? 'node.exe' : 'node'))) throw new Error(`Node ${version} is not installed in ${folder}. Select it with actions/setup-node first.`);
  return folder;
}

/** The environment in which `node` and `npm` are the ones in `folder`. */
export function environmentWith(folder, env = process.env) {
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
  return { ...env, [key]: [folder, env[key]].filter(Boolean).join(path.delimiter) };
}

/** Runs one command, prints its lines under `label` and returns its exit code. */
export function runCommand(command, { env, log, label, lastOutputMs = LAST_OUTPUT_MS }) {
  return new Promise((resolve) => {
    const child = spawn(command, { cwd: ROOT, env, shell: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let rest = '';
    const print = (chunk) => {
      const lines = (rest + chunk).split(/\r?\n/);
      rest = lines.pop();
      for (const line of lines) log(`[${label}] ${line}`);
    };
    child.stdout.setEncoding('utf8').on('data', print);
    child.stderr.setEncoding('utf8').on('data', print);
    child.on('error', (error) => { print(`${error.message}\n`); resolve(1); });
    let leftRunning;
    child.on('exit', (code) => {
      leftRunning = setTimeout(() => {
        log(`[${label}] The command ended with exit code ${code ?? 1}, but a program it started still runs.`);
        child.stdout.destroy();
        child.stderr.destroy();
      }, lastOutputMs);
    });
    child.on('close', (code) => { clearTimeout(leftRunning); if (rest) print('\n'); resolve(code ?? 1); });
  });
}

/** Runs the smoke on every version, waits for all of them and returns the versions that failed. */
export async function smokeOnEachNode(versions, { folderOf = nodeFolder, run = runCommand, log = console.log } = {}) {
  if (versions.length === 0 || new Set(versions).size !== versions.length || !versions.every((version) => VERSION.test(version))) {
    throw new Error('Name each exact Node version once: node scripts/smoke-on-each-node.mjs 22.23.4 24.22.1');
  }
  const environments = versions.map((version) => environmentWith(folderOf(version)));
  const failed = await Promise.all(versions.map(async (version, index) => {
    const options = { env: environments[index], log, label: `Node ${version}` };
    const started = Date.now();
    // The exact, signed Node binary must be the one that runs, so it is checked from inside this environment.
    const code = await run(`node scripts/verify-ci-node.mjs ${version} --binary-only`, options) || await run('npm run smoke:mcp-artifacts', options);
    log(`Node ${version}: ${code === 0 ? 'passed' : `failed with exit code ${code}`} after ${Math.round((Date.now() - started) / 1000)}s.`);
    return code === 0 ? null : version;
  }));
  return failed.filter(Boolean);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  smokeOnEachNode(process.argv.slice(2)).then((failed) => {
    if (failed.length > 0) throw new Error(`The packed smoke failed on Node ${failed.join(' and Node ')}.`);
  }).catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  });
}
