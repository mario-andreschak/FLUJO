import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { watchServer } from '../bin/server-watch.mjs';

const TEN_SECONDS = 10_000;

/** Each `look` is ten seconds in which the launcher got to its work. */
function watched(t) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const child = new EventEmitter();
  const onStoodStill = t.mock.fn();
  const end = watchServer(child, onStoodStill);
  return {
    child, end, ended: () => onStoodStill.mock.callCount(),
    isAlive: (mayStandStill = false) => child.emit('message', { type: 'flujo:alive', mayStandStill }),
    look: (times) => { for (let time = 0; time < times; time += 1) t.mock.timers.tick(TEN_SECONDS); },
  };
}

test('a server that says nothing for three minutes after it was alive has stood still, and that is said once', (t) => {
  const { isAlive, look, ended } = watched(t);
  isAlive();
  look(17);
  assert.equal(ended(), 0);
  look(1);
  assert.equal(ended(), 1);
  look(100);
  assert.equal(ended(), 1);
});

test('each sign of life counts anew, and other messages are none', (t) => {
  const { child, isAlive, look, ended } = watched(t);
  for (let signs = 0; signs < 20; signs += 1) {
    isAlive();
    look(17);
  }
  assert.equal(ended(), 0);
  child.emit('message', { type: 'flujo:notSaved' });
  child.emit('message', null);
  look(1);
  assert.equal(ended(), 1);
});

test('a server that was silent from the start is left alone: it still starts, or is an older one', (t) => {
  const { child, look, ended } = watched(t);
  child.emit('message', { type: 'flujo:notSaved' });
  look(1_000);
  assert.equal(ended(), 0);
});

test('a launcher that slept goes on watching as if no time had passed', async (t) => {
  const child = new EventEmitter();
  const onStoodStill = t.mock.fn();
  const sayAlive = () => child.emit('message', { type: 'flujo:alive' });
  t.after(watchServer(child, onStoodStill, { lookMs: 20, silentLooks: 10 }));
  sayAlive();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1_000);
  await delay(1);
  assert.equal(onStoodStill.mock.callCount(), 0);
  while (!onStoodStill.mock.callCount()) await delay(5);
});

test('while a debugger may halt it nothing counts, and afterwards it does again', (t) => {
  const { isAlive, look, ended } = watched(t);
  isAlive();
  look(10);
  isAlive(true);
  look(1_000);
  assert.equal(ended(), 0);
  isAlive();
  look(18);
  assert.equal(ended(), 1);
});

test('nothing counts once the watch ended, also when one more sign arrives', (t) => {
  const { isAlive, look, ended, end } = watched(t);
  isAlive();
  end();
  isAlive();
  look(1_000);
  assert.equal(ended(), 0);
});
