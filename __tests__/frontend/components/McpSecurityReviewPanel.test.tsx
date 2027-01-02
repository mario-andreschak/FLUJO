import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import McpSecurityReviewPanel from '@/frontend/components/mcp/McpSecurityReviewPanel';
import { __resetWorkspaceSelectionForTests, setSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import type { McpSecurityReview, SourceScannerState } from '@/shared/mcpSecurityReview';

const repositoryUrl = 'https://github.com/example/tools';
const report: McpSecurityReview = {
  status: 'partial', message: 'Do not render a backend configuration path',
  source: { repositoryUrl, revision: 'a'.repeat(40), digest: 'b'.repeat(64), fileCount: 2, bytes: 420 },
  scanner: { name: 'SkillSpector', version: '2.12.0', imageId: `sha256:${'c'.repeat(64)}`, mode: 'static', dependencyLookup: 'offline' },
  risk: { severity: 'HIGH', score: 70 },
  findings: [{ severity: 'HIGH', category: 'instructions', file: 'README.md', line: 4, message: '<img src=x onerror=alert(1)> [Click](javascript:alert(1))' }],
  limitations: ['No skill manifest was found.'],
};
let scanner: SourceScannerState = { state: 'ready' };
const reviewFetch = jest.fn();
const scannerFetch = jest.fn(async (_url: string, init?: RequestInit) => {
  if (init?.method === 'POST') scanner = { state: 'preparing', done: 3, steps: 11 };
  return { ok: true, json: async () => scanner };
});
const response = (review = report) => ({ ok: true, json: async () => ({ success: true, review }) });
function deferred() {
  let resolve!: (value: ReturnType<typeof response>) => void;
  const promise = new Promise<ReturnType<typeof response>>(done => { resolve = done; });
  return { promise, resolve };
}

const UNCHECKED = /connect the app without this check/;

describe('Optional MCP repository review', () => {
  beforeEach(() => {
    __resetWorkspaceSelectionForTests();
    window.localStorage.clear();
    scanner = { state: 'ready' };
    reviewFetch.mockReset().mockResolvedValue(response());
    scannerFetch.mockClear();
    global.fetch = jest.fn((url: string, init?: RequestInit) => url === '/api/mcp/security-review/scanner'
      ? scannerFetch(url, init) : reviewFetch(url, init)) as never;
  });
  afterEach(() => { jest.restoreAllMocks(); __resetWorkspaceSelectionForTests(); });

  it('suspends pending review on tab hide and rejects late evidence without restarting', async () => {
    const pending = deferred(); reviewFetch.mockReturnValueOnce(pending.promise);
    const { rerender } = render(<McpSecurityReviewPanel repositoryUrl={repositoryUrl} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check the source text' }));
    const signal = reviewFetch.mock.calls[0][1].signal as AbortSignal;
    rerender(<McpSecurityReviewPanel repositoryUrl={repositoryUrl} active={false} />);
    expect(signal.aborted).toBe(true);
    expect(screen.queryByRole('button', { name: 'Check the source text' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check the source text', hidden: true }));
    await act(async () => pending.resolve(response()));
    rerender(<McpSecurityReviewPanel repositoryUrl={repositoryUrl} />);
    expect(screen.getByText('Stopped.')).toBeInTheDocument();
    expect(screen.queryByText('Checked: 2 files · 420 B')).not.toBeInTheDocument();
    expect(reviewFetch).toHaveBeenCalledTimes(1);
  });

  it('preserves completed scanner evidence across tab suspension', async () => {
    const { rerender } = render(<McpSecurityReviewPanel repositoryUrl={repositoryUrl} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check the source text' }));
    await screen.findByText('Checked: 2 files · 420 B');
    rerender(<McpSecurityReviewPanel repositoryUrl={repositoryUrl} active={false} />);
    expect(screen.getByText('Checked: 2 files · 420 B')).not.toBeVisible();
    rerender(<McpSecurityReviewPanel repositoryUrl={repositoryUrl} />);
    expect(screen.getByText('Checked: 2 files · 420 B')).toBeVisible();
    expect(reviewFetch).toHaveBeenCalledTimes(1);
  });

  it('says the size with its unit and shows the first of many places, which are the worst, and the others on a click', async () => {
    const findings = Array.from({ length: 500 }, (_, place) => ({ severity: 'LOW', category: 'instructions', file: `file-${place}.md`, message: `Place ${place}` }));
    reviewFetch.mockResolvedValueOnce(response({ ...report, source: { ...report.source!, fileCount: 12_345, bytes: 14_900_000 }, findings }));
    render(<McpSecurityReviewPanel repositoryUrl={repositoryUrl} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check the source text' }));
    await screen.findByText('Checked: 12,345 files · 14 MB');
    expect(screen.getAllByText(/^Place /).map(({ textContent }) => textContent)).toEqual(findings.slice(0, 10).map(({ message }) => message));
    fireEvent.click(screen.getByRole('button', { name: 'Show more (490)' }));
    expect(screen.getAllByText(/^Place /)).toHaveLength(60);
  });

  it('runs only on explicit request, binds the workspace, and renders evidence as text', async () => {
    window.localStorage.setItem('flujo-ui:workspace', 'research');
    const { rerender, container } = render(<McpSecurityReviewPanel repositoryUrl="" />);
    expect(screen.getByRole('button', { name: 'Check the source text' })).toBeDisabled();
    rerender(<McpSecurityReviewPanel repositoryUrl="https://github.com/Example/Tools.git/" />);
    expect(reviewFetch).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Check the source text' }));
    await screen.findByText('Checked: 2 files · 420 B');
    expect(reviewFetch).toHaveBeenCalledTimes(1);
    expect(reviewFetch).toHaveBeenCalledWith('/api/mcp/security-review?workspace=research', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ repositoryUrl }), signal: expect.any(AbortSignal),
    }));
    expect(screen.getByText(report.findings![0].message)).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Click' })).not.toBeInTheDocument();
    expect(screen.getByText(`Checked version: ${'a'.repeat(40)}`)).toBeInTheDocument();
    expect(screen.getByText('Checked: 2 files · 420 B')).toBeInTheDocument();
    expect(screen.getByText(/without the internet$/)).toBeInTheDocument();
    expect(screen.queryByText(report.message)).not.toBeInTheDocument();
    expect(screen.getByText(/A good result is no guarantee/)).toBeInTheDocument();
  });

  it.each([
    'http://github.com/example/tools', 'https://github.com/example/tools/tree/main',
    'https://github.com/example/tools?ref=main', 'https://github.com/example/tools#readme',
    'https://github.com.evil.test/example/tools', 'https://user:secret@github.com/example/tools',
    'https://gitlab.com/example/tools',
    'https://github.com/example/placeholder/../../example/tools',
    'https://github.com/example/%74ools', 'https://github.com:443/example/tools',
  ])('does not submit unsupported target %s', target => {
    render(<McpSecurityReviewPanel repositoryUrl={target} />);
    expect(screen.getByRole('button', { name: 'Check the source text' })).toBeDisabled();
    expect(reviewFetch).not.toHaveBeenCalled();
  });

  it('accepts exact repository names with a leading dot without requesting automatically', async () => {
    render(<McpSecurityReviewPanel repositoryUrl="https://github.com/example/.github" />);
    expect(await screen.findByRole('button', { name: 'Check the source text' })).toBeEnabled();
    expect(reviewFetch).not.toHaveBeenCalled();
  });

  it('aborts target changes and rejects a late previous result even after switching back', async () => {
    const old = deferred();
    reviewFetch.mockReturnValueOnce(old.promise);
    const { rerender } = render(<McpSecurityReviewPanel repositoryUrl={repositoryUrl} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check the source text' }));
    const signal = reviewFetch.mock.calls[0][1].signal as AbortSignal;
    rerender(<McpSecurityReviewPanel repositoryUrl="https://github.com/example/other" />);
    expect(signal.aborted).toBe(true);
    rerender(<McpSecurityReviewPanel repositoryUrl={repositoryUrl} />);
    await act(async () => { old.resolve(response()); await old.promise; });
    expect(screen.queryByText('Checked: 2 files · 420 B')).not.toBeInTheDocument();
    expect(reviewFetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Check the source text' }));
    await screen.findByText('Checked: 2 files · 420 B');
  });

  it('cancels explicitly and ignores a response whose fetch mock ignores abort', async () => {
    const pending = deferred();
    reviewFetch.mockReturnValue(pending.promise);
    render(<McpSecurityReviewPanel repositoryUrl={repositoryUrl} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check the source text' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(reviewFetch.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => { pending.resolve(response()); await pending.promise; });
    expect(screen.getByText('Stopped.')).toBeInTheDocument();
    expect(screen.queryByText('Checked: 2 files · 420 B')).not.toBeInTheDocument();
  });

  it('drops completed evidence and aborts pending work on workspace change', async () => {
    render(<McpSecurityReviewPanel repositoryUrl={repositoryUrl} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check the source text' }));
    await screen.findByText('Checked: 2 files · 420 B');
    act(() => setSelectedWorkspace('other-workspace'));
    expect(screen.queryByText('Checked: 2 files · 420 B')).not.toBeInTheDocument();
    const pending = deferred();
    reviewFetch.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Check the source text' }));
    expect(reviewFetch.mock.calls[1][0]).toContain('workspace=other-workspace');
    act(() => setSelectedWorkspace('third-workspace'));
    expect(reviewFetch.mock.calls[1][1].signal.aborted).toBe(true);
    await act(async () => { pending.resolve(response()); await pending.promise; });
    expect(screen.queryByText('Checked: 2 files · 420 B')).not.toBeInTheDocument();
    expect(reviewFetch).toHaveBeenCalledTimes(2);
  });

  it('aborts when the containing view unmounts', async () => {
    const pending = deferred();
    reviewFetch.mockReturnValue(pending.promise);
    const { unmount } = render(<McpSecurityReviewPanel repositoryUrl={repositoryUrl} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check the source text' }));
    unmount();
    expect(reviewFetch.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => { pending.resolve(response()); await pending.promise; });
  });

  it('keeps unavailable failures generic and says that the app can be connected anyway', async () => {
    reviewFetch.mockRejectedValue(new Error('SECRET C:\\operator\\scanner.json'));
    render(<McpSecurityReviewPanel repositoryUrl={repositoryUrl} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check the source text' }));
    expect(await screen.findByText(UNCHECKED)).toBeInTheDocument();
    expect(screen.queryByText(/SECRET/)).not.toBeInTheDocument();
  });

  it('says from when GitHub answers again', async () => {
    reviewFetch.mockResolvedValue(response({ status: 'unavailable', message: '', githubAgainAt: Date.now() + 60_000, limitations: [] }));
    render(<McpSecurityReviewPanel repositoryUrl={repositoryUrl} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check the source text' }));
    expect(await screen.findByText(/^GitHub answers only a certain number of questions an hour, and they are used up\. Try again after .+, or connect the app without this check\.$/)).toBeInTheDocument();
  });

  it('names what was left out, and folds the notes of the scanner away', async () => {
    reviewFetch.mockResolvedValue(response({
      ...report, status: 'partial', outOfTime: 415,
      leftOut: [...Array.from({ length: 12 }, (_, index) => ({ path: `picture${index}.gif`, why: 'too-large' as const })), { path: 'AGENTS.md', why: 'link' as const }],
    }));
    render(<McpSecurityReviewPanel repositoryUrl={repositoryUrl} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check the source text' }));
    expect(await screen.findByText(/^Too large: picture0\.gif, picture1\.gif, .+picture9\.gif and 2 more$/)).toBeInTheDocument();
    expect(screen.getByText('Links to other files or projects: AGENTS.md')).toBeInTheDocument();
    expect(screen.getByText('Files not read to the end, because the time was up: 415')).toBeInTheDocument();
    expect(screen.queryByText(report.limitations[0])).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText(report.limitations[0])).toBeInTheDocument();
  });

  it('does not offer the review button before the scanner check finishes', async () => {
    let resolveScanner!: (value: { ok: boolean; json: () => Promise<SourceScannerState> }) => void;
    scannerFetch.mockImplementationOnce(
      () => new Promise(done => { resolveScanner = done; }),
    );
    render(<McpSecurityReviewPanel repositoryUrl={repositoryUrl} />);
    expect(screen.getByRole('region', { name: 'Check the source text for risks' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByRole('button', { name: 'Check the source text' })).not.toBeInTheDocument();
    await act(async () => {
      resolveScanner({ ok: true, json: async () => ({ state: 'no-docker' }) });
    });
    expect(await screen.findByRole('button', { name: 'Check again' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Check the source text' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Check the source text for risks' })).toHaveAttribute('aria-busy', 'false');
  });

  it('says why the source cannot be checked here instead of offering a button that fails', async () => {
    scanner = { state: 'no-docker' };
    render(<McpSecurityReviewPanel repositoryUrl={repositoryUrl} />);
    expect(await screen.findByText(/Docker is not installed/)).toBeInTheDocument();
    expect(screen.getByText('You can connect the app without this check.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Check the source text' })).not.toBeInTheDocument();
    scanner = { state: 'ready' };
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByRole('button', { name: 'Check the source text' })).toBeEnabled();
  });

  it('prepares the check with one click, shows the progress and offers the review when it is done', async () => {
    jest.useFakeTimers();
    try {
      scanner = { state: 'not-prepared', failure: 'no route to host' };
      render(<McpSecurityReviewPanel repositoryUrl={repositoryUrl} />);
      expect(await screen.findByText(/Check the internet connection/)).toBeInTheDocument();
      expect(screen.getByText('no route to host').closest('details')).not.toHaveAttribute('open');
      fireEvent.click(screen.getByRole('button', { name: 'Prepare the check' }));
      expect(await screen.findByText('3 of 11 steps done')).toBeInTheDocument();
      scanner = { state: 'ready' };
      await act(async () => { await jest.advanceTimersByTimeAsync(2000); });
      expect(screen.getByRole('button', { name: 'Check the source text' })).toBeEnabled();
    } finally { jest.useRealTimers(); }
  });

  it('rejects a report bound to a different source repository', async () => {
    reviewFetch.mockResolvedValue(response({ ...report, source: { ...report.source!, repositoryUrl: 'https://github.com/example/different' } }));
    render(<McpSecurityReviewPanel repositoryUrl={repositoryUrl} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check the source text' }));
    await screen.findByText(UNCHECKED);
    expect(screen.queryByText('Checked: 2 files · 420 B')).not.toBeInTheDocument();
  });

  it('never turns the vendor’s lowest risk category into a safety verdict', async () => {
    reviewFetch.mockResolvedValue(response({ ...report, status: 'reviewed', risk: { score: 0, severity: 'SAFE' }, findings: [] }));
    render(<McpSecurityReviewPanel repositoryUrl={repositoryUrl} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check the source text' }));
    await screen.findByText('Risk according to the check: Lowest risk (0)');
    expect(screen.getByText('Nothing was found in what was checked.')).toBeInTheDocument();
    expect(screen.queryByText(/SAFE/)).not.toBeInTheDocument();
  });

  it('does not present completed analysis without source and scanner evidence', async () => {
    reviewFetch.mockResolvedValue(response({ status: 'reviewed', message: '', limitations: [], findings: [] }));
    render(<McpSecurityReviewPanel repositoryUrl={repositoryUrl} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check the source text' }));
    await screen.findByText(UNCHECKED);
    expect(screen.queryByText('Nothing was found in what was checked.')).not.toBeInTheDocument();
  });
});
