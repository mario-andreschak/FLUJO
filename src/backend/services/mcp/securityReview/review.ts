import type { McpSecurityReview } from '@/shared/mcpSecurityReview';
import { createLogger } from '@/utils/logger';
import { WaitingLine } from '@/utils/waitingLine';
import { fetchGithubReviewSource, GithubLimitReached, UnsupportedReviewSource } from './githubSource';
import { normalizeSkillSpectorReport, REVIEW_LIMITATIONS } from './report';
import { runSkillSpector } from './runner';

const log = createLogger('backend/services/mcp/securityReview/review');
const SOURCE_ARRIVES_WITHIN_MS = 5 * 60_000;

declare global {
  var __flujoSourceReviews: WaitingLine | undefined;
}
/** One check at a time for the whole installation. Whoever asks meanwhile waits. */
const reviews = globalThis.__flujoSourceReviews ??= new WaitingLine({ places: () => 1, alwaysEnds: true });

export async function reviewMcpGithubSource(repositoryUrl: string, revision?: string, requestSignal?: AbortSignal): Promise<McpSecurityReview> {
  let source: McpSecurityReview['source'];
  const failure = (status: McpSecurityReview['status'], message: string): McpSecurityReview =>
    ({ status, message, ...(source ? { source } : {}), limitations: [...REVIEW_LIMITATIONS] });
  const signal = requestSignal ?? new AbortController().signal;
  try {
    return await reviews.run(async () => {
      signal.throwIfAborted();
      const captured = await fetchGithubReviewSource(repositoryUrl, revision, AbortSignal.any([signal, AbortSignal.timeout(SOURCE_ARRIVES_WITHIN_MS)]));
      source = captured.source;
      signal.throwIfAborted();
      const report = normalizeSkillSpectorReport(await runSkillSpector(captured.files, signal), captured.source);
      signal.throwIfAborted();
      return captured.leftOut.length === 0 ? report : { ...report, status: 'partial', leftOut: captured.leftOut };
    }, { signal });
  } catch (error) {
    if (signal.aborted) return failure('cancelled', 'Source review was cancelled.');
    if (error instanceof UnsupportedReviewSource) return failure('unsupported', error.message);
    log.warn('The source of an app could not be checked', { repositoryUrl, error });
    if (error instanceof GithubLimitReached) {
      return { ...failure('unavailable', 'GitHub allows no further requests at the moment.'), ...(error.until ? { githubAgainAt: error.until } : {}) };
    }
    return failure('unavailable', 'Source review is unavailable. The log of FLUJO names the reason.');
  }
}
