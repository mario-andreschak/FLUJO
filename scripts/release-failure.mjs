import { attemptJobs, neverStarted, NO_MACHINE, onlyReports, ranOutOfTime, readGitHub, readJobLog, reasonAndOutlook, USUALLY_PASSES } from './github-run-watch.mjs';
import { RESULT_MOVES } from './verification-contract.mjs';

/** GitHub's own sentences for a machine that went away or never came. */
const MACHINE_LOST = ['The runner has received a shutdown signal', 'lost communication with the server', 'The hosted runner encountered an error',
  NO_MACHINE.source, 'Runner .* (?:did not respond|went offline)', 'The operation was canceled because the runner'];
/** What an image registry answers when it only stumbles, unmistakable in any log. The image release tries a call again on the same words. */
export const REGISTRY_STUMBLES = ['unknown blob', 'blob upload unknown', 'blob unknown to registry', 'toomanyrequests', 'Client\\.Timeout exceeded'];
/** A connection this machine itself refuses is the tested app being down, which is a real failure. */
const REFUSED_ELSEWHERE = 'ECONNREFUSED (?!127\\.|::1|0\\.0\\.0\\.0|localhost)\\S+:\\d+';
/**
 * Why a check failed, read from its failed jobs, so a release reruns only what bad luck broke (#1823).
 * A passing glitch is the runner or the network failing under the job: running it again can pass.
 * Anything else is a real failure: the same step fails with the same error however often it runs.
 */
const PASSING_GLITCH = new RegExp([...MACHINE_LOST, ...REGISTRY_STUMBLES, USUALLY_PASSES, REFUSED_ELSEWHERE,
  'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'socket hang up', 'Could not resolve host', 'TLS handshake timeout',
  'i/o timeout', 'connection reset by peer', 'stream error: stream ID', 'npm (?:ERR!|error) network', 'HTTP 50[234]', '50[234] (?:Bad Gateway|Service Unavailable|Gateway Time-?out)',
  'API rate limit exceeded', 'secondary rate limit', 'Failed to (?:download|fetch) action',
].join('|'), 'i');
const MACHINE_GLITCH = new RegExp(MACHINE_LOST.join('|'), 'i');
/**
 * Words a test runner or an assertion prints: the check found a bug, whatever else the log says. The release's own word
 * that a run it follows failed for good counts the same: what that run said is only quoted behind it.
 */
