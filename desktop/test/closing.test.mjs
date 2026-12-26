import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { connect } from 'node:net';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { CHOICES, mayClose, tellWhoAsked, waitUntilGone } from '../src/closing.mjs';
import { LANGUAGES, rowOf, textFor } from '../src/text.mjs';

const CHAT = ['The storage is full. Waiting: a chat.', '', 'Der Speicher ist voll. Wartet noch: ein Chat.', '', '', '', ''];

/** A FLUJO with an unsaved chat, and a person who gives these answers. */
function closing(...answers) {
  const server = Object.assign(new EventEmitter(), { notSaved: CHAT, tries: 0 });
  server.saved = () => { server.notSaved = undefined; server.emit('saving'); };
  server.saveNow = async () => { server.tries += 1; };
  const asked = [];
  const later = [];
  const ask = async (notSaved, allSaved) => {
    asked.push(notSaved);
    const answer = answers.shift();
    return typeof answer === 'function' ? answer(server, allSaved) : answer;
  };
  return { server, asked, later, closes: () => mayClose(server, { ask, later: () => later.push('closes') }) };
}

test('closes without a question when everything is saved', async () => {
  const { server, closes, asked } = closing();
  server.saved();
  assert.equal(await closes(), true);
  assert.deepEqual(asked, []);
});

test('"Close anyway" closes at once', async () => {
  const { closes, asked } = closing('closeAnyway');
  assert.equal(await closes(), true);
  assert.deepEqual(asked, [CHAT]);
});

test('"Wait" goes on, closes by itself once everything is saved, and asks again when the person closes again', async () => {
  const { server, closes, asked, later } = closing('wait', 'closeAnyway');
  assert.equal(await closes(), false);
  server.emit('saving');
  assert.deepEqual(later, []);
  assert.equal(await closes(), true);
  assert.equal(asked.length, 2);
  server.saved();
  assert.deepEqual(later, ['closes']);
  assert.equal(server.listenerCount('saving'), 0);
});

test('"Try again" tries at once, asks again while it does not work and closes when it does', async () => {
  const { server, closes, asked } = closing('tryAgain', 'tryAgain');
  server.saveNow = async () => { server.tries += 1; if (server.tries === 2) server.saved(); };
  assert.equal(await closes(), true);
  assert.equal(asked.length, 2);
  assert.equal(server.tries, 2);
});

test('the question goes away when everything is saved in the meantime', async () => {
  const { closes } = closing(async (server, allSaved) => {
    setImmediate(server.saved);
    await once(allSaved, 'abort');
    return 'wait';
  });
  assert.equal(await closes(), true);
});

test('names the choices and what is not saved in the language of the system', () => {
  assert.deepEqual(CHOICES.map((choice) => rowOf(choice)[LANGUAGES.indexOf('de')]), ['Warten', 'Erneut versuchen', 'Trotzdem schließen']);
  assert.deepEqual(CHOICES.map((choice) => rowOf(choice)[0]), ['Wait', 'Try again', 'Close anyway']);
  assert.equal(textFor(CHAT, 'de-AT'), CHAT[2]);
  assert.equal(textFor(CHAT, 'nl'), CHAT[0]);
});

const waitFor = async (isTrue) => { while (!isTrue()) await delay(10); };

/** The setup asks a running app to quit. `answers` is what that app does with the first request. */
function setupAsks(answers) {
  const app = { asked: 0, isGone: false };
  const ended = waitUntilGone((address) => {
    if (!app.isGone && app.asked++ === 0) answers(address, app);
    return app.isGone;
  }, { waitMs: 150, lookEveryMs: 10 });
  return { app, ended };
}

test('the setup waits for an app that says it still saves, however long that takes, and goes on once it is gone', async () => {
  const { server } = closing();
  let isOver = false;
  const { app, ended } = setupAsks((address) => tellWhoAsked(server, address));
  void ended.then(() => { isOver = true; });
  await delay(600);
  assert.equal(isOver, false);
  server.saved();
  setTimeout(() => { app.isGone = true; }, 50);
  assert.equal(await ended, true);
});

test('the setup gives up on an app that says nothing, and on one that saved everything and still does not end', async () => {
  assert.equal(await setupAsks(() => {}).ended, false);
  const { server } = closing();
  const { ended } = setupAsks((address) => {
    tellWhoAsked(server, address);
    setTimeout(server.saved, 200);
  });
  const from = Date.now();
  assert.equal(await ended, false);
  assert.ok(Date.now() - from >= 300);
  await waitFor(() => server.listenerCount('saving') === 0);
});

test('an app that breaks down while it still saves holds the setup up no longer', async () => {
  const { ended } = setupAsks((address) => {
    const app = connect(address, () => app.write('s', () => setTimeout(() => app.destroy(), 200)));
  });
  assert.equal(await ended, false);
});
