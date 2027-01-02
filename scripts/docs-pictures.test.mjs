import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import path from 'node:path';
import {
  CHAT_PICTURES, PICTURES, pictureArguments, pngDimensions, runPictures, seededChatRoute, verifyPictureFiles,
} from './docs-pictures.mjs';

const SEEDED = 'Chats worth opening: finishedChat /chat?conversation=answered-27, chatWithView /chat?conversation=board-27';

test('the published picture run covers every rebuilt page once', () => {
  assert.deepEqual(PICTURES.map(({ name }) => name), [
    'chat', 'start', 'ai-models', 'apps', 'dashboard', 'agents', 'agent-steps', 'agents-with-memory', 'agent-memory', 'machines', 'automations', 'settings',
    'usage', 'other-programs',
  ]);
  assert.deepEqual(CHAT_PICTURES.map(({ name }) => name), ['chat-answer', 'chat-view']);
  assert.equal(new Set(PICTURES.map(({ route }) => route)).size, PICTURES.length);
  assert.equal(new Set(PICTURES.map(({ name }) => name)).size, PICTURES.length);
});

test('the website shows no page of FLUJO that this run does not take a picture of', () => {
  assert.deepEqual(
    readdirSync(new URL('../githubpages/assets/screens/', import.meta.url)).sort(),
    [...PICTURES, ...CHAT_PICTURES].map(({ name }) => `${name}.png`).sort(),
  );
});

test('every page picture uses one current route and the published screen folder', () => {
  for (const picture of PICTURES) {
    const args = pictureArguments(picture, 'githubpages/assets/screens');
    assert.deepEqual(args.slice(0, 2), ['shot', picture.route]);
    assert.equal(args[2], '--out');
    assert.equal(args[3], path.resolve(`githubpages/assets/screens/${picture.name}.png`));
    assert.deepEqual(args.slice(4), [
      '--viewport', '1600x1000', '--viewport-only', '--must-show', picture.shows, '--fail-on-problems',
    ]);
  }
});

test('the completed chat picture shows the seeded answer without opening a loading panel', () => {
  const route = seededChatRoute(SEEDED, 'finishedChat');
  assert.equal(route, '/chat?conversation=answered-27');
  assert.deepEqual(pictureArguments({ ...CHAT_PICTURES[0], route }, 'githubpages/assets/screens'), [
    'shot',
    '/chat?conversation=answered-27',
    '--out',
    path.resolve('githubpages/assets/screens/chat-answer.png'),
    '--viewport',
    '1600x1000',
    '--viewport-only',
    '--must-show',
    'Done. I prepared a five-step launch checklist and checked every source link.',
    '--fail-on-problems',
  ]);
  assert.throws(() => seededChatRoute('Chats worth opening: waiting /chat?conversation=one', 'finishedChat'), /finishedChat/);
});

test('the picture of a view beside a chat presses what a person would press first', () => {
  const route = seededChatRoute(SEEDED, 'chatWithView');
  const args = pictureArguments({ ...CHAT_PICTURES[1], route }, 'githubpages/assets/screens');
  assert.deepEqual(args.slice(0, 3), ['steps', '/chat?conversation=board-27', '--file']);
  assert.deepEqual(args.slice(4, 6), ['--then-shot', path.resolve('githubpages/assets/screens/chat-view.png')]);
  assert.deepEqual(JSON.parse(readFileSync(args[3], 'utf8')).map(({ name, text }) => name ?? text), [
    'Open', 'Beside the chat', 'Shown beside the chat',
  ]);
});

test('the picture run captures the empty and answered chats and always stops its instance', () => {
  const calls = [];
  let verified = [];
  const runDrive = (arguments_, options) => {
    calls.push({ arguments_, options });
    return arguments_[0] === 'seed' ? SEEDED : '';
  };

  runPictures({ runDrive, output: 'screens', today: '2026-12-27', verifyFiles: (files) => { verified = files; } });

  assert.deepEqual(calls[0].arguments_, ['launch', '--mode', 'start']);
  assert.deepEqual(calls[1].arguments_.slice(0, 2), ['shot', '/chat']);
  assert.deepEqual(calls[2], {
    arguments_: ['seed', '--fixture', 'documentation', '--seed', '27', '--today', '2026-12-27'],
    options: { capture: true },
  });
  assert.deepEqual(calls[3].arguments_.slice(0, 4), [
    'shot', '/chat?conversation=answered-27', '--out', path.resolve('screens/chat-answer.png'),
  ]);
  assert.deepEqual(calls[4].arguments_.slice(0, 2), ['steps', '/chat?conversation=board-27']);
  assert.deepEqual(calls.at(-1).arguments_, ['stop']);
  assert.equal(verified.length, PICTURES.length + CHAT_PICTURES.length);
});

test('published PNGs are checked for the requested viewport size', () => {
  const png = Buffer.alloc(24);
  png.writeUInt32BE(1600, 16);
  png.writeUInt32BE(1000, 20);
  assert.deepEqual(pngDimensions(png), { width: 1600, height: 1000 });
  assert.throws(
    () => verifyPictureFiles(['wrong.png'], { readFile: () => Buffer.alloc(24) }),
    /wrong\.png must be 1600x1000/,
  );
});

test('a partial launch failure is cleaned up without hiding the original failure', () => {
  const calls = [];
  const launchFailure = new Error('launch timed out after starting');
  const runDrive = (arguments_) => {
    calls.push(arguments_);
    if (arguments_[0] === 'launch') throw launchFailure;
    if (arguments_[0] === 'stop') throw new Error('stop also failed');
    return '';
  };
  const originalWrite = process.stderr.write;
  process.stderr.write = () => true;
  try {
    assert.throws(() => runPictures({ runDrive }), (error) => error === launchFailure);
  } finally {
    process.stderr.write = originalWrite;
  }
  assert.deepEqual(calls, [['launch', '--mode', 'start'], ['stop']]);
});
