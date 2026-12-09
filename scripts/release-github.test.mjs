import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  dispatchRelease, followBudget, MainMovedError, readMainFacts, startReleaseRun, followDecision, isLoginError, jobStartedWriting, landVersionCommit, readReleaseWorkflow, resumeRelease, validateReleaseRun, watchRelease,
} from './release-github.mjs';

const SHA = 'a'.repeat(40);
const VERSION = '3.40.1';
const WORKFLOW_ID = 456;
const releaseRun = () => ({
  id: 123,
  repository: { full_name: 'mario-andreschak/FLUJO' },
  path: '.github/workflows/publish-npm.yml',
  workflow_id: WORKFLOW_ID,
  head_branch: 'main',
  event: 'workflow_dispatch',
  head_sha: SHA,
  display_title: `Release FLUJO ${VERSION} at ${SHA}`,
  status: 'completed',
  conclusion: 'failure',
});

test('a release retry is bound to its original official workflow, main revision and version', () => {
  const identity = validateReleaseRun(releaseRun(), WORKFLOW_ID);
  assert.equal(identity.sha, SHA);
  assert.equal(identity.version, VERSION);
});

for (const [label, mutate] of [
  ['fork repository', (run) => { run.repository.full_name = 'fork/FLUJO'; }],
  ['missing repository identity', (run) => { delete run.repository; }],
  ['different workflow ID', (run) => { run.workflow_id += 1; }],
  ['different workflow path', (run) => { run.path = '.github/workflows/verify.yml'; }],
  ['another branch', (run) => { run.head_branch = 'hackathon'; }],
  ['pull request event', (run) => { run.event = 'pull_request'; }],
  ['push event', (run) => { run.event = 'push'; }],
  ['malformed SHA', (run) => { run.head_sha = 'not-a-commit'; }],
  ['title from another revision', (run) => { run.head_sha = 'b'.repeat(40); }],
  ['missing release title', (run) => { delete run.display_title; }],
  ['unrelated workflow title', (run) => { run.display_title = 'Release all packages'; }],
  ['prerelease version title', (run) => { run.display_title = `Release FLUJO ${VERSION}-rc.1 at ${SHA}`; }],
  ['leading-zero version title', (run) => { run.display_title = `Release FLUJO 03.40.1 at ${SHA}`; }],
]) {
  test(`resume rejects ${label} before replaying any release jobs`, () => {
    const run = releaseRun();
    mutate(run);
    assert.throws(() => validateReleaseRun(run, WORKFLOW_ID));
  });
}

const PUBLISHED_JOB = { name: 'publish', status: 'completed', conclusion: 'failure', started_at: '2026-12-08T10:00:00Z' };

function githubFixture({ previous = [], next = [], details = releaseRun(), main = SHA, workflowState = 'active', tag = null, compare = 'ahead', jobs = [PUBLISHED_JOB] } = {}) {
  const commands = [];
  let dispatched = false;
  const run = (command, args) => {
    commands.push({ command, args });
    assert.equal(command, 'gh');
    if (args[0] === 'api') {
      assert.ok(args[1].startsWith('repos/mario-andreschak/FLUJO/'));
      if (args[1].endsWith('/actions/workflows/publish-npm.yml')) {
        return JSON.stringify({ id: WORKFLOW_ID, path: '.github/workflows/publish-npm.yml', state: workflowState });
      }
      if (args[1].includes('/actions/workflows/456/runs?')) {
        assert.ok(args[1].includes('event=workflow_dispatch') && args[1].includes('branch=main'));
        const headSha = /head_sha=([a-f0-9]{40})/.exec(args[1])?.[1];
        return JSON.stringify({ workflow_runs: (dispatched ? next : previous).filter((item) => !headSha || item.head_sha === headSha) });
      }
      if (/\/actions\/runs\/\d+\/jobs\?/.test(args[1])) return JSON.stringify({ jobs });
      if (args[1].includes('/actions/runs/')) return JSON.stringify(details);
      if (args[1].includes('/git/ref/tags/')) {
        if (tag) return JSON.stringify({ object: { type: 'commit', sha: tag } });
        throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)' });
      }
      if (args[1].includes('/compare/')) return compare;
      assert.ok(args[1].endsWith('/git/ref/heads/main'));
      return main;
    }
    if (args[0] === 'workflow') {
      assert.deepEqual(args.slice(0, 3), ['workflow', 'run', 'publish-npm.yml']);
      assert.equal(args[args.indexOf('--ref') + 1], 'main');
      assert.ok(args.includes(`expected_sha=${SHA}`) && args.includes(`version=${VERSION}`));
      dispatched = true;
      return '';
    }
    assert.equal(args[0], 'run');
    return '';
  };
  return { run, commands };
}

test('a duplicate release dispatch directs the caller to the original run without creating another artifact set', async () => {
  const github = githubFixture({ previous: [releaseRun()] });
  await assert.rejects(dispatchRelease({ run: github.run, sha: SHA, version: VERSION, wait: async () => {} }), /--resume 123/);
  assert.equal(github.commands.some(({ args }) => args[0] === 'workflow'), false);
});

