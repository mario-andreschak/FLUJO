import assert from 'node:assert/strict';
import test from 'node:test';
import { askedAtRest, readsOfSignsOfLife, requestName, untilNothingIsRead } from './at-rest-acceptance.mjs';

test('waits until FLUJO has done what it does only once with new data', async () => {
  let minute = 0;
  const reads = (perMinute) => () => perMinute.slice(0, minute + 1).reduce((all, count) => all + count, 0);
  const waitAMinute = async () => { minute += 1; };
  assert.equal(await untilNothingIsRead(reads([5, 900, 40, 0, 7]), waitAMinute), 3);
  minute = 0;
  assert.equal(await untilNothingIsRead(reads(Array(20).fill(1)), waitAMinute, 10), null);
  assert.equal(minute, 10);
});

test('a window that reconnects explains the reads around that moment and no others', async () => {
  let look = 0;
  const upTo = (perLook) => () => perLook.slice(0, look + 1).reduce((all, count) => all + count, 0);
  const waitForNextLook = async () => { look += 1; };
  assert.equal(await readsOfSignsOfLife(upTo([9, 5, 30, 6, 7, 0]), upTo([4, 0, 1, 0, 0, 0]), waitForNextLook, 5), 36);
});

test('a sign of life of each window every ten minutes is no question, anything else is', () => {
  const stream = 'GET /v1/chat/stream?changes';
  assert.equal(askedAtRest({ chat: { [stream]: 1 }, fleet: { 'GET /api/fleet/events?after': 1 } }, 10), 0);
  assert.equal(askedAtRest({ fleet: { 'GET /api/fleet/events?after': 6 } }, 60), 0);
  assert.equal(askedAtRest({ fleet: { 'GET /api/fleet/events?after': 7 } }, 60), 1);
  assert.equal(askedAtRest({ chat: { [stream]: 3 } }, 10), 2);
  assert.equal(askedAtRest({ chat: { [stream]: 1, 'GET /v1/chat/conversations': 1 }, fleet: {} }, 10), 1);
});

test('the same question counts as one, whatever chat or workspace it is about', () => {
  assert.equal(requestName('GET', 'http://localhost/v1/chat/stream?workspace=a&changes=only'), 'GET /v1/chat/stream?changes');
});
