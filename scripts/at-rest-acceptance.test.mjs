import assert from 'node:assert/strict';
import test from 'node:test';
import { askedAtRest, minutesUntilNoCleanup, requestName } from './at-rest-acceptance.mjs';

test('watches FLUJO between two hourly cleanups', () => {
  assert.equal(minutesUntilNoCleanup(5, 10), 0);
  assert.equal(minutesUntilNoCleanup(25, 10), 9);
  assert.equal(minutesUntilNoCleanup(40, 10), 23);
  assert.equal(minutesUntilNoCleanup(58, 10), 5);
  assert.equal(minutesUntilNoCleanup(20, 45), 0);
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
