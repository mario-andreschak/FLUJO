import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import YAML from 'yaml';
import { reportMissingApps } from './desktop-app-report.mjs';

const REPOSITORY = 'mario-andreschak/FLUJO';
const TITLE = 'The desktop app is missing from release v3.51.3';
const NOTE = 'The job was not acquired by Runner of type hosted even after multiple attempts';
const waited = (name) => ({ name, conclusion: 'cancelled', runner_name: '', started_at: '2026-12-22T17:00:00Z', completed_at: '2026-12-22T17:20:00Z', steps: [] });
const red = (name) => ({ name, conclusion: 'failure', runner_name: 'GitHub Actions 1', started_at: '2026-12-22T17:00:00Z', completed_at: '2026-12-22T17:20:00Z', steps: [{ name: 'Build', conclusion: 'failure' }] });

/** GitHub with the attempts of one build, given as its failed jobs, and the issues it holds. */
function github(attempts, issues = [], released = true) {
  const jobs = attempts.map((list, index) => list.map((job, position) => ({ id: (index + 1) * 100 + position, run_attempt: index + 1, ...job })));
  const written = [];
  const run = (command, args) => {
    assert.equal(command, 'gh');
    const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
    if (args[0] === 'api') {
      if (args[1].endsWith('/releases/tags/v3.51.3')) {
        if (released) return 'false';
        throw Object.assign(new Error('gh failed'), { stderr: 'gh: Not Found (HTTP 404)' });
      }
      const one = /attempts\/(\d+)\/jobs/.exec(args[1]);
      if (one) return JSON.stringify({ jobs: jobs[one[1] - 1] });
      if (args[1].includes('jobs?filter=all')) return jobs.flat().map((job) => JSON.stringify(job)).join('\n');
      assert.match(args[1], /annotations/);
      return JSON.stringify([{ message: NOTE }]);
    }
    if (args[1] === 'list') return JSON.stringify(issues);
    written.push(args[1]);
    if (args[1] === 'create') issues.push({ number: 7, title: option('--title'), body: option('--body'), label: option('--label') });
    if (args[1] === 'edit') Object.assign(issues[0], { body: option('--body'), label: option('--add-label') ?? issues[0].label });
    return '';
  };
  return { issues, written, report: (attempt) => reportMissingApps({ run, repository: REPOSITORY, runId: 603, attempt, tag: 'v3.51.3', wait: async () => {} }) };
}

test('sixteen builds without a Mac keep one issue up to date, without a comment and without calling it a bug', async () => {
  const github16 = github(Array(16).fill([waited('Desktop app (mac-x64)')]));
  for (let attempt = 1; attempt <= 16; attempt++) await github16.report(attempt);
  assert.deepEqual(github16.written, ['create', ...Array(15).fill('edit')]);
  const [issue] = github16.issues;
  assert.equal(issue.title, TITLE);
  assert.equal(issue.label, undefined);
  assert.match(issue.body, /GitHub had no machine free for Desktop app \(mac-x64\) on attempt 16, so nothing ran there and no FLUJO code failed in it\. The release supervisor runs it again by itself/);
  assert.doesNotMatch(issue.body, /Failed jobs|Re-run/);
});

test('an app that really fails is named, called a bug and commented on once, and stays named while it waits for a machine', async () => {
  const mac = 'Desktop app (mac-x64)';
  const build = github([[waited(mac)], [red(mac)], [red(mac)], [waited(mac)]]);
  await build.report(1);
  await build.report(2);
  assert.deepEqual(build.written, ['create', 'edit', 'comment']);
  assert.equal(build.issues[0].label, 'type: bug');
  assert.match(build.issues[0].body, /Failed jobs: Desktop app \(mac-x64\)\. Re-run the failed jobs/);
  await build.report(3);
  await build.report(4);
  assert.deepEqual(build.written.slice(3), ['edit', 'edit'], 'the same app red again sends no second comment');
  assert.match(build.issues[0].body, /But before that, Desktop app \(mac-x64\) really failed in attempts 2 and 3/);
});

test('before the release exists no issue says that an app is missing from it', async () => {
  const early = github([[red('Keep the download links working')]], [], false);
  await early.report(1);
  assert.deepEqual(early.written, []);
});

test('the desktop workflow reports through this script, with only the permissions it needs', () => {
  const { report } = YAML.parse(readFileSync(new URL('../.github/workflows/desktop-app.yml', import.meta.url), 'utf8')).jobs;
  assert.deepEqual(report.permissions, { contents: 'read', actions: 'read', checks: 'read', issues: 'write' });
  assert.equal(report.steps.at(-1).run, 'node scripts/desktop-app-report.mjs');
});
