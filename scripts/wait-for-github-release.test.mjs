import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import YAML from 'yaml';
import { INSTALLER_SETTLES_MS, RELEASE_WAIT_MS, waitForRelease } from './wait-for-github-release.mjs';

const MINUTE = 60_000;
const TAG = 'v3.52.0';
const missing = () => { throw Object.assign(new Error('gh failed'), { stderr: 'gh: Not Found (HTTP 404)' }); };

/** GitHub over time: `release` and `installer` answer from the minutes that have passed. */
function github({ release = () => false, installer }) {
  let time = Date.parse('2026-12-23T10:00:00Z');
  const start = time;
  const passed = () => (time - start) / MINUTE;
  const at = (minutes) => new Date(start + minutes * MINUTE).toISOString();
  const run = (command, args) => {
    assert.equal(command, 'gh');
    if (args[1] === `repos/x/y/releases/tags/${TAG}`) {
      const state = release(passed());
      return state === false ? missing() : `${state === 'draft'}`;
    }
    assert.match(args[1], /installer\.yml\/runs\?branch=v3\.52\.0&event=workflow_dispatch/);
    return JSON.stringify(installer(passed(), at).map((item) => ({ html_url: 'https://github.com/run/1', ...item })));
  };
  return { passed, wait: () => waitForRelease({ run, repository: 'x/y', tag: TAG, now: () => time, wait: async (ms) => { time += ms; }, log: () => {} }) };
}
const going = (_minutes, at) => [{ status: 'in_progress', conclusion: null, updated_at: at(0) }];

test('a release that is already there is not waited for', async () => {
  const hub = github({ release: () => 'published', installer: () => assert.fail('not needed') });
  await hub.wait();
  assert.equal(hub.passed(), 0);
});

test('the apps wait until people can see the release: missing and draft both count as not there', async () => {
  const hub = github({ release: (minutes) => (minutes >= 50 ? 'published' : minutes >= 45 ? 'draft' : false), installer: going });
  await hub.wait();
  assert.equal(hub.passed(), 50);
});

test('an installer run that failed is given time to be run again, then the wait ends and says who goes on', async () => {
  const failed = github({ installer: (minutes, at) => (minutes < 30 ? going(minutes, at) : [{ status: 'completed', conclusion: 'failure', updated_at: at(30) }]) });
  await assert.rejects(failed.wait(), /No installer run of v3\.52\.0 is going and the GitHub release is not there: https:\/\/github\.com\/run\/1 ended failure\. .* the release supervisor runs this again/);
  assert.equal(failed.passed(), 30 + INSTALLER_SETTLES_MS / MINUTE);

  const again = github({ release: (minutes) => (minutes >= 90 ? 'published' : false),
    installer: (minutes, at) => (minutes >= 30 && minutes < 40 ? [{ status: 'completed', conclusion: 'failure', updated_at: at(30) }] : going(minutes, at)) });
  await again.wait();
});

test('without any installer run, and with one that never ends, the wait has an end', async () => {
  await assert.rejects(github({ installer: () => [] }).wait(), /No installer run of v3\.52\.0 is going/);
  const endless = github({ installer: going });
  await assert.rejects(endless.wait(), /did not appear within 285 minutes/);
  assert.equal(endless.passed(), RELEASE_WAIT_MS / MINUTE);
});

test('the apps of a tag are attached only after this wait, which fits its job and outlasts the installer run', () => {
  const workflow = (name) => YAML.parse(readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8')).jobs;
  const { app, 'keep-links': links, publish } = workflow('desktop-app.yml');
  const step = (find) => links.steps.findIndex((entry) => entry.run?.includes(find));
  assert.ok(step('require-release-verification.mjs installer') < step('node scripts/wait-for-github-release.mjs'));
  assert.ok(step('node scripts/wait-for-github-release.mjs') < step('gh release upload'));
  assert.ok(links['timeout-minutes'] >= RELEASE_WAIT_MS / MINUTE + 30);
  assert.ok([publish.needs].flat().includes('keep-links'), 'the new apps are attached once the release is there');
  assert.equal([app.needs].flat().includes('keep-links'), false, 'the apps are built meanwhile');

  const installer = workflow('installer.yml');
  const longest = (id) => installer[id]['timeout-minutes'] + Math.max(0, ...[installer[id].needs ?? []].flat().map(longest));
  assert.ok(RELEASE_WAIT_MS / MINUTE >= longest('installer-publish') + INSTALLER_SETTLES_MS / MINUTE, `installer-publish may end after ${longest('installer-publish')} minutes`);
});
