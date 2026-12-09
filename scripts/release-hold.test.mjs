import assert from 'node:assert/strict';
import test from 'node:test';
import { RELEASE_HOLD_LABEL, releaseHold } from './release-hold.mjs';

const REPOSITORY = 'mario-andreschak/FLUJO';
const badGateway = () => Object.assign(new Error('Command failed: gh issue list'), { stderr: 'HTTP 502: Server Error' });

function github(answers) {
  const calls = [];
  const run = (command, args) => {
    calls.push({ command, args });
    const next = answers.shift();
    if (typeof next === 'function') throw next();
    return typeof next === 'string' ? next : JSON.stringify(next);
  };
  return { run, calls };
}

const noWait = async () => {};

test('no open issue with the release-hold label lets automatic reruns go ahead', async () => {
  const gh = github([[]]);
  assert.deepEqual(await releaseHold({ repo: REPOSITORY, run: gh.run, wait: noWait }), { held: false });
  const [{ command, args }] = gh.calls;
  assert.equal(command, 'gh');
  assert.deepEqual(args.slice(0, 2), ['issue', 'list']);
  for (const [flag, value] of [['--repo', REPOSITORY], ['--label', RELEASE_HOLD_LABEL], ['--state', 'open']]) {
    assert.equal(args[args.indexOf(flag) + 1], value, `${flag} ${value}`);
  }
  assert.equal(RELEASE_HOLD_LABEL, 'release-hold');
});

test('an open release-hold issue stops automatic reruns and names the oldest such issue', async () => {
  const gh = github([[
    { number: 1702, title: 'Second hold', url: `https://github.com/${REPOSITORY}/issues/1702` },
    { number: 1690, title: 'Bad image on GHCR, do not retry', url: `https://github.com/${REPOSITORY}/issues/1690` },
  ]]);
  const hold = await releaseHold({ repo: REPOSITORY, run: gh.run, wait: noWait });
  assert.equal(hold.held, true);
  assert.equal(hold.issue, 1690);
  assert.match(hold.reason, /#1690/);
  assert.match(hold.reason, /Bad image on GHCR, do not retry/);
  assert.match(hold.reason, /issues\/1690/);
});

test('a brief GitHub outage is waited out instead of being read as "no hold"', async () => {
  const gh = github([badGateway, [{ number: 5, title: 'Hold', url: 'u' }]]);
  const waits = [];
  const hold = await releaseHold({ repo: REPOSITORY, run: gh.run, wait: async (ms) => { waits.push(ms); } });
  assert.equal(hold.held, true);
  assert.equal(gh.calls.length, 2);
  assert.equal(waits.length, 1);
});

test('a stop switch that cannot be read never counts as lifted', async () => {
  const refused = () => Object.assign(new Error('Command failed: gh issue list'), { stderr: 'HTTP 403: Resource not accessible by integration' });
  await assert.rejects(releaseHold({ repo: REPOSITORY, run: github([refused]).run, wait: noWait }), /403/);
  await assert.rejects(releaseHold({ repo: REPOSITORY, run: github(['not json']).run, wait: noWait }), /release-hold/);
  await assert.rejects(releaseHold({ repo: REPOSITORY, run: github([{ number: 1 }]).run, wait: noWait }), /release-hold/);
  await assert.rejects(releaseHold({ repo: REPOSITORY, run: github([[{ title: 'no number' }]]).run, wait: noWait }), /release-hold/);
});

test('the repository is required, so a hold is never read from the wrong place', async () => {
  await assert.rejects(releaseHold({ run: github([[]]).run, wait: noWait }), /owner\/name/);
});
