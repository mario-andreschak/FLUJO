import { act, render, screen } from '@testing-library/react';
import TurnTraceWarning from '@/frontend/components/TurnTraceWarning';

jest.mock('@/frontend/contexts/I18nContext', () => ({ useI18n: () => ({ t: (key: string) => key }) }));

describe('turn trace warning', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('stays visible while diagnostics cannot be written and leaves after recovery', async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ enabled: true, warning: 'write' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ enabled: true }) });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    render(<TurnTraceWarning />);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByText('turnTrace.writeWarning')).toBeInTheDocument();

    await act(async () => { jest.advanceTimersByTime(5_000); await Promise.resolve(); await Promise.resolve(); });
    expect(screen.queryByText('turnTrace.writeWarning')).not.toBeInTheDocument();
  });
});
