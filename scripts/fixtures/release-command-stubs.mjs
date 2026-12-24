// Every child-process call is intercepted. Even a guard regression cannot run
// real git/npm/gh commands, change versions, or publish anything from this test.
import childProcess from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

const record = (command) => appendFileSync(process.env.RELEASE_TEST_COMMAND_LOG, `${JSON.stringify(command)}\n`);
let appBuilt = false;
let rerunStarted = false;
for (const method of ['exec', 'execFile', 'execFileSync', 'fork', 'spawn']) {
  childProcess[method] = () => {
    record(`blocked child_process.${method}`);
    throw new Error(`Unexpected child_process.${method} blocked by release test`);
  };
}
// Registry reads only: RELEASE_TEST_NPM lists the packages npm holds at the version (Windows passes one shell line).
const npmView = (spec) => {
  const name = spec.slice(0, spec.lastIndexOf('@'));
  if ((process.env.RELEASE_TEST_NPM ?? '').split(',').includes(name)) {
    return { status: 0, stdout: JSON.stringify(`sha512-${Buffer.from(name).toString('base64')}`), stderr: '' };
  }
  return { status: 1, stdout: JSON.stringify({ error: { code: 'E404' } }), stderr: '' };
};
childProcess.execSync = (command) => {
  record(command);
  if (command === 'git rev-parse --abbrev-ref HEAD') return 'main\n';
  if (command === 'git status --porcelain') return '';
  if (command === 'git remote get-url --all origin') return process.env.RELEASE_TEST_FETCH_ORIGIN ?? 'https://github.com/mario-andreschak/FLUJO.git';
  if (command === 'git remote get-url --push --all origin') return process.env.RELEASE_TEST_PUSH_ORIGIN ?? 'git@github.com:mario-andreschak/FLUJO.git';
  if (command === 'git fetch origin main "+refs/tags/v*:refs/tags/v*"') return '';
  if (command === 'git rev-parse origin/main') return `${process.env.RELEASE_TEST_ORIGIN_MAIN ?? process.env.RELEASE_TEST_LOCAL_HEAD ?? 'a'.repeat(40)}\n`;
  if (command === 'git rev-parse HEAD') return `${process.env.RELEASE_TEST_LOCAL_HEAD ?? 'a'.repeat(40)}\n`;
  // RELEASE_TEST_BEHIND=1: this checkout is only behind origin/main, so it may fast-forward.
  if (command === 'git merge-base --is-ancestor HEAD origin/main') {
    if (process.env.RELEASE_TEST_BEHIND === '1') return '';
    throw new Error('not an ancestor');
  }
  if (command === 'git merge --ff-only origin/main' || command === 'git reset --hard origin/main') return '';
  if (command === 'git rev-parse --git-path flujo-release.json') return path.join(process.cwd(), 'flujo-release.json');
  if (command === 'gh auth status') return '';
  if (command === 'npm whoami') return 'synthetic-release-user\n';
  if (command === 'npm view flujo-ai maintainers --json') return '["synthetic-release-user <synthetic@example.invalid>"]';
  if (command === 'npm run build:mcp') return '';
  if (command === 'npm run build') {
    if (process.env.RELEASE_TEST_FAIL_BUILD === '1') throw new Error('Synthetic app build failed');
    appBuilt = true;
    return '';
  }
  if (command === 'npm run validate:mcp-release') {
    if (!appBuilt) throw new Error('Fresh checkout has no app build to validate');
    return '';
  }
  throw new Error(`Unexpected release command blocked by test: ${command}`);
};
childProcess.spawnSync = (command, args) => {
  const words = [command, ...args].join(' ').split(' ').filter(Boolean);
  record([command, ...args].join(' '));
  if (words[0] === 'npm' && words[1] === 'view') return npmView(words[2]);
  if (command === 'gh' && args.length === 1 && args[0] === '--version') return { status: 0 };
  if (command === 'gh' && args[0] === 'api') {
    if (args[1] === 'repos/mario-andreschak/FLUJO/actions/workflows/publish-npm.yml') {
      return { status: 0, stdout: JSON.stringify({ id: 456, path: '.github/workflows/publish-npm.yml', state: 'active' }) };
    }
    // Main's check (run 61) passed; RELEASE_TEST_FULL_CHECK says how the full check (run 62) stands.
    const fullCheck = process.env.RELEASE_TEST_FULL_CHECK ?? 'success';
    const check = /\/workflows\/(verify(?:-full)?\.yml)\/runs\?/.exec(args[1])?.[1];
    if (check) {
      const outcome = check === 'verify.yml' ? 'success' : fullCheck;
      return { status: 0, stdout: JSON.stringify([{ id: check === 'verify.yml' ? 61 : 62, path: `.github/workflows/${check}`, event: check === 'verify.yml' ? 'push' : 'workflow_dispatch',
        head_branch: 'main', head_sha: 'a'.repeat(40), run_attempt: 1, created_at: new Date().toISOString(), html_url: `https://github.com/run/${check}`,
        ...(outcome === 'running' ? { status: 'in_progress', conclusion: null } : { status: 'completed', conclusion: outcome }) }]) };
    }
    const checkJobs = /\/actions\/runs\/(61|62)\/attempts\/1\/jobs/.exec(args[1])?.[1];
    if (checkJobs) {
      const outcome = checkJobs === '61' ? 'success' : fullCheck;
      return { status: 0, stdout: JSON.stringify({ jobs: outcome === 'running' ? [] : [{ id: 620, name: 'verification', conclusion: outcome, runner_name: 'r', steps: [{ name: 'Check', conclusion: outcome }] }] }) };
    }
    if (args[1].endsWith('/check-runs/620/annotations?per_page=100')) return { status: 0, stdout: '[]' };
    if (args[1].endsWith('/actions/jobs/620/logs')) return { status: 0, stdout: '2026-12-23T11:00:00.0000000Z not ok 1 - a test' };
    if (/^repos\/mario-andreschak\/FLUJO\/actions\/runs\/\d+$/.test(args[1])) {
      const sha = process.env.RELEASE_TEST_RUN_SHA ?? 'a'.repeat(40);
      const version = process.env.RELEASE_TEST_RUN_VERSION ?? '0.0.1';
      return { status: 0, stdout: JSON.stringify({
        id: Number(args[1].split('/').at(-1)),
        repository: { full_name: process.env.RELEASE_TEST_RUN_REPOSITORY ?? 'mario-andreschak/FLUJO' },
        path: '.github/workflows/publish-npm.yml', workflow_id: 456,
        head_branch: 'main', event: 'workflow_dispatch', head_sha: sha,
        display_title: `Release FLUJO ${version} at ${sha}`,
        ...(rerunStarted ? { status: 'queued', conclusion: null, run_attempt: 2 } : { status: 'completed', conclusion: process.env.RELEASE_TEST_RUN_CONCLUSION ?? 'failure', run_attempt: 1 }),
      }) };
    }
    if (args[1] === 'repos/mario-andreschak/FLUJO/git/ref/heads/main') {
      return { status: 0, stdout: process.env.RELEASE_TEST_MAIN_HEAD ?? 'a'.repeat(40) };
    }
    if (args[1].startsWith('repos/mario-andreschak/FLUJO/git/ref/tags/')) {
      if (!process.env.RELEASE_TEST_TAG) return { status: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
      return { status: 0, stdout: JSON.stringify({ object: { type: 'commit', sha: process.env.RELEASE_TEST_TAG } }) };
    }
    if (args[1].startsWith('repos/mario-andreschak/FLUJO/compare/') && args.includes('.ahead_by')) return { status: 0, stdout: process.env.RELEASE_TEST_AHEAD ?? '0' };
    if (args[1].startsWith('repos/mario-andreschak/FLUJO/compare/')) return { status: 0, stdout: process.env.RELEASE_TEST_COMPARE ?? 'ahead' };
    // RELEASE_TEST_RUNS: a JSON list of the release runs GitHub lists.
    if (args[1].startsWith('repos/mario-andreschak/FLUJO/actions/workflows/456/runs?')) {
      return { status: 0, stdout: JSON.stringify({ workflow_runs: JSON.parse(process.env.RELEASE_TEST_RUNS ?? '[]') }) };
    }
    if (args[1].startsWith('repos/mario-andreschak/FLUJO/contents/package.json?ref=')) {
      const manifest = JSON.stringify({ version: process.env.RELEASE_TEST_RUN_VERSION ?? '0.0.1' });
      return { status: 0, stdout: JSON.stringify({ content: Buffer.from(manifest).toString('base64') }) };
    }
    if (/^repos\/mario-andreschak\/FLUJO\/actions\/runs\/\d+\/jobs\?/.test(args[1])) {
      const step = { name: 'Run node scripts/npm-release.mjs publish', started_at: '2026-12-08T10:00:00Z', conclusion: 'success' };
      return { status: 0, stdout: JSON.stringify({ jobs: [{ name: 'publish', status: 'completed', conclusion: 'success', started_at: step.started_at, steps: [step] }] }) };
    }
  }
  // Starting a release run is recorded, then refused the way a lost login is: nothing can start for real.
  if (command === 'gh' && args[0] === 'workflow' && args[1] === 'run') return { status: 1, stdout: '', stderr: 'HTTP 401: Bad credentials' };
  if (command === 'gh' && args[0] === 'issue' && args[1] === 'list') return { status: 0, stdout: process.env.RELEASE_TEST_ISSUES ?? '[]' };
  if (command === 'gh' && args[0] === 'run' && args[1] === 'rerun') { rerunStarted = true; return { status: 0, stdout: '' }; }
  if (command === 'gh' && args[0] === 'run' && args[1] === 'watch' && process.env.RELEASE_TEST_RUN_CONCLUSION === 'success') return { status: 0, stdout: '' };
  throw new Error(`Unexpected release subprocess blocked by test: ${command}`);
};
syncBuiltinESMExports();
