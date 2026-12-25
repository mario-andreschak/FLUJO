#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { attemptFailures as readAttemptFailures, attemptJobs as readAttemptJobs, cancelledByPerson, failedBefore, failedBeforeText, failedJobNames, failedJobsText, GitHubLoginError, machineRetryAt,
  onlyLackedMachine, onlyReports, readGitHub, reasonOf, rerunFailedJobs, stoppedByGitHub, triesUsedUp } from './github-run-watch.mjs';
import { ATTENTION_LABEL, BOOKKEEPING_JOBS, jobStarted, jobStartedWriting, packagesOnNpm, PROOF_JOB, QUIET_ATTEMPTS, RELEASE_REPOSITORY, RELEASE_WORKFLOW } from './release-github.mjs';
import { readAttemptFailure, rerunCanHelp } from './release-failure.mjs';
import { releaseHold } from './release-hold.mjs';
import { failedText, readFullCheck } from './release-readiness.mjs';
import { childRunToFollow, releaseTagCommit, runReleaseCommand, TAG_REFUSED, tagCommand, tagWasRefused } from './npm-release.mjs';
import { PUBLIC_PACKAGES } from './release-packages.mjs';

export { ATTENTION_LABEL, QUIET_ATTEMPTS };
export const EVIDENCE_RED_LABEL = 'release-evidence-red';
export const FLAKY_LABEL = 'release-flaky';
export const OWNER = 'mario-andreschak';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/**
 * A failed release run is rerun at most once, and only when its failed jobs show a passing glitch (the runner or the
 * network); a real failure fails the same way again, so it gets an issue at once instead of hours of reruns (#1823).
 * This and the two limits below count only attempts in which something ran and failed. One in which GitHub only had no
 * machine free is rerun after a pause (machineRetryAt), as long as GitHub allows reruns of the run at all.
 */
export const RELEASE_RERUNS = 1;
/** GitHub allows 50 attempts per run, and the tested files of a release run last 30 days. */
export const MAX_RUN_ATTEMPTS = 50;
export const RERUN_WINDOW_MS = 29 * DAY;
export const START_GRACE_MS = 15 * MINUTE;
export const FOLLOW_UP_GRACE_MS = 10 * MINUTE;
export const RELEASE_PR_GRACE_MS = HOUR;
/** A release whose run passed normally has its image, installer and full checks within this time. */
export const COMPLETE_WITHIN_MS = 6 * HOUR;
/** One tick stops waiting for reruns to show after this, well inside the job's 15 minutes; the next tick reads afresh. */
export const TICK_WAIT_MS = 8 * MINUTE;
/**
 * While a release is in flight, every run starts the next one itself after at most this long, sooner when a pause
 * ends earlier. GitHub runs the schedule hours late or not at all, so it is only a backup.
 */
export const WAKE_MS = 15 * MINUTE;
/**
 * A step further away than this keeps no chain of supervisor runs going: a wait for a machine at GitHub can last weeks, and
 * a look every 15 minutes would hold a machine of its own all that time. The schedule, a push to main while the release
 * issue is open, or a release workflow that ends then starts the next look (docs/release-supervisor.md).
 */
export const FAR_STEP_MS = HOUR;
const WAKE_FLOOR_MS = MINUTE;
export const SUPERVISOR_WORKFLOW = 'release-supervisor.yml';
export const SUPERVISOR_TITLE = 'Release supervisor';
export const SUPERVISOR_FAILS_TITLE = 'Release supervisor fails';
/** The job of a supervisor run that starts the next one; it runs only while a release is in flight. */
export const NEXT_RUN_JOB = 'Start the next supervisor run';
/** Main's verify starts the supervisor again, and opens an issue, when no supervisor run ended for this long while a release was in flight. */
export const SUPERVISOR_SILENT_MS = 45 * MINUTE;
const LABELS = Object.freeze({
  [ATTENTION_LABEL]: ['B60205', 'A release the supervisor could not finish by itself'],
  [EVIDENCE_RED_LABEL]: ['D93F0B', 'Release evidence is red after its rerun'],
  [FLAKY_LABEL]: ['FBCA04', 'Checks that needed a rerun to go green during a release'],
});
export const RECENT_TAG_MS = 3 * DAY;
/**
 * An older tag is watched this long after its release run passed (or its commit, while no passed run is listed): well past
 * COMPLETE_WITHIN_MS, so one still unfinished by then has an issue, which keeps it watched.
 */
export const OLDER_TAG_MS = DAY;
/** How often a full check may fail on a passing glitch before it is reported. One that failed for a real reason is not rerun at all. */
export const FULL_CHECK_ATTEMPTS = 3;
export const EVIDENCE_ATTEMPTS = 2;
/**
 * While a release waits for a full check of main, a new one is started this long after the last one began, unless that one
 * failed on main's newest commit. A full check takes about an hour of half of GitHub's machines, and on a red main every
 * merge would start another one.
 */
export const FULL_CHECK_PAUSE_MS = 2 * HOUR;
export const MIN_CALLS_LEFT = 200;
export const FULL_CHECKS = Object.freeze(['verify-full.yml', 'scorecard-source.yml']);
/** Builds the desktop apps on the tag. A release never waits for it, and its own last job reports what failed in it. */
export const DESKTOP_WORKFLOW = 'desktop-app.yml';
/** Its job that waits for the GitHub release. */
export const ATTACHES_APPS = 'Keep the download links working';
export const RELEASE_ASSETS = Object.freeze(['source-lock.sbom.cdx.json', 'release-evidence.json', 'SHA256SUMS']);
const ACTIVE = ['queued', 'in_progress', 'waiting', 'pending', 'requested'];
/** A run waiting behind another in its concurrency group; the next run to join the group cancels it. */
const IN_LINE = 'pending';
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const RELEASE_TITLE = /^Release FLUJO ((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)) at ([a-f0-9]{40})$/;
const ATTENTION_TITLE = /^Release ((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)) needs attention$/;

const isActive = (run) => ACTIVE.includes(run?.status);
const failed = (run) => run?.status === 'completed' && run.conclusion !== 'success';
const green = (run) => run?.status === 'completed' && run.conclusion === 'success';
const runUrl = (id) => `https://github.com/${RELEASE_REPOSITORY}/actions/runs/${id}`;
const compareVersions = (a, b) => {
  const [x, y] = [a, b].map((version) => version.split('.').map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};
const hashOf = (lines) => createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 12);
const canRerun = (run, now) => run.attempt < MAX_RUN_ATTEMPTS && now - run.createdAt < RERUN_WINDOW_MS;
/** Whether the run failed that many times. Only a run that needed looking at carries the answer; else its attempt number is it. */
const outOfTries = (run, tries) => run.triesUsedUp ?? run.attempt >= tries;
const lacksMachine = (run) => Boolean(run?.lackedMachine?.length);
const retryAt = (run) => machineRetryAt({ createdAt: run.createdAt, endedAt: run.completedAt });
/** What a release issue says about a run that waits for a machine at GitHub, with the waiting jobs that really failed before. */
const machineNote = (name, run, now) => [
  `GitHub had no machine free for ${run.lackedMachine.join(', ')} of ${name} on attempt ${isActive(run) ? run.attempt - 1 : run.attempt}, so nothing ran there and no FLUJO code failed in that attempt.`,
  ...(run.failedBefore?.length ? [failedBeforeText(run.failedBefore)] : []),
  isActive(run) ? `Attempt ${run.attempt} is trying again now.`
    : now < retryAt(run) ? `Attempt ${run.attempt + 1} starts after ${new Date(retryAt(run)).toISOString().slice(0, 16).replace('T', ' ')} UTC.` : `Attempt ${run.attempt + 1} is trying again now.`,
].join(' ');
/** The next step for a run that only lacked a machine: its failed jobs run again once the pause is over. */
const askForMachine = (run, { version, name, now, joinsQueue }) => {
  const why = `GitHub had no machine free for ${run.lackedMachine.join(', ')} of ${name} on attempt ${run.attempt}, so no FLUJO code failed there`;
  return now < retryAt(run)
    ? { kind: 'wait', version, dueAt: retryAt(run), why: `${why}; attempt ${run.attempt + 1} is due at ${new Date(retryAt(run)).toISOString()}` }
    : { kind: 'rerun', runId: run.id, attempt: run.attempt, version, why: `${why}; asking again`, ...(joinsQueue ? { joinsQueue } : {}) };
};
const minutes = (ms) => `${Math.max(1, Math.round(ms / MINUTE))} min`;

/**
 * The next steps for one version, from GitHub's own state alone, so running it again is always safe.
 * `v` is what readVersionFacts returns; every rule is in docs/release-supervisor.md.
 */
