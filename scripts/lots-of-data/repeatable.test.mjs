import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';

const { Dice, atMoment, idFrom, takeOverClockAndIds } = createRequire(import.meta.url)('./app-code.cjs').load('./repeatable.ts');
takeOverClockAndIds();

const nameOfALock = () => crypto.randomUUID();
const idOfAThing = () => crypto.randomUUID();

const thingsAfter = (tries) => atMoment(0, new Dice('things'), () => Array.from({ length: 3 }, (_, index) => {
  for (let count = 0; count < tries[index]; count += 1) nameOfALock();
  return idOfAThing();
}));

test('an id stays the same however often a lock needs another try', () => {
  const ids = thingsAfter([0, 0, 0]);
  assert.equal(new Set(ids).size, 3);
  assert.deepEqual(thingsAfter([1, 4, 2]), ids);
});

test('the same place gives other ids at another moment', () => {
  const dice = new Dice('things');
  assert.notEqual(atMoment(0, dice, idOfAThing), atMoment(0, dice, idOfAThing));
});

test('a chat of a hundred thousand messages has no id twice', () => {
  const dice = new Dice('things');
  assert.equal(new Set(Array.from({ length: 100_000 }, () => idFrom(dice))).size, 100_000);
});
