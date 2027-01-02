import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DRIVE = path.join(ROOT, 'scripts', 'flujo-drive.mjs');
const OUTPUT = path.join(ROOT, 'githubpages', 'assets', 'screens');

export const PICTURES = Object.freeze([
  { name: 'chat', route: '/chat', shows: 'Message' },
  { name: 'start', route: '/', shows: 'Invoice from Brightwater Paper' },
  { name: 'ai-models', route: '/models', shows: 'Writing AI' },
  { name: 'apps', route: '/mcp', shows: 'Microsoft Learn' },
  { name: 'dashboard', route: '/dashboard', shows: 'All views of your apps' },
  { name: 'agents', route: '/flows', shows: 'Website helper' },
  { name: 'agent-steps', route: '/flows?flow=invoice-checker&mode=edit', shows: 'Compare with the order' },
  { name: 'agents-with-memory', route: '/personas', shows: 'May I order the decaf?' },
  { name: 'agent-memory', route: '/personas/workshop-planner?area=memory', shows: 'The workshop has eight places.' },
  { name: 'machines', route: '/fleet', shows: 'Machines' },
  { name: 'automations', route: '/automation/triggers', shows: 'Monday website check' },
  { name: 'settings', route: '/settings', shows: 'Settings' },
  { name: 'usage', route: '/statistics', shows: 'Usage' },
  { name: 'other-programs', route: '/docs/api', shows: 'Addresses for other programs' },
]);

/** Pictures of chats the café already has: which one, and what somebody does in it before the picture. */
export const CHAT_PICTURES = Object.freeze([
  { name: 'chat-answer', chat: 'finishedChat', shows: 'Done. I prepared a five-step launch checklist and checked every source link.' },
  { name: 'chat-view', chat: 'chatWithView', steps: 'scripts/documentation-fixture/view-beside-chat.json', shows: 'Ask the roastery about decaf.' },
]);

export const pictureArguments = ({ name, route, shows, steps }, output = OUTPUT) => [
  ...(steps ? ['steps', route, '--file', path.resolve(ROOT, steps), '--then-shot'] : ['shot', route, '--out']),
  path.resolve(output, `${name}.png`),
  '--viewport',
  '1600x1000',
  '--viewport-only',
  '--must-show',
  shows,
  '--fail-on-problems',
];

export function seededChatRoute(output, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const route = new RegExp(`(?:^|[,\\s])${escaped}\\s+(\\/chat\\?conversation=[^,\\s]+)`, 'm').exec(output)?.[1];
  if (!route) throw new Error(`The seeded data did not name the ${name} chat.`);
  return route;
}

export function pngDimensions(file) {
  const bytes = Buffer.isBuffer(file) ? file : Buffer.from(file);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

export function verifyPictureFiles(files, { readFile = readFileSync, width = 1600, height = 1000 } = {}) {
  for (const file of files) {
    const dimensions = pngDimensions(readFile(file));
    if (dimensions.width !== width || dimensions.height !== height) {
      throw new Error(`${file} must be ${width}x${height}, but it is ${dimensions.width}x${dimensions.height}.`);
    }
  }
}

const pictureFiles = (output) => [...PICTURES, ...CHAT_PICTURES].map(({ name }) => path.resolve(output, `${name}.png`));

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

export function runPictures({
  runDrive = drive, output = OUTPUT, verifyFiles = verifyPictureFiles, today = new Date().toISOString().slice(0, 10),
} = {}) {
  let failure;
  try {
    runDrive(['launch', '--mode', 'start']);
    runDrive(pictureArguments(PICTURES[0], output));
    const seedOutput = runDrive(['seed', '--fixture', 'documentation', '--seed', '27', '--today', today], { capture: true });
    for (const picture of CHAT_PICTURES) runDrive(pictureArguments({ ...picture, route: seededChatRoute(seedOutput, picture.chat) }, output));
    for (const picture of PICTURES.slice(1)) runDrive(pictureArguments(picture, output));
    verifyFiles(pictureFiles(output));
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
