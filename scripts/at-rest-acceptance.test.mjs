import assert from 'node:assert/strict';
import test from 'node:test';
import { askedAtRest, minutesUntilNoCleanup, readsOfSignsOfLife, requestName, untilNothingIsRead } from './at-rest-acceptance.mjs';

test('watches FLUJO between two hourly cleanups', () => {
  assert.equal(minutesUntilNoCleanup(5, 10), 0);
  assert.equal(minutesUntilNoCleanup(25, 10), 9);
  assert.equal(minutesUntilNoCleanup(40, 10), 23);
  assert.equal(minutesUntilNoCleanup(58, 10), 5);
  assert.equal(minutesUntilNoCleanup(20, 45), 0);
});

test('waits until FLUJO has done what it does only once with new data', async () => {
  let minute = 0;
  const reads = (perMinute) => () => perMinute.slice(0, minute + 1).reduce((all, count) => all + count, 0);
  const waitAMinute = async () => { minute += 1; };
  assert.equal(await untilNothingIsRead(reads([5, 900, 40, 0, 7]), waitAMinute), 3);
  minute = 0;
  assert.equal(await untilNothingIsRead(reads(Array(20).fill(1)), waitAMinute, 10), null);
  assert.equal(minute, 10);
});

test('a window that reconnects explains the reads of that minute and no others', async () => {
  let minute = 0;
  const upTo = (perMinute) => () => perMinute.slice(0, minute + 1).reduce((all, count) => all + count, 0);
  const waitAMinute = async () => { minute += 1; };
  assert.equal(await readsOfSignsOfLife(upTo([9, 0, 36, 2]), upTo([4, 0, 1, 0]), waitAMinute, 3), 36);
});

test('one sign of life for each window is no question, anything else is', () => {
  const stream = 'GET /v1/chat/stream?changes';
  assert.equal(askedAtRest({ chat: { [stream]: 1 }, fleet: { 'GET /api/fleet/events?after': 1 } }), 0);
  assert.equal(askedAtRest({ chat: { [stream]: 3 } }), 2);
  assert.equal(askedAtRest({ chat: { [stream]: 1, 'GET /v1/chat/conversations': 1 }, fleet: {} }), 1);
});

test('the same question counts as one, whatever chat or workspace it is about', () => {
  assert.equal(requestName('GET', 'http://localhost/v1/chat/stream?workspace=a&changes=only'), 'GET /v1/chat/stream?changes');
});
