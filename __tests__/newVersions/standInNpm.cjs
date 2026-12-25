/**
 * An npm that knows one package. As the real one, it answers from its store when the network fails, and an install without a network takes ages.
 * What it answers stands in registry.json next to its working folder's data root.
 */
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const [command] = args;
const root = process.cwd().split(`${path.sep}versions${path.sep}`)[0];
const { newest, fails, hangs, hangsAtBrowser } = JSON.parse(fs.readFileSync(path.join(root, 'registry.json'), 'utf8'));
fs.appendFileSync(path.join(root, 'npm.log'), `${JSON.stringify({ args, env: process.env })}\n`);

const store = path.join(args.find(arg => arg.startsWith('--cache='))?.slice('--cache='.length) ?? root, 'stored-answer');

function install() {
  const folder = path.join(args[args.indexOf('--prefix') + 1], 'node_modules', 'flujo-ai');
  fs.mkdirSync(path.join(folder, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(folder, '.next'));
  fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ version: newest }));
  fs.writeFileSync(path.join(folder, '.next', 'BUILD_ID'), `build-${newest}`);
  fs.writeFileSync(path.join(folder, 'bin', 'flujo.mjs'), '');
  fs.writeFileSync(path.join(folder, 'bin', 'node-runtime-update.mjs'), '');
  if (!hangsAtBrowser) return;
  const scripts = path.join(folder, '..', '@mario.andreschak', 'mcp-browser', 'scripts');
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, 'install-browser.mjs'), `
    import { spawn } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    const download = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    writeFileSync(${JSON.stringify(path.join(root, 'browser.json'))}, JSON.stringify([process.pid, download.pid]));
    setInterval(() => {}, 1000);`);
}

if (command === 'install' && hangs) setInterval(() => {}, 1_000);
else if (command === 'view' && fails && fs.existsSync(store)) console.log(fs.readFileSync(store, 'utf8'));
else if (fails) {
  console.error(fails);
  process.exit(1);
} else if (command === 'view') {
  fs.writeFileSync(store, newest);
  console.log(newest);
} else if (command === 'install') install();
