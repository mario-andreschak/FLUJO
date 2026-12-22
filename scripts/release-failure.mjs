import { attemptJobs, readGitHub, readJobLog, reasonOf } from './github-run-watch.mjs';

/**
 * Why a check failed, read from its failed jobs, so a release reruns only what bad luck broke (#1823).
 * A passing glitch is the runner or the network failing under the job: running it again can pass.
 * Anything else is a real failure: the same step fails with the same error however often it runs.
 */
export const PASSING_GLITCH = new RegExp([
  'The runner has received a shutdown signal', 'lost communication with the server', 'The hosted runner encountered an error',
  'not acquired by Runner', 'Runner .* (?:did not respond|went offline)', 'The operation was canceled because the runner',
  'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNREFUSED', 'socket hang up', 'Could not resolve host', 'TLS handshake timeout',
  'i/o timeout', 'connection reset by peer', 'npm (?:ERR!|error) network', 'HTTP 50[234]', '50[234] (?:Bad Gateway|Service Unavailable|Gateway Time-?out)',
  'unknown blob', 'blob upload unknown', 'API rate limit exceeded', 'secondary rate limit', 'Failed to (?:download|fetch) action',
].join('|'), 'i');
/** Words a test runner or an assertion prints: the check found a bug, whatever else the log says. */
export const REAL_FAILURE = /^\s*(?:FAIL\s+\S|●\s|✕\s|not ok \d+|# fail [1-9])|AssertionError|Tests:\s+\d+ failed|Expected:|Received:/m;
/** Lines that name what is red: a failed test file, a failed test, or an error. */
const TELLING = /^\s*(?:FAIL\s+\S.*|●\s.+|✕\s.+|not ok \d+.+|##\[error\].+|::error::.+|\w*Error: .+)$/;
const ONLY_EXIT_CODE = /^(?:##\[error\])?Process completed with exit code \d+\.?$/;
/** Lines that only say a call is retried: an outage the step already survived, not why it failed. */
const RETRIED = /trying again|retrying|try \d+ of \d+/i;
const TAIL_LINES = 60;
const MAX_TELLING = 6;
const FAILED = ['failure', 'timed_out'];
const TIMESTAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z ?/;

const linesOf = (text) => String(text ?? '').split(/\r?\n/).map((line) => line.replace(TIMESTAMP, '')).filter((line) => !RETRIED.test(line));

/** The lines before the last error and all after it: uploads and cleanup after a failed step can fill the end of a log. */
const endOf = (lines) => {
  const lastError = lines.findLastIndex((line) => line.startsWith('##[error]'));
  return lines.slice(Math.max(0, (lastError === -1 ? lines.length : lastError + 1) - TAIL_LINES));
};

/** What one failed job says: its error notes and the end of its log decide, a test failure anywhere in the log wins. */
export function classifyJob({ name, step = null, notes = [], log = '', unread = null }) {
  const lines = linesOf(log);
  const tail = [...notes, ...endOf(lines)].join('\n');
  const telling = [...new Set([...lines.filter((line) => TELLING.test(line)).map((line) => line.trim()), ...notes].filter((line) => !ONLY_EXIT_CODE.test(line)))]
    .slice(0, MAX_TELLING).map((line) => line.replace(/^(?:##\[error\]|::error::)/, '').slice(0, 300));
  const real = REAL_FAILURE.test(lines.join('\n'));
  const glitch = !real && PASSING_GLITCH.test(tail);
  return { name, step, glitch, telling, why: glitch ? PASSING_GLITCH.exec(tail)[0] : null, unread };
}

/** All failed jobs of one attempt: a glitch only when every one of them is. */
export function classifyFailure(jobs) {
  const glitch = jobs.length > 0 && jobs.every((job) => job.glitch);
  return { glitch, jobs, summary: describeFailure(jobs) };
}

/** One line per failed job, saying where it failed and what is red. */
export function describeFailure(jobs) {
  if (jobs.length === 0) return 'no failed job was found';
  return jobs.map((job) => `${job.name}${job.step ? ` › ${job.step}` : ''}${job.glitch ? ` (passing glitch: ${job.why})` : ''}${job.unread ? ` (its log could not be read: ${job.unread})` : ''}`
    + `${job.telling.length ? `: ${job.telling.join(' | ')}` : ''}`).join('; ');
}

/** The same failure twice: the same jobs failed in the same steps. A rerun of it never helps. */
export const sameFailure = (a, b) => Boolean(a && b) && a.jobs.length > 0
  && JSON.stringify(a.jobs.map((job) => [job.name, job.step]).sort()) === JSON.stringify(b.jobs.map((job) => [job.name, job.step]).sort());

/**
 * Reads why one attempt of a run failed. A job that never got a machine is a glitch; a job's error notes and the end of
 * its log decide for the others. A log that cannot be read leaves the job real, so nothing is rerun on a guess.
 */
export async function readAttemptFailure({ run, repository, runId, attempt, jobs, wait }) {
  const all = jobs ?? await attemptJobs({ run, repository, runId, attempt, wait });
  const read = (endpoint, what) => readGitHub(() => run('gh', ['api', `repos/${repository}/${endpoint}`]), { what, wait });
  const failed = [];
  for (const job of all.filter((entry) => FAILED.includes(entry.conclusion) || (entry.conclusion === 'cancelled' && !entry.runner_name && !entry.steps?.length))) {
    const step = (job.steps ?? []).find((entry) => FAILED.includes(entry.conclusion))?.name ?? null;
    let notes = [];
    let log = '';
    let unread = null;
    try {
      notes = JSON.parse(await read(`check-runs/${job.id}/annotations?per_page=100`, `reading the notes of job ${job.id}`)).map(({ message }) => message ?? '');
    } catch { /* the log still decides */ }
    if (job.conclusion !== 'cancelled') {
      try {
        log = await readJobLog({ run, repository, jobId: job.id, wait });
      } catch (error) { unread = reasonOf(error); }
    }
    failed.push(classifyJob({ name: job.name, step, notes, log, unread }));
  }
  return classifyFailure(failed);
}
