import React from 'react';
import { act, render, screen } from '@testing-library/react';
import LiveRunIndicator, { toolProgressStatus } from '@/frontend/components/Chat/LiveRunIndicator';
import {
  getWorkingMessage,
  MAX_WORKING_MESSAGE_LENGTH,
  WORKING_MESSAGE_COUNT,
  WORKING_MESSAGE_INTERVAL_MS,
} from '@/frontend/components/Chat/workingMessages';

describe('working chat messages', () => {
  it('provides a genuinely large message space', () => {
    expect(WORKING_MESSAGE_COUNT).toBeGreaterThan(25_000);
  });

  it('does not repeat a message in a long normal run', () => {
    const messages = Array.from({ length: 10_000 }, (_, index) => (
      getWorkingMessage(index, 1_785_500_123_456)
    ));

    expect(new Set(messages).size).toBe(messages.length);
    expect(messages.every(message => message.endsWith('…'))).toBe(true);
    expect(messages.every(message => !message.includes('undefined'))).toBe(true);
  });

  it('keeps every generated message short enough for the chat UI', () => {
    const messages = Array.from({ length: WORKING_MESSAGE_COUNT }, (_, index) => (
      getWorkingMessage(index, 333)
    ));

    expect(Math.max(...messages.map(message => message.length))).toBeLessThanOrEqual(
      MAX_WORKING_MESSAGE_LENGTH,
    );
  });

  it('changes sentence shape and regularly surfaces coincidence jokes', () => {
    const messages = Array.from({ length: 1_000 }, (_, index) => getWorkingMessage(index, 333));
    const openingWords = messages.slice(0, 48).map(message => message.split(' ')[0]);
    const coincidenceJokes = messages.filter(message => (
      /\b(just as|precisely|exact|coincidence|moments? before|one minute after|seconds before)\b/i.test(message)
    ));

    expect(new Set(openingWords).size).toBeGreaterThan(30);
    expect(coincidenceJokes.length).toBeGreaterThan(80);
  });

  it('is stable within a run but starts different runs on different routes', () => {
    const firstRun = Array.from({ length: 100 }, (_, index) => getWorkingMessage(index, 111));
    const repeatedRun = Array.from({ length: 100 }, (_, index) => getWorkingMessage(index, 111));
    const secondRun = Array.from({ length: 100 }, (_, index) => getWorkingMessage(index, 222));

    expect(repeatedRun).toEqual(firstRun);
    expect(secondRun).not.toEqual(firstRun);
  });

  it('keeps each message visible for ten seconds', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-07-31T12:00:00.000Z'));
    const startedAt = Date.now();
    const { unmount } = render(
      <LiveRunIndicator
        liveStats={{ totalTokens: 123, activeNode: null, startedAt, lastEventAt: startedAt }}
        onStop={() => undefined}
      />,
    );
    // Target the rotating message by its own testid: querying "the first
    // [aria-live] node" used to silently bind to the static status line.
    const message = () => screen.getByTestId('working-message').textContent;
    const initialMessage = message();

    expect(WORKING_MESSAGE_INTERVAL_MS).toBe(10_000);

    act(() => { jest.advanceTimersByTime(9_000); });
    expect(message()).toBe(initialMessage);

    act(() => { jest.advanceTimersByTime(1_000); });
    expect(message()).not.toBe(initialMessage);

    unmount();
    jest.useRealTimers();
  });

  it('announces run status through exactly one live region', () => {
    const now = Date.now();
    const { container } = render(
      <LiveRunIndicator
        liveStats={{ totalTokens: 0, activeNode: 'Reply', startedAt: now, lastEventAt: now }}
        onStop={() => undefined}
      />,
    );

    // Ambiguity was the bug: two sibling polite regions meant any DOM query
    // (and any screen reader) could not tell status from decorative flavor.
    expect(container.querySelectorAll('[aria-live]')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent(/Reply/);
    expect(screen.getByTestId('run-status')).toBe(screen.getByRole('status'));
    expect(screen.getByTestId('working-message')).toHaveAttribute('aria-hidden', 'true');
  });

  it('shows when provider waiting began and when the next try is', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-07-31T12:00:00.000Z'));
    const now = Date.now();
    const waitingSince = now - 60_000;
    const retryAt = now + 30_000;
    const time = (value: number) => new Date(value).toLocaleTimeString('en', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const { unmount } = render(
      <LiveRunIndicator
        liveStats={{ totalTokens: 0, activeNode: 'Reply', startedAt: now, lastEventAt: now }}
        onStop={() => undefined}
        retryWait={{ attempt: 1, waitingSince, retryAt, busy: false }}
      />,
    );

    const status = screen.getByTestId('retry-wait');
    expect(status).toBe(screen.getByRole('status'));
    expect(status).toHaveTextContent(time(waitingSince));
    expect(status).toHaveTextContent(time(retryAt));
    expect(status).not.toHaveTextContent(/of \d/);

    unmount();
    jest.useRealTimers();
  });

  it('names the day of a next try that is not today, and says when the AI refuses for now', () => {
    const now = Date.now();
    const retryAt = now + 6 * 24 * 60 * 60 * 1000;
    render(
      <LiveRunIndicator
        liveStats={{ totalTokens: 0, activeNode: 'Reply', startedAt: now, lastEventAt: now }}
        onStop={() => undefined}
        retryWait={{ attempt: 1, waitingSince: now, retryAt, busy: true }}
        compact
      />,
    );
    const status = screen.getByTestId('retry-wait');
    expect(status).toHaveTextContent(/The AI has taken no more requests since/);
    expect(status).not.toHaveClass('MuiTypography-noWrap');
    expect(status).toHaveTextContent(new Date(retryAt).toLocaleDateString('en', { weekday: 'short', day: 'numeric', month: 'short' }));
  });

  it('keeps a spinner on each running Subflow child and shows queued children', () => {
    const now = Date.now();
    render(
      <LiveRunIndicator
        liveStats={{ totalTokens: 0, activeNode: 'Dispatch', startedAt: now, lastEventAt: now }}
        onStop={() => undefined}
        lanes={{
          byKey: {
            'queue#0': {
              key: 'queue#0',
              laneRun: 'queue',
              laneIndex: 0,
              laneCount: 2,
              label: 'Inspect auth',
              status: 'running',
              sessionKey: 'writer-main',
              sessionVisit: 2,
              lastEventAt: now,
            },
            'queue#1': { key: 'queue#1', laneRun: 'queue', laneIndex: 1, laneCount: 2, label: 'Inspect billing', status: 'pending', lastEventAt: now },
          },
        }}
      />,
    );

    expect(screen.getByText('Inspect auth')).toBeInTheDocument();
    expect(screen.getByText('session: writer-main (visit 2)')).toBeInTheDocument();
    expect(screen.getByText(/Inspect billing.*queued/i)).toBeInTheDocument();
    // One parent-run spinner plus one spinner for the active child job.
    expect(screen.getAllByRole('progressbar')).toHaveLength(2);
  });

  it('renders a single-row dock for compact phone layouts', () => {
    const now = Date.now();
    render(
      <LiveRunIndicator
        compact
        liveStats={{ totalTokens: 42, activeNode: 'Reply', startedAt: now, lastEventAt: now }}
        onStop={() => undefined}
      />,
    );

    expect(screen.getByTestId('compact-live-run')).toBeInTheDocument();
    expect(screen.getByTestId('compact-working-message')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByTestId('run-status')).toBe(screen.getByRole('status'));
    expect(screen.getByText(/Reply/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /stop/i })).toBeInTheDocument();
    expect(screen.getAllByRole('progressbar')).toHaveLength(1);
  });
});

