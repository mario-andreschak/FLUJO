import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DRIVE = path.join(ROOT, 'scripts', 'flujo-drive.mjs');
const OUTPUT = path.join(ROOT, 'githubpages', 'assets', 'screens');

export const PICTURES = Object.freeze([
  { name: 'start', route: '/' },
  { name: 'chat', route: '/chat' },
  { name: 'ai-models', route: '/models' },
  { name: 'apps', route: '/mcp' },
  { name: 'agents', route: '/flows' },
  { name: 'machines', route: '/fleet' },
  { name: 'automations', route: '/automation/triggers' },
  { name: 'settings', route: '/settings' },
  { name: 'usage', route: '/statistics' },
]);

export const pictureArguments = (picture, output = OUTPUT) => [
  'shot',
  picture.route,
  '--out',
  path.resolve(output, `${picture.name}.png`),
  '--viewport',
  '1600x1000',
];

function drive(arguments_) {
  const result = spawnSync(process.execPath, [DRIVE, ...arguments_], {
    cwd: ROOT,
    env: { ...process.env, MSYS_NO_PATHCONV: '1' },
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`flujo-drive ${arguments_.join(' ')} ended with code ${result.status}`);
}

export function main() {
  drive(['launch', '--mode', 'start']);
  try {
    for (const picture of PICTURES.slice(0, 2)) drive(pictureArguments(picture));
    drive(['seed', '--size', 'little', '--seed', '27', '--today', '2026-12-27']);
    for (const picture of PICTURES.slice(2)) drive(pictureArguments(picture));
  } finally {
    drive(['stop']);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
