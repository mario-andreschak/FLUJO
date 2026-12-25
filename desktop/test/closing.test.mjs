import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import test from 'node:test';
import { CHOICES, mayClose } from '../src/closing.mjs';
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
