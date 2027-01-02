#!/usr/bin/env node
// Loads every browser check without running one. One file that cannot be loaded ends its whole run, and that would otherwise
// show only in the full check, hours after the merge.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLAYWRIGHT = path.join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js');

const load = (config) => new Promise((resolve) => {
  const program = spawn(process.execPath, [PLAYWRIGHT, 'test', `--config=${config}`, '--list', '--reporter=list'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  for (const stream of [program.stdout, program.stderr]) stream.setEncoding('utf8').on('data', (text) => { said += text; });
  program.once('close', (code) => resolve({ config, code, said }));
});

for (const { config, code, said } of await Promise.all(readdirSync(ROOT).filter((name) => /^playwright\..+\.mjs$/.test(name)).map(load))) {
  const total = /^Total: [1-9].*$/m.exec(said)?.[0];
  if (code === 0 && total) console.log(`${config}: ${total}`);
  else {
    process.exitCode = 1;
    console.error(`${config}: these browser checks cannot be loaded, so none of them would run.\n${said}\nIn a TypeScript file, load an .mjs file that imports something itself with \`await import()\`, as e2e/support/flujo.ts does.`);
  }
}
