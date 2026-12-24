import { act, fireEvent, render, screen } from '@testing-library/react';
import { Dialog } from '@mui/material';
import { AppFrame } from '@/frontend/components/ui';
import TelemetryNotice, { TELEMETRY_NOTICE_SECONDS } from '@/frontend/components/TelemetryNotice';

const mockUpdateSettings = jest.fn();
jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({ settings: {}, settingsHydrated: true, updateSettings: mockUpdateSettings }),
}));
jest.mock('@/frontend/contexts/I18nContext', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
jest.mock('@/utils/logger', () => ({ createLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }) }));

// On a phone the notice covers the lower half of the screen, where the page's main button often is (#572).
describe('daily activity sharing notice', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    globalThis.fetch = jest.fn().mockResolvedValue({
      ok: true, json: async () => ({ enabled: true, attempted: true, sent: true, shouldNotify: true }),
    }) as unknown as typeof fetch;
  });
  afterEach(() => { jest.useRealTimers(); });

  it('tells the person, offers to turn sharing off, then gets out of the way on its own', async () => {
    render(<TelemetryNotice />);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByText('telemetry.notice.sent')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'telemetry.notice.turnOff' })).toBeInTheDocument();

    await act(async () => { jest.advanceTimersByTime((TELEMETRY_NOTICE_SECONDS - 1) * 1000); });
    expect(screen.getByText('telemetry.notice.sent')).toBeInTheDocument();
    await act(async () => { jest.advanceTimersByTime(2_000); });
    await act(async () => { jest.runOnlyPendingTimers(); });
    expect(screen.queryByText('telemetry.notice.sent')).not.toBeInTheDocument();
    expect(mockUpdateSettings).not.toHaveBeenCalled();
  });

  it('stands above the page in the new frame, over nothing, until the person closes it', async () => {
    window.matchMedia = jest.fn().mockReturnValue({ matches: true, addEventListener: jest.fn(), removeEventListener: jest.fn() });
    render(<AppFrame column={<nav />} waiting={0}><TelemetryNotice /><main>A chat</main></AppFrame>);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByRole('alert').nextElementSibling).toBe(screen.getByRole('main'));

    await act(async () => { jest.advanceTimersByTime((TELEMETRY_NOTICE_SECONDS + 5) * 1000); });
    expect(screen.getByRole('alert')).toHaveTextContent('telemetry.notice.sent');
    fireEvent.click(screen.getByRole('button', { name: 'common.close' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('never covers a dialog, and is there for its full time after the dialog closes', async () => {
    const page = (dialog: boolean) => <><TelemetryNotice /><Dialog open={dialog} transitionDuration={0}>Add app</Dialog></>;
    const { rerender } = render(page(false));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByText('telemetry.notice.sent')).toBeInTheDocument();

    rerender(page(true));
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText('Add app')).toBeInTheDocument();
    expect(screen.queryByText('telemetry.notice.sent')).not.toBeInTheDocument();
    await act(async () => { jest.advanceTimersByTime((TELEMETRY_NOTICE_SECONDS + 5) * 1000); });

    rerender(page(false));
    await act(async () => { jest.advanceTimersByTime((TELEMETRY_NOTICE_SECONDS - 1) * 1000); });
    expect(screen.getByText('telemetry.notice.sent')).toBeInTheDocument();
  });
});