describe('running tool status (#1321)', () => {
  it('shows only the latest output line of a progress message, bounded to one line', () => {
    const raw = `${'{"type":"message","message":{"role":"assistant","content":""}}\n'.repeat(40)}  final   line  \n\n`;
    expect(toolProgressStatus('bash__run', raw)).toBe('bash__run — final line');
    const long = toolProgressStatus('bash__run', 'x'.repeat(5_000));
    expect(long.length).toBeLessThanOrEqual('bash__run — '.length + 160);
    expect(long.endsWith('…')).toBe(true);
    expect(toolProgressStatus('bash__run', '   \n  ')).toBe('bash__run');
    expect(toolProgressStatus('bash__run')).toBe('bash__run');
  });

  it('renders a long desktop status on one clipped line', () => {
    render(
      <LiveRunIndicator
        liveStats={{ totalTokens: 0, activeNode: `bash__run — ${'y'.repeat(2_000)}`, startedAt: Date.now(), lastEventAt: Date.now() }}
        onStop={() => {}}
      />,
    );
    expect(screen.getByTestId('run-status').className).toMatch(/noWrap/);
  });
});

describe('a server that sends no token counts (issue #1367)', () => {
  it('says "not reported" instead of 0 tokens', () => {
    const now = Date.now();
    render(
      <LiveRunIndicator
        liveStats={{ totalTokens: 0, tokensNotReported: true, activeNode: 'Reply', startedAt: now, lastEventAt: now }}
        onStop={() => undefined}
      />,
    );
    expect(screen.getByText(/^Tokens not reported · \d+ seconds? elapsed$/)).toBeInTheDocument();
    expect(screen.queryByText(/^0 fresh tokens/)).not.toBeInTheDocument();
  });

  it('shows the count once some calls were counted', () => {
    const now = Date.now();
    render(
      <LiveRunIndicator
        liveStats={{ totalTokens: 42, tokensNotReported: true, activeNode: 'Reply', startedAt: now, lastEventAt: now }}
        onStop={() => undefined}
      />,
    );
    expect(screen.getByText(/^42 fresh tokens · /)).toBeInTheDocument();
    expect(screen.queryByText(/Tokens not reported/)).not.toBeInTheDocument();
  });
});
