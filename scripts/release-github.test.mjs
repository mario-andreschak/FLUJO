import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  cancelLandedPullRequestCheck, dispatchRelease, followBudget, followMoves, MainMovedError, readMainFacts, startReleaseRun, followDecision, inFlightDecision, isLoginError, jobStartedWriting, landVersionCommit,
  QUIET_ATTEMPTS, readInFlight, readReleaseWorkflow, resumeRelease, staleRecordReason, validateReleaseRun, watchRelease,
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
    if (args[1] === 'rerun') Object.assign(details, { status: 'queued', conclusion: null, run_attempt: (details.run_attempt ?? 1) + 1 });
    return '';
  };
  return { run, commands };
}

test('a second dispatch for the same version and commit takes over the run that exists, without another artifact set (#1662)', async () => {
  const github = githubFixture({ previous: [releaseRun()] });
  assert.deepEqual(await dispatchRelease({ run: github.run, sha: SHA, version: VERSION, wait: async () => {} }), { sha: SHA, version: VERSION, runId: 123 });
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
  await assert.rejects(resumeRelease({ run: github.run, runId: '123' }));
  assert.equal(github.commands.some(({ args }) => args[0] !== 'api'), false);
});

for (const status of ['queued', 'in_progress', 'success']) {
  test(`resume does not rerun an original release that is ${status}`, async () => {
    const details = releaseRun();
    if (status === 'success') details.conclusion = 'success';
    else details.status = status;
    const github = githubFixture({ details });
    assert.equal((await resumeRelease({ run: github.run, runId: '123' })).runId, 123);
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

function pullRequests({ headRefOid, mergeCommit, prs = [], blocked = false, mergeAfterPolls = 0, closeAfterPolls = null, failing = () => null }) {
  const calls = [];
  let polls = 0;
  let auto = false;
  const gh = (args) => {
    calls.push(args);
    const failure = failing(args);
    if (failure) throw new Error(failure);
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

test('a GitHub 502 while listing or merging the release pull request is retried (#1662)', async (t) => {
  const repo = landingRepository(t);
  const left = { list: 2, merge: 2 };
  const github = pullRequests({ headRefOid: repo.local, mergeCommit: repo.merged,
    failing: ([, action]) => (left[action] > 0 && left[action]-- ? 'gh: HTTP 502 Bad Gateway' : null) });
  assert.equal(await landVersionCommit({ git: repo.git, gh: github.gh, version: VERSION, localSha: repo.local, baseSha: repo.base, wait: async () => {} }), repo.merged);
  assert.equal(github.calls.filter(([, action]) => action === 'create').length, 1, 'the pull request is opened once');
  assert.equal(github.calls.some((args) => args.includes('--auto')), false, 'an outage is not mistaken for a blocked merge');
});

test('a rate-limited merge waits for the reset instead of failing the release (#1662)', async (t) => {
  const repo = landingRepository(t);
  let clock = 0;
  const github = pullRequests({ headRefOid: repo.local, mergeCommit: repo.merged,
    failing: ([, action]) => (action === 'merge' && clock < 40 * 60_000 ? 'gh: API rate limit exceeded for user ID 1. (HTTP 403)' : null) });
  assert.equal(await landVersionCommit({ git: repo.git, gh: github.gh, version: VERSION, localSha: repo.local, baseSha: repo.base,
    now: () => clock, wait: async (ms) => { clock += ms; } }), repo.merged);
  assert.ok(clock >= 40 * 60_000, 'it waited the rate limit out');
  assert.equal(github.calls.some((args) => args.includes('--auto')), false);
});

// --- The merged release pull request's own check ----------------------------

const BUMP = 'e'.repeat(40);
const ownCheck = (fields = {}) => ({ id: 7, event: 'pull_request', head_sha: BUMP, head_branch: `release/${VERSION}`, status: 'in_progress', ...fields });
/** GitHub with these checks of the commit; the list may still be empty for the first `after` looks. */
function checksOf(runs, { after = 0, failing = null } = {}) {
  const cancelled = [];
  let looks = 0;
  const gh = (args) => {
    if (args.includes('POST')) { cancelled.push(args.at(-1)); return ''; }
    if (failing) throw new Error(failing);
    assert.match(args[1], new RegExp(`actions/workflows/verify\\.yml/runs\\?event=pull_request&head_sha=${BUMP}`));
    looks += 1;
    return JSON.stringify({ workflow_runs: looks > after ? runs : [] });
  };
  return { gh, cancelled };
}
const stopOwnCheck = async (github) => {
  let clock = 0;
  const said = [];
  const ids = await cancelLandedPullRequestCheck({ gh: github.gh, version: VERSION, localSha: BUMP, now: () => clock, wait: async (ms) => { clock += ms; }, log: (line) => said.push(line) });
  return { ids, clock, said: said.join('\n') };
};

test('the check of the merged release pull request is stopped, and nothing else', async () => {
  const github = checksOf([ownCheck(), ownCheck({ id: 8, event: 'push', head_branch: 'main' }), ownCheck({ id: 9, head_branch: 'feature' }), ownCheck({ id: 10, head_sha: SHA }), ownCheck({ id: 11, status: 'completed' })]);
  assert.deepEqual((await stopOwnCheck(github)).ids, [7]);
  assert.deepEqual(github.cancelled, ['repos/mario-andreschak/FLUJO/actions/runs/7/cancel']);
});

test('a check GitHub shows a little later is still found, and a finished or missing one ends the look', async () => {
  assert.deepEqual((await stopOwnCheck(checksOf([ownCheck()], { after: 2 }))).ids, [7]);
  const finished = await stopOwnCheck(checksOf([ownCheck({ status: 'completed' })]));
  assert.deepEqual([finished.ids, finished.clock], [[], 0]);
  const missing = await stopOwnCheck(checksOf([]));
  assert.deepEqual(missing.ids, []);
  assert.ok(missing.clock <= 60_000);
});

test('GitHub refusing to stop that check never fails the release', async () => {
  const refused = await stopOwnCheck(checksOf([ownCheck()], { failing: 'gh: Resource not accessible by integration (HTTP 403)' }));
  assert.deepEqual(refused.ids, []);
  assert.match(refused.said, /keeps running: gh: Resource not accessible/);
});

// --- Starting the run, and watching it (#1591, #1616, #1662) -----------------

const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const D = 'd'.repeat(40);

function followGitHub({ mainAfterPolls = [], versions = {}, diverged = [], tag = false, writingJobs = false, jobs, verifyMinutes = [], blips = 0, dispatchFails = 0, loginFails = false, rateLimited = 0, moveOnDispatch = [], staleReads = 0 }) {
  let staleLeft = 0;
  let staleMain;
  const runs = new Map([[123, { ...releaseRun(), status: 'in_progress', conclusion: null }]]);
  const dispatched = [];
  const commands = [];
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
    commands.push(args);
    if (blipsLeft > 0) { blipsLeft -= 1; throw new Error('gh: connection reset'); }
    if (loginFails) throw new Error('gh: Bad credentials (HTTP 401)');
    if (rateLimited > 0) { rateLimited -= 1; throw new Error('gh: API rate limit exceeded for user ID 1. (HTTP 403)'); }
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
    if (details) return JSON.stringify(runs.get(Number(details[1])));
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
  const finish = (conclusion, afterPolls = 1) => {
    let polls = 0;
    return async () => { polls += 1; if (polls === afterPolls) Object.assign(runs.get(123), { status: 'completed', conclusion }); };
  };
  return { run, runs, dispatched, commands, refused, finish };
}

const quietWatch = (github, extra = {}) => {
  const logs = [];
  return { logs, watching: watchRelease({ run: github.run, identity: { sha: SHA, version: VERSION, runId: 123 }, log: (line) => logs.push(line), wait: async () => {}, ...extra }) };
};

test('a merge into main while the run waits never cancels the run: the watch only shows progress (#1662)', async () => {
  const github = followGitHub({ mainAfterPolls: [[0, B]], versions: { [B]: '3.40.2' } });
  const { watching, logs } = quietWatch(github, { wait: github.finish('success', 3) });
  assert.equal((await watching).sha, SHA);
  assert.deepEqual(github.dispatched, []);
  assert.equal(github.commands.some((args) => args[0] === 'run'), false, 'no cancel and no rerun');
  assert.equal(github.commands.some((args) => args[1]?.endsWith('git/ref/heads/main')), false, 'main is not even read');
  assert.deepEqual(logs, ['Release run 123: in_progress.']);
});

test('a failed release run ends the watch and says the supervisor reruns it, instead of asking for --resume (#1662)', async () => {
  const github = followGitHub({});
  Object.assign(github.runs.get(123), { status: 'completed', conclusion: 'failure' });
  const failure = await quietWatch(github).watching.catch((error) => error);
  assert.match(failure.message, /Release run 123 for 3\.40\.1 ended failure\. The release goes on on GitHub; the release supervisor reruns failures/);
  assert.doesNotMatch(failure.message, /--resume/);
});

test('the follow budget grows with faster check runs and has a fallback when none finished', () => {
  const budgetFor = (verifyMinutes) => followBudget({ run: followGitHub({ verifyMinutes }).run });
  assert.deepEqual(budgetFor([30, 40, 50]), { moves: 9, checkMinutes: 40 });
  assert.deepEqual(budgetFor([180]), { moves: 2, checkMinutes: 180 });
  assert.deepEqual(budgetFor([]), { moves: 6, checkMinutes: 60 });
  assert.deepEqual(budgetFor([1000]), { moves: 1, checkMinutes: 1000 });
});

test('followDecision stays put while main has not moved', () => {
  assert.deepEqual(followDecision({ identity: { sha: SHA, version: VERSION, runId: 1 }, main: SHA }), { action: 'stay' });
});

test('GitHub that stays silent past the deadline ends the watch, and the release goes on', async () => {
  let clock = 0;
  const github = followGitHub({ blips: 1_000 });
  await assert.rejects(quietWatch(github, { now: () => clock, wait: async (ms) => { clock += ms; }, timeoutMs: 120_000 }).watching,
    /Stopped showing release 3\.40\.1: GitHub did not answer \(gh: connection reset\)\. The release goes on on GitHub/);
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

const firstDispatch = (github, extra = {}) => startReleaseRun({ run: github.run, identity: { sha: SHA, version: VERSION }, readMainFirst: true,
  onNpm: () => [], wait: async () => {}, log: () => {}, spendMove: () => {}, ...extra });

test('the first dispatch follows main when a merge lands as the run starts (#1616)', async () => {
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

test('starting again takes over the run that already exists for the same version and commit (#1662)', async () => {
  const github = followGitHub({});
  const started = await startReleaseRun({ run: github.run, identity: { sha: SHA, version: VERSION }, retryFailures: false, wait: async () => {},
    spendMove: () => assert.fail('no move') });
  assert.deepEqual(started, { sha: SHA, version: VERSION, runId: 123 });
  assert.deepEqual(github.dispatched, []);
});

test('main moving twice while the run starts is followed twice, each move counting against the budget (#1616)', async () => {
  const github = followGitHub({ moveOnDispatch: [B, C] });
  github.runs.delete(123);
  const moves = followMoves({ version: VERSION, budget: () => ({ moves: 6, checkMinutes: 60 }) });
  assert.equal((await firstDispatch(github, { readMainFirst: false, spendMove: moves.spend })).sha, C);
  assert.deepEqual(github.dispatched, [SHA, B, C]);
  assert.equal(moves.moves, 2);

  const tight = followGitHub({ moveOnDispatch: [B, C, D] });
  tight.runs.delete(123);
  const few = followMoves({ version: VERSION, budget: () => ({ moves: 1, checkMinutes: 180 }) });
  await assert.rejects(firstDispatch(tight, { readMainFirst: false, spendMove: few.spend }), /main moved 2 times during it, more than the 1 moves.*the release supervisor starts its run once merges pause/);
  assert.deepEqual(tight.dispatched, [SHA, B]);
});

test('a move while the run starts that followDecision refuses stops the start with its reason and starts nothing more (#1616)', async () => {
  const github = followGitHub({ moveOnDispatch: [C], versions: { [C]: '3.41.0' } });
  github.runs.delete(123);
  await assert.rejects(firstDispatch(github), /main now carries version 3\.41\.0 instead of 3\.40\.1/);
  assert.deepEqual(github.dispatched, [SHA]);
});

test('GitHub naming the old main head for a moment longer is waited out, not dispatched again (#1616)', async () => {
  const github = followGitHub({ moveOnDispatch: [B], staleReads: 2 });
  github.runs.delete(123);
  assert.equal((await firstDispatch(github)).sha, B);
  assert.deepEqual(github.dispatched, [SHA, B]);
});

test('a failed start while main moves retries at main\'s new head, not the commit it left (#1616)', async () => {
  const github = followGitHub({ mainAfterPolls: [[0, C]], dispatchFails: 1 });
  github.runs.delete(123);
  assert.equal((await firstDispatch(github, { readMainFirst: false })).sha, C);
  assert.deepEqual(github.dispatched, [C]);
});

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

test('a tagged version stops instead of starting a run for main\'s head (#1616)', async () => {
  const tagged = followGitHub({ mainAfterPolls: [[0, B]], tag: true });
  await assert.rejects(firstDispatch(tagged), /v3\.40\.1 is already tagged at aaaaaaaa, so no run is started for bbbbbbbb/);
  assert.deepEqual(tagged.dispatched, []);
});

test('a GitHub login that stopped working ends the watch at once, and the release goes on', async () => {
  const github = followGitHub({ loginFails: true });
  await assert.rejects(quietWatch(github).watching, /GitHub refused the login .*The release goes on on GitHub/);
});

test('a rate limit from GitHub is waited out instead of read as a login problem', async () => {
  const github = followGitHub({ rateLimited: 3 });
  const { watching, logs } = quietWatch(github, { wait: github.finish('success', 4) });
  assert.equal((await watching).sha, SHA);
  assert.match(logs.join('\n'), /GitHub did not answer \(gh: API rate limit exceeded/);
  assert.equal(isLoginError('gh: API rate limit exceeded for user ID 1. (HTTP 403)'), false);
  assert.equal(isLoginError('gh: Bad credentials (HTTP 401)'), true);
});

test('resume reruns a failed release from any checkout whenever main still contains it, tagged or not (#1662)', async () => {
  const failed = { ...releaseRun(), conclusion: 'failure' };
  for (const options of [{ main: B }, { main: B, tag: SHA }, { main: B, jobs: [] }]) {
    const github = githubFixture({ details: { ...failed }, ...options });
    const identity = await resumeRelease({ run: github.run, runId: '123', wait: async () => {} });
    assert.deepEqual(identity, { sha: SHA, version: VERSION, runId: 123, done: false, rerunOf: 1 });
    const rerun = github.commands.find(({ args }) => args[0] === 'run' && args[1] === 'rerun');
    assert.deepEqual(rerun?.args, ['run', 'rerun', '123', '--repo', 'mario-andreschak/FLUJO', '--failed']);
  }
  for (const [options, message] of [
    [{ main: B, tag: B }, /names bbbbbbbb, not this release's aaaaaaaa/],
    [{ main: B, compare: 'diverged' }, /Main no longer contains aaaaaaaa \(compare status diverged\)/],
    [{ main: B, compare: 'behind' }, /Main no longer contains aaaaaaaa \(compare status behind\)/],
  ]) {
    const refused = githubFixture({ details: { ...failed }, ...options });
    await assert.rejects(resumeRelease({ run: refused.run, runId: '123' }), message);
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

// --- What npm run release does about the version still in flight (#1662) -----

const flight = (fields = {}) => ({ id: 900, sha: B, status: 'completed', conclusion: 'failure', attempt: 1, wrote: false, ...fields });

test('a tagged version is followed by a new one; an untagged version with no run is started without a bump', () => {
  assert.deepEqual(inFlightDecision({ version: VERSION, tag: SHA }), { action: 'bump' });
  assert.equal(inFlightDecision({ version: VERSION, runs: [] }).action, 'continue');
  assert.equal(inFlightDecision({ version: VERSION, runs: [], npm: 2 }).action, 'deferred', 'npm holding part of it is never followed by another version');
});

test('a version still running or being retried cuts no new version and names the commits waiting for the next one', () => {
  const running = inFlightDecision({ version: VERSION, runs: [flight({ status: 'in_progress', conclusion: null })], newerCommits: 1 });
  assert.equal(running.action, 'deferred');
  assert.match(running.message, /Release 3\.40\.1 is still running: it releases bbbbbbbb in run 900 .*1 newer commit is on main and not in it\. Run npm run release again after 3\.40\.1 finishes/);
  const retried = inFlightDecision({ version: VERSION, runs: [flight({ attempt: 2 })], issue: 77 });
  assert.equal(retried.action, 'deferred');
  assert.match(retried.message, /failed in bbbbbbbb in run 900 .*attempt 2; the release supervisor reruns it once if it failed on a passing glitch, else reports it and starts it again at main's next commit \(issue #77\)\. Main has nothing newer\./);
});

test('a version that failed again and again without publishing is left unfinished, but never one npm holds part of', () => {
  const stuck = inFlightDecision({ version: VERSION, runs: [flight({ attempt: QUIET_ATTEMPTS })], issue: 77 });
  assert.equal(stuck.action, 'bump');
  assert.match(stuck.message, /failed 3 times without publishing anything \(issue #77\), so it is left unfinished/);
  assert.equal(inFlightDecision({ version: VERSION, runs: [flight({ attempt: 9 })], npm: 1 }).action, 'deferred');
  assert.equal(inFlightDecision({ version: VERSION, runs: [flight({ attempt: 9 }), flight({ id: 800, wrote: true })] }).action, 'deferred');
});

test('runs the GitHub queue cancelled before they started count as no run: one is started, never left to the supervisor (#1684)', () => {
  const queued = [flight({ id: 902, conclusion: 'cancelled', started: false }), flight({ id: 901, conclusion: 'cancelled', started: false })];
  const decision = inFlightDecision({ version: VERSION, runs: queued });
  assert.equal(decision.action, 'continue');
  assert.match(decision.message, /no release run was started for it; starting one now/);
  assert.equal(inFlightDecision({ version: VERSION, runs: queued, npm: 1 }).action, 'deferred', 'npm holding part of it is reported instead');
});

test('the run that wrote to npm decides, not a newer one', () => {
  const decision = inFlightDecision({ version: VERSION, runs: [flight({ id: 901, attempt: 5 }), flight({ id: 800, status: 'in_progress', conclusion: null, wrote: true })] });
  assert.match(decision.message, /still running: it releases bbbbbbbb in run 800/);
});

function recordGitHub({ tag = null, mainVersion = '3.40.0', branchHead = null }) {
  return (command, args) => {
    const endpoint = args[1].replace('repos/mario-andreschak/FLUJO/', '');
    if (endpoint.startsWith('git/ref/tags/')) {
      if (tag) return JSON.stringify({ object: { type: 'commit', sha: tag } });
      throw new Error('gh: Not Found (HTTP 404)');
    }
    if (endpoint === 'contents/package.json?ref=main') return JSON.stringify({ content: Buffer.from(JSON.stringify({ version: mainVersion })).toString('base64') });
    if (endpoint === `git/ref/heads/release/${VERSION}`) {
      if (branchHead) return branchHead;
      throw new Error('gh: Not Found (HTTP 404)');
    }
    throw new Error(`Unexpected endpoint ${endpoint}`);
  };
}

test('a pending record is dropped when another release command finished its version first (#1662)', async () => {
  const state = { sha: SHA, version: VERSION };
  const reason = (options) => staleRecordReason({ run: recordGitHub(options), state, wait: async () => {} });
  assert.equal(await reason({}), null);
  assert.equal(await reason({ branchHead: SHA }), null, 'this command\'s own push is still its own');
  assert.equal(await reason({ tag: B }), 'v3.40.1 is already tagged at bbbbbbbb');
  assert.equal(await reason({ mainVersion: VERSION }), 'main already carries version 3.40.1');
  assert.equal(await reason({ branchHead: B }), 'release/3.40.1 holds bbbbbbbb, another release command\'s version commit');
});

test('resume returns only once GitHub shows the new attempt, and the watch ignores the result of the attempt that was rerun (#1662)', async () => {
  // GitHub keeps showing the failed attempt for two reads after the rerun, then the new attempt runs and passes.
  const github = followGitHub({});
  Object.assign(github.runs.get(123), { status: 'completed', conclusion: 'failure', run_attempt: 1 });
  let reads = 0;
  const run = (command, args) => {
    if (args[0] === 'run' && args[1] === 'rerun') { reads = 0; github.runs.get(123).rerun = true; return ''; }
    if (/actions\/runs\/123$/.test(args[1]) && github.runs.get(123).rerun && ++reads > 2) Object.assign(github.runs.get(123), { status: 'in_progress', conclusion: null, run_attempt: 2 });
    return github.run(command, args);
  };
  const identity = await resumeRelease({ run, runId: '123', wait: async () => {} });
  assert.equal(identity.rerunOf, 1);
  assert.equal(github.runs.get(123).run_attempt, 2, 'resume waited for the new attempt');

  Object.assign(github.runs.get(123), { status: 'completed', conclusion: 'failure', run_attempt: 1 });
  let polls = 0;
  const watched = await watchRelease({ run: github.run, identity, afterAttempt: 1, log: () => {}, wait: async () => {
    polls += 1;
    if (polls === 2) Object.assign(github.runs.get(123), { status: 'in_progress', conclusion: null, run_attempt: 2 });
    if (polls === 3) Object.assign(github.runs.get(123), { status: 'completed', conclusion: 'success' });
  } });
  assert.equal(watched.runId, 123, 'the old failure was not taken for the rerun\'s');
});

test('many runs the queue cancelled never hide an older run of the version that is still going (#1684)', async () => {
  const item = (id, fields = {}) => ({ id, head_sha: B, status: 'completed', conclusion: 'cancelled', run_attempt: 1, display_title: `Release FLUJO ${VERSION} at ${B}`, ...fields });
  const listed = [...Array.from({ length: 7 }, (_, index) => item(910 + index)), item(900, { status: 'in_progress', conclusion: null })];
  const run = (command, args) => {
    if (args[0] === 'issue') return '[]';
    const endpoint = args[1].replace('repos/mario-andreschak/FLUJO/', '');
    if (endpoint.startsWith('git/ref/tags/')) throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)' });
    if (endpoint === 'actions/workflows/publish-npm.yml') return JSON.stringify({ id: 7, path: '.github/workflows/publish-npm.yml', state: 'active' });
    if (endpoint.startsWith('actions/workflows/7/runs')) return JSON.stringify({ workflow_runs: listed });
    if (endpoint === 'actions/runs/900/jobs?filter=all&per_page=100') return JSON.stringify({ jobs: [{ name: 'prepare', status: 'in_progress', started_at: '2026-12-09T01:00:00Z' }] });
    if (/^actions\/runs\/91\d\/jobs/.test(endpoint)) return JSON.stringify({ jobs: [] });
    if (endpoint.startsWith('compare/')) return '0';
    throw new Error(`Unexpected endpoint ${endpoint}`);
  };
  const facts = await readInFlight({ run, version: VERSION, mainSha: B, onNpm: () => [], wait: async () => {} });
  assert.ok(facts.runs.some((entry) => entry.id === 900), 'the older run that is going is read');
  assert.ok(facts.runs.length <= 6, 'only the newest few runs the queue cancelled are read');
  assert.equal(inFlightDecision(facts).action, 'deferred');
});