export function planVersion(v, { now, mainSha, mainVersion, fullCheck = null, complete = null }) {
  const actions = [];
  const problems = [];
  const notes = [];
  const say = (why, dueAt) => actions.push({ kind: 'wait', version: v.version, why, ...(dueAt ? { dueAt } : {}) });
  const runs = [...(v.runs ?? [])].sort((a, b) => b.id - a.id);
  const everWrote = runs.some((run) => run.wrote);
  const active = runs.filter(isActive);
  for (const extra of active.slice(0, -1).filter((run) => !run.started)) {
    actions.push({ kind: 'cancel', runId: extra.id, version: v.version, why: `run ${extra.id} is a second run for ${v.version} that has not started a job` });
  }
  const owner = releaseOwner(runs);
  const raced = owner && failed(owner) && owner.titleSha !== owner.sha && !everWrote;
  if (supersededBy(v, complete)) return planSuperseded(actions, v, owner, complete);

  if (v.releasePr && now - v.releasePr.createdAt >= RELEASE_PR_GRACE_MS) {
    problems.push(`The release pull request #${v.releasePr.number} has been open for more than an hour (since ${new Date(v.releasePr.createdAt).toISOString()}); it merges the version commit before the release can start.`);
  }
  if (!v.tag && v.npm === 0 && !everWrote && v.newerTag) {
    if (v.issue) actions.push({ kind: 'close-issue', version: v.version, issue: v.issue.number, comment: `Superseded by ${v.newerTag}: nothing of ${v.version} reached npm, so there is nothing left to finish.` });
    return actions;
  }
  if (!v.tag && v.npm === 0 && !everWrote && VERSION.test(mainVersion ?? '') && compareVersions(mainVersion, v.version) > 0 && !isActive(owner)) {
    if (v.issue) {
      actions.push({ kind: 'close-issue', version: v.version, issue: v.issue.number,
        comment: `Left unfinished: main moved on to ${mainVersion}, and nothing of ${v.version} reached npm, so it is no longer rerun.` });
    }
    return actions;
  }

  if (!owner || raced) {
    const because = raced ? `run ${owner.id} started at ${owner.sha.slice(0, 8)} instead of ${owner.titleSha.slice(0, 8)}, so it released nothing` : `no release run exists for ${v.version}`;
    if (v.tag || v.npm > 0 || mainVersion !== v.version) {
      if (!v.tag && v.npm > 0) problems.push(`npm holds part of ${v.version}, but no release run that wrote it was found.`);
    } else if (raced || v.bumpAgeMs === null || v.bumpAgeMs >= START_GRACE_MS) {
      planStart(actions, problems, v, `${because}; the version commit is on main`, { now, mainSha, fullCheck });
    } else {
      say(`the version commit landed ${minutes(v.bumpAgeMs)} ago; the release command may still start the run`, now + START_GRACE_MS - v.bumpAgeMs);
    }
    return withIssue(actions, v, problems, notes);
  }

  if (isActive(owner)) {
    say(`run ${owner.id} is ${owner.status} (attempt ${owner.attempt})`);
    return withIssue(actions, v, problems, notes);
  }

  if (failed(owner)) {
    planFailedRun(actions, problems, notes, v, owner, { now, mainSha, mainVersion, fullCheck, everWrote, runs });
    return withIssue(actions, v, problems, notes);
  }

  planReleased(actions, problems, notes, v, owner, now);
  return withIssue(actions, v, problems, notes, owner);
}

/**
 * Starts the release of main's newest commit once a full check has proved it, which the release run demands too. Until
 * then it waits, starts the full check that is missing, or says what is red.
 */
function planStart(actions, problems, v, why, { now, mainSha, fullCheck }) {
  if (fullCheck?.state === 'green') {
    actions.push({ kind: 'dispatch-release', joinsQueue: true, version: v.version, sha: mainSha, why });
    return;
  }
  const waits = (what, dueAt) => actions.push({ kind: 'wait', version: v.version, why: `${why}, but it waits for a full check of main: ${what}`, ...(dueAt ? { dueAt } : {}) });
  if (!fullCheck) return waits('its state was not read');
  if (fullCheck.state === 'red' && !fullCheck.going) {
    problems.push(`Main is red, so ${v.version} is not released yet. ${failedText('The full check', fullCheck)} Fix it on main. The supervisor then has main's newest commit checked in full and releases ${v.version} from it by itself.`);
    if (fullCheck.run.head_sha === mainSha) return;
  } else if (Math.max(v.bumpAgeMs ?? 0, ...v.runs.map((run) => now - run.createdAt)) >= COMPLETE_WITHIN_MS) {
    problems.push(`${v.version} has been on main for more than ${COMPLETE_WITHIN_MS / HOUR} hours, and no full check has proved main since. The supervisor keeps starting one and releases ${v.version} once it has passed.`);
  }
  if (fullCheck.going) return waits(`${fullCheck.going.html_url} is going`);
  const dueAt = fullCheck.ended ? Date.parse(fullCheck.ended.created_at) + FULL_CHECK_PAUSE_MS : now;
  if (now < dueAt) return waits(`the next one starts at ${new Date(dueAt).toISOString()}`, dueAt);
  actions.push({ kind: 'dispatch', workflow: 'verify-full.yml', ref: 'main', version: v.version, why: `${why}, but no full check has proved main in the last day` });
  waits('it is being started');
}

function planFailedRun(actions, problems, notes, v, owner, { now, mainSha, mainVersion, fullCheck, everWrote, runs }) {
  const failedJobs = owner.failedJobs?.length ? ` (${owner.failedJobs.join(', ')})` : '';
  const what = `Release run ${owner.id} ended ${owner.conclusion} after ${owner.attempt} attempt${owner.attempt === 1 ? '' : 's'}${failedJobs}: ${runUrl(owner.id)}`;
  if (owner.stoppedByPerson) {
    problems.push(`${what}. It was cancelled, not stopped by a time limit, so it is not restarted. Rerun its failed jobs by hand to go on.`);
    return;
  }
  // A rerun would be refused the same way; once a person made the tag, the rerun below finishes from it (#1683).
  if (owner.tagRefused && !v.tag) {
    problems.push(`${what}. ${TAG_REFUSED} v${v.version}: GitHub lets the built-in token create a tag only while its workflow files match main's, and main's changed during the release. Run this once with your gh login (it has the workflow scope); the supervisor then finishes the release by itself: \`${tagCommand(v.version, owner.sha)}\``);
    return;
  }
  const rerunnable = canRerun(owner, now);
  if (owner.queueCancelled && rerunnable) {
    actions.push({ kind: 'rerun', joinsQueue: true, runId: owner.id, attempt: owner.attempt, version: v.version,
      why: `GitHub's queue cancelled attempt ${owner.attempt} of run ${owner.id} before it started a job, so attempt ${owner.attempt - 1}'s failed jobs run again` });
    return;
  }
  if (lacksMachine(owner) && rerunnable) {
    const name = `release run ${owner.id}`;
    actions.push(askForMachine(owner, { version: v.version, name, now, joinsQueue: true }));
    if ((v.issue && !v.issue.closed) || now - owner.createdAt >= COMPLETE_WITHIN_MS) {
      problems.push(`Release run ${owner.id} is not done yet: ${runUrl(owner.id)}`);
      notes.push(machineNote(name, owner, now));
    }
    return;
  }
  const spent = outOfTries(owner, RELEASE_RERUNS + 1);
  const glitchRerun = rerunnable && !spent && owner.failure?.glitch === true;
  const movable = !glitchRerun && !everWrote && v.npm === 0 && mainVersion === v.version && v.mainContainsOwner;
  if (movable && mainSha !== owner.sha && !runs.some((run) => run.sha === mainSha || run.titleSha === mainSha)) {
    planStart(actions, problems, v, `run ${owner.id} failed and nothing of ${v.version} was ever published, so the release moves to main's ${mainSha.slice(0, 8)}, which may carry a fix`, { now, mainSha, fullCheck });
    return;
  }
  // The run only refused a commit nobody had checked in full, so nothing is wrong with it once such a check has passed.
  const unproven = movable && mainSha === owner.sha && owner.failedJobs?.length === 1 && owner.failedJobs[0] === PROOF_JOB;
  if (unproven && fullCheck?.state === 'green' && Date.parse(fullCheck.run.updated_at) > owner.completedAt && rerunnable) {
    actions.push({ kind: 'rerun', joinsQueue: true, runId: owner.id, attempt: owner.attempt, version: v.version,
      why: `run ${owner.id} stopped because no full check had proved ${mainSha.slice(0, 8)}; now one has: ${fullCheck.run.html_url}` });
    return;
  }
  if (unproven && fullCheck?.state !== 'green') {
    planStart(actions, problems, v, `run ${owner.id} stopped because no full check had proved ${mainSha.slice(0, 8)}`, { now, mainSha, fullCheck });
    return;
  }
  if (glitchRerun) {
    actions.push({ kind: 'rerun', joinsQueue: true, runId: owner.id, attempt: owner.attempt, version: v.version,
      why: `${what.split(':')[0]} on a passing glitch (${owner.failure.summary}); rerunning its failed jobs once` });
    return;
  }
  if (rerunnable) {
    const red = owner.failure?.summary ?? 'its failed jobs could not be read';
    const why = spent ? `It was already rerun ${RELEASE_RERUNS === 1 ? 'once' : `${RELEASE_RERUNS} times`} and failed again: ${red}`
      : owner.failure?.undecided ? `Why it failed could not be read, and nothing is rerun on a guess; the supervisor reads it again on its next run: ${red}`
        : `It failed for a real reason, so a rerun would fail the same way: ${red}`;
    problems.push(`${what}. ${why}. It is not rerun: fix the cause on main, and the supervisor starts ${v.version} again at main's next commit, or rerun its failed jobs by hand.`);
    return;
  }
  problems.push(`${what}. It cannot be rerun any more (GitHub allows ${MAX_RUN_ATTEMPTS} attempts within 30 days), so a person must decide how to finish ${v.version}.`);
}

