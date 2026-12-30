import assert from 'node:assert/strict';
import test from 'node:test';
import { LABEL, main, planNodeRelease, releaseToMoveTo } from './node-release.mjs';

const RELEASES = [
  { version: 'v26.15.1', date: '2026-12-17', security: true },
  { version: 'v24.9.0', date: '2026-01-01', security: true },
  { version: 'v24.24.1', date: '2026-12-20', security: false },
  { version: 'v24.24.0', date: '2026-12-07', security: true },
  { version: 'v24.22.1', date: '2026-10-21', security: true },
  { version: 'v22.24.0', date: '2026-12-07', security: true },
];

test('only a security release on the shipped line that came later counts, and then the newest of that line is named', () => {
  assert.equal(releaseToMoveTo(RELEASES, '24.22.1').version, 'v24.24.1');
  assert.equal(releaseToMoveTo(RELEASES, '24.24.0'), undefined);
  assert.equal(releaseToMoveTo(RELEASES, '24.24.1'), undefined);
  assert.equal(releaseToMoveTo(RELEASES, '22.24.0'), undefined);
});

test('one issue is opened, kept, renamed for a newer release and closed when FLUJO ships it', () => {
  const opened = planNodeRelease({ releases: RELEASES, shipped: '24.22.1' });
  assert.equal(opened.do, 'create');
  assert.equal(opened.title, 'Ship Node 24.24.1: security releases came after 24.22.1');
  assert.match(opened.body, /2026-12-20/);
  const open = { number: 7, title: opened.title };
  assert.equal(planNodeRelease({ releases: RELEASES, shipped: '24.22.1', open }), undefined);
  const later = [{ version: 'v24.25.0', date: '2027-01-12', security: true }, ...RELEASES];
  assert.deepEqual([planNodeRelease({ releases: later, shipped: '24.22.1', open }).do, planNodeRelease({ releases: RELEASES, shipped: '24.24.1', open }).do], ['edit', 'close']);
  assert.equal(planNodeRelease({ releases: RELEASES, shipped: '24.24.1' }), undefined);
});

test('GitHub is only told when there is something to say', async () => {
  const told = [];
  const run = (open) => (command, args) => { told.push([command, ...args.slice(0, 2)].join(' ')); return args[1] === 'list' ? JSON.stringify(open) : ''; };
  const check = (shipped, open = []) => main({ repo: 'someone/flujo', run: run(open), read: async () => RELEASES, shipped, log: () => {} });
  await check('24.24.0');
  assert.deepEqual(told.splice(0), ['gh issue list']);
  await check('24.22.1');
  assert.deepEqual(told.splice(0), ['gh issue list', 'gh label create', 'gh issue create']);
  await check('24.24.0', [{ number: 7, title: 'Ship Node 24.24.0' }]);
  assert.deepEqual(told.splice(0), ['gh issue list', 'gh issue close']);
  assert.equal(LABEL, 'node-security-release');
});
