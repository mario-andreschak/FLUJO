import { setTimeout as sleep } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { TEST_STAGES_IN_PARTS } from './verification-contract.mjs';

const LOGIN = /HTTP 401|Bad credentials|Requires authentication|gh auth login|GH_TOKEN environment variable/i;
// gh is a Go program, so besides HTTP statuses it reports Go network errors, not Node error codes.
const TRANSIENT = new RegExp([
  'HTTP 5\\d\\d', 'HTTP 429', 'rate limit', 'server error', 'bad gateway', 'service unavailable', 'gateway time-?out',
  'connection refused', 'connection reset', 'error connecting to', 'no such host', 'context deadline exceeded',
  'Client\\.Timeout', 'TLS handshake timeout', 'i/o timeout', 'unexpected EOF', ': EOF\\b', 'broken pipe', 'socket hang up', 'stream error',
  'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'EAI_AGAIN', 'ENOTFOUND', 'EPIPE',
].join('|'), 'i');
const ACTIVE = ['queued', 'in_progress', 'waiting', 'pending', 'requested'];
const STUBBORN_WATCH_FAILURES = 3;

const details = (error) => [error?.message, error?.stderr?.toString(), error?.code].filter(Boolean).join('\n');

/** GitHub's links to stored logs carry a signature behind the "?" that lets anyone open them, so it never goes into a log or an issue. */
export const withoutLinkSignatures = (text) => text.replace(/(https?:\/\/[^\s?"'<>]+)\?[^\s"'<>)]*/g, '$1');

export const reasonOf = (error) => withoutLinkSignatures(error?.stderr?.toString().trim() || error?.message || String(error))
  .replace(/\s+/g, ' ').slice(0, 300);

export const isLoginError = (error) => LOGIN.test(details(error));

export const isTransientGitHubError = (error) => !isLoginError(error) && TRANSIENT.test(details(error));

export class GitHubLoginError extends Error {}

/**
 * What a release script adds when it gave up on trouble it had waited out as long as it could. The release reads these
 * words back from the job's log (release-failure.mjs), so the list that decided to wait also decides that a rerun can help.
 */
export const USUALLY_PASSES = 'trouble that usually passes';
const gaveUp = (error) => {
  if (error instanceof Error && !error.message.includes(USUALLY_PASSES)) error.message += `\nThis is ${USUALLY_PASSES}.`;
  return error;
};
/** The reason of an error in one line, with those words when GitHub was only briefly unavailable. */
export const reasonAndOutlook = (error) => {
  const reason = reasonOf(error);
  return isTransientGitHubError(error) && !reason.includes(USUALLY_PASSES) ? `${reason} (${USUALLY_PASSES})` : reason;
};

// Reads from GitHub survive brief server errors, timeouts and dropped connections (#1624).
export async function readGitHub(read, { what, wait = sleep, now = Date.now, budgetMs = 10 * 60_000, deadline = Infinity } = {}) {
  const stopAt = Math.min(now() + budgetMs, deadline);
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (isLoginError(error)) {
        throw new GitHubLoginError(`GitHub refused the login while ${what} (${reasonOf(error)}). Sign in again with gh auth login, or give the job a valid GH_TOKEN.`);
      }
      const delay = Math.min(60_000, 2_000 * 2 ** attempt);
      if (!isTransientGitHubError(error)) throw error;
      if (now() + delay > stopAt) throw gaveUp(error);
      console.warn(`GitHub was briefly unavailable while ${what} (${reasonOf(error)}); trying again in ${delay / 1000}s.`);
      await wait(delay);
    }
  }
}

/** GitHub gives up on an answer after ten seconds ("502"). It has listed sixty jobs with their steps in more than that, and thirty in half of it. */
const JOBS_AT_ONCE = 30;

/** The jobs behind such a path, asked for in small groups: `…/runs/7/jobs`, `…/runs/7/jobs?filter=all` or `…/runs/7/attempts/2/jobs`. */
export function jobsOf(run, list) {
  const jobs = [];
  for (let page = 1; ; page++) {
    const answer = JSON.parse(run('gh', ['api', `${list}${list.includes('?') ? '&' : '?'}per_page=${JOBS_AT_ONCE}&page=${page}`]));
    if (!Array.isArray(answer.jobs)) throw new Error(`GitHub listed no jobs for ${list}.`);
    jobs.push(...answer.jobs);
    if (answer.jobs.length === 0 || jobs.length >= (answer.total_count ?? 0)) return jobs;
  }
}

const ASKS_FOR_ESCAPES_OPTION = /--allow-escape-sequences/;

/**
 * A job's log as plain text, without colour codes. Newer gh versions refuse a log with colour codes unless told to
 * print it, and older ones do not know that option, so it is given only when gh asks for it.
 */
export async function readJobLog({ run, repository, jobId, what = `reading the log of job ${jobId}`, wait, now }) {
  const read = (...options) => readGitHub(() => run('gh', ['api', `repos/${repository}/actions/jobs/${jobId}/logs`, ...options]), { what, wait, now });
  try {
    return stripVTControlCharacters(await read());
  } catch (error) {
    if (!ASKS_FOR_ESCAPES_OPTION.test(details(error))) throw error;
    return stripVTControlCharacters(await read('--allow-escape-sequences'));
  }
}

const RERUN_CONCLUSIONS = ['failure', 'timed_out', 'cancelled'];
const TIME_LIMIT = /exceeded the maximum execution time/i;
const CANCELLED_BY_ANYONE = /The run was cancell?ed by @/i;
// A workflow that stops its own run leaves the same sentence with its app's name, which ends in [bot].
const CANCELLED_BY_PERSON = /The run was cancell?ed by @(?!\S*\[bot\])/i;
const MAX_RUN_ATTEMPTS = 50;
const RERUN_START_MS = 10 * 60_000;
/** Whether GitHub cancelled a job because it reached its time limit, by the notes it left on the job. */
export const ranOutOfTime = (job, notes) => job.started_at !== job.completed_at && notes.some((note) => TIME_LIMIT.test(note));
const plural = (count) => `${count} attempt${count === 1 ? '' : 's'}`;

const notesOf = ({ run, repository, job }) => JSON.parse(run('gh', ['api', `repos/${repository}/check-runs/${job.id}/annotations?per_page=100`])).map(({ message }) => message ?? '');

/** Whether a person cancelled a run, by the note GitHub leaves on the jobs that stopped; a run that stopped itself does not count. */
export const cancelledByPerson = ({ run, repository, jobs }) => jobs.filter((job) => job.conclusion === 'cancelled')
  .some((job) => notesOf({ run, repository, job }).some((message) => CANCELLED_BY_PERSON.test(message)));

/**
 * GitHub reports a job that ran into its timeout-minutes, and one it found no machine for, as cancelled, with an
 * annotation saying so. A person's cancel leaves "The run was canceled by @…" on the jobs it stopped, and wins even when
 * another job hit its time limit or got no machine first.
 */
export function stoppedByGitHub({ run, repository, runId, attempt, jobs = jobsOf(run, `repos/${repository}/actions/runs/${runId}/attempts/${attempt}/jobs`) }) {
  let byGitHub = jobs.some((job) => job.conclusion === 'timed_out');
  for (const job of jobs.filter((entry) => entry.conclusion === 'cancelled')) {
    const messages = notesOf({ run, repository, job });
    if (messages.some((message) => CANCELLED_BY_ANYONE.test(message))) return false;
    if (ranOutOfTime(job, messages) || messages.some((message) => NO_MACHINE.test(message))) byGitHub = true;
  }
  return byGitHub;
}

const FAILED_JOB = ['failure', 'timed_out', 'cancelled'];
// GitHub's own words when it gave up finding a hosted machine for a job (#1697). Its "capacity constraints" notice is
// on every Mac job, also on those that ran, so it says nothing about why one was cancelled.
export const NO_MACHINE = /not acquired by Runner/i;
// A job that only reports on the others, and the step in which it fails when one of them did not run.
const VERIFICATION_SUMMARY = Object.freeze({ name: 'verification', step: 'Refuse missing, skipped, cancelled or failed prerequisites' });
// The jobs that join the parts of a test stage: in this step they only say that a part did not pass.
const JOINING_JOBS = Object.keys(TEST_STAGES_IN_PARTS).map((name) => ({ name, step: 'Refuse test parts that did not pass' }));
const CHECK_SUMMARIES = Object.freeze([VERIFICATION_SUMMARY, ...JOINING_JOBS]);
const SUMMARY_JOBS = Object.freeze({ 'verify.yml': CHECK_SUMMARIES, 'verify-full.yml': CHECK_SUMMARIES });
// GitHub looks for a machine for 15 minutes or longer; a job it cancelled in the moment it made it never waited for one.
export const neverStarted = (job) => job.conclusion === 'cancelled' && !job.runner_name && !(job.steps?.length)
  && (job.started_at === undefined || job.started_at !== job.completed_at);
const failedOnlyIn = (job, step) => {
  const failedSteps = (job.steps ?? []).filter((entry) => FAILED_JOB.includes(entry.conclusion));
  return failedSteps.length > 0 && failedSteps.every((entry) => entry.name === step);
};

/** Whether a job only says that another job of its run did not pass. */
export const onlyReports = (job) => CHECK_SUMMARIES.some(({ name, step }) => job.name === name && failedOnlyIn(job, step));

/** The names of the jobs that failed, ran out of time or were cancelled. */
export const failedJobNames = (jobs) => jobs.filter((job) => FAILED_JOB.includes(job.conclusion)).map((job) => job.name);

/** Every job of one attempt of a run, also those it took over from the attempt before. */
export const attemptJobs = ({ run, repository, runId, attempt, wait, now }) => readGitHub(
  () => jobsOf(run, `repos/${repository}/actions/runs/${runId}/attempts/${attempt}/jobs`), { what: `reading the jobs of run ${runId}`, wait, now });

/**
 * What failed in one attempt: the jobs that ran and failed, and apart from them the jobs that never got a machine
 * because GitHub had none free. Only a job that never started is asked about, so that costs one call per such job.
 * When GitHub gives another reason, or none can be read, the job counts as failed, and `neverStarted` says so with
 * GitHub's words. The workflow's summary jobs do not count when they failed only because a job without a machine never ran.
 * `jobs` saves reading them again.
 */
export async function attemptFailures({ run, repository, runId, attempt, workflow, wait, jobs: known }) {
  const jobs = known ?? await attemptJobs({ run, repository, runId, attempt, wait });
  const noMachine = [];
  const unexplained = [];
  for (const job of jobs.filter(neverStarted)) {
    try {
      const notes = await readGitHub(() => JSON.parse(run('gh', ['api', `repos/${repository}/check-runs/${job.id}/annotations?per_page=100`])),
        { what: `reading why job ${job.id} did not start`, wait });
      const reasons = notes.filter((note) => (note.annotation_level ?? 'failure') === 'failure').map(({ message }) => message ?? '');
      if (reasons.some((message) => NO_MACHINE.test(message))) noMachine.push(job.name);
      else unexplained.push({ name: job.name, why: reasons[0] ? `GitHub says: ${reasons[0].split('\n')[0].slice(0, 200)}` : 'GitHub gives no reason' });
    } catch (error) {
      if (error instanceof GitHubLoginError) throw error;
      unexplained.push({ name: job.name, why: 'GitHub\'s reason could not be read' });
    }
  }
  const onlyReported = (job) => noMachine.length > 0 && (SUMMARY_JOBS[workflow] ?? []).some(({ name, step }) => job.name === name && failedOnlyIn(job, step));
  return { failed: failedJobNames(jobs.filter((job) => !noMachine.includes(job.name) && !onlyReported(job))), noMachine,
    ...(unexplained.length > 0 ? { neverStarted: unexplained } : {}) };
}

/**
 * The tests that turned a job red, by the notes Jest's reporter for GitHub leaves on it: file and name. GitHub's own notes
 * have no title. Empty when the notes cannot be read or name none: which jobs failed is known without them.
 */
export async function failedTests({ run, repository, job, wait }) {
  try {
    const notes = await readGitHub(() => JSON.parse(run('gh', ['api', `repos/${repository}/check-runs/${job.id}/annotations?per_page=100`])),
      { what: `reading which tests failed in job ${job.id}`, wait });
    return [...new Set(notes.filter((note) => note.annotation_level === 'failure' && note.title).map(({ path: file, title }) => `${file}: ${title}`))];
  } catch (error) {
    if (error instanceof GitHubLoginError) throw error;
    return [];
  }
}

/** The failed jobs of an attempt in words, those that never started apart: no FLUJO code ran in them. */
export function failedJobsText({ failed = [], neverStarted: unexplained = [] }) {
  const ran = failed.filter((name) => !unexplained.some((entry) => entry.name === name));
  return [...(ran.length > 0 ? [`Failed jobs: ${ran.join(', ')}.`] : []),
    ...(unexplained.length > 0 ? [`Never started, so no FLUJO code ran there: ${unexplained.map(({ name, why }) => `${name} (${why})`).join('; ')}.`] : [])].join(' ');
}

/**
 * In which attempts before `attempt` each of these jobs ran and failed, so that a job that now waits for a machine never
 * hides that it is red.
 */
export async function failedBefore({ run, repository, runId, attempt, names, wait }) {
  if (attempt <= 1 || names.length === 0) return [];
  const jobs = await readGitHub(() => jobsOf(run, `repos/${repository}/actions/runs/${runId}/jobs?filter=all`), { what: `reading every attempt of run ${runId}`, wait });
  const attempts = new Map(names.map((name) => [name, new Set()]));
  for (const job of jobs.filter(({ conclusion }) => FAILED_JOB.includes(conclusion))) {
    if (!attempts.has(job.name) || job.run_attempt >= attempt || neverStarted(job)) continue;
    const itself = job.conclusion !== 'cancelled' || job.steps?.some((step) => step.conclusion === 'failure')
      || (job.steps?.length > 0 && ranOutOfTime(job, await readGitHub(() => notesOf({ run, repository, job }), { what: `reading why job ${job.id} was cancelled`, wait })));
    if (itself) attempts.get(job.name).add(job.run_attempt);
  }
  return [...attempts].filter(([, found]) => found.size > 0).map(([name, found]) => ({ name, attempts: [...found].sort((a, b) => a - b) }));
}

const listed = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
/** What failedBefore found, as a sentence, or nothing. */
export const failedBeforeText = (jobs = []) => (jobs.length === 0 ? '' : `But before that, ${jobs.map(({ name, attempts }) => `${name} really failed in attempt${attempts.length === 1 ? '' : 's'} ${listed(attempts)}`).join('; ')}, so it may well be red again once it gets a machine.`);

/** Whether GitHub finding no machine is all that went wrong in an attempt: none of its jobs ran and failed. */
export const onlyLackedMachine = ({ failed, noMachine }) => failed.length === 0 && noMachine.length > 0;

const LONGEST_MACHINE_PAUSE_MS = 24 * 60 * 60_000;
/**
 * When to ask GitHub for a machine again, after an attempt that only lacked one: a quarter of the time the run has taken
 * so far, at most a day. GitHub itself looks for 15 to 45 minutes before it gives up, so the first tries follow each other
 * closely, and a shortage of days still leaves enough of GitHub's 50 attempts to last until its rerun window closes.
 */
export const machineRetryAt = ({ createdAt, endedAt }) => endedAt + Math.min(LONGEST_MACHINE_PAUSE_MS, Math.round((endedAt - createdAt) / 4));

/**
 * Whether a run has failed `tries` times, not counting attempts in which GitHub only had no machine free. `newest` is what
 * attemptFailures said of its newest attempt, and `read` reads an earlier one. Reads backwards from there and only while the
 * answer is open, so a run with fewer attempts than `tries` costs no call.
 */
export async function triesUsedUp({ run, repository, runId, attempt, workflow, tries, newest, wait, read = attemptFailures }) {
  let used = 0;
  for (let number = attempt; number >= 1 && used < tries && used + number >= tries; number--) {
    const found = number === attempt && newest ? newest : await read({ run, repository, runId, attempt: number, workflow, wait });
    if (!onlyLackedMachine(found)) used++;
  }
  return used >= tries;
}

/**
 * Polls a run until it succeeds, rerunning its failed jobs up to `reruns` times. Polling instead of
 * gh run watch keeps the event loop free, so several runs can be followed at once (#1660). A run a
 * person cancelled is never rerun, and `whyNotRerun(state, { lackedMachine })` may refuse a rerun with its reason. It is
 * also asked once no rerun is left, so that the error can say what is red. An attempt in which GitHub only had no machine
 * free uses up none of the reruns: it is rerun after a pause until the deadline.
 */
export async function followRunToSuccess({ run, repository, runId, label = `Run ${runId}`, deadline, reruns = 0, whyNotRerun = async () => null,
  wait = sleep, now = Date.now, pause = 60_000, log = console.log }) {
  const url = `https://github.com/${repository}/actions/runs/${runId}`;
  let judged = { attempt: 0, found: { failed: [], noMachine: [] } };
  // The release supervisor finds GitHub's own words in the log and then tries again later (release-failure.mjs).
  const waitedFor = () => (onlyLackedMachine(judged.found)
    ? ` GitHub had no machine free for ${judged.found.noMachine.join(', ')} (not acquired by Runner), so no FLUJO code failed there.` : '');
  const tooLate = (why) => new Error(`${label} did not finish in time: ${url}${waitedFor()}${why ? ` Last GitHub error: ${why}` : ''}`);
  const read = (what, action) => readGitHub(action, { what, wait, now, deadline, budgetMs: Infinity }).catch((error) => {
    throw isTransientGitHubError(error) ? tooLate(reasonAndOutlook(error)) : error;
  });
  const readRun = () => read(`reading ${label}`, () => JSON.parse(run('gh', ['api', `repos/${repository}/actions/runs/${runId}`])));
  let rerunsLeft = reruns;
  let rerunOf = 0;
  let rerunAt = 0;
  let shown = '';
  for (;;) {
    if (deadline - now() <= 0) throw tooLate();
    const state = await readRun();
    const attempt = state?.run_attempt ?? 1;
    const waitingForRerun = state?.status === 'completed' && attempt <= rerunOf;
    if (waitingForRerun && now() - rerunAt > RERUN_START_MS) throw new Error(`${label} was rerun, but GitHub did not start attempt ${rerunOf + 1} within ten minutes: ${url}`);
    if (state?.status === 'completed' && !waitingForRerun) {
      if (state.conclusion === 'success') return { attempts: attempt };
      const ended = `${label} concluded ${state.conclusion} after ${plural(attempt)}: ${url}`;
      if (!RERUN_CONCLUSIONS.includes(state.conclusion)) throw new Error(ended);
      let refusal;
      let lackedMachine = false;
      try {
        if (attempt >= MAX_RUN_ATTEMPTS) refusal = `GitHub allows at most ${MAX_RUN_ATTEMPTS} attempts.`;
        else {
          if (judged.attempt !== attempt) {
            judged = { attempt, found: await read(`reading why ${label} failed`, () => attemptFailures({ run, repository, runId, attempt, wait })) };
            if (onlyLackedMachine(judged.found)) log(`::warning::GitHub had no machine free for ${judged.found.noMachine.join(', ')} of ${label}; it is asked again after a pause: ${url}`);
          }
          lackedMachine = onlyLackedMachine(judged.found);
          const retryAt = lackedMachine ? machineRetryAt({ createdAt: Date.parse(state.created_at), endedAt: Date.parse(state.updated_at) }) : 0;
          if (now() < retryAt) {
            await wait(Math.max(0, Math.min(pause, retryAt - now(), deadline - now())));
            continue;
          }
          refusal = state.conclusion === 'cancelled' && !(await read(`reading the jobs of ${label}`, () => stoppedByGitHub({ run, repository, runId, attempt })))
            ? 'it was cancelled, not stopped by a time limit.' : await whyNotRerun(state, { lackedMachine });
        }
      } catch (error) {
        if (error instanceof GitHubLoginError) throw error;
        refusal = error.message;
      }
      if (refusal) throw new Error(`${ended} It is not rerun: ${refusal}`);
      if (!lackedMachine && rerunsLeft <= 0) throw new Error(ended);
      log(`::warning::${label} concluded ${state.conclusion} on attempt ${attempt}; rerunning its failed jobs: ${url}`);
      try {
        await read(`rerunning ${label}`, () => run('gh', ['run', 'rerun', String(runId), '--repo', repository, '--failed']));
      } catch (error) {
        if (error instanceof GitHubLoginError) throw error;
        const after = await readRun();
        if (!((after?.run_attempt ?? 1) > attempt || ACTIVE.includes(after?.status))) throw new Error(`${ended} Its rerun failed: ${reasonOf(error)}`, { cause: error });
      }
      if (!lackedMachine) rerunsLeft--;
      rerunOf = attempt;
      rerunAt = now();
      continue;
    }
    if (!waitingForRerun && !ACTIVE.includes(state?.status)) throw new Error(`${label} has an unexpected status ${state?.status}: ${url}`);
    const progress = `${state.status}, attempt ${attempt}`;
    if (progress !== shown) log(`${label} is ${progress}: ${url}`);
    shown = progress;
    await wait(Math.max(0, Math.min(pause, deadline - now())));
  }
}

/**
 * Reruns the failed jobs of `attempt` of a run, then waits until GitHub shows a newer attempt or the run going again,
 * so the old attempt's result is never read as the rerun's. Returns false when the run had already moved on, and
 * reruns nothing then.
 */
export async function rerunFailedJobs({ run, repository, runId, attempt, wait = sleep, now = Date.now, pause = 5_000, limitMs = RERUN_START_MS }) {
  const readRun = () => readGitHub(() => JSON.parse(run('gh', ['api', `repos/${repository}/actions/runs/${runId}`])), { what: `reading run ${runId}`, wait, now });
  const movedOn = (state) => (state?.run_attempt ?? 1) > attempt || ACTIVE.includes(state?.status);
  if (movedOn(await readRun())) return false;
  try {
    await readGitHub(() => run('gh', ['run', 'rerun', String(runId), '--repo', repository, '--failed']), { what: `rerunning run ${runId}`, wait, now });
  } catch (error) {
    if (error instanceof GitHubLoginError || !movedOn(await readRun())) throw error;
    return true;
  }
  const stopAt = now() + limitMs;
  for (;;) {
    if (movedOn(await readRun())) return true;
    if (now() >= stopAt) {
      throw new Error(`Run ${runId} was rerun, but GitHub did not show attempt ${attempt + 1} within ${Math.round(limitMs / 60_000)} minutes: https://github.com/${repository}/actions/runs/${runId}`);
    }
    await wait(pause);
  }
}

/**
 * Writes to GitHub, waiting out outages and rate limits (which reset within the hour). `done()` tells
 * whether a write that reported an error took effect anyway, so a retry never writes twice.
 */
export async function writeGitHub(write, { what, done = () => false, wait = sleep, now = Date.now, budgetMs = 65 * 60_000 } = {}) {
  const stopAt = now() + budgetMs;
  for (let attempt = 0; ; attempt++) {
    try {
      return await write();
    } catch (error) {
      if (isLoginError(error)) {
        throw new GitHubLoginError(`GitHub refused the login while ${what} (${reasonOf(error)}). Sign in again with gh auth login, or give the job a valid GH_TOKEN.`);
      }
      if (await readGitHub(() => done(error), { what: `checking whether ${what} took effect`, wait, now })) return undefined;
      const delay = Math.min(5 * 60_000, 2_000 * 2 ** attempt);
      if (!isTransientGitHubError(error)) throw error;
      if (now() + delay > stopAt) throw gaveUp(error);
      console.warn(`GitHub did not take ${what} (${reasonOf(error)}); trying again in ${Math.round(delay / 1000)}s.`);
      await wait(delay);
    }
  }
}

// gh run watch --exit-status also fails when one of its own API calls fails, so a
// failed watch is settled by the run's own status: still going → watch again (#1624).
export async function watchRunToSuccess({ run, repository, runId, label = `Run ${runId}`, deadline, late, wait = sleep, now = Date.now, pause = 15_000 }) {
  const url = `https://github.com/${repository}/actions/runs/${runId}`;
  const tooLate = (why) => new Error(`${late ?? `${label} did not finish in time: ${url}`}${why ? ` Last GitHub error: ${why}` : ''}`);
  const readRun = () => JSON.parse(run('gh', ['api', `repos/${repository}/actions/runs/${runId}`]));
  let stubborn = 0;
  for (;;) {
    const remaining = deadline - now();
    if (remaining <= 0) throw tooLate();
    let watchError;
    try {
      run('gh', ['run', 'watch', String(runId), '--repo', repository, '--exit-status', '--interval', '15'],
        { stdio: ['ignore', 'inherit', 'pipe'], timeout: remaining });
      return;
    } catch (error) {
      watchError = error;
    }
    let state;
    try {
      // Only the watch deadline bounds this read: an outage of any length within it is waited out.
      state = await readGitHub(readRun, { what: `reading ${label}`, wait, now, deadline, budgetMs: Infinity });
    } catch (error) {
      if (isTransientGitHubError(error)) throw tooLate(reasonAndOutlook(error));
      throw error;
    }
    if (state?.status === 'completed') {
      if (state.conclusion === 'success') return;
      throw new Error(`${label} concluded ${state.conclusion}: ${url}`);
    }
    if (!ACTIVE.includes(state?.status)) throw new Error(`${label} has an unexpected status ${state?.status}: ${url}`);
    stubborn = isTransientGitHubError(watchError) ? 0 : stubborn + 1;
    if (stubborn >= STUBBORN_WATCH_FAILURES) {
      throw new Error(`Watching ${label} failed ${stubborn} times in a row for a reason other than a GitHub outage (${reasonOf(watchError)}): ${url}`);
    }
    console.warn(`Watching ${label} stopped (${reasonOf(watchError)}) while it is still ${state.status}; watching it again.`);
    await wait(Math.max(0, Math.min(pause, deadline - now())));
  }
}
