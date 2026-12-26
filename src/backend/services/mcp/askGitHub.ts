import { createLogger } from '@/utils/logger';

const log = createLogger('backend/services/mcp/askGitHub');

const GITHUB_API = 'https://api.github.com';
const REQUEST_TIMEOUT_MS = 12_000;

type Count = 'search' | 'other';

/** GitHub counts searches apart from all other questions. When one count is used up: the time from which it answers again. */
const answersAgainAt = new Map<Count, number>();

/** When GitHub answers again, if it turned this question away because too many were asked. */
function usedUpUntil(response: Response): number | undefined {
  if (response.status !== 403 && response.status !== 429) return undefined;
  const seconds = Number(response.headers.get('retry-after'));
  if (seconds > 0) return Date.now() + seconds * 1000;
  return response.headers.get('x-ratelimit-remaining') === '0' ? Number(response.headers.get('x-ratelimit-reset')) * 1000 || undefined : undefined;
}

/**
 * GitHub's answer to a question about public things, or null when it gives none now. Whoever set GITHUB_TOKEN in
 * Settings may ask far more often. Once the questions are used up, nobody asks until GitHub said it answers again.
 */
export async function askGitHub(path: string, signal: AbortSignal): Promise<Response | null> {
  signal.throwIfAborted();
  const count: Count = path.startsWith('/search/') ? 'search' : 'other';
  if (Date.now() < (answersAgainAt.get(count) ?? 0)) return null;
  const token = process.env.GITHUB_TOKEN;
  try {
    const response = await fetch(`${GITHUB_API}${path}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'FLUJO',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.any([AbortSignal.timeout(REQUEST_TIMEOUT_MS), signal]),
      cache: 'no-store',
    });
    const until = usedUpUntil(response);
    if (until === undefined) return response;
    answersAgainAt.set(count, until);
    log.info(`GitHub answers questions about apps again at ${new Date(until).toISOString()}`);
    return null;
  } catch (error) {
    signal.throwIfAborted();
    log.info(`GitHub did not answer (${path})`, error instanceof Error ? error.message : error);
    return null;
  }
}
