#!/usr/bin/env node
// Version locally, land the version commit on main, start the release run and hand it to GitHub: the run verifies and
// publishes through OIDC, then tags and builds the image and installer, and the release supervisor finishes what fails.
import { execSync, spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { parseReleaseArguments, releaseUsage } from './release-arguments.mjs';
import { assertOfficialReleaseOrigin } from './release-verification.mjs';
import {
  cancelLandedPullRequestCheck, DEFERRED_EXIT_CODE, followBudget, followMoves, inFlightDecision, landVersionCommit, readInFlight, readReleaseWorkflow, RELEASE_REPOSITORY,
  resumeRelease, staleRecordReason, startReleaseRun, watchRelease,
} from './release-github.mjs';
import { proveCommit, proveMain, RED_EXIT_CODE, WAITING_EXIT_CODE } from './release-readiness.mjs';
import { readReleaseState, writeReleaseState } from './release-state.mjs';

/** npm 11 writes the lockfile the way CI checks it, whatever npm this computer has. */
const NPM = 'npx --yes npm@11.21.0';
/** How long this command tries to start the run before it leaves that to the release supervisor. */
const START_PATIENCE_MS = 15 * 60_000;

const run = (command) => execSync(command, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const show = (command) => { console.log(`\n> ${command}`); execSync(command, { stdio: 'inherit' }); };
const gh = (command, args, options = {}) => {
  if (command !== 'gh') throw new Error('Only GitHub CLI commands are accepted here.');
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 64 * 1024 * 1024, ...options });
  if (result.error || result.status !== 0) throw result.error ?? new Error(String(result.stderr || `GitHub command failed (${result.status}).`));
  return typeof result.stdout === 'string' ? result.stdout.trim() : '';
};
/** Reads checks with the workflow's own token: the release app may not read why a job failed, and its token lasts an hour. */
const readChecks = (command, args) => gh(command, args, process.env.RELEASE_CHECKS_TOKEN ? { env: { ...process.env, GH_TOKEN: process.env.RELEASE_CHECKS_TOKEN } } : {});
const git = (args) => {
  const result = spawnSync('git', args, { encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  if (result.error || result.status !== 0) throw result.error ?? new Error(String(result.stderr || `git ${args[0]} failed (${result.status}).`));
  return result.stdout.trim();
};
const SHA = /^[a-f0-9]{40}$/;
const manifestVersion = () => JSON.parse(readFileSync('package.json', 'utf8')).version;
const runUrl = (runId) => `https://github.com/${RELEASE_REPOSITORY}/actions/runs/${runId}`;
const unprovenText = 'Releasing without a proven main (--unproven). Nobody has walked the journeys through the app or installed the packages on Windows and Mac machines as they are now. Publishing still requires main\'s own check of the exact commit.';
const handedOff = 'GitHub finishes it; the release supervisor reruns failures and opens an issue if it cannot. You can close this window.';

/** Moves this checkout's main up to origin/main when it is only behind; local commits main lacks stop the release. */
function catchUpWithMain() {
  if (run('git rev-parse HEAD') === run('git rev-parse origin/main')) return;
  try { run('git merge-base --is-ancestor HEAD origin/main'); } catch {
    throw new Error('This checkout\'s main has commits that origin/main does not. Land them through a pull request, or reset main to origin/main, then release.');
  }
  show('git merge --ff-only origin/main');
}

function printReleased(identity) {
  console.log(`\nReleased FLUJO ${identity.version}: https://www.npmjs.com/package/flujo-ai/v/${identity.version}`);
  console.log(`GitHub: https://github.com/${RELEASE_REPOSITORY}/releases/tag/v${identity.version}`);
  console.log(`GHCR: ghcr.io/mario-andreschak/flujo:${identity.version}`);
}

async function main() {
  const { dryRun, bump, help, resume, unproven, watch } = parseReleaseArguments(process.argv.slice(2), process.env);
  if (help) { console.log(releaseUsage); return; }
  if (run('git rev-parse --abbrev-ref HEAD') !== 'main') throw new Error('Releases must be cut from main.');
  if (run('git status --porcelain') !== '') throw new Error('The working tree is not clean; commit or stash all changes first.');
  assertOfficialReleaseOrigin(run);

  if (dryRun) {
    show('npm run build');
    show('npm run validate:mcp-release');
    console.log(`\nDry run passed. Would version '${bump}', land its version commit on main through a pull request, start the release run and hand it to GitHub, which publishes five tested packages through OIDC before the version tag, image and installer.`);
    return;
  }
  if (spawnSync('gh', ['--version'], { shell: true, stdio: 'ignore' }).status !== 0) throw new Error('Install and authenticate GitHub CLI to run a release.');
  try { run('gh auth status'); } catch { throw new Error('GitHub CLI authentication failed; run gh auth login.'); }
  readReleaseWorkflow(gh);

  let identity;
  if (resume) {
    identity = await resumeRelease({ run: gh, runId: resume });
    if (identity.done) { printReleased(identity); return; }
    console.log(`\nRerunning the failed jobs of release run ${identity.runId} for ${identity.version}: ${runUrl(identity.runId)}`);
  } else {
    console.log('Fetching origin/main and release tags ...');
    run('git fetch origin main "+refs/tags/v*:refs/tags/v*"');
    const statePath = run('git rev-parse --git-path flujo-release.json');
    let state = readReleaseState(statePath);
    const pendingError = 'A pending release record belongs to another revision. Resolve that release before creating another version.';
    if (state && (!SHA.test(state.sha ?? '') || !/^\d+\.\d+\.\d+$/.test(state.version ?? ''))) throw new Error(pendingError);
    if (state?.landed) {
      // The version commit is on main; from here GitHub's own state says what is left.
      if (SHA.test(state.localSha ?? '') && run('git rev-parse HEAD') === state.localSha) show(`git reset --hard ${state.sha}`);
      rmSync(statePath);
      state = null;
    }
    if (state) {
      const stale = await staleRecordReason({ run: gh, state });
      if (stale) {
        console.log(`Dropping the pending release of ${state.version}: ${stale}.`);
        if (run('git rev-parse HEAD') === state.sha) show('git reset --hard origin/main');
        rmSync(statePath);
        state = null;
      }
    }
    if (state) {
      if (state.sha !== run('git rev-parse HEAD') || state.version !== manifestVersion()) throw new Error(pendingError);
      console.log(`Continuing prepared version ${state.version} without another version bump.`);
    } else {
      catchUpWithMain();
      const head = run('git rev-parse HEAD');
      const decision = inFlightDecision(await readInFlight({ run: gh, version: manifestVersion(), mainSha: head }));
      if (decision.action === 'deferred') {
        console.log(`\nNo new version was cut. ${decision.message}`);
        process.exitCode = DEFERRED_EXIT_CODE;
        return;
      }
      if (decision.message) console.log(decision.message);
      const raised = decision.action === 'continue';
      if (unproven) console.log(unprovenText);
      else {
        const asked = { run: readChecks, write: gh, continuing: process.env.RELEASE_CONTINUES === 'true' };
        const proof = await (raised ? proveCommit({ ...asked, sha: head }) : proveMain(asked));
        console.log(proof.message);
        if (proof.state !== 'proven') {
          process.exitCode = proof.state === 'red' ? RED_EXIT_CODE : WAITING_EXIT_CODE;
          if (raised) console.log(`Version ${manifestVersion()} is on main already; the release supervisor starts its release once a full check has passed.`);
          else if (process.env.GITHUB_ACTIONS !== 'true') console.log(`To let GitHub wait and cut it by itself: gh workflow run release-cadence.yml --repo ${RELEASE_REPOSITORY} -f bump=${bump === 'patch' ? 'patch' : 'minor'}`);
          return;
        }
      }
      if (raised) {
        state = { sha: head, version: manifestVersion(), landed: true };
      } else {
        if (!unproven) {
          run('git fetch origin main "+refs/tags/v*:refs/tags/v*"');
          catchUpWithMain();
        }
        show('npm run build:mcp');
        show(`${NPM} version ${bump} --no-git-tag-version`);
        const version = manifestVersion();
        if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid synchronized release version.');
        show('git add -u -- src README.md githubpages/index.html mcp-servers package.json package-lock.json');
        show(`git commit -m "Bump version to ${version}"`);
        state = { sha: run('git rev-parse HEAD'), version };
        writeReleaseState(statePath, state, { createOnly: true });
      }
    }
    let landedFrom = null;
    if (!state.landed) {
      // main accepts changes only through pull requests; release the exact main commit that carries this version change.
      const merged = await landVersionCommit({ git, gh: (args) => gh('gh', args), version: state.version,
        localSha: state.sha, baseSha: git(['rev-parse', `${state.sha}^`]) });
      landedFrom = state.sha;
      state = { sha: merged, version: state.version, localSha: state.sha, landed: true };
      writeReleaseState(statePath, state);
      show(`git reset --hard ${merged}`);
    }
    // Called only after the release run was asked for, so nothing waits for it.
    const stopOwnCheck = async () => {
      if (landedFrom) await cancelLandedPullRequestCheck({ gh: (args) => gh('gh', args), version: state.version, localSha: landedFrom });
    };
    // A merge landing as the run starts moves the release to main's new head, within followDecision's rules (#1616).
    const moves = followMoves({ version: state.version, budget: () => followBudget({ run: gh }) });
    try {
      identity = await startReleaseRun({ run: gh, identity: { sha: state.sha, version: state.version }, unproven, readMainFirst: true, spendMove: moves.spend,
        deadline: Date.now() + START_PATIENCE_MS });
    } catch (error) {
      rmSync(statePath, { force: true });
      console.log(`\nVersion ${state.version} is on main, but this command could not start its release run: ${error.message}`
        + '\nThe release supervisor starts it on GitHub within about half an hour; nothing more is needed here. You can close this window.');
      await stopOwnCheck();
      return;
    }
    rmSync(statePath, { force: true });
    console.log(`\nRelease run ${identity.runId} for ${identity.version} started at ${identity.sha}: ${runUrl(identity.runId)}`);
    await stopOwnCheck();
  }
  if (!watch) {
    console.log(handedOff);
    return;
  }
  printReleased(await watchRelease({ run: gh, identity, afterAttempt: identity.rerunOf ?? 0 }));
}

main().catch((error) => { console.error(`\nRelease aborted: ${error.message}`); process.exitCode = 1; });
