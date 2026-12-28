import assert from 'node:assert/strict';
import test from 'node:test';
import { addressOf, problemsOf, serverBetween, tableOf } from './lots-of-data-acceptance.mjs';

test('takes the longest block and the most memory of the server while a page loaded', () => {
  const lines = [
    { at: 100, blockedMs: 900, rss: 1024 ** 2 }, { at: 1_000, blockedMs: 40, rss: 3 * 1024 ** 2 }, { at: 1_250, blockedMs: 70, rss: 2 * 1024 ** 2 }, { at: 9_000, blockedMs: 5_000, rss: 1 },
  ];
  assert.deepEqual(serverBetween(lines, 900, 1_300), { serverBlockedMs: 70, serverMemoryMb: 3 });
});

test('fails only what is plainly wrong: an error, more than five seconds of waiting, a server blocked for a second, a page that jumps', () => {
  const fine = { name: '/', width: 1440, firstContentMs: 4_900, serverBlockedMs: 900, browserBlockedMs: 8_000, shift: 0.1, jumps: [], cut: ['a'], sticksOut: [], pageErrors: [] };
  assert.deepEqual(problemsOf(fine), []);
  assert.deepEqual(problemsOf({ ...fine, firstContentMs: 5_200, serverBlockedMs: 1_100, pageErrors: ['500 from /api/x'] }),
    ['500 from /api/x', 'the first content took 5.2 s', 'the server was blocked for 1.1 s']);
  assert.deepEqual(problemsOf({ name: '/chat: jump to its start', reached: false, note: 'not there after 60 s' }), ['did not get there: not there after 60 s']);
  assert.deepEqual(problemsOf({ ...fine, missing: true }), ['says "This page does not exist"']);
  assert.deepEqual(problemsOf({ ...fine, width: 390, shift: 0.3 }), ['what was on the page moved by 0.3']);
  const step = { name: '/chat: send a message and watch the answer', reached: true, tookMs: 61_000, shift: 3 };
  assert.deepEqual(problemsOf({ ...step, waitMs: 4_900 }), []);
  assert.deepEqual(problemsOf({ ...step, waitMs: 40_000 }), ['the person waited 40.0 s']);
  assert.deepEqual(problemsOf({ ...step, waitMs: 1_200, mostMs: 1_000 }), ['the person waited 1.2 s']);
  assert.deepEqual(problemsOf({ ...step, problem: 'the page held 500 MB' }), ['the page held 500 MB']);
});

test('marks a time that was not over when the page was measured', () => {
  const rowOf = (result) => tableOf([{ name: '/', width: 1440, quietMs: 6_000, ...result }]).split('\n')[2];
  assert.match(rowOf({ moving: true, slowest: [{ address: '/api/init', tookMs: 3_296, unfinished: true }] }), /\| 6000\+ \|.*\| \/api\/init 3296\+ \|/);
  assert.match(rowOf({ moving: false, slowest: [{ address: '/api/init', tookMs: 3_296 }] }), /\| 6000 \|.*\| \/api\/init 3296 \|/);
});

test('names a page it does not know how to open, as the problem of that page', async () => {
  assert.equal(await addressOf('http://127.0.0.1:1/', '/chat'), '/chat');
  await assert.rejects(addressOf('http://127.0.0.1:1/', '/tickets/[ticketId]'), /does not say what \[ticketId\] is/);
});