function planReleased(actions, problems, notes, v, owner, now) {
  const since = now - owner.completedAt;
  const missing = missingPieces(v, owner);
  if (missing.length > 0 && since >= COMPLETE_WITHIN_MS) {
    problems.push(`Release run ${owner.id} passed more than ${COMPLETE_WITHIN_MS / HOUR} hours ago, but these are still not done: ${missing.join(', ')}.`);
  } else if (missing.length > 0 && v.issue && !v.issue.closed) {
    problems.push(`Release run ${owner.id} passed; still waiting for: ${missing.join(', ')}.`);
  }
  for (const [kind, workflow] of [['evidence', 'release-evidence.yml'], ['sweeps', 'release-sweep.yml']]) {
    const ran = (v[kind] ?? []).some((run) => run.ran && run.createdAt >= owner.completedAt);
    if (!ran && since >= FOLLOW_UP_GRACE_MS) {
      actions.push({ kind: 'dispatch', workflow, version: v.version, why: `release run ${owner.id} succeeded but no ${workflow} run for ${v.version} ran after it` });
    }
  }
  const evidence = (v.evidence ?? []).filter((run) => run.ran).sort((a, b) => b.createdAt - a.createdAt)[0];
  for (const workflow of FULL_CHECKS) {
    const check = v.fullChecks?.[workflow];
    const rerunnable = failed(check) && !check.stoppedByPerson && canRerun(check, now);
    if (lacksMachine(check) && (rerunnable || isActive(check))) notes.push(machineNote(workflow, check, now));
    if (rerunnable && lacksMachine(check)) {
      actions.push(askForMachine(check, { version: v.version, name: workflow, now }));
    } else if (rerunnable && rerunCanHelp(check.failure) && !outOfTries(check, FULL_CHECK_ATTEMPTS)) {
      actions.push({ kind: 'rerun', runId: check.id, attempt: check.attempt, version: v.version, why: `${workflow} on v${v.version} ended ${check.conclusion} on attempt ${check.attempt} without a real failure (${check.failure.summary})` });
    } else if (failed(check)) {
      problems.push(failedCheckText(workflow, v.version, check, now));
    } else if (green(check) && check.attempt > 1 && evidence && evidence.createdAt < check.completedAt && !isActive(evidence)) {
      actions.push({ kind: 'dispatch', workflow: 'release-evidence.yml', version: v.version, why: `${workflow} turned green on attempt ${check.attempt}, after the last evidence run` });
    }
  }
  if (waitsForMachine(evidence, now)) {
    actions.push(askForMachine(evidence, { version: v.version, name: 'the release evidence', now }));
  } else if (failed(evidence) && !outOfTries(evidence, EVIDENCE_ATTEMPTS)) {
    actions.push({ kind: 'rerun', runId: evidence.id, attempt: evidence.attempt, version: v.version, why: `release evidence for ${v.version} ended ${evidence.conclusion} on attempt ${evidence.attempt}` });
  }
  const sweep = [...(v.sweeps ?? [])].filter((run) => run.ran).sort((a, b) => b.createdAt - a.createdAt)[0];
  if (waitsForMachine(sweep, now)) actions.push(askForMachine(sweep, { version: v.version, name: 'the release sweep', now }));
  planDesktopApp(actions, v, since, now);
}

/** The apps are started with the tag and attached once the installer run created the release; both can go wrong without the release knowing. */
function planDesktopApp(actions, v, since, now) {
  const app = v.desktopApp;
  if (app === null && since >= FOLLOW_UP_GRACE_MS && since < COMPLETE_WITHIN_MS) {
    actions.push({ kind: 'dispatch', workflow: DESKTOP_WORKFLOW, ref: `v${v.version}`, version: v.version, why: `no desktop app build was started for ${v.version}` });
  } else if (waitsForMachine(app, now)) {
    actions.push(askForMachine(app, { version: v.version, name: 'the desktop app build', now }));
  } else if (failed(app) && !app.stoppedByPerson && canRerun(app, now) && green(v.children?.installer) && app.failedAt?.[ATTACHES_APPS] < v.children.installer.completedAt) {
    actions.push({ kind: 'rerun', runId: app.id, attempt: app.attempt, version: v.version, why: `the desktop apps of ${v.version} stopped waiting before its installer run had passed; now they can be attached` });
  }
}
const waitsForMachine = (run, now) => failed(run) && lacksMachine(run) && !run.stoppedByPerson && canRerun(run, now);

/** What the release issue says about a full check that is not rerun any more, with the jobs that are red. */
function failedCheckText(workflow, version, check, now) {
  const red = check.failedNow?.length ? ` ${failedJobsText({ failed: check.failedNow, neverStarted: check.neverStarted })}` : '';
  const stopped = check.stoppedByPerson ? ' A person cancelled it, so it is not rerun. Rerun its failed jobs by hand to go on.' : '';
  const why = check.stoppedByPerson || lacksMachine(check) ? '' : whyNotRerun(check);
  const uncounted = rerunCanHelp(check.failure) && check.attempt > FULL_CHECK_ATTEMPTS ? ' Attempts in which GitHub only had no machine free are not counted as tries.' : '';
  const over = !canRerun(check, now) ? ` It cannot be rerun any more (GitHub allows ${MAX_RUN_ATTEMPTS} attempts within 30 days); start it afresh with \`gh workflow run ${workflow} --repo ${RELEASE_REPOSITORY} --ref v${version}\`.` : '';
  return `${workflow} on v${version} ended ${check.conclusion} after ${check.attempt} attempt${check.attempt === 1 ? '' : 's'}: ${runUrl(check.id)}.${red}${stopped}${why}${uncounted}${over}`;
}
/** A tag always runs its own code, so only a check that met a passing glitch can pass later. */
function whyNotRerun(check) {
  const { failure } = check;
  if (rerunCanHelp(failure)) return `${outOfTries(check, FULL_CHECK_ATTEMPTS) ? ` It failed ${FULL_CHECK_ATTEMPTS} times, so it is not rerun again` : ' The last try only met passing trouble'}: ${failure.summary}.`;
  if (!failure || failure.undecided) return ` Why it failed could not be read, and nothing is rerun on a guess; the supervisor reads it again on its next run: ${failure?.summary ?? 'its failed jobs could not be read'}.`;
  return ` It is not rerun: it failed for a real reason, and the tag runs the same code again, so only a newer version with the fix can pass (rerun its failed jobs by hand only if you know it was a race): ${failure.summary}.`;
}

/** What a release whose run passed still lacks: the tag, the installer and image runs, the release files and the full checks. */
function missingPieces(v, owner) {
  return [
    ...(v.tag === owner.sha ? [] : [`the tag v${v.version}`]),
    ...(green(v.children?.installer) ? [] : ['the installer run']),
    ...(green(v.children?.image) ? [] : ['the image run']),
    ...RELEASE_ASSETS.filter((name) => !v.assets?.includes(name)),
    ...FULL_CHECKS.filter((workflow) => !green(v.fullChecks?.[workflow])),
  ];
}
const releaseDone = (v, owner) => missingPieces(v, owner).length === 0;
const newestEvidence = (v) => (v.evidence ?? []).filter((run) => run.ran && run.status === 'completed').sort((a, b) => b.createdAt - a.createdAt)[0];

/**
 * Every piece of the release is green, its release evidence included. Evidence that passed once after the release run
 * counts, so a later evidence run that fails does not bring back the older versions this one superseded.
 */
const passedEvidence = (v, owner) => (v.evidence ?? []).filter((run) => run.ran && green(run) && run.createdAt >= owner.completedAt)
  .sort((a, b) => b.createdAt - a.createdAt)[0];
function isComplete(v) {
  const owner = releaseOwner(v.runs ?? []);
  return green(owner) && releaseDone(v, owner) && Boolean(passedEvidence(v, owner));
}

/** The newest watched version that is complete; it supersedes every older published version that is not. */
export const newestComplete = (versions) => [...versions].filter(isComplete).sort((a, b) => compareVersions(b.version, a.version))[0] ?? null;

/**
 * A tag runs its own code for ever, so an older release's check that failed on a bug fixed later can never pass. Once a
 * newer version is complete, an older published version that is not is left as it is.
 */
const supersededBy = (v, complete) => Boolean(complete) && compareVersions(complete.version, v.version) > 0 && Boolean(v.tag)
  && !isActive(releaseOwner(v.runs ?? [])) && !isComplete(v);

function planSuperseded(actions, v, owner, complete) {
  if (v.issue) {
    const completeOwner = releaseOwner(complete.runs);
    const proof = [completeOwner, ...FULL_CHECKS.map((workflow) => complete.fullChecks?.[workflow]), passedEvidence(complete, completeOwner)]
      .map((run) => `- ${run.label ?? `Run ${run.id}`}: ${runUrl(run.id)}`);
    actions.push({ kind: 'close-issue', version: v.version, issue: v.issue.number,
      comment: `Superseded by ${complete.version}, which is complete: npm, its tag, image, installer, signed inventory, full checks and release evidence are green. `
        + `${v.version}'s checks are no longer rerun: a tag always runs its own code, so a check that failed on a bug fixed later cannot pass.\n\n${proof.join('\n')}` });
  }
  const note = flakyNote(v, owner);
  if (note) actions.push(note);
  return actions;
}