test('a new dispatch returns only an authoritative run for the selected release identity', async () => {
  const github = githubFixture({ next: [releaseRun()] });
  assert.deepEqual(await dispatchRelease({ run: github.run, sha: SHA, version: VERSION, wait: async () => {} }), {
    sha: SHA, version: VERSION, runId: 123,
  });
  assert.equal(github.commands.filter(({ args }) => args[0] === 'workflow').length, 1);
});

test('a dispatch timeout does not automatically create a second release run', async () => {
  const github = githubFixture();
  let waits = 0;
  await assert.rejects(dispatchRelease({ run: github.run, sha: SHA, version: VERSION, wait: async () => { waits += 1; } }), /Inspect Actions.*do not create another version/);
  assert.ok(waits > 0);
  assert.equal(github.commands.filter(({ args }) => args[0] === 'workflow').length, 1);
});

test('an inactive release workflow cannot dispatch or resume a release', async () => {
  const github = githubFixture({ workflowState: 'disabled_manually' });
  assert.throws(() => readReleaseWorkflow(github.run));
  await assert.rejects(dispatchRelease({ run: github.run, sha: SHA, version: VERSION, wait: async () => {} }));
  assert.throws(() => resumeRelease({ run: github.run, runId: '123', checkoutSha: SHA, checkoutVersion: VERSION }));
  assert.equal(github.commands.some(({ args }) => args[0] !== 'api'), false);
});

for (const status of ['queued', 'in_progress', 'success']) {
  test(`resume does not rerun an original release that is ${status}`, () => {
    const details = releaseRun();
    if (status === 'success') details.conclusion = 'success';
    else details.status = status;
    const github = githubFixture({ details });
    assert.equal(resumeRelease({ run: github.run, runId: '123', checkoutSha: SHA, checkoutVersion: VERSION }).runId, 123);
    assert.equal(github.commands.some(({ args }) => args[0] === 'run' && args[1] === 'rerun'), false);
  });
}

test('a successful run still requires the exact revision and version it was started for', async () => {
  const github = githubFixture({ details: { ...releaseRun(), conclusion: 'success' } });
  await assert.rejects(watchRelease({ run: github.run, identity: { sha: SHA, version: '3.40.9', runId: 123 }, wait: async () => {} }), /exact-revision success/);
});

// --- Landing the version commit through a pull request -----------------------

