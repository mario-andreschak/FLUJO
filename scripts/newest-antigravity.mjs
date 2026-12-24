#!/usr/bin/env node
// Pull requests are tested with the Antigravity release in agy-checked-release.json. Once a day newest-antigravity.yml
// tests main with Google's newest one, and this script keeps one GitHub issue in step with the result.
// See docs/corrections/a-new-agent-program-never-turns-pull-requests-red.md.
//   look    says which version is the newest and whether it was already checked today
//   check   <file> installs and tests it, and writes what came of it into the file
//   report  <folder> reads these files and opens, updates or closes the issue
//   raise   [version] records a release as the checked one, after its check passed
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveRuntime } from '../bin/antigravity-runtime.cjs';
import { onHostedRunner } from './agy-test-mode.cjs';
import { readGitHub, writeGitHub } from './github-run-watch.mjs';

const RELEASES = 'repos/google-antigravity/antigravity-cli/releases';
const CHECKED = fileURLToPath(new URL('./agy-checked-release.json', import.meta.url));
export const TITLE = 'The newest Antigravity version does not work with FLUJO';
/** The systems newest-antigravity.yml tests on. */
export const SYSTEMS = Object.freeze(['ubuntu-24.04', 'windows-latest']);
const MARKER = /<!-- newest-antigravity:(.*?) -->/;

/** The newest release, and whether main still has to be checked with it today. `proof` names the artifact that says it was. */
export async function look({ run, repository, now = Date.now, wait }) {
  const version = (await readGitHub(() => run('gh', ['api', `${RELEASES}/latest`, '--jq', '.tag_name']), { what: 'reading the newest Antigravity version', wait })).trim();
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Google named no Antigravity version FLUJO can read');
  const proof = `antigravity-${version}-checked-${new Date(now()).toISOString().slice(0, 10)}`;
  const found = JSON.parse(await readGitHub(() => run('gh', ['api', `repos/${repository}/actions/artifacts?name=${proof}&per_page=1`]), { what: 'reading whether it was checked today', wait }));
  return { version, proof, due: found.total_count === 0 };
}

const withoutTests = (message) => ({ success: false, testResults: [{ message, assertionResults: [] }] });

/**
 * Tests the Antigravity that FLUJO's own installer brings. `file` holds Jest's results and the version they are about,
 * also when that version cannot start or its tests never come to an end.
 */
export async function check({ file, install, runTests, env = process.env }) {
  if (!onHostedRunner(env)) throw new Error('This installs Google\'s newest Antigravity, so it runs only on a GitHub-hosted runner. Use FLUJO_TEST_AGY=checked on your computer.');
  const keep = (results) => { writeFileSync(file, JSON.stringify(results)); return results; };
  try {
    const { binary, version } = await install();
    keep({ version, ...withoutTests('The tests did not come to an end.') });
    runTests(binary);
    return keep({ version, ...JSON.parse(readFileSync(file, 'utf8')) });
  } catch (error) {
    return keep({ version: error.version, ...withoutTests(error.message) });
  }
}

/** What `check` wrote, by system: every file is named after its system. */
export const readResults = (folder) => Object.fromEntries((existsSync(folder) ? readdirSync(folder) : [])
  .map((name) => [path.basename(name, '.json'), JSON.parse(readFileSync(path.join(folder, name), 'utf8'))]));

/** The failed tests of one system, each with the first line of its error. */
const failuresOf = (results) => results.testResults.flatMap((file) => file.assertionResults.length === 0
  ? [file.message] : file.assertionResults.filter((test) => test.status === 'failed').map((test) => `${test.title}: ${test.failureMessages[0]}`))
  .map((text) => stripVTControlCharacters(text).split('\n').find((line) => line.trim() !== '')?.trim().slice(0, 400) ?? 'no reason given');

/**
 * `version` is the one `look` found, `results` what `readResults` read. A system without results (GitHub had no
 * machine), or one that got an older version (Google's installer offers a new one later there), leaves everything as it is.
 */