/**
 * Checks of the version that went green only on a rerun: one note each, because a rerun may hide a real race. A run
 * whose only trouble was that GitHub had no machine free ran no FLUJO code, so it is listed apart and never as a race.
 */
function flakyNote(v, owner) {
  if (v.flakyNoted || !green(owner)) return null;
  const reruns = [owner, v.children?.installer, v.children?.image, ...FULL_CHECKS.map((workflow) => v.fullChecks?.[workflow])]
    .filter((run) => green(run) && run.attempt > 1);
  if (reruns.length === 0) return null;
  const name = (run) => `${run.label ?? `Run ${run.id}`} needed ${run.attempt} attempts`;
  const noMachine = (run) => (run.noMachine?.length ? `GitHub had no machine free for ${run.noMachine.join(', ')}` : '');
  const onlyWaited = (run) => run.noMachine?.length > 0 && !run.earlierFailures?.length;
  return { kind: 'flaky-note', version: v.version,
    lines: reruns.filter((run) => !onlyWaited(run)).map((run) => `${name(run)}`
      + `${run.earlierFailures?.length ? ` (failed before: ${run.earlierFailures.join(', ')}${run.noMachine?.length ? `; besides, ${noMachine(run)}` : ''})` : ''}: ${runUrl(run.id)}`),
    noMachine: reruns.filter(onlyWaited).map((run) => `${name(run)}: ${noMachine(run)}: ${runUrl(run.id)}`) };
}

/** The text of a flaky note: possible races first, then the jobs that never got a machine, which are not races. */
export function flakyNoteText({ version, lines = [], noMachine = [] }) {
  const parts = [`Release ${version} needed reruns to go green.`];
  if (lines.length > 0) parts.push(`A check that fails once and passes on a rerun may hide a real race:\n\n${lines.map((line) => `- ${line}`).join('\n')}`);
  if (noMachine.length > 0) {
    parts.push(`Not a race: GitHub had no machine free. These jobs waited for a machine until GitHub gave up, so they never started and no FLUJO code ran in them. `
      + `Running them again was the fix:\n\n${noMachine.map((line) => `- ${line}`).join('\n')}`);
  }
  return `${parts.join('\n\n')}\n\n<!-- release-flaky:${version} -->`;
}

/**
 * The run that wrote to npm, else the newest run that did something. A run cancelled before it started a job did nothing,
 * whoever cancelled it: the supervisor, or GitHub's queue when a third run arrived. With only such runs there is no run.
 */
export function releaseOwner(runs) {
  const sorted = [...runs].sort((a, b) => b.id - a.id);
  const didNothing = (run) => run.conclusion === 'cancelled' && !lacksMachine(run) && (!run.started || (run.queueCancelled && run.attempt === 1));
  return sorted.find((run) => run.wrote) ?? sorted.find((run) => !didNothing(run));
}

/** `notes` say what goes on by itself. They are kept up to date in the issue, but a change of them alone sends no comment. */
function withIssue(actions, v, problems, notes, owner) {
  if (problems.length > 0) {
    actions.push({ kind: 'issue', version: v.version, problems, hash: hashOf(problems), notes, notesHash: notes.length > 0 ? hashOf(notes) : null, why: problems[0] });
  } else if (owner && releaseDone(v, owner)) {
    if (v.issue) {
      actions.push({ kind: 'close-issue', version: v.version, issue: v.issue.number,
        comment: `Release ${v.version} is complete: npm, the tag v${v.version}, the image, the installer, the signed inventory and the full checks are green.` });
    }
    const note = flakyNote(v, owner);
    if (note) actions.push(note);
  }
  return actions;
}

/** Every version the supervisor looks after, and what to do about the newest red release evidence. */
export function planRelease(facts) {
  if (facts.hold?.held) return [{ kind: 'wait', why: facts.hold.reason }];
  if (facts.publishing) {
    return [{ kind: 'wait', why: `release run ${facts.publishing} is going (${runUrl(facts.publishing)}); it starts the supervisor when it ends, so this tick does nothing` }];
  }
  if (facts.callsLeft !== undefined && facts.callsLeft < MIN_CALLS_LEFT) {
    return [{ kind: 'wait', why: `only ${facts.callsLeft} GitHub calls are left until the limit resets; this tick does nothing` }];
  }
  // GitHub keeps one release run waiting per group and cancels it when the next one joins, so one joins per tick, and none
  // while another waits; the rest wait for the next tick.
  let queueTaken = Boolean(facts.releaseQueued);
  const complete = newestComplete(facts.versions);
  const actions = facts.versions.flatMap((v) => planVersion(v, { ...facts, complete })
    .filter((action) => !(action.kind === 'close-issue' && v.issue?.closed && action.issue === v.issue.number))).map((action) => {
    if (!action.joinsQueue) return action;
    if (!queueTaken) { queueTaken = true; return action; }
    return { kind: 'wait', version: action.version, why: `another release run ${facts.releaseQueued ? 'waits in' : 'joins'} GitHub's queue, which this one would cancel; next tick: ${action.why}` };
  });
  const superseded = facts.versions.filter((v) => supersededBy(v, complete));
  const evidence = facts.versions.filter((v) => !superseded.includes(v))
    .flatMap((v) => (v.evidence ?? []).filter((run) => run.ran && run.status === 'completed').map((run) => ({ ...run, version: v.version })))
    .sort((a, b) => b.createdAt - a.createdAt)[0];
  if (failed(evidence) && !waitsForMachine(evidence, facts.now) && outOfTries(evidence, EVIDENCE_ATTEMPTS)) {
    actions.push({ kind: 'evidence-red', version: evidence.version, runId: evidence.id, why: `release evidence for ${evidence.version} is still red after ${evidence.attempt} attempts` });
  } else if (green(evidence) && facts.evidenceRedIssue) {
    const red = superseded.filter((v) => failed(newestEvidence(v))).map((v) => v.version);
    const older = red.length > 0 ? ` It supersedes the red evidence of ${red.join(', ')}.` : '';
    actions.push({ kind: 'close-issue', issue: facts.evidenceRedIssue, comment: `Release evidence for ${evidence.version} passed: ${runUrl(evidence.id)}.${older}` });
  }
  return actions;
}

// Starting evidence or a sweep is left out: a passed release counts below, and only for its first 6 hours.
const STEPS = ['wait', 'rerun', 'dispatch-release', 'cancel'];

/**
 * A failed full check that is settled: a person stopped it, or it was read and nothing reruns it. The tag runs the same
 * code for ever, so only a newer version turns the release green, and that one starts the supervisor itself. One whose log
 * could not be read yet is read again.
 */
const staysRed = (check) => failed(check) && Boolean(check.stoppedByPerson || (check.failure && !check.failure.undecided));

/**
 * How long until the next run should start, or null when no release waits on the supervisor: then a workflow that ends,
 * a push to main, the schedule or a person starts it. A version only a person or a newer version can move on (its issue
 * says why) does not count, and neither does a step that is more than FAR_STEP_MS away. A hold ends with its issue, and
 * release-hold-lifted.yml starts the supervisor then.
 */
export function nextWake(facts, actions) {
  if (facts.publishing || facts.hold?.held) return null;
  const due = actions.filter((action) => action.dueAt).map((action) => action.dueAt);
  let inFlight = actions.some((action) => STEPS.includes(action.kind) && !(action.dueAt - facts.now > FAR_STEP_MS));
  const complete = newestComplete(facts.versions ?? []);
  for (const v of facts.versions ?? []) {
    const owner = releaseOwner(v.runs ?? []);
    if (!green(owner) || supersededBy(v, complete)) continue;
    const running = [v.children?.installer, v.children?.image, v.desktopApp, ...FULL_CHECKS.map((workflow) => v.fullChecks?.[workflow]), ...(v.evidence ?? []), ...(v.sweeps ?? [])].some(isActive);
    const recent = facts.now - owner.completedAt < COMPLETE_WITHIN_MS;
    const followUps = recent && ['evidence', 'sweeps'].some((kind) => !(v[kind] ?? []).some((run) => run.ran && run.createdAt >= owner.completedAt));
    if (followUps) due.push(owner.completedAt + FOLLOW_UP_GRACE_MS);
    const stillComing = missingPieces(v, owner).some((piece) => !staysRed(v.fullChecks?.[piece]));
    if (running || followUps || (recent && stillComing)) inFlight = true;
  }
  if (!inFlight) return null;
  return Math.max(WAKE_FLOOR_MS, Math.min(WAKE_MS, ...due.filter((at) => at > facts.now).map((at) => at - facts.now)));
}

/**
 * Why the supervisor stopped waking up, or null while it is fine: a release was in flight when its last run ended
 * (that run started its next-run job), and no run ended or is going since SUPERVISOR_SILENT_MS. A run stuck in the
 * queue that long counts as silent too.
 */
