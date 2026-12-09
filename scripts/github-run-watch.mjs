import { setTimeout as sleep } from 'node:timers/promises';

const LOGIN = /HTTP 401|Bad credentials|Requires authentication|gh auth login|GH_TOKEN environment variable/i;
const TRANSIENT = /HTTP 5\d\d|HTTP 429|rate limit|server error|bad gateway|service unavailable|gateway time-?out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ECONNABORTED|EAI_AGAIN|ENOTFOUND|EPIPE|socket hang up|connection reset|unexpected EOF|TLS handshake timeout|i\/o timeout/i;
const ACTIVE = ['queued', 'in_progress', 'waiting', 'pending', 'requested'];

const details = (error) => [error?.message, error?.stderr?.toString(), error?.code].filter(Boolean).join('\n');

export const reasonOf = (error) => (error?.stderr?.toString().trim() || error?.message || String(error))
  .replace(/\s+/g, ' ').slice(0, 300);

export const isLoginError = (error) => LOGIN.test(details(error));

export const isTransientGitHubError = (error) => !isLoginError(error) && TRANSIENT.test(details(error));

// Reads from GitHub survive brief server errors, timeouts and dropped connections (#1624).
export async function readGitHub(read, { what, wait = sleep, now = Date.now, budgetMs = 10 * 60_000, deadline = Infinity } = {}) {
  const stopAt = Math.min(now() + budgetMs, deadline);
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (isLoginError(error)) {
        throw new Error(`GitHub refused the login while ${what} (${reasonOf(error)}). Sign in again with gh auth login, or give the job a valid GH_TOKEN.`);
      }
      const delay = Math.min(60_000, 2_000 * 2 ** attempt);
      if (!isTransientGitHubError(error) || now() + delay > stopAt) throw error;
      console.warn(`GitHub was briefly unavailable while ${what} (${reasonOf(error)}); trying again in ${delay / 1000}s.`);
      await wait(delay);
    }
  }
}

// gh run watch --exit-status also fails when one of its own API calls fails, so a
// failed watch is settled by the run's own status: still going → watch again (#1624).
export async function watchRunToSuccess({ run, repository, runId, label = `Run ${runId}`, deadline, late, wait = sleep, now = Date.now, pause = 15_000 }) {
  const url = `https://github.com/${repository}/actions/runs/${runId}`;
  const readRun = () => JSON.parse(run('gh', ['api', `repos/${repository}/actions/runs/${runId}`]));
  for (;;) {
    const remaining = deadline - now();
    if (remaining <= 0) throw new Error(late ?? `${label} did not finish in time: ${url}`);
    let watchError;
    try {
      run('gh', ['run', 'watch', String(runId), '--repo', repository, '--exit-status', '--interval', '15'], { stdio: 'inherit', timeout: remaining });
      return;
    } catch (error) {
      watchError = error;
    }
    const state = await readGitHub(readRun, { what: `reading ${label}`, wait, now, deadline });
    if (state?.status === 'completed') {
      if (state.conclusion === 'success') return;
      throw new Error(`${label} concluded ${state.conclusion}: ${url}`);
    }
    if (!ACTIVE.includes(state?.status)) throw new Error(`${label} has an unexpected status ${state?.status}: ${url}`);
    console.warn(`Watching ${label} stopped (${reasonOf(watchError)}) while it is still ${state.status}; watching it again.`);
    await wait(Math.max(0, Math.min(pause, deadline - now())));
  }
}
