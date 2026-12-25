#!/usr/bin/env node
// Uses the real app the way a person does, with throwaway data: start it, see FLUJO, close the window, open it again,
// quit. Nothing of the app may run afterwards, and no FLUJO on this computer is touched.
//
//   node scripts/smoke.mjs                      the app that was just packaged into dist/
//   node scripts/smoke.mjs --app <program>      an installed app
//   node scripts/smoke.mjs --source             the source folder, with stage/ as its contents
// --evidence <folder> keeps the screenshot, the result and the logs.
import { execFileSync, spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { app: { type: 'string' }, source: { type: 'boolean' }, evidence: { type: 'string' } } });

async function packagedProgram() {
  const dist = path.join(desktop, 'dist');
  if (process.platform === 'win32') return path.join(dist, 'win-unpacked', 'FLUJO Desktop.exe');
  const folders = await readdir(dist);
  if (process.platform === 'darwin') return path.join(dist, folders.find((name) => /^mac/.test(name)), 'FLUJO Desktop.app', 'Contents', 'MacOS', 'FLUJO Desktop');
  return path.join(dist, folders.find((name) => /^linux.*-unpacked$/.test(name)), 'flujo-desktop');
}

const [program, ...before] = values.source
  ? [createRequire(path.join(desktop, 'package.json'))('electron'), desktop]
  : [values.app ? path.resolve(values.app) : await packagedProgram()];

async function freePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function until(what, seconds, check) {
  let last;
  for (const end = Date.now() + seconds * 1_000; Date.now() < end; await delay(500)) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) { last = error; }
  }
  throw new Error(`Waited ${seconds} seconds for: ${what}${last ? ` (${last.message})` : ''}`);
}

const runs = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
// The temporary folder of a Mac is a link, and FLUJO refuses a data folder behind a link.
const root = await mkdtemp(path.join(await realpath(os.tmpdir()), 'flujo-desktop-smoke-'));
const logs = path.join(root, 'app', 'logs');
const instances = path.join(root, 'instances');
const own = Object.entries(process.env).filter(([name]) => !/^(FLUJO_|NEXT_|PORT$|NODE_OPTIONS$|ELECTRON_)/.test(name));
const env = {
  ...Object.fromEntries(own),
  FLUJO_DATA_DIR: path.join(root, 'data'), FLUJO_BOOTSTRAP_DIR: path.join(root, 'settings'), FLUJO_LOCAL_INSTANCE_DIR: instances,
  FLUJO_PORT: String(await freePort()), FLUJO_SKIP_PATCHRIGHT_DOWNLOAD: '1', FLUJO_TELEMETRY_URL: 'http://127.0.0.1:9/disabled-telemetry', NEXT_TELEMETRY_DISABLED: '1',
};
const start = (...extra) => {
  const child = spawn(program, [...before, `--user-data-dir=${path.join(root, 'app')}`, ...extra], { env, stdio: ['ignore', 'inherit', 'inherit'] });
  const ended = new Promise((resolve, reject) => { child.once('exit', (code, signal) => resolve({ code, signal })); child.once('error', reject); });
  return { child, ended };
};
const within = (promise, seconds, what) => Promise.race([promise, delay(seconds * 1_000, undefined, { ref: false }).then(() => { throw new Error(`Took longer than ${seconds} seconds: ${what}`); })]);

