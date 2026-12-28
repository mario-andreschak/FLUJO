const fetchSource = jest.fn(), runScanner = jest.fn();
jest.mock('@/backend/services/mcp/securityReview/githubSource', () => {
  const actual = jest.requireActual('@/backend/services/mcp/securityReview/githubSource');
  return { ...actual, fetchGithubReviewSource: (...args: unknown[]) => fetchSource(...args) };
});
jest.mock('@/backend/services/mcp/securityReview/runner', () => ({ runSkillSpector: (...args: unknown[]) => runScanner(...args) }));
import { reviewMcpGithubSource } from '@/backend/services/mcp/securityReview/review';
import { GithubLimitReached, UnsupportedReviewSource } from '@/backend/services/mcp/securityReview/githubSource';
const source = { repositoryUrl: 'https://github.com/a/b', revision: 'a'.repeat(40), digest: 'b'.repeat(64), fileCount: 1, bytes: 5 };
const files = [{ path: 'SKILL.md', content: Buffer.from('hello') }];
const result = () => ({ stdout: JSON.stringify({ metadata: { skillspector_version: '2.12.0', llm_requested: false, meta_analysis_applied: false }, analysis_completeness: { is_complete: true, status: 'complete', scope_exclusions: [], ledger_exceptions: [], analyzer_statuses: [], limitations: [] }, execution_successful: true, risk_assessment: { score: 10, severity: 'LOW' }, issues: [], suppressed_count: 0 }), exitCode: 0, imageId: `sha256:${'c'.repeat(64)}` });
beforeEach(() => {
  jest.resetAllMocks();
  fetchSource.mockResolvedValue({ source, files, leftOut: [] });
  runScanner.mockResolvedValue(result());
});
it('passes only captured files and cancellation signal to the scanner', async () => {
  expect((await reviewMcpGithubSource(source.repositoryUrl)).status).toBe('reviewed');
  expect(runScanner).toHaveBeenCalledWith(files, expect.any(AbortSignal));
});
it('does not start the scanner on incomplete source', async () => {
  fetchSource.mockRejectedValue(new UnsupportedReviewSource('LFS is unsupported.'));
  expect(await reviewMcpGithubSource(source.repositoryUrl)).toMatchObject({ status: 'unsupported', message: 'LFS is unsupported.' });
  expect(runScanner).not.toHaveBeenCalled();
});
it('hides source and scanner failure details', async () => {
  runScanner.mockRejectedValue(new Error('secret-token private filesystem path'));
  const review = await reviewMcpGithubSource(source.repositoryUrl);
  expect(review.status).toBe('unavailable');
  expect(JSON.stringify(review)).not.toContain('secret-token');
});
it('says when GitHub answers again', async () => {
  fetchSource.mockRejectedValue(new GithubLimitReached(1_798_441_200_000));
  expect(await reviewMcpGithubSource(source.repositoryUrl)).toMatchObject({ status: 'unavailable', githubAgainAt: 1_798_441_200_000 });
});
it('names what the scanner never saw', async () => {
  const leftOut = [{ path: 'demo.gif', why: 'too-large' }];
  fetchSource.mockResolvedValue({ source, files, leftOut });
  expect(await reviewMcpGithubSource(source.repositoryUrl)).toMatchObject({ status: 'partial', leftOut });
});
it('lets the next check wait until an aborted owned scanner has finished cleanup', async () => {
  let finish: (value: ReturnType<typeof result>) => void = () => { throw new Error('Missing scanner'); };
  let started: () => void = () => undefined;
  const ready = new Promise<void>(resolve => { started = resolve; });
  runScanner.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; started(); }));
  const controller = new AbortController();
  const first = reviewMcpGithubSource(source.repositoryUrl, undefined, controller.signal);
  await ready;
  controller.abort();
  expect(runScanner.mock.calls[0][1].aborted).toBe(true);
  const second = reviewMcpGithubSource(source.repositoryUrl);
  await new Promise(resolve => setImmediate(resolve));
  expect(runScanner).toHaveBeenCalledTimes(1);
  finish(result());
  expect((await first).status).toBe('cancelled');
  expect((await second).status).toBe('reviewed');
  expect(runScanner).toHaveBeenCalledTimes(2);
});
it('propagates request cancellation into source fetch without starting the scanner', async () => {
  fetchSource.mockImplementationOnce((_url: string, _revision: string, signal: AbortSignal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  }));
  const controller = new AbortController();
  const pending = reviewMcpGithubSource(source.repositoryUrl, undefined, controller.signal);
  await new Promise(resolve => setImmediate(resolve));
  expect(fetchSource).toHaveBeenCalledTimes(1);
  controller.abort();
  expect((await pending).status).toBe('cancelled');
  expect(runScanner).not.toHaveBeenCalled();
});
it('does not begin a check whose person has left', async () => {
  const controller = new AbortController();
  const pending = reviewMcpGithubSource(source.repositoryUrl, undefined, controller.signal);
  controller.abort();
  expect((await pending).status).toBe('cancelled');
  expect(fetchSource).not.toHaveBeenCalled();
});
it('gives up on a source that does not arrive, and is free for the next check', async () => {
  const deadline = new AbortController();
  const timeout = jest.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
  fetchSource.mockImplementationOnce((_url: string, _revision: string, signal: AbortSignal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('deadline')), { once: true });
  }));
  const pending = reviewMcpGithubSource(source.repositoryUrl);
  await new Promise(resolve => setImmediate(resolve));
  deadline.abort();
  expect((await pending).status).toBe('unavailable');
  expect(runScanner).not.toHaveBeenCalled();
  timeout.mockRestore();
  expect((await reviewMcpGithubSource(source.repositoryUrl)).status).toBe('reviewed');
});
