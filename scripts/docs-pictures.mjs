import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DRIVE = path.join(ROOT, 'scripts', 'flujo-drive.mjs');
const OUTPUT = path.join(ROOT, 'githubpages', 'assets', 'screens');

export const PICTURES = Object.freeze([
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

export const answerPictureArguments = (route, output = OUTPUT) => [
  'click',
  route,
  '--role',
  'button',
  '--name',
  'Details',
  '--then-shot',
  path.resolve(output, 'chat-answer.png'),
  '--viewport',
  '1600x1000',
];

export function seededChatRoute(output, name = 'biggestAnswer') {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const route = new RegExp(`(?:^|[,\\s])${escaped}\\s+(\\/chat\\?conversation=[^,\\s]+)`, 'm').exec(output)?.[1];
  if (!route) throw new Error(`The seeded data did not name the ${name} chat.`);
  return route;
}

function drive(arguments_, { capture = false } = {}) {
  const result = spawnSync(process.execPath, [DRIVE, ...arguments_], {
    cwd: ROOT,
    encoding: capture ? 'utf8' : undefined,
    env: { ...process.env, MSYS_NO_PATHCONV: '1' },
    stdio: capture ? 'pipe' : 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    if (capture && result.stdout) process.stderr.write(result.stdout);
    if (capture && result.stderr) process.stderr.write(result.stderr);
    throw new Error(`flujo-drive ${arguments_.join(' ')} ended with code ${result.status}`);
  }
  return capture ? result.stdout : '';
}

export function runPictures({ runDrive = drive, output = OUTPUT } = {}) {
  let failure;
  try {
    runDrive(['launch', '--mode', 'start']);
    runDrive(pictureArguments(PICTURES[0], output));
    const seedOutput = runDrive(['seed', '--size', 'little', '--seed', '27', '--today', '2026-12-27'], { capture: true });
    runDrive(answerPictureArguments(seededChatRoute(seedOutput), output));
    for (const picture of PICTURES.slice(1)) runDrive(pictureArguments(picture, output));
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      runDrive(['stop']);
    } catch (stopError) {
      if (!failure) throw stopError;
      const message = stopError instanceof Error ? stopError.message : String(stopError);
      process.stderr.write(`Could not clean up the picture instance after the run failed: ${message}\n`);
    }
  }
}

export function main() {
  runPictures();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