const result = { program, platform: process.platform, arch: process.arch, steps: [] };
const step = (name, detail = {}) => { result.steps.push({ name, ...detail }); console.log(`ok - ${name} ${JSON.stringify(detail)}`); };
const { chromium } = createRequire(path.join(desktop, 'stage', 'server', 'node_modules', 'flujo-ai', 'mcp-servers', 'browser', 'package.json'))('patchright');
const evidence = values.evidence ? path.resolve(values.evidence) : null;
let app;
let failure;
try {
  const debugging = await freePort();
  const begun = Date.now();
  app = start(`--remote-debugging-port=${debugging}`);
  void app.ended.then((end) => { result.ended = end; });
  const alive = () => { if (result.ended) throw new Error(`The app ended: ${JSON.stringify(result.ended)}`); };
  await until('the app to open', 60, async () => { alive(); return (await fetch(`http://127.0.0.1:${debugging}/json/version`)).ok; });
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugging}`);
  const pages = () => browser.contexts().flatMap((context) => context.pages());
  const gaveUp = async () => (await readFile(path.join(logs, 'app.log'), 'utf8').catch(() => '')).includes('{"name":"failed"');
  const page = await until('FLUJO to appear in the window or to give up', 300, async () => {
    alive();
    return pages().find((one) => /^http:\/\/localhost:\d+\//.test(one.url())) ?? ((await gaveUp()) && 'gave up');
  });
  if (page === 'gave up') throw new Error('FLUJO did not start.');
  step('shows FLUJO', { seconds: Math.round((Date.now() - begun) / 1_000), url: page.url() });

  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.getByRole('status').filter({ hasText: /Verifying and migrating workspace data/i }).waitFor({ state: 'hidden', timeout: 120_000 });
  const text = await until('the first screen', 60, async () => { const body = await page.locator('body').innerText(); return /FLUJO/i.test(body) && body.length > 100 ? body : null; });
  if (/Application error|Internal Server Error/i.test(text)) throw new Error(`FLUJO shows an error: ${text.slice(0, 500)}`);
  const seen = await page.evaluate(() => ({ title: document.title, node: typeof globalThis.process !== 'undefined' && Boolean(globalThis.process.versions?.node), require: typeof globalThis.require, agent: navigator.userAgent }));
  if (seen.node || seen.require !== 'undefined') throw new Error('The page can reach Node.js.');
  if (/electron|flujo/i.test(seen.agent)) throw new Error(`The page names the app to websites: ${seen.agent}`);
  if (evidence) { await mkdir(evidence, { recursive: true }); await delay(3_000); await page.screenshot({ path: path.join(evidence, 'first-screen.png') }); }
  const versions = await (await fetch(new URL('/api/update', page.url()))).json();
  if (versions.kind !== 'desktop') throw new Error(`FLUJO does not know it runs in the desktop app: ${JSON.stringify(versions)}`);
  if (errors.length) throw new Error(`The page reported errors: ${errors.join('; ')}`);
  step('the first screen works', { title: seen.title });

  const records = (await readdir(instances)).filter((name) => name.endsWith('.json'));
  const { pid } = JSON.parse(await readFile(path.join(instances, records[0]), 'utf8'));
  const url = page.url();
  // A page driven from outside always calls itself visible, so Windows is asked about the window. Elsewhere the page
  // closes its window, and the app's own list says which windows there are.
  const onWindows = (question) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$env:PSModulePath = "$PSHOME\\Modules"; (Get-Process -Id ${app.child.pid}).${question}`], { encoding: 'utf8' }).trim();
  const visible = process.platform === 'win32'
    ? () => onWindows('MainWindowHandle') !== '0'
    : async () => (await (await fetch(`http://127.0.0.1:${debugging}/json/list`)).json()).some((one) => one.type === 'page' && one.url.startsWith(new URL(url).origin));
  if (!(await visible())) throw new Error('The window is not on the screen.');
  // CloseMainWindow sends the message a click on the window's X sends.
  if (process.platform === 'win32') onWindows('CloseMainWindow()');
  else await page.evaluate(() => window.close()).catch(() => {});
  await until('the window to go', 20, async () => !(await visible()));
  alive();
  if (!(await fetch(url)).ok) throw new Error('FLUJO stopped with its window.');
  step('closing the window leaves FLUJO running');

  const second = await within(start().ended, 60, 'a second start to hand over');
  if (second.code !== 0) throw new Error(`The second start ended with ${JSON.stringify(second)}`);
  await until('the window to come back', 30, visible);
  step('a second start brings the window back');

  const quitting = Date.now();
  const asked = await within(start('--quit').ended, 60, 'the request to quit');
  if (asked.code !== 0) throw new Error(`The request to quit ended with ${JSON.stringify(asked)}`);
  const end = await within(app.ended, 10, 'quitting');
  if (end.code !== 0) throw new Error(`The app ended with ${JSON.stringify(end)}`);
  if (runs(pid)) throw new Error(`The FLUJO server ${pid} is still running.`);
  if (await fetch(url).then(() => true, () => false)) throw new Error(`Something still answers on ${url}.`);
  step('quitting ends everything', { seconds: Math.round((Date.now() - quitting) / 1_000) });
} catch (error) {
  failure = error;
  app?.child.kill('SIGKILL');
  console.error(`not ok - ${error.stack}`);
}
if (failure) for (const name of ['app.log', 'server.log']) console.error(`--- ${name}\n${await readFile(path.join(logs, name), 'utf8').catch(() => '(none)')}`);
if (evidence) {
  await mkdir(evidence, { recursive: true });
  await writeFile(path.join(evidence, 'result.json'), `${JSON.stringify({ ...result, ok: !failure, error: failure?.message }, null, 2)}\n`);
  await cp(logs, path.join(evidence, 'logs'), { recursive: true }).catch(() => {});
}
await delay(failure ? 3_000 : 0);
await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }).catch((error) => console.error(`Left behind: ${root} (${error.code})`));
process.exit(failure ? 1 : 0);
