import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import {
  PICTURES, answerPictureArguments, pictureArguments, runPictures, seededChatRoute,
} from './docs-pictures.mjs';

test('the published picture run covers every rebuilt page once', () => {
  assert.deepEqual(PICTURES.map(({ name }) => name), [
    'chat', 'ai-models', 'apps', 'agents', 'machines', 'automations', 'settings', 'usage',
  ]);
  assert.equal(new Set(PICTURES.map(({ route }) => route)).size, PICTURES.length);
  assert.equal(new Set(PICTURES.map(({ name }) => name)).size, PICTURES.length);
});

test('every page picture uses one current route and the published screen folder', () => {
  for (const picture of PICTURES) {
    const args = pictureArguments(picture, 'githubpages/assets/screens');
    assert.deepEqual(args.slice(0, 2), ['shot', picture.route]);
    assert.equal(args[2], '--out');
    assert.equal(args[3], path.resolve(`githubpages/assets/screens/${picture.name}.png`));
    assert.deepEqual(args.slice(4), ['--viewport', '1600x1000']);
  }
});

test('the completed chat picture opens Details on the seeded answered chat', () => {
  const seedOutput = 'Chats worth opening: waiting /chat?conversation=one, biggestAnswer /chat?conversation=answered-27';
  const route = seededChatRoute(seedOutput);
  assert.equal(route, '/chat?conversation=answered-27');
  assert.deepEqual(answerPictureArguments(route, 'githubpages/assets/screens'), [
    'click',
    '/chat?conversation=answered-27',
    '--role',
    'button',
    '--name',
    'Details',
    '--then-shot',
    path.resolve('githubpages/assets/screens/chat-answer.png'),
    '--viewport',
    '1600x1000',
  ]);
  assert.throws(() => seededChatRoute('Chats worth opening: waiting /chat?conversation=one'), /biggestAnswer/);
});

test('the picture run captures the empty and answered chats and always stops its instance', () => {
  const calls = [];
  const runDrive = (arguments_, options) => {
    calls.push({ arguments_, options });
    return arguments_[0] === 'seed'
      ? 'Chats worth opening: biggestAnswer /chat?conversation=answered-27'
      : '';
  };

  runPictures({ runDrive, output: 'screens' });

  assert.deepEqual(calls[0].arguments_, ['launch', '--mode', 'start']);
  assert.deepEqual(calls[1].arguments_.slice(0, 2), ['shot', '/chat']);
  assert.deepEqual(calls[2], {
    arguments_: ['seed', '--size', 'little', '--seed', '27', '--today', '2026-12-27'],
    options: { capture: true },
  });
  assert.deepEqual(calls[3].arguments_.slice(0, 6), [
    'click', '/chat?conversation=answered-27', '--role', 'button', '--name', 'Details',
  ]);
  assert.deepEqual(calls.at(-1).arguments_, ['stop']);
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