export function supervisorSilence({ runs, lastStartedNext, now }) {
  const own = runs.filter((item) => item.display_title === SUPERVISOR_TITLE);
  if (own.some((item) => isActive(item) && now - time(item.created_at) < SUPERVISOR_SILENT_MS)) return null;
  const [last] = own.filter((item) => item.status === 'completed').sort((a, b) => b.id - a.id);
  if (!last || !lastStartedNext(last) || now - time(last.updated_at) < SUPERVISOR_SILENT_MS) return null;
  return `No release supervisor run has ended since ${last.updated_at} (${minutes(now - time(last.updated_at))} ago), although a release was in flight then: ${runUrl(last.id)}`;
}

/** Run on every push to main: starts the supervisor again when it stopped waking up, and says so in one assigned issue. Never fails the check. */
export async function checkSupervisorAwake({ run, now = Date.now(), wait, log = console.log, push = {} }) {
  try {
    const runs = await workflowRuns(run, SUPERVISOR_WORKFLOW, '', wait);
    const jobsOf = new Map();
    const repo = ['--repo', RELEASE_REPOSITORY];
    // A version commit or a release tag starts a release step that no running chain may be waiting for (#1683).
    if (push.refType === 'tag' || (push.message ?? '').startsWith('Bump version to ')) {
      await readGitHub(() => run('gh', ['workflow', 'run', SUPERVISOR_WORKFLOW, ...repo, '--ref', 'main']), { what: 'starting the release supervisor', wait });
      return log(`${push.refType === 'tag' ? 'A tag' : 'A version commit'} arrived; the release supervisor was started.`);
    }
    // A release stopped by a real failure waits for a fix on main, and no chain is going to see it land (3.50.4).
    const attention = await readGitHub(() => JSON.parse(run('gh', ['issue', 'list', ...repo, '--state', 'open', '--label', ATTENTION_LABEL, '--json', 'number,title'])),
      { what: 'listing release issues', wait });
    if (attention.length) {
      await readGitHub(() => run('gh', ['workflow', 'run', SUPERVISOR_WORKFLOW, ...repo, '--ref', 'main']), { what: 'starting the release supervisor', wait });
      return log(`${attention.map((issue) => `#${issue.number}`).join(', ')} waits for a fix on main; the release supervisor was started to look at this commit.`);
    }
    for (const item of runs.filter((entry) => entry.status === 'completed' && entry.display_title === SUPERVISOR_TITLE).sort((a, b) => b.id - a.id).slice(0, 1)) {
      jobsOf.set(item.id, (await api(run, `actions/runs/${item.id}/jobs?per_page=100`, `reading the jobs of run ${item.id}`, wait)).jobs ?? []);
    }
    const why = supervisorSilence({ runs, now, lastStartedNext: (item) => (jobsOf.get(item.id) ?? []).some((job) => job.name === NEXT_RUN_JOB && !['skipped', 'cancelled'].includes(job.conclusion)) });
    if (!why) return log('The release supervisor is awake.');
    log(`::warning::${why}`);
    await readGitHub(() => run('gh', ['workflow', 'run', SUPERVISOR_WORKFLOW, ...repo, '--ref', 'main']), { what: 'starting the release supervisor', wait });
    const open = await readGitHub(() => JSON.parse(run('gh', ['issue', 'list', ...repo, '--state', 'open', '--search', `"${SUPERVISOR_FAILS_TITLE}" in:title`, '--json', 'number,title'])),
      { what: 'listing supervisor issues', wait });
    if (open.some((issue) => issue.title === SUPERVISOR_FAILS_TITLE)) return log('It was started again; its issue is already open.');
    await readGitHub(() => run('gh', ['issue', 'create', ...repo, '--title', SUPERVISOR_FAILS_TITLE, '--assignee', OWNER, '--body',
      `${why}.\n\nNothing woke it, so a push to main started it again just now. It closes this issue by itself once it runs green again.`]), { what: 'opening the supervisor issue', wait });
    log('It was started again, and an issue says so.');
  } catch (error) {
    log(`::warning::Could not check whether the release supervisor is awake (${reasonOf(error)}); the next push to main checks again.`);
  }
}

const issueBody = (action, hash) => [
  `The release supervisor (docs/release-supervisor.md) could not finish ${action.version} by itself yet.`,
  '',
  ...action.problems.map((problem) => `- ${problem}`),
  '',
  ...(action.notes ?? []).flatMap((note) => [note, '']),
  'It checks again whenever a release workflow ends and, while the release is in flight, at least every 15 minutes. While the only open step is more than an hour away, or a red check waits for a newer version, it checks a few times a day and at every change of main. It keeps retrying where retrying can help, and closes this issue once the release is complete.',
  'To stop every automatic rerun and dispatch, open an issue with the `release-hold` label.',
  `<!-- release-supervisor:${hash} -->`,
  ...(action.notesHash ? [`<!-- release-supervisor-notes:${action.notesHash} -->`] : []),
].join('\n');

/** Carries out the plan. A dry run only prints it. */
export async function act({ run, facts, actions, dryRun = false, log = console.log, wait, now = Date.now }) {
  const gh = (args, what) => readGitHub(() => run('gh', args), { what, wait });
  const repo = ['--repo', RELEASE_REPOSITORY];
  const waitUntil = now() + TICK_WAIT_MS;
  const labelled = new Set();
  const label = async (name) => {
    if (labelled.has(name)) return ['--label', name];
    const [color, description] = LABELS[name];
    await gh(['label', 'create', name, ...repo, '--force', '--color', color, '--description', description], `making the ${name} label`);
    labelled.add(name);
    return ['--label', name];
  };
  const failures = [];
  for (const action of actions) {
    log(`${dryRun ? '[dry run] ' : ''}${action.kind}${action.version ? ` ${action.version}` : ''}: ${action.why ?? action.comment ?? ''}`);
    if (dryRun || action.kind === 'wait') continue;
    try {
      await carryOut(action);
    } catch (error) {
      if (error instanceof GitHubLoginError) throw error;
      log(`::error::${action.kind}${action.version ? ` ${action.version}` : ''} failed: ${reasonOf(error)}`);
      failures.push(`${action.kind}${action.version ? ` ${action.version}` : ''}: ${reasonOf(error)}`);
    }
  }
  if (failures.length > 0) throw new Error(`${failures.length} of the planned steps failed; the others were carried out. ${failures.join(' | ')}`);

  async function carryOut(action) {
    if (action.kind === 'cancel') await gh(['run', 'cancel', String(action.runId), ...repo], `cancelling run ${action.runId}`);
    else if (action.kind === 'rerun') {
      // The next tick reads GitHub afresh, so a rerun that shows late is only reported, never repeated.
      try {
        const limitMs = Math.max(0, Math.min(3 * MINUTE, waitUntil - now()));
        if (!(await rerunFailedJobs({ run, repository: RELEASE_REPOSITORY, runId: action.runId, attempt: action.attempt ?? 1, wait, now, limitMs }))) {
          log(`Run ${action.runId} already moved past attempt ${action.attempt}; nothing to rerun.`);
        }
      } catch (error) {
        if (error instanceof GitHubLoginError) throw error;
        log(`::warning::${reasonOf(error)}`);
      }
    }
    else if (action.kind === 'dispatch') await gh(['workflow', 'run', action.workflow, ...repo, ...(action.ref ? ['--ref', action.ref] : ['--ref', 'main', '-f', `version=${action.version}`])], `starting ${action.workflow}`);
    else if (action.kind === 'dispatch-release') {
      await gh(['workflow', 'run', RELEASE_WORKFLOW, ...repo, '--ref', 'main', '-f', `expected_sha=${action.sha}`, '-f', `version=${action.version}`], 'starting the release run');
    } else if (action.kind === 'close-issue') {
      await gh(['issue', 'close', String(action.issue), ...repo, '--comment', action.comment], `closing issue #${action.issue}`);
    } else if (action.kind === 'issue') {
      const existing = facts.versions.find((v) => v.version === action.version)?.issue;
      const body = issueBody(action, action.hash);
      if (existing?.closed) {
        await gh(['issue', 'reopen', String(existing.number), ...repo, '--comment', REOPENED], 'reopening the release issue');
      }
      if (!existing) {
        await gh(['issue', 'create', ...repo, '--title', `Release ${action.version} needs attention`, ...(await label(ATTENTION_LABEL)), '--assignee', OWNER, '--body', body], 'opening the release issue');
      } else if (existing.hash !== action.hash) {
        await gh(['issue', 'edit', String(existing.number), ...repo, '--body', body], 'updating the release issue');
        await gh(['issue', 'comment', String(existing.number), ...repo, '--body', ['What is wrong changed:', action.problems.map((problem) => `- ${problem}`).join('\n'), ...(action.notes ?? [])].join('\n\n')], 'commenting on the release issue');
      } else if ((existing.notesHash ?? null) !== (action.notesHash ?? null)) {
        await gh(['issue', 'edit', String(existing.number), ...repo, '--body', body], 'updating the release issue');
      }
    } else if (action.kind === 'evidence-red') {
      const marker = `<!-- release-evidence-red:${action.version}:${action.runId} -->`;
      const text = `Release evidence for ${action.version} is red after its rerun: ${runUrl(action.runId)}\n\n${marker}`;
      if (!facts.evidenceRedIssue) {
        await gh(['issue', 'create', ...repo, '--title', 'Release evidence is red', ...(await label(EVIDENCE_RED_LABEL)), '--assignee', OWNER, '--body', `${text}\n\nThis issue closes by itself when a release evidence run passes.`], 'opening the evidence issue');
      } else if (!facts.evidenceRedMarkers?.includes(marker)) {
        await gh(['issue', 'comment', String(facts.evidenceRedIssue), ...repo, '--body', text], 'commenting on the evidence issue');
      }
    } else if (action.kind === 'flaky-note') {
      const text = flakyNoteText(action);
      if (facts.flakyIssue && facts.flakyIssueClosed) {
        await gh(['issue', 'reopen', String(facts.flakyIssue), ...repo, '--comment', REOPENED_FOR_NOTE], 'reopening the rerun issue');
        facts.flakyIssueClosed = false;
      }
      if (facts.flakyIssue) await gh(['issue', 'comment', String(facts.flakyIssue), ...repo, '--body', text], 'noting the reruns');
      else await gh(['issue', 'create', ...repo, '--title', 'Checks that needed a rerun during a release', ...(await label(FLAKY_LABEL)), '--assignee', OWNER, '--body', text], 'noting the reruns');
    }
  }
}

const api = async (run, endpoint, what, wait) => readGitHub(() => JSON.parse(run('gh', ['api', `repos/${RELEASE_REPOSITORY}/${endpoint}`])), { what, wait });
const listIssues = async (run, label, wait) => readGitHub(() => JSON.parse(run('gh', ['issue', 'list', '--repo', RELEASE_REPOSITORY, '--label', label,
  '--state', 'open', '--limit', '50', '--json', 'number,title,body'])), { what: `listing ${label} issues`, wait });
const time = (value) => (value ? Date.parse(value) : null);

// The supervisor writes with the built-in token, so GitHub names this account for everything it closes.
export const SUPERVISOR_LOGIN = 'github-actions[bot]';
const REOPENED = 'Reopened by the release supervisor: this was closed while what it reports still holds. It closes by itself once that is fixed. '
  + 'To leave it closed, close it as "not planned".';
const REOPENED_FOR_NOTE = 'Reopened by the release supervisor for a new note about checks that needed a rerun. '
  + 'To leave it closed, close it as "not planned"; new notes then go to a new issue.';
/**
 * Issues of a label closed in the last few days by anyone but the supervisor, newest first: by hand, or by a pull request
 * whose text says "closes #N". The supervisor reopens one while what it reports still holds, instead of opening another.
 * One closed as "not planned" was dismissed on purpose and stays closed.
 */
async function closedByOthers(run, label, wait, now) {
  const closed = await readGitHub(() => JSON.parse(run('gh', ['issue', 'list', '--repo', RELEASE_REPOSITORY, '--label', label,
    '--state', 'closed', '--limit', '20', '--json', 'number,title,body,closedAt'])), { what: `listing closed ${label} issues`, wait });
  const early = [];
  for (const issue of closed.filter((entry) => now - time(entry.closedAt) < RECENT_TAG_MS).sort((a, b) => b.number - a.number)) {
    const { closed_by: closer, state_reason: reason } = await api(run, `issues/${issue.number}`, `reading who closed #${issue.number}`, wait);
    if (closer?.login !== SUPERVISOR_LOGIN && reason !== 'not_planned') early.push({ ...issue, closed: true });
  }
  return early;
}
/** Every comment body of an issue, page by page. */
const allComments = async (run, issue, wait) => (await readGitHub(() => JSON.parse(run('gh', ['api', '--paginate', '--slurp', `repos/${RELEASE_REPOSITORY}/issues/${issue}/comments?per_page=100`])),
  { what: `reading the comments of #${issue}`, wait })).flat().map((comment) => comment.body ?? '');
const runFacts = (item) => ({ id: item.id, status: item.status, conclusion: item.conclusion, attempt: item.run_attempt ?? 1,
  createdAt: time(item.created_at), completedAt: time(item.updated_at), headBranch: item.head_branch, event: item.event, title: item.display_title });

const attemptJobs = (options) => readAttemptJobs({ repository: RELEASE_REPOSITORY, ...options });
/** What failed in one attempt of a run here, with the jobs GitHub found no machine for apart (github-run-watch.mjs). */
export const attemptFailures = (options) => readAttemptFailures({ repository: RELEASE_REPOSITORY, ...options });
/**
 * attemptFailures of an earlier attempt. A release run also follows other runs (main's check, the image, the installer), so
 * one of its jobs can fail only because such a run got no machine; that job lacked a machine too.
 */
async function pastAttemptFailures(options) {
  const found = await attemptFailures(options);
  if (options.workflow !== RELEASE_WORKFLOW || found.failed.length === 0) return found;
  const why = await readAttemptFailure({ run: options.run, repository: RELEASE_REPOSITORY, runId: options.runId, attempt: options.attempt, wait: options.wait });
  return why.noMachine ? { failed: [], noMachine: [...new Set([...found.noMachine, ...why.jobs.map((job) => job.name)])] } : found;
}
/** The attempts before `attempt` in which the jobs that now wait for a machine really failed. */
async function realFailuresBefore({ run, runId, attempt, workflow, names, wait }) {
  const found = await failedBefore({ run, repository: RELEASE_REPOSITORY, runId, attempt, names, wait });
  if (workflow !== RELEASE_WORKFLOW) return found;
  const failedIn = new Map();
  for (const number of new Set(found.flatMap((job) => job.attempts))) failedIn.set(number, (await pastAttemptFailures({ run, runId, attempt: number, workflow, wait })).failed);
  return found.map(({ name, attempts }) => ({ name, attempts: attempts.filter((number) => failedIn.get(number).includes(name)) })).filter(({ attempts }) => attempts.length > 0);
}
/** Whether the newest attempt ran a job itself: jobs it took over from the attempt before started before it did. */
const ranInAttempt = (item, jobs) => jobs.some((job) => !BOOKKEEPING_JOBS.includes(job.name) && (Array.isArray(job.steps) ? job.steps.length > 0 : !['queued', 'waiting'].includes(job.status)) && job.started_at
  && Date.parse(job.started_at) >= Date.parse(item.run_started_at ?? item.created_at));

/**
 * How the newest attempt of a run that did not pass ended. One that never ran a job was cancelled by GitHub's queue (or
 * before it began); otherwise a cancel is a person's unless it came from a time limit or from GitHub finding no machine.
 * `lackedMachine` names the jobs without a machine when that is all that went wrong, and `failedNow` the jobs that failed.
 */
export async function attemptFacts({ run, item, workflow, wait }) {
  if (!failed(item)) return { failedJobs: [], queueCancelled: false, stoppedByPerson: false };
  const attempt = item.run_attempt ?? 1;
  const jobs = await attemptJobs({ run, runId: item.id, attempt, wait });
  const found = await attemptFailures({ run, runId: item.id, attempt, workflow, jobs, wait });
  const lackedMachine = onlyLackedMachine(found) ? found.noMachine : [];
  // Only release runs wait in line behind each other; a check whose jobs still waited for a machine was stopped by a person.
  const queueCancelled = workflow === RELEASE_WORKFLOW && item.conclusion === 'cancelled' && lackedMachine.length === 0 && !ranInAttempt(item, jobs);
  // A release run stops itself once main's check is red (publish-npm.yml). Its cancel can reach the failing job before that job
  // ends, so the job reads "cancelled" and only its step "failure". So beside a red job only GitHub's note that names a person counts.
  const somethingFailed = jobs.some((job) => !onlyReports(job) && (['failure', 'timed_out'].includes(job.conclusion) || job.steps?.some((step) => step.conclusion === 'failure')));
  const stoppedByPerson = item.conclusion === 'cancelled' && !queueCancelled && await readGitHub(() => (somethingFailed
    ? cancelledByPerson({ run, repository: RELEASE_REPOSITORY, jobs }) : !stoppedByGitHub({ run, repository: RELEASE_REPOSITORY, runId: item.id, attempt, jobs })), { what: `reading the jobs of run ${item.id}`, wait });
  const reporting = jobs.filter(onlyReports).map((job) => job.name);
  const causes = found.failed.filter((name) => !reporting.includes(name));
  const failedAt = Object.fromEntries(jobs.filter((job) => job.conclusion === 'failure').map((job) => [job.name, time(job.completed_at)]));
  return { failedJobs: failedJobNames(jobs), failedNow: causes.length > 0 ? causes : found.failed, failedAt, ...(found.neverStarted ? { neverStarted: found.neverStarted } : {}), lackedMachine, queueCancelled, stoppedByPerson };
}

/**
 * attemptFacts of a run that may be rerun `tries` - 1 times, with whether it failed that often. Earlier attempts are read
 * only while they decide that. While a rerun is going, `lackedMachine` is what the attempt before it lacked. `failedBefore`
 * names the attempts in which a job that lacks a machine ran and failed.
 */
async function rerunFacts({ run, item, workflow, tries, wait }) {
  const attempt = item.run_attempt ?? 1;
  if (isActive(item) && attempt > 1) {
    const before = await attemptFailures({ run, runId: item.id, attempt: attempt - 1, workflow, wait });
    const lackedMachine = onlyLackedMachine(before) ? before.noMachine : [];
    return { lackedMachine, failedBefore: await realFailuresBefore({ run, runId: item.id, attempt: attempt - 1, workflow, names: lackedMachine, wait }) };
  }
  if (!failed(item)) return {};
  const facts = await attemptFacts({ run, item, workflow, wait });
  const settled = facts.queueCancelled || facts.stoppedByPerson || lacksMachine(facts) || attempt < tries;
  return { ...facts, ...(lacksMachine(facts) ? { failedBefore: await realFailuresBefore({ run, runId: item.id, attempt, workflow, names: facts.lackedMachine, wait }) } : {}), ...(settled ? {} : { triesUsedUp: await triesUsedUp({ run, repository: RELEASE_REPOSITORY, runId: item.id, attempt, workflow, tries, wait,
    newest: { failed: facts.failedNow, noMachine: [] }, read: pastAttemptFailures }) }) };
}

async function workflowRuns(run, workflow, query, wait) {
  return (await api(run, `actions/workflows/${workflow}/runs?per_page=100${query}`, `listing ${workflow} runs`, wait)).workflow_runs ?? [];
}

async function newestOn({ run, workflow, tag, tagRuns, wait, tries, pick = (items) => [...items].sort((a, b) => b.id - a.id)[0] }) {
  const onTag = (list) => list.filter((entry) => entry.head_branch === tag);
  let found = onTag(tagRuns[workflow] ?? []);
  if (found.length === 0) found = onTag(await workflowRuns(run, workflow, `&event=workflow_dispatch&branch=${tag}`, wait));
  const item = pick(found);
  if (!item) return null;
  return { ...runFacts(item), label: `${workflow} run ${item.id}`, ...await (tries ? rerunFacts : attemptFacts)({ run, item, workflow, tries, wait }) };
}

/** One version's state on GitHub and npm. */
export async function readVersionFacts({ run, version, mainSha, releaseRuns, evidenceRuns, sweepRuns, tagRuns = {}, issues, flakyMarkers, releasePrs, tags, onNpm,
  tagCommit = (name) => releaseTagCommit(run, name), wait }) {
  const tagName = `v${version}`;
  const tag = await readGitHub(() => tagCommit(version), { what: `reading the tag ${tagName}`, wait });
  const ofTitle = (list) => list.filter((entry) => RELEASE_TITLE.exec(entry.display_title ?? '')?.[1] === version);
  let ofVersion = ofTitle(releaseRuns);
  if (ofVersion.length === 0 && tag) ofVersion = ofTitle(await workflowRuns(run, RELEASE_WORKFLOW, `&event=workflow_dispatch&branch=main&head_sha=${tag}`, wait));
  // Once the tag stands on a run that passed, the runs that failed before it are history: they are not read again.
  const passedAtTag = ofVersion.filter((item) => green(item) && item.head_sha === tag);
  const runs = [];
  for (const item of passedAtTag.length > 0 ? [...passedAtTag, ...ofVersion.filter(isActive)] : ofVersion) {
    const jobs = (await api(run, `actions/runs/${item.id}/jobs?filter=all&per_page=100`, `reading the jobs of run ${item.id}`, wait)).jobs ?? [];
    const attempt = isActive(item) ? { failedJobs: [] } : { failedJobs: [], ...await rerunFacts({ run, item, workflow: RELEASE_WORKFLOW, tries: RELEASE_RERUNS + 1, wait }) };
    const why = failed(item) && !attempt.queueCancelled && !attempt.stoppedByPerson
      ? { failure: await readAttemptFailure({ run, repository: RELEASE_REPOSITORY, runId: item.id, attempt: item.run_attempt ?? 1, wait }) } : {};
    // Its last step may have failed only because the image or installer run it follows got no machine in all that time.
    if (why.failure?.noMachine && !lacksMachine(attempt)) {
      attempt.lackedMachine = why.failure.jobs.map((job) => job.name);
      attempt.failedBefore = await realFailuresBefore({ run, runId: item.id, attempt: item.run_attempt ?? 1, workflow: RELEASE_WORKFLOW, names: attempt.lackedMachine, wait });
    }
    runs.push({ ...runFacts(item), sha: item.head_sha, titleSha: RELEASE_TITLE.exec(item.display_title)[2], wrote: jobs.some(jobStartedWriting),
      started: jobs.some(jobStarted), label: `Release run ${item.id}`, ...why,
      ...attempt, tagRefused: attempt.failedJobs.includes('finalize')
        && await readGitHub(() => tagWasRefused({ run, runId: item.id, attempt: item.run_attempt ?? 1 }), { what: `reading why run ${item.id} stopped`, wait }) });
  }
  const owner = releaseOwner(runs);
  const status = owner && owner.sha !== mainSha
    ? await readGitHub(() => run('gh', ['api', `repos/${RELEASE_REPOSITORY}/compare/${owner.sha}...${mainSha}`, '--jq', '.status']), { what: 'comparing main', wait }) : 'identical';
  const issue = issues.find((entry) => ATTENTION_TITLE.exec(entry.title)?.[1] === version);
  const notesHash = /<!-- release-supervisor-notes:([a-f0-9]+) -->/.exec(issue?.body ?? '')?.[1];
  const titled = (entry, kind) => [`${kind} ${version}`, ...runs.map((r) => `${kind} after Release FLUJO ${version} at ${r.titleSha}`)].includes(entry.display_title);
  const facts = {
    version, tag, npm: (await readGitHub(() => onNpm(version), { what: `reading npm for ${version}`, wait })).length, mainContainsOwner: ['ahead', 'identical'].includes(status), runs,
    newerTag: tags.find((name) => compareVersions(name.slice(1), version) > 0) ?? null,
    issue: issue ? { number: issue.number, hash: /<!-- release-supervisor:([a-f0-9]+) -->/.exec(issue.body ?? '')?.[1] ?? null,
      ...(notesHash ? { notesHash } : {}), ...(issue.closed ? { closed: true } : {}) } : null,
    releasePr: releasePrs.find((pr) => pr.headRefName === `release/${version}`) ?? null,
    evidence: evidenceRuns.filter((entry) => titled(entry, 'Release evidence')).map((entry) => ({ ...runFacts(entry), ran: !['skipped', 'cancelled'].includes(entry.conclusion) })),
    sweeps: sweepRuns.filter((entry) => titled(entry, 'Release sweep')).map((entry) => ({ ...runFacts(entry), ran: !['skipped', 'cancelled'].includes(entry.conclusion) })),
    flakyNoted: flakyMarkers.includes(version),
  };
  for (const [kind, listing, workflow, tries] of [['evidence', evidenceRuns, 'release-evidence.yml', EVIDENCE_ATTEMPTS], ['sweeps', sweepRuns, 'release-sweep.yml', Infinity]]) {
    for (const entry of facts[kind].filter((item) => item.status === 'completed' && item.conclusion !== 'skipped').sort((a, b) => b.createdAt - a.createdAt)) {
      if (!failed(entry)) break;
      const found = await rerunFacts({ run, item: listing.find((item) => item.id === entry.id), workflow, tries, wait });
      // GitHub may call a run "cancelled" that only got no machine. It was asked for, so it waits instead of being started anew.
      if (entry.ran || lacksMachine(found)) { Object.assign(entry, found, { ran: true }); break; }
    }
  }
  if (tag && owner && green(owner)) {
    facts.children = {};
    for (const [key, workflow] of [['installer', 'installer.yml'], ['image', 'publish-image.yml']]) facts.children[key] = await newestOn({ run, workflow, tag: tagName, tagRuns, wait, pick: childRunToFollow });
    facts.fullChecks = {};
    for (const workflow of FULL_CHECKS) {
      const check = await newestOn({ run, workflow, tag: tagName, tagRuns, wait, tries: FULL_CHECK_ATTEMPTS });
      const unexplained = failed(check) && !check.stoppedByPerson && !lacksMachine(check);
      facts.fullChecks[workflow] = unexplained ? { ...check, failure: await readAttemptFailure({ run, repository: RELEASE_REPOSITORY, runId: check.id, attempt: check.attempt, wait }) } : check;
    }
    facts.desktopApp = await newestOn({ run, workflow: DESKTOP_WORKFLOW, tag: tagName, tagRuns, wait });
    try {
      facts.assets = ((await api(run, `releases/tags/${tagName}`, `reading the release ${tagName}`, wait)).assets ?? []).map((asset) => asset.name);
    } catch (error) {
      if (!/HTTP 404/.test(`${error.stderr ?? ''} ${error.message}`)) throw error;
      facts.assets = [];
    }
  }
  return facts;
}

/** Why the attempts before the green ones failed, for the note about reruns. Read once per release, when that note is due. */
async function readEarlierAttempts({ run, v, wait }) {
  const followed = [[releaseOwner(v.runs), RELEASE_WORKFLOW], [v.children?.installer, 'installer.yml'], [v.children?.image, 'publish-image.yml'],
    ...FULL_CHECKS.map((workflow) => [v.fullChecks?.[workflow], workflow])];
  for (const [entry, workflow] of followed.filter(([r]) => green(r) && r.attempt > 1)) {
    const attempts = await Promise.all(Array.from({ length: entry.attempt - 1 }, (_, index) => pastAttemptFailures({ run, runId: entry.id, attempt: index + 1, workflow, wait })));
    entry.earlierFailures = [...new Set(attempts.flatMap((item) => item.failed))];
    entry.noMachine = [...new Set(attempts.flatMap((item) => item.noMachine))];
  }
}

/**
 * A release run that still has work to do: one waiting in GitHub's queue, or one with a job other than its wake-up job
 * not done. Its wake-up job starts the supervisor when it ends, so the supervisor does nothing until then (#1823).
 */
export async function releaseGoing({ run, wait }) {
  const going = [];
  for (const status of ['in_progress', 'queued', 'pending', 'waiting']) {
    going.push(...(await workflowRuns(run, RELEASE_WORKFLOW, `&status=${status}`, wait)));
  }
  for (const item of going.filter(isActive).sort((a, b) => a.id - b.id)) {
    if (item.status !== 'in_progress') return item.id;
    const jobs = (await api(run, `actions/runs/${item.id}/jobs?per_page=100`, `reading the jobs of run ${item.id}`, wait)).jobs ?? [];
    if (jobs.length === 0 || jobs.some((job) => !BOOKKEEPING_JOBS.includes(job.name) && job.status !== 'completed')) return item.id;
  }
  return null;
}

/** Everything planRelease needs, read through readGitHub so brief outages are waited out. */
const npmVersions = () => JSON.parse(runReleaseCommand('npm', ['view', PUBLIC_PACKAGES[0], 'versions', '--json'], { shell: process.platform === 'win32' }));

export async function readReleaseFacts({ run, onNpm = packagesOnNpm, published = npmVersions, wait, now = Date.now() }) {
  const core = await readGitHub(() => JSON.parse(run('gh', ['api', 'rate_limit', '--jq', '.resources.core'])), { what: 'reading the rate limit', wait });
  if (core.remaining < MIN_CALLS_LEFT) return { now, versions: [], callsLeft: core.remaining };
  const hold = await releaseHold({ repo: RELEASE_REPOSITORY, run, wait });
  if (hold.held) return { now, versions: [], hold };
  const publishing = await releaseGoing({ run, wait });
  if (publishing) return { now, versions: [], publishing };
  const mainSha = await readGitHub(() => run('gh', ['api', `repos/${RELEASE_REPOSITORY}/git/ref/heads/main`, '--jq', '.object.sha']), { what: 'reading main', wait });
  const manifest = await api(run, `contents/package.json?ref=${mainSha}`, 'reading main\'s version', wait);
  const mainVersion = JSON.parse(Buffer.from(manifest.content ?? '', 'base64').toString('utf8')).version;
  const tags = (await api(run, 'git/matching-refs/tags/v', 'listing tags', wait)).map((ref) => ref.ref.replace('refs/tags/', ''))
    .filter((name) => VERSION.test(name.slice(1))).sort((a, b) => compareVersions(b.slice(1), a.slice(1)));
  const openIssues = await listIssues(run, ATTENTION_LABEL, wait);
  const versionOf = (issue) => ATTENTION_TITLE.exec(issue.title)?.[1];
  const issues = [...openIssues];
  for (const issue of await closedByOthers(run, ATTENTION_LABEL, wait, now)) {
    if (versionOf(issue) && !issues.some((entry) => versionOf(entry) === versionOf(issue))) issues.push(issue);
  }
  const [evidenceRedIssue] = await listIssues(run, EVIDENCE_RED_LABEL, wait);
  const [flakyIssue = (await closedByOthers(run, FLAKY_LABEL, wait, now))[0]] = await listIssues(run, FLAKY_LABEL, wait);
  const flakyComments = flakyIssue ? await allComments(run, flakyIssue.number, wait) : [];
  const evidenceRedComments = evidenceRedIssue ? await allComments(run, evidenceRedIssue.number, wait) : [];
  const flakyMarkers = [flakyIssue?.body ?? '', ...flakyComments].flatMap((body) => [...body.matchAll(/<!-- release-flaky:([\d.]+) -->/g)].map((match) => match[1]));
  const releasePrs = (await readGitHub(() => JSON.parse(run('gh', ['pr', 'list', '--repo', RELEASE_REPOSITORY, '--state', 'open', '--limit', '50',
    '--json', 'number,headRefName,createdAt'])), { what: 'listing pull requests', wait }))
    .filter((pr) => /^release\/\d+\.\d+\.\d+$/.test(pr.headRefName)).map((pr) => ({ ...pr, createdAt: time(pr.createdAt) }));

  const versions = new Set();
  if (VERSION.test(mainVersion) && !tags.includes(`v${mainVersion}`)) versions.add(mainVersion);
  // Every recent tag stays watched, not only the newest: an older one may still lack its image, installer or full checks.
  const tagCommits = new Map();
  const tagCommit = async (version) => {
    if (!tagCommits.has(version)) tagCommits.set(version, await readGitHub(() => releaseTagCommit(run, version), { what: `reading v${version}`, wait }));
    return tagCommits.get(version);
  };
  const releaseRuns = await workflowRuns(run, RELEASE_WORKFLOW, '&event=workflow_dispatch&branch=main', wait);
  for (const [index, name] of tags.entries()) {
    const sha = await tagCommit(name.slice(1));
    const commit = await api(run, `commits/${sha}`, `reading ${name}'s commit`, wait);
    const committed = time(commit.commit?.committer?.date);
    if (now - committed >= RECENT_TAG_MS) break;
    const passed = releaseRuns.filter((item) => green(item) && item.head_sha === sha && RELEASE_TITLE.exec(item.display_title ?? '')?.[1] === name.slice(1))
      .map((item) => time(item.updated_at));
    if (index === 0 || now - Math.max(committed, ...passed) < OLDER_TAG_MS) versions.add(name.slice(1));
  }
  for (const issue of issues) { const match = ATTENTION_TITLE.exec(issue.title); if (match) versions.add(match[1]); }
  for (const pr of releasePrs) versions.add(pr.headRefName.slice('release/'.length));
  const onRegistry = await readGitHub(published, { what: 'reading the versions on npm', wait });
  for (const version of (Array.isArray(onRegistry) ? onRegistry : [onRegistry]).slice(-5)) if (!tags.includes(`v${version}`)) versions.add(version);

  const evidenceRuns = await workflowRuns(run, 'release-evidence.yml', '', wait);
  const sweepRuns = await workflowRuns(run, 'release-sweep.yml', '', wait);
  const tagRuns = {};
  for (const workflow of ['installer.yml', 'publish-image.yml', DESKTOP_WORKFLOW, ...FULL_CHECKS]) tagRuns[workflow] = await workflowRuns(run, workflow, '&event=workflow_dispatch', wait);
  const commits = await api(run, 'commits?sha=main&per_page=30', 'reading main\'s recent commits', wait);
  const result = [];
  for (const version of versions) {
    const facts = await readVersionFacts({ run, version, mainSha, releaseRuns, evidenceRuns, sweepRuns, tagRuns, issues, flakyMarkers, releasePrs, tags, onNpm, tagCommit, wait });
    const bump = commits.find((entry) => entry.commit?.message?.startsWith(`Bump version to ${version}`));
    facts.bumpAgeMs = bump ? now - time(bump.commit.committer.date) : null;
    result.push(facts);
  }
  const complete = newestComplete(result);
  const unstarted = result.some((v) => v.version === mainVersion && !v.tag && v.npm === 0 && !v.runs.some((item) => item.wrote || isActive(item)));
  const fullCheck = unstarted ? await readFullCheck({ run, sha: mainSha, wait, now: () => now }) : null;
  for (const v of result) {
    if (planVersion(v, { now, mainSha, mainVersion, fullCheck, complete }).some((action) => action.kind === 'flaky-note')) await readEarlierAttempts({ run, v, wait });
  }
  return {
    now, mainSha, mainVersion, fullCheck, versions: result, releaseQueued: releaseRuns.some((item) => item.status === IN_LINE), evidenceRedIssue: evidenceRedIssue?.number ?? null, flakyIssue: flakyIssue?.number ?? null, flakyIssueClosed: Boolean(flakyIssue?.closed),
    evidenceRedMarkers: [evidenceRedIssue?.body ?? '', ...evidenceRedComments].flatMap((body) => [...body.matchAll(/<!-- release-evidence-red:[^>]+ -->/g)].map((match) => match[0])),
  };
}

/** Hands the next-run job its wait in seconds; with nothing in flight it is skipped. */
function writeWake(delayMs, file = process.env.GITHUB_OUTPUT) {
  const lines = delayMs === null ? 'in_flight=false\n' : `in_flight=true\nwake_after_seconds=${Math.round(delayMs / 1000)}\n`;
  if (file) appendFileSync(file, lines);
  console.log(delayMs === null ? 'No release is in flight; nothing starts the next run.' : `A release is in flight; the next run starts in ${minutes(delayMs)}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dryRun = process.argv.includes('--dry-run') || process.env.SUPERVISOR_DRY_RUN === 'true';
  const run = (command, args, options) => runReleaseCommand(command, args, options);
  const push = { refType: process.env.GITHUB_REF_TYPE, message: process.env.HEAD_COMMIT_MESSAGE };
  const tick = process.argv.includes('--check-awake') ? checkSupervisorAwake({ run, push }) : readReleaseFacts({ run }).then(async (facts) => {
    const actions = planRelease(facts);
    writeWake(nextWake(facts, actions));
    await act({ run, facts, actions, dryRun });
  });
  tick.catch((error) => { console.error(`The release supervisor failed: ${error.message}`); process.exitCode = 1; });
}