export async function report({ run, repository, version, checked, results, runUrl, wait }) {
  const repo = ['--repo', repository];
  const findIssue = () => JSON.parse(run('gh', ['issue', 'list', ...repo, '--state', 'open', '--search', `"${TITLE}" in:title`, '--json', 'number,title,body'])).find((issue) => issue.title === TITLE);
  const isOlder = (tested) => tested?.localeCompare(version, 'en', { numeric: true }) < 0;
  const upToDate = SYSTEMS.filter((system) => results[system] && !isOlder(results[system].version));
  const red = upToDate.filter((system) => !results[system].success);
  if (red.length === 0 && upToDate.length < SYSTEMS.length) return 'unknown';
  const versionsOn = (systems) => systems.map((system) => `${results[system].version ?? version} on ${system}`).join(', ');
  const issue = await readGitHub(findIssue, { what: 'looking for the issue', wait });
  if (red.length === 0) {
    if (issue) await writeGitHub(() => run('gh', ['issue', 'close', String(issue.number), ...repo, '--comment', `The newest Antigravity works with FLUJO: ${versionsOn(SYSTEMS)}. ${runUrl}`]), { what: 'closing the issue', wait });
    return 'works';
  }
  const state = versionsOn(red);
  const text = [
    `Google's newest Antigravity fails FLUJO's check: ${state}. People who have this version may not be able to use Antigravity in FLUJO.`,
    ...red.map((system) => [`On ${system}:`, ...failuresOf(results[system]).map((line) => `- ${line}`)].join('\n')),
    `The run with all details: ${runUrl}`,
    `Pull requests are tested with Antigravity ${checked} and are not held up. The fix must work with both versions. Then run \`node scripts/newest-antigravity.mjs raise\`, so pull requests are tested with the newest version.`,
    'This issue closes by itself once the newest version passes.',
    `<!-- newest-antigravity:${state} -->`,
  ].join('\n\n');
  if (!issue) {
    await writeGitHub(() => run('gh', ['issue', 'create', ...repo, '--title', TITLE, '--label', 'type: bug', '--body', text]), { what: 'opening the issue', done: () => Boolean(findIssue()), wait });
    return 'broken';
  }
  await writeGitHub(() => run('gh', ['issue', 'edit', String(issue.number), ...repo, '--body', text]), { what: 'updating the issue', wait });
  if (MARKER.exec(issue.body ?? '')?.[1] !== state) {
    await writeGitHub(() => run('gh', ['issue', 'comment', String(issue.number), ...repo, '--body', `It is now Antigravity ${state}. The text above is up to date.`]), { what: 'commenting on the issue', wait });
  }
  return 'broken';
}

/** What agy-checked-release.json holds for a release: Google's own SHA-256 of every download. */
export function checkedRelease({ run, version }) {
  const { tag_name: found, assets } = JSON.parse(run('gh', ['api', version ? `${RELEASES}/tags/${version}` : `${RELEASES}/latest`]));
  return { version: found, sha256: Object.fromEntries(assets.map(({ name, digest }) => [name, digest.replace(/^sha256:/, '')])) };
}

const runCommand = (command, args) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, maxBuffer: 64 * 1024 * 1024 });

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_REPOSITORY: repository, GITHUB_OUTPUT, GITHUB_SERVER_URL, GITHUB_RUN_ID, VERSION } = process.env;
  const [action, argument] = process.argv.slice(2);
  const say = (values) => {
    console.log(values);
    if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, Object.entries(values).map(([name, value]) => `${name}=${value}\n`).join(''));
  };
  if (action === 'look') {
    say(await look({ run: runCommand, repository }));
  } else if (action === 'check') {
    const { success } = await check({ file: argument, install: resolveRuntime,
      runTests: (binary) => spawnSync(process.execPath, ['scripts/run-local-jest.cjs', '--ci', '--selectProjects', 'node', '--runInBand', '--json', `--outputFile=${argument}`,
        '--runTestsByPath', '__tests__/model/antigravityCliIntegration.test.ts'], { stdio: 'inherit', env: { ...process.env, FLUJO_TEST_AGY: binary } }) });
    process.exitCode = success ? 0 : 1;
  } else if (action === 'report') {
    say({ result: await report({ run: runCommand, repository, version: VERSION, checked: JSON.parse(readFileSync(CHECKED, 'utf8')).version, results: readResults(argument),
      runUrl: `${GITHUB_SERVER_URL}/${repository}/actions/runs/${GITHUB_RUN_ID}` }) });
  } else if (action === 'raise') {
    const checked = checkedRelease({ run: runCommand, version: argument });
    writeFileSync(CHECKED, `${JSON.stringify(checked, null, 2)}\n`);
    console.log(`Pull requests are now tested with Antigravity ${checked.version}.`);
  } else {
    throw new Error('Use: node scripts/newest-antigravity.mjs look | check <file> | report <folder> | raise [version]');
  }
}
