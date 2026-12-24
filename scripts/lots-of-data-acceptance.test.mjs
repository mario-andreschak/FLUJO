import assert from 'node:assert/strict';
import test from 'node:test';
import { problemsOf, serverBetween, tableOf } from './lots-of-data-acceptance.mjs';

test('takes the longest block and the most memory of the server while a page loaded', () => {
  const lines = [
    { at: 100, blockedMs: 900, rss: 1024 ** 2 }, { at: 1_000, blockedMs: 40, rss: 3 * 1024 ** 2 }, { at: 1_250, blockedMs: 70, rss: 2 * 1024 ** 2 }, { at: 9_000, blockedMs: 5_000, rss: 1 },
  ];
  assert.deepEqual(serverBetween(lines, 900, 1_300), { serverBlockedMs: 70, serverMemoryMb: 3 });
});

test('fails only what is plainly wrong: an error, five seconds without content, a server blocked for a second', () => {
  const fine = { name: '/', width: 1440, firstContentMs: 4_900, serverBlockedMs: 900, browserBlockedMs: 8_000, shift: 3, cut: ['a'], sticksOut: [], pageErrors: [] };
  assert.deepEqual(problemsOf(fine), []);
  assert.deepEqual(problemsOf({ ...fine, firstContentMs: 5_200, serverBlockedMs: 1_100, pageErrors: ['500 from /api/x'] }),
    ['500 from /api/x', 'the first content took 5.2 s', 'the server was blocked for 1.1 s']);
  assert.deepEqual(problemsOf({ name: '/chat: jump to its start', reached: false, note: 'not there after 60 s' }), ['did not get there: not there after 60 s']);
  const [, , row] = tableOf([{ ...fine, quietMs: 6_000, moving: true }]).split('\n');
  assert.match(row, /^\| \/ \| 1440 \| 4900 \| 6000\+ \| 3 \| 8000 \| 900 \|/);
});