const REAL_FAILURE = /^\s*(?:FAIL\s+\S|●\s(?!Console\s*$)|✕\s|not ok \d+|# fail [1-9])|AssertionError|Tests:\s+\d+ failed|Expected:|Received:|failed for a real reason|it was already rerun (?:once|\d+ times)/m;
/** Lines that name what is red: a failed test file, a failed test, a failed step of FLUJO's own journeys (✗), or an error. */
const TELLING = /^(?:FAIL\s+\S.*|●\s(?!Console$).+|[✕✗]\s.+|not ok \d+.+|##\[error\].+|::error::.+|\w*Error: .+)$/;
const FAILED_TEST = /^(?:FAIL\s|●\s.+ › |✕\s|not ok )/;
const ONLY_EXIT_CODE = /^Process completed with exit code \d+\.?$/;
/** Lines about trouble the step got past, so not why it failed: a call tried again, a run rerun, a warning. */
const GOT_PAST = /(?:trying|watching it) again|retrying|try \d+ of \d+|^(?:##\[warning\]|::warning::|npm warn\b)/i;
/** The runner's words for a step that something outside it ended. */
const STOPPED = /^##\[error\](?:Process completed with exit code (?:130|137|143)\b|The operation was canceled|The runner has received a shutdown signal)/;
/** The first line of a step, or of the runner's cleanup. */
const STEP_BEGINS = /^(?:##\[group\]Run |Post job cleanup\.|Evaluate and set job outputs|Cleaning up orphan processes)/;
const TAIL_LINES = 60;
const MAX_TELLING = 6;
const CLOSING_LINES = 2;
const TELLING_LENGTH = 500;
/** GitHub refuses an issue or comment above 65,536 characters. A release issue holds at most two of these summaries. */
const SUMMARY_LENGTH = 20_000;
const FAILED = ['failure', 'timed_out'];
const TIMESTAMP = /^\uFEFF?(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)[\d.]*Z ?/;
const ADDRESS = /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?/g;

const isError = (text) => text.startsWith('##[error]');
const gotPast = (text) => GOT_PAST.test(text) && !REAL_FAILURE.test(text);

/** A log as lines, each with the second it was written; a line without a time of its own belongs to the line before it. */
function timedLines(log) {
  let at = null;
  return String(log ?? '').split(/\r?\n/).map((line) => {
    const time = TIMESTAMP.exec(line);
    if (time) at = Date.parse(`${time[1]}Z`);
    return { at, text: line.replace(TIMESTAMP, '') };
  });
}

/**
 * The lines the failed step wrote: what other steps or the cleanup ran into is not why it failed. GitHub gives a step's
 * times in whole seconds, so in its first and last second the lines of its neighbours are cut off where a step begins.
 * A log without times, or a job without a failed step, is taken whole.
 */
function linesOfStep(lines, times) {
  const [from, to] = [Date.parse(times?.started_at), Date.parse(times?.completed_at)];
  if (Number.isNaN(from) || Number.isNaN(to) || lines.every(({ at }) => at === null)) return lines.map(({ text }) => text);
  const during = lines.filter(({ at }) => at !== null && at >= from && at <= to);
  const error = during.findIndex(({ text }) => isError(text));
  const next = error === -1 ? -1 : during.findIndex(({ at, text }, index) => index > error && at === to && STEP_BEGINS.test(text));
  const own = next === -1 ? during : during.slice(0, next);
  const first = own.findLastIndex(({ at, text }) => at === from && STEP_BEGINS.test(text));
  return own.slice(Math.max(0, first)).map(({ text }) => text);
}

/**
 * What a step said right before its last error, without the trouble it got past. A step that was stopped while it still
 * tried again did not get past it, so that line stays.
 */
function lastWords(lines) {
  const lastError = lines.findLastIndex(isError);
  const next = lastError === -1 ? -1 : lines.findIndex((text, index) => index > lastError && STEP_BEGINS.test(text));
  const said = lines.slice(Math.max(0, (lastError === -1 ? lines.length : lastError + 1) - TAIL_LINES), next === -1 ? lines.length : next);
  const stoppedAfter = (index) => STOPPED.test(said.slice(index + 1).find((text) => text.trim() !== '') ?? '');
  return said.filter((text, index) => !gotPast(text) || stoppedAfter(index)).join('\n');
}

/** What is red: what the failed step names, else the failed tests of the steps before it and the last thing the failed step said. */
function redLines(lines, own, words) {
  const named = tellingIn(own).filter((text) => !ONLY_EXIT_CODE.test(text));
  if (named.length > 0) return named;
  const closing = words.split('\n').map((text) => text.trim()).filter((text) => text !== '' && !text.startsWith('##[')).slice(-CLOSING_LINES);
  return [...tellingIn(lines.map(({ text }) => text)).filter((text) => FAILED_TEST.test(text)), ...closing];
}
const tellingIn = (lines) => lines.map((text) => text.trim()).filter((text) => TELLING.test(text) && !gotPast(text))
  .map((text) => text.replace(/^(?:##\[error\]|::error::)/, ''));

/**
 * What one failed job says. The failed step's last words decide, and a test failure anywhere in that step wins. The job's
 * notes repeat errors of every step, so they count only for what no step can say: that GitHub lost the machine, and then
 * only while the step had not already failed by itself. A step that only moves test results between machines can fail for
 * nothing else than GitHub's storage. `times` are the failed step's, from GitHub's jobs data.
 */
export function classifyJob({ name, step = null, times = null, notes = [], log = '', unread = null, started = true }) {
  const lines = timedLines(log);
  const own = linesOfStep(lines, times);
  const real = REAL_FAILURE.test([...own, ...(unread ? notes : [])].join('\n'));
  const failedByItself = step !== null && own.some(isError) && !own.some((text) => STOPPED.test(text));
  const words = lastWords(own);
  const moved = Object.values(RESULT_MOVES).includes(step) ? ['GitHub did not move the test results'] : null;
  const glitch = real ? null : PASSING_GLITCH.exec(words) ?? moved ?? (failedByItself ? null : MACHINE_GLITCH.exec(notes.join('\n')));
  const newNotes = notes.map((note) => note.trim()).filter((note) => !lines.some(({ text }) => isError(text) && text.includes(note.split('\n')[0])));
  const telling = [...new Set([...redLines(lines, own, glitch ? '' : words), ...newNotes])]
    .filter((text) => !ONLY_EXIT_CODE.test(text)).slice(0, MAX_TELLING).map((text) => text.slice(0, TELLING_LENGTH));
  return { name, step, glitch: Boolean(glitch), telling, why: glitch?.[0] ?? null, unread: real || glitch ? null : unread, ...(started ? {} : { started }) };
}

/**
 * All failed jobs of one attempt: a glitch only when every one of them is. It is undecided when none is known to be real
 * but a log could not be read, or GitHub lists no failed job at all: that is no reason to rerun, and none to call the
 * failure real either. `noMachine` says that GitHub finding no machine is all that went wrong.
 */
export function classifyFailure(jobs) {
  const glitch = jobs.length > 0 && jobs.every((job) => job.glitch);
  const undecided = !glitch && jobs.every((job) => job.glitch || job.unread);
  const noMachine = glitch && jobs.every((job) => NO_MACHINE.test(job.why));
  return { glitch, undecided, noMachine, jobs, summary: describeFailure(jobs) };
}

/** Whether running the failed jobs again can help: each of them met a passing glitch, or never started and so ran no FLUJO code. */
export const rerunCanHelp = (failure) => failure?.glitch === true
  || (failure?.jobs?.length > 0 && failure.jobs.every((job) => job.glitch || job.started === false));

/** One part per failed job, saying where it failed and what is red. Real failures come first, so a summary that gets too long loses none of them to passing trouble. */
export function describeFailure(jobs) {
  if (jobs.length === 0) return 'no failed job was found';
  const parts = [...jobs].sort((a, b) => Number(isKnownReal(b)) - Number(isKnownReal(a))).map(describeJob);
  let length = 0;
  const cut = parts.findIndex((part, index) => (length += part.length) > SUMMARY_LENGTH && index > 0);
  if (cut === -1) return parts.join('; ');
  return [...parts.slice(0, cut), `and ${parts.length - cut} more failed job${parts.length - cut === 1 ? '' : 's'}, which the run itself shows`].join('; ');
}
const isKnownReal = (job) => !job.glitch && !job.unread;
const describeJob = (job) => `${job.name}${job.step ? ` › ${job.step}` : ''}${job.glitch ? ` (passing glitch: ${job.why})` : ''}${job.unread ? ` (its log could not be read: ${job.unread})` : ''}`
  + `${job.telling.length ? `: ${job.telling.join(' | ')}` : ''}`;

/** The same failure twice: the same jobs failed in the same steps. A rerun of it never helps. */
export const sameFailure = (a, b) => Boolean(a && b) && a.jobs.length > 0
  && JSON.stringify(a.jobs.map((job) => [job.name, job.step]).sort()) === JSON.stringify(b.jobs.map((job) => [job.name, job.step]).sort());

/**
 * Reads why one attempt of a run failed. A job that never got a machine is a glitch; the failed step's part of the log
 * decides for the others. A job GitHub cancelled at its time limit failed too, and a job that only reports on the others
 * does not count beside them. A log that cannot be read is said to be unread, so nothing is rerun on a guess.
 */
export async function readAttemptFailure({ run, repository, runId, attempt, jobs, wait, now }) {
  const all = jobs ?? await attemptJobs({ run, repository, runId, attempt, wait, now });
  const read = (endpoint, what) => readGitHub(() => run('gh', ['api', `repos/${repository}/${endpoint}`]), { what, wait, now });
  const failed = [];
  for (const job of all.filter((entry) => FAILED.includes(entry.conclusion) || entry.conclusion === 'cancelled')) {
    const neverRan = job.conclusion === 'cancelled' && !job.runner_name && !job.steps?.length;
    let notes = [];
    try {
      notes = JSON.parse(await read(`check-runs/${job.id}/annotations?per_page=100`, `reading the notes of job ${job.id}`))
        .filter((note) => (note.annotation_level ?? 'failure') === 'failure').map(({ message }) => message ?? '');
    } catch { /* the log still decides */ }
    const failedStep = (job.steps ?? []).find((entry) => FAILED.includes(entry.conclusion));
    // A release run cancels itself when main is red, which can reach the job that found it before that job has ended.
    if (job.conclusion === 'cancelled' && !neverRan && !failedStep && !ranOutOfTime(job, notes)) continue;
    const step = failedStep ?? (job.steps ?? []).find((entry) => entry.conclusion === 'cancelled') ?? null;
    let log = '';
    const started = !neverStarted(job);
    let unread = started ? null : 'it never started, so it has none';
    if (!neverRan) {
      try {
        log = await readJobLog({ run, repository, jobId: job.id, wait, now });
      } catch (error) {
        // The words of the error are kept the same from one read to the next: the supervisor comments when they change.
        unread = reasonAndOutlook(error).replace(ADDRESS, '<address>');
      }
    }
    failed.push({ job, found: classifyJob({ name: job.name, step: step?.name ?? null, times: step, notes, log, unread, started }) });
  }
  const causes = failed.filter(({ job }) => !onlyReports(job));
  return classifyFailure((causes.length > 0 ? causes : failed).map(({ found }) => found));
}