function landingRepository(t) {
  const directory = mkdtempSync(path.join(tmpdir(), 'flujo-release-landing-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const real = (args) => {
    const result = spawnSync('git', ['-C', directory, '-c', 'user.name=Release Test', '-c', 'user.email=release@test.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  real(['init', '-q']);
  const commit = (parent, files, message) => {
    if (parent) real(['checkout', '-q', '--detach', parent]);
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
      writeFileSync(path.join(directory, file), content);
    }
    real(['add', '-A']);
    real(['commit', '-q', '-m', message]);
    return real(['rev-parse', 'HEAD']);
  };
  const base = commit(null, { 'package.json': '{"version":"3.40.0"}\n', 'src/app/mcp-proxy/[server]/route.ts': "const v = '3.40.0';\n", 'README.md': 'docs\n' }, 'base');
  const bump = { 'package.json': `{"version":"${VERSION}"}\n`, 'src/app/mcp-proxy/[server]/route.ts': `const v = '${VERSION}';\n` };
  const local = commit(base, bump, 'local bump');
  // Another pull request merged first; GitHub squashes the bump on top of it.
  const moved = commit(base, { 'README.md': 'newer docs\n' }, 'unrelated');
  const merged = commit(moved, bump, 'squash');
  const tampered = commit(moved, { ...bump, 'src/extra.ts': 'export {};\n' }, 'squash with more');
  const remote = [];
  const git = (args) => (['push', 'fetch'].includes(args[0]) ? (remote.push(args), '') : real(args));
  return { git, remote, base, local, merged, tampered };
}

function pullRequests({ headRefOid, mergeCommit, prs = [], blocked = false, mergeAfterPolls = 0, closeAfterPolls = null }) {
  const calls = [];
  let polls = 0;
  let auto = false;
  const gh = (args) => {
    calls.push(args);
    if (args[0] === 'api') return '';
    const [, action, number] = args;
    if (action === 'list') {
      polls += 1;
      const open = prs.find((pr) => pr.state === 'OPEN');
      if (open && auto && closeAfterPolls !== null && polls > closeAfterPolls) open.state = 'CLOSED';
      else if (open && auto && polls > mergeAfterPolls) Object.assign(open, { state: 'MERGED', mergeCommit: { oid: mergeCommit } });
      return JSON.stringify(prs);
    }
    if (action === 'create') { prs.push({ number: 41, state: 'OPEN', headRefOid, mergeCommit: null }); return 'https://github.com/mario-andreschak/FLUJO/pull/41'; }
    assert.equal(action, 'merge');
    assert.ok(args.includes('--squash'));
    if (args.includes('--auto')) { auto = true; return ''; }
    if (blocked) throw new Error('the base branch policy prohibits the merge');
    Object.assign(prs.find((pr) => pr.number === Number(number)), { state: 'MERGED', mergeCommit: { oid: mergeCommit } });
    return '';
  };
  return { gh, calls };
}

test('a version commit lands through a squash-merged pull request even after main moved', async (t) => {
  const repo = landingRepository(t);
  const github = pullRequests({ headRefOid: repo.local, mergeCommit: repo.merged });
  const merged = await landVersionCommit({ git: repo.git, gh: github.gh, version: VERSION, localSha: repo.local, baseSha: repo.base,
    wait: async () => assert.fail('a direct merge needs no polling') });
  assert.equal(merged, repo.merged);
  assert.deepEqual(repo.remote[0], ['push', 'origin', `${repo.local}:refs/heads/release/${VERSION}`], 'the branch push must never be forced');
  assert.equal(github.calls.filter(([, action]) => action === 'create').length, 1);
  const merge = github.calls.find(([, action]) => action === 'merge');
  assert.equal(merge[merge.indexOf('--subject') + 1], `Bump version to ${VERSION} (#41)`);
  assert.ok(github.calls.some((args) => args[0] === 'api' && args.includes('DELETE')), 'the release branch is cleaned up');
});

test('a blocked merge falls back to auto-merge and waits for GitHub to merge it', async (t) => {
  const repo = landingRepository(t);
  const github = pullRequests({ headRefOid: repo.local, mergeCommit: repo.merged, blocked: true, mergeAfterPolls: 4 });
  let waits = 0;
  assert.equal(await landVersionCommit({ git: repo.git, gh: github.gh, version: VERSION, localSha: repo.local, baseSha: repo.base,
    wait: async () => { waits += 1; } }), repo.merged);
  assert.ok(github.calls.some((args) => args[1] === 'merge' && args.includes('--auto')));
  assert.ok(waits >= 1);
});

test('rerunning after the merge reuses the merged pull request without another push or merge', async (t) => {
  const repo = landingRepository(t);
  const github = pullRequests({ headRefOid: repo.local, mergeCommit: repo.merged,
    prs: [{ number: 41, state: 'MERGED', headRefOid: repo.local, mergeCommit: { oid: repo.merged } }] });
  assert.equal(await landVersionCommit({ git: repo.git, gh: github.gh, version: VERSION, localSha: repo.local, baseSha: repo.base }), repo.merged);
  assert.equal(repo.remote.some(([command]) => command === 'push'), false);
  assert.equal(github.calls.some(([, action]) => action === 'create' || action === 'merge'), false);
});

test('a merged main commit with any change beyond the local version commit is refused', async (t) => {
  const repo = landingRepository(t);
  const github = pullRequests({ headRefOid: repo.local, mergeCommit: repo.tampered });
  await assert.rejects(() => landVersionCommit({ git: repo.git, gh: github.gh, version: VERSION, localSha: repo.local, baseSha: repo.base }),
    /does not introduce exactly the local version change; nothing was published/);
});

test('a release pull request closed without merging stops the release', async (t) => {
  const repo = landingRepository(t);
  const github = pullRequests({ headRefOid: repo.local, mergeCommit: repo.merged, blocked: true, mergeAfterPolls: Infinity, closeAfterPolls: 3 });
  await assert.rejects(() => landVersionCommit({ git: repo.git, gh: github.gh, version: VERSION, localSha: repo.local, baseSha: repo.base, wait: async () => {} }),
    /closed without merging/);
});

test('a release pull request that never merges stops at the deadline with resume guidance', async (t) => {
  const repo = landingRepository(t);
  const github = pullRequests({ headRefOid: repo.local, mergeCommit: repo.merged, blocked: true, mergeAfterPolls: Infinity });
  let elapsed = 0;
  await assert.rejects(() => landVersionCommit({ git: repo.git, gh: github.gh, version: VERSION, localSha: repo.local, baseSha: repo.base,
    timeoutMs: 60_000, now: () => elapsed, wait: async (delay) => { elapsed += delay; } }), /has not merged\. Merge it, then rerun npm run release/);
});

// --- Following main when a merge lands during the release (#1591) ------------

const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const D = 'd'.repeat(40);

function followGitHub({ mainAfterPolls = [], versions = {}, diverged = [], tag = false, writingJobs = false, jobs, succeedSha, verifyMinutes = [], blips = 0, cancelFails = false, dispatchFails = 0, loginFails = false, cancelBlips = 0, rateLimited = 0, moveOnDispatch = [], staleReads = 0 }) {
  let staleLeft = 0;
  let staleMain;
  const runs = new Map([[123, { ...releaseRun(), status: 'in_progress', conclusion: null }]]);
  const cancelled = [];
  const dispatched = [];
  let nextId = 200;
  let mainPolls = 0;
  let mergedMeanwhile = null;
  const mainNow = () => {
    if (mergedMeanwhile) return mergedMeanwhile;
    let sha = SHA;
    for (const [polls, moved] of mainAfterPolls) if (mainPolls >= polls) sha = moved;
    return sha;
  };
  let blipsLeft = blips;
  const run = (command, args) => {
    assert.equal(command, 'gh');
    if (blipsLeft > 0) { blipsLeft -= 1; throw new Error('gh: connection reset'); }
    if (loginFails) throw new Error('gh: Bad credentials (HTTP 401)');
    if (rateLimited > 0) { rateLimited -= 1; throw new Error('gh: API rate limit exceeded for user ID 1. (HTTP 403)'); }
    if (args[0] === 'run' && args[1] === 'cancel') {
      if (cancelFails) throw new Error('gh: HTTP 401 Bad credentials');
      if (cancelBlips > 0) { cancelBlips -= 1; throw new Error('gh: HTTP 502 Bad Gateway'); }
      cancelled.push(Number(args[2]));
      Object.assign(runs.get(Number(args[2])), { status: 'completed', conclusion: 'cancelled' });
      return '';
    }
    if (args[0] === 'workflow') {
      if (dispatchFails > 0) { dispatchFails -= 1; throw new Error('gh: HTTP 502 Bad Gateway'); }
      const sha = args[args.indexOf('-f') + 1].split('=')[1];
      const version = args[args.lastIndexOf('-f') + 1].split('=')[1];
      const id = nextId++;
      // A merge can land between reading main and the run starting; the run starts at main's head then.
      if (moveOnDispatch.length) { staleMain = mainNow(); staleLeft = staleReads; mergedMeanwhile = moveOnDispatch.shift(); }
      runs.set(id, { ...releaseRun(), id, head_sha: mainNow(), display_title: `Release FLUJO ${version} at ${sha}`, status: 'queued', conclusion: null });
      dispatched.push(sha);
      return '';
    }
    assert.equal(args[0], 'api');
    const endpoint = args[1].replace('repos/mario-andreschak/FLUJO/', '');
    if (endpoint === 'actions/workflows/publish-npm.yml') return JSON.stringify({ id: WORKFLOW_ID, path: '.github/workflows/publish-npm.yml', state: 'active' });
    if (endpoint.startsWith('actions/workflows/verify.yml/runs')) {
      return JSON.stringify({ workflow_runs: verifyMinutes.map((minutes) => ({ run_started_at: '2026-12-08T10:00:00Z', updated_at: new Date(Date.parse('2026-12-08T10:00:00Z') + minutes * 60_000).toISOString() })) });
    }
    if (endpoint.startsWith(`actions/workflows/${WORKFLOW_ID}/runs?`)) {
      const sha = /head_sha=([a-f0-9]{40})/.exec(endpoint)?.[1];
      return JSON.stringify({ workflow_runs: [...runs.values()].filter((item) => !sha || item.head_sha === sha).sort((a, b) => b.id - a.id) });
    }
    if (/^actions\/runs\/(\d+)\/jobs/.test(endpoint)) {
      assert.ok(endpoint.includes('filter=all'), 'jobs of every attempt');
      const listed = jobs ?? (writingJobs ? [{ name: 'publish', status: 'in_progress', started_at: '2026-12-08T10:00:00Z' }] : [{ name: 'verify-main', status: 'in_progress', started_at: '2026-12-08T10:00:00Z' }]);
      return JSON.stringify({ jobs: listed });
    }
    const details = /^actions\/runs\/(\d+)$/.exec(endpoint);
    if (details) {
      const item = runs.get(Number(details[1]));
      if (item.head_sha === succeedSha && item.status !== 'completed') Object.assign(item, { status: 'completed', conclusion: 'success' });
      return JSON.stringify(item);
    }
    if (endpoint === 'git/ref/heads/main') { const sha = staleLeft > 0 && staleLeft-- ? staleMain : mainNow(); mainPolls += 1; return sha; }
    const contents = /^contents\/package\.json\?ref=([a-f0-9]{40})$/.exec(endpoint);
    if (contents) return JSON.stringify({ content: Buffer.from(JSON.stringify({ version: versions[contents[1]] ?? VERSION })).toString('base64') });
    const compare = /^compare\/([a-f0-9]{40})\.\.\.([a-f0-9]{40})$/.exec(endpoint);
    if (compare) {
      assert.deepEqual(args.slice(2), ['--jq', '.status']);
      return diverged.includes(compare[2]) ? 'diverged' : 'ahead';
    }
    if (endpoint === `git/ref/tags/v${VERSION}`) {
      if (tag) return JSON.stringify({ object: { sha: tag === true ? SHA : tag, type: 'commit' } });
      throw new Error('gh: Not Found (HTTP 404)');
    }
    throw new Error(`Unexpected endpoint ${endpoint}`);
  };
  const refused = () => [...runs.values()].filter((item) => !item.display_title.endsWith(item.head_sha)).map((item) => item.id);
  return { run, runs, cancelled, dispatched, refused };
}

const quietWatch = (github, extra = {}) => {
  const logs = [];
  const followed = [];
  return {
    logs,
    followed,
    watching: watchRelease({
      run: github.run, identity: { sha: SHA, version: VERSION, runId: 123 }, onFollow: (identity) => { followed.push(identity); },
      log: (line) => logs.push(line), wait: async () => {}, onNpm: () => [], ...extra,
    }),
  };
};

test('a merge during the release moves it to the new main commit with the same version and says why', async () => {
  const github = followGitHub({ mainAfterPolls: [[1, B]], succeedSha: B });
  const { watching, logs, followed } = quietWatch(github);
  const released = await watching;
  assert.equal(released.sha, B);
  assert.deepEqual(github.cancelled, [123]);
  assert.deepEqual(github.dispatched, [B]);
  assert.deepEqual(followed.map((identity) => identity.sha), [B]);
  assert.match(logs.join('\n'), /Main moved on during the release: main moved from aaaaaaaa to bbbbbbbb with the same version 3\.40\.1 and no tag yet\. So the release follows it: run 123 was cancelled/);
});

test('a release never follows main to another version, a tagged version or rewritten history', async () => {
  const cases = [
    [{ mainAfterPolls: [[0, B]], versions: { [B]: '3.40.2' } }, /main now carries version 3\.40\.2 instead of 3\.40\.1/],
    [{ mainAfterPolls: [[0, B]], tag: C }, /tag v3\.40\.1 already names cccccccc/],
    [{ mainAfterPolls: [[0, B]], diverged: [B] }, /no longer part of main's history/],
    [{ mainAfterPolls: [[0, B]], diverged: [B], writingJobs: true }, /no longer part of main's history/],
  ];
  for (const [options, message] of cases) {
    const github = followGitHub(options);
    await assert.rejects(quietWatch(github).watching, message);
    assert.deepEqual(github.cancelled, []);
    assert.deepEqual(github.dispatched, []);
  }
});

for (const [label, versions] of [['the same version', {}], ['the next version', { [B]: '3.40.2' }]]) {
  test(`a merge with ${label} after the run started publishing keeps watching that run to the end (#1619)`, async () => {
    const github = followGitHub({ mainAfterPolls: [[0, B]], writingJobs: true, versions });
    let polls = 0;
    const { watching, logs } = quietWatch(github, { wait: async () => { polls += 1; if (polls === 3) Object.assign(github.runs.get(123), { status: 'completed', conclusion: 'success' }); } });
    assert.equal((await watching).sha, SHA);
    assert.deepEqual(github.cancelled, []);
    assert.deepEqual(github.dispatched, []);
    const notes = logs.filter((line) => line.includes('started publishing'));
    assert.equal(notes.length, 1, 'said once, not on every poll');
    assert.match(notes[0], /run 123 started publishing aaaaaaaa before main moved to bbbbbbbb, and main still contains it, so the release stays with that run/);
  });
}

test('a release stops following after the moves that fit in its watch time and says how to continue', async () => {
  const github = followGitHub({ mainAfterPolls: [[0, B], [2, C], [4, D]], verifyMinutes: [180, 200, 170] });
  await assert.rejects(quietWatch(github).watching,
    /main moved 3 times during it, more than the 2 moves that fit in 360 minutes of 180-minute check runs\. Nothing was published\..*git pull --ff-only and npm run release again/);
  assert.deepEqual(github.dispatched, [B, C]);
});

test('the follow budget grows with faster check runs and has a fallback when none finished', () => {
  const budgetFor = (verifyMinutes) => followBudget({ run: followGitHub({ verifyMinutes }).run });
  assert.deepEqual(budgetFor([30, 40, 50]), { moves: 9, checkMinutes: 40 });
  assert.deepEqual(budgetFor([180]), { moves: 2, checkMinutes: 180 });
  assert.deepEqual(budgetFor([]), { moves: 6, checkMinutes: 60 });
  assert.deepEqual(budgetFor([1000]), { moves: 1, checkMinutes: 1000 });
});

test('a failed release run on an unchanged main still points to --resume', async () => {
  const github = followGitHub({});
  Object.assign(github.runs.get(123), { status: 'completed', conclusion: 'failure' });
  await assert.rejects(quietWatch(github).watching, /failed \(failure\)\. Resume the same tested artifacts with npm run release -- --resume 123/);
});

test('followDecision stays put while main has not moved', () => {
  assert.deepEqual(followDecision({ identity: { sha: SHA, version: VERSION, runId: 1 }, main: SHA }), { action: 'stay' });
});

test('skipped publish jobs do not count as publishing, and a blip from GitHub is waited out', async () => {
  const skipped = [{ name: 'verify-main', status: 'completed', conclusion: 'failure', started_at: '2026-12-08T10:00:00Z' },
    { name: 'publish', status: 'completed', conclusion: 'skipped', started_at: '2026-12-08T10:01:00Z' }];
  const github = followGitHub({ mainAfterPolls: [[0, B]], jobs: skipped, succeedSha: B, blips: 2 });
  const { watching, logs } = quietWatch(github);
  assert.equal((await watching).sha, B);
  assert.equal(logs.filter((line) => line.startsWith('GitHub did not answer')).length, 1);
});

test('a release that cannot cancel the old run starts no new one', async () => {
  const github = followGitHub({ mainAfterPolls: [[0, B]], cancelFails: true });
  await assert.rejects(quietWatch(github).watching, /Could not cancel release run 123, so no run was started for the new main commit/);
  assert.deepEqual(github.dispatched, []);
});

test('GitHub that stays silent past the deadline ends the watch with resume guidance', async () => {
  let clock = 0;
  const github = followGitHub({ blips: 1_000 });
  await assert.rejects(quietWatch(github, { now: () => clock, wait: async (ms) => { clock += ms; }, timeoutMs: 120_000 }).watching,
    /GitHub did not answer \(gh: connection reset\)\. Resume the same tested artifacts with npm run release -- --resume 123/);
});

test('only a publish or finalize step that started counts as publishing, in any attempt of the run', () => {
  const at = '2026-12-08T10:00:00Z';
  assert.equal(jobStartedWriting({ name: 'publish', status: 'completed', conclusion: 'cancelled', started_at: at,
    steps: [{ name: 'Verify exact official Node runtime', started_at: at, conclusion: 'success' }, { name: 'Run node scripts/npm-release.mjs publish', started_at: null, conclusion: 'cancelled' }] }), false);
  assert.equal(jobStartedWriting({ name: 'publish', status: 'completed', conclusion: 'failure', started_at: at,
    steps: [{ name: 'Run node scripts/npm-release.mjs publish', started_at: at, conclusion: 'failure' }] }), true);
  assert.equal(jobStartedWriting({ name: 'finalize', status: 'in_progress', started_at: at,
    steps: [{ name: 'Confirm all npm bytes, tag, then dispatch and await image and installer', started_at: at, conclusion: null }] }), true);
  assert.equal(jobStartedWriting({ name: 'publish', status: 'in_progress', started_at: at }), true, 'no steps listed: assume it writes');
  assert.equal(jobStartedWriting({ name: 'publish', status: 'completed', conclusion: 'skipped', started_at: at }), false);
  assert.equal(jobStartedWriting({ name: 'verify-main', status: 'in_progress', started_at: at, steps: [] }), false);
});

test('a run that fails to start for the new commit is tried again instead of leaving the release stuck', async () => {
  const github = followGitHub({ mainAfterPolls: [[0, B]], succeedSha: B, dispatchFails: 2 });
  const { watching, logs } = quietWatch(github);
  assert.equal((await watching).sha, B);
  assert.deepEqual(github.dispatched, [B]);
  assert.equal(logs.filter((line) => line.startsWith('Could not start the release run')).length, 1);
});

test('a run that starts at another commit than asked is recognized by its title and reported at once (#1616)', async () => {
  const stale = { ...releaseRun(), id: 124, head_sha: B, status: 'queued', conclusion: null };
  const github = githubFixture({ next: [stale] });
  let waits = 0;
  const failure = await dispatchRelease({ run: github.run, sha: SHA, version: VERSION, wait: async () => { waits += 1; } }).catch((error) => error);
  assert.ok(failure instanceof MainMovedError);
  assert.deepEqual([failure.main, failure.runId], [B, 124]);
  assert.match(failure.message, /Main moved from aaaaaaaa to bbbbbbbb before release run 124 started, so that run releases nothing/);
  assert.equal(waits, 0);
});

test('when main moves again while the followed run starts, the release follows main\'s new head and never retries the stale commit (#1616)', async () => {
  const github = followGitHub({ mainAfterPolls: [[1, B]], moveOnDispatch: [C], succeedSha: C });
  const { watching, logs, followed } = quietWatch(github);
  assert.equal((await watching).sha, C);
  assert.deepEqual(github.dispatched, [B, C]);
  assert.equal(github.refused().length, 1);
  assert.deepEqual(followed.map((identity) => identity.sha), [C]);
  assert.match(logs.join('\n'), /Main moved before the run for bbbbbbbb started: .*cccccccc.*\n?[\s\S]*move 2 of at most 6/);
});

test('main moving twice while the followed run starts is followed twice, each move counting against the budget (#1616)', async () => {
  const github = followGitHub({ mainAfterPolls: [[1, B]], moveOnDispatch: [C, D], succeedSha: D });
  assert.equal((await quietWatch(github).watching).sha, D);
  assert.deepEqual(github.dispatched, [B, C, D]);
  assert.equal(new Set(github.dispatched).size, github.dispatched.length);

  const tight = followGitHub({ mainAfterPolls: [[1, B]], moveOnDispatch: [C, D] });
  await assert.rejects(quietWatch(tight, { budget: () => ({ moves: 2, checkMinutes: 180 }) }).watching, /main moved 3 times during it, more than the 2 moves/);
  assert.deepEqual(tight.dispatched, [B, C]);
});

test('a move while the run starts that followDecision refuses stops the release with its reason and starts nothing more (#1616)', async () => {
  const github = followGitHub({ mainAfterPolls: [[1, B]], moveOnDispatch: [C], versions: { [C]: '3.41.0' } });
  await assert.rejects(quietWatch(github).watching, /main now carries version 3\.41\.0 instead of 3\.40\.1/);
  assert.deepEqual(github.dispatched, [B]);
});

test('the first dispatch follows main the same way when a merge lands as the run starts (#1616)', async () => {
  const github = followGitHub({ moveOnDispatch: [B] });
  github.runs.delete(123);
  const logs = [];
  const moved = [];
  const started = await startReleaseRun({ run: github.run, identity: { sha: SHA, version: VERSION }, retryFailures: false, wait: async () => {},
    log: (line) => logs.push(line), spendMove: (reason) => moved.push(reason) });
  assert.equal(started.sha, B);
  assert.deepEqual(github.dispatched, [SHA, B]);
  assert.equal(moved.length, 1);
  assert.match(logs.join('\n'), /Main moved before the run for aaaaaaaa started: main moved from aaaaaaaa to bbbbbbbb/);
});

test('the first dispatch still stops at once on any other failure, pointing to the run that exists (#1616)', async () => {
  const github = followGitHub({});
  await assert.rejects(startReleaseRun({ run: github.run, identity: { sha: SHA, version: VERSION }, retryFailures: false, wait: async () => {},
    spendMove: () => assert.fail('no move') }), /already has release run 123\. Use npm run release -- --resume 123/);
  assert.deepEqual(github.dispatched, []);
});

test('GitHub naming the old main head for a moment longer is waited out, not dispatched again (#1616)', async () => {
  const github = followGitHub({ mainAfterPolls: [[1, B]], moveOnDispatch: [C], staleReads: 2, succeedSha: C });
  assert.equal((await quietWatch(github).watching).sha, C);
  assert.deepEqual(github.dispatched, [B, C]);
});

test('a failed start while main moves retries at main\'s new head, not the commit it left (#1616)', async () => {
  const github = followGitHub({ mainAfterPolls: [[1, B], [2, C]], dispatchFails: 1, succeedSha: C });
  assert.equal((await quietWatch(github).watching).sha, C);
  assert.deepEqual(github.dispatched, [C]);
});

const firstDispatch = (github, extra = {}) => startReleaseRun({ run: github.run, identity: { sha: SHA, version: VERSION }, retryFailures: false, readMainFirst: true,
  onNpm: () => [], wait: async () => {}, log: () => {}, spendMove: () => {}, ...extra });

test('a release started again after main moved reads main first and starts, or takes over, the run for main\'s head (#1616)', async () => {
  const github = followGitHub({ mainAfterPolls: [[0, B]] });
  github.runs.delete(123);
  assert.equal((await firstDispatch(github)).sha, B);
  assert.deepEqual(github.dispatched, [B]);

  const started = followGitHub({ mainAfterPolls: [[0, B]] });
  started.runs.set(300, { ...releaseRun(), id: 300, head_sha: B, display_title: `Release FLUJO ${VERSION} at ${B}`, status: 'in_progress', conclusion: null });
  assert.equal((await firstDispatch(started)).runId, 300);
  assert.deepEqual(started.dispatched, []);
});

test('a tagged version or main going back to a cancelled run\'s commit stops instead of starting a run (#1616)', async () => {
  const tagged = followGitHub({ mainAfterPolls: [[0, B]], tag: true });
  await assert.rejects(firstDispatch(tagged), /v3\.40\.1 is already tagged at aaaaaaaa, so no run is started for bbbbbbbb/);
  assert.deepEqual(tagged.dispatched, []);

  const rewound = followGitHub({ moveOnDispatch: [SHA] });
  await assert.rejects(startReleaseRun({ run: rewound.run, identity: { sha: SHA, version: VERSION, runId: 123 }, sha: B, onNpm: () => [], wait: async () => {}, log: () => {}, spendMove: () => {} }),
    /main went back to aaaaaaaa, whose run 123 was cancelled/);
  assert.deepEqual(rewound.dispatched, [B]);
});

test('a run that started publishing just before it was cancelled is resumed, never replaced by a run for main\'s head (#1619)', async () => {
  const github = followGitHub({ mainAfterPolls: [[0, B]], moveOnDispatch: [C], writingJobs: true });
  await assert.rejects(startReleaseRun({ run: github.run, identity: { sha: SHA, version: VERSION, runId: 123 }, sha: B, onNpm: () => ['flujo-ai'], wait: async () => {}, log: () => {}, spendMove: () => {} }),
    /run 123 had started publishing aaaaaaaa before it was cancelled, so no run is started for cccccccc\. Finish it with npm run release -- --resume 123\./);
  assert.deepEqual(github.dispatched, [B]);
});

test('a GitHub login that stopped working ends the watch at once with what to do', async () => {
  const github = followGitHub({ loginFails: true });
  await assert.rejects(quietWatch(github).watching, /GitHub refused the login .*Run gh auth login, then: Resume the same tested artifacts/);
});

test('a rate limit from GitHub is waited out instead of read as a login problem', async () => {
  const github = followGitHub({ mainAfterPolls: [[0, B]], succeedSha: B, rateLimited: 3 });
  const { watching, logs } = quietWatch(github);
  assert.equal((await watching).sha, B);
  assert.match(logs.join('\n'), /GitHub did not answer \(gh: API rate limit exceeded/);
  assert.equal(isLoginError('gh: API rate limit exceeded for user ID 1. (HTTP 403)'), false);
  assert.equal(isLoginError('gh: Bad credentials (HTTP 401)'), true);
});

test('a cancel that fails for a moment is tried again before the release moves on', async () => {
  const github = followGitHub({ mainAfterPolls: [[0, B]], succeedSha: B, cancelBlips: 2 });
  const { watching, logs } = quietWatch(github);
  assert.equal((await watching).sha, B);
  assert.deepEqual(github.cancelled, [123]);
  assert.deepEqual(github.dispatched, [B]);
  assert.equal(logs.filter((line) => line.startsWith('Could not cancel release run 123')).length, 2);
});

test('once the release commit is tagged, merges into main no longer stop the watch (#1600)', async () => {
  const github = followGitHub({ mainAfterPolls: [[0, B]], tag: true, writingJobs: true, versions: { [B]: '3.40.2' } });
  let polls = 0;
  const { watching } = quietWatch(github, { wait: async () => { polls += 1; if (polls === 2) Object.assign(github.runs.get(123), { status: 'completed', conclusion: 'success' }); } });
  assert.equal((await watching).sha, SHA);
  assert.deepEqual(github.cancelled, []);
  assert.deepEqual(github.dispatched, []);
});

test('resume reruns a release that failed after its tag, even when main and the checkout moved on (#1600)', () => {
  const failed = { ...releaseRun(), conclusion: 'failure' };
  const later = 'b'.repeat(40);
  const github = githubFixture({ details: failed, main: later, tag: SHA });
  assert.equal(resumeRelease({ run: github.run, runId: '123', checkoutSha: later, checkoutVersion: '3.40.2' }).sha, SHA);
  const rerun = github.commands.find(({ args }) => args[0] === 'run' && args[1] === 'rerun');
  assert.deepEqual(rerun?.args, ['run', 'rerun', '123', '--repo', 'mario-andreschak/FLUJO', '--failed']);

  for (const [options, message] of [
    [{ main: later }, /moved away from the selected release before any of it reached npm.*git pull --ff-only and npm run release/],
    [{ main: later, tag: later }, /names bbbbbbbb, not this release's aaaaaaaa/],
    [{ main: later, tag: SHA, compare: 'diverged' }, /Main no longer contains aaaaaaaa/],
  ]) {
    const refused = githubFixture({ details: failed, ...options });
    assert.throws(() => resumeRelease({ run: refused.run, runId: '123', checkoutSha: SHA, checkoutVersion: VERSION, onNpm: () => [] }), message);
    assert.equal(refused.commands.some(({ args }) => args[0] === 'run' && args[1] === 'rerun'), false);
  }
});

test('resume reruns a release that npm holds but that has no tag yet, when main moved on but still contains it (#1619)', () => {
  const failed = { ...releaseRun(), conclusion: 'failure' };
  const later = 'b'.repeat(40);
  for (const onNpm of [() => ['flujo-ai'], () => ['@flujo-ai/mcp-filesystem']]) {
    const github = githubFixture({ details: failed, main: later, compare: 'ahead' });
    const asked = [];
    const identity = resumeRelease({ run: github.run, runId: '123', checkoutSha: later, checkoutVersion: VERSION, onNpm: (version) => { asked.push(version); return onNpm(); } });
    assert.equal(identity.sha, SHA);
    assert.deepEqual(asked, [VERSION]);
    const rerun = github.commands.find(({ args }) => args[0] === 'run' && args[1] === 'rerun');
    assert.deepEqual(rerun?.args, ['run', 'rerun', '123', '--repo', 'mario-andreschak/FLUJO', '--failed']);
  }

  for (const compare of ['diverged', 'behind']) {
    const refused = githubFixture({ details: failed, main: later, compare });
    assert.throws(() => resumeRelease({ run: refused.run, runId: '123', checkoutSha: SHA, checkoutVersion: VERSION, onNpm: () => ['flujo-ai'] }),
      new RegExp(`Main no longer contains aaaaaaaa \\(compare status ${compare}\\)`));
    assert.equal(refused.commands.some(({ args }) => args[0] === 'run' && args[1] === 'rerun'), false);
  }
});

test('resume after main moved needs npm to hold part of the version and the run itself to have published (#1619)', () => {
  const failed = { ...releaseRun(), conclusion: 'failure' };
  const later = 'b'.repeat(40);
  for (const [jobs, onNpm] of [[[PUBLISHED_JOB], () => []], [[{ ...PUBLISHED_JOB, name: 'verify-main' }], () => ['flujo-ai']]]) {
    const refused = githubFixture({ details: failed, main: later, jobs });
    assert.throws(() => resumeRelease({ run: refused.run, runId: '123', checkoutSha: later, checkoutVersion: VERSION, onNpm }), /before any of it reached npm/);
    assert.equal(refused.commands.some(({ args }) => args[0] === 'run' && args[1] === 'rerun'), false);
  }
});

test('a run that ended with its publish step started but nothing on npm counts as not publishing; a running one does (#1619)', () => {
  const ended = followGitHub({ mainAfterPolls: [[0, B]], writingJobs: true });
  Object.assign(ended.runs.get(123), { status: 'completed', conclusion: 'failure' });
  const identity = { sha: SHA, version: VERSION, runId: 123 };
  assert.equal(readMainFacts({ run: ended.run, identity, onNpm: () => [] }).writing, false);
  assert.equal(readMainFacts({ run: ended.run, identity, onNpm: () => ['flujo-ai'] }).writing, true);
  const running = followGitHub({ mainAfterPolls: [[0, B]], writingJobs: true });
  assert.equal(readMainFacts({ run: running.run, identity, onNpm: () => assert.fail('npm was asked') }).writing, true);
});

test('a run that failed before anything reached npm no longer holds the release: the watch follows main (#1619)', async () => {
  const github = followGitHub({ mainAfterPolls: [[0, B]], writingJobs: true, succeedSha: B });
  Object.assign(github.runs.get(123), { status: 'completed', conclusion: 'failure' });
  const { watching } = quietWatch(github);
  assert.equal((await watching).sha, B);
  assert.deepEqual(github.dispatched, [B]);
});

test('resume of an untagged release on an unchanged main never asks npm', () => {
  const github = githubFixture({ details: { ...releaseRun(), conclusion: 'failure' } });
  resumeRelease({ run: github.run, runId: '123', checkoutSha: SHA, checkoutVersion: VERSION, onNpm: () => assert.fail('npm was asked') });
  assert.ok(github.commands.some(({ args }) => args[0] === 'run' && args[1] === 'rerun'));
});
