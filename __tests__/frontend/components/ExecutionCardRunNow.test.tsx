import { fireEvent, render, screen } from '@testing-library/react';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { LOCALE_STORAGE_KEY, translate } from '@/frontend/i18n';

const mockRunNow = jest.fn();
const mockLoadRuns = jest.fn();

jest.mock('@/frontend/services/plannedExecutions', () => ({
  plannedExecutionsService: {
    runNow: (...args: unknown[]) => mockRunNow(...args),
    loadRuns: (...args: unknown[]) => mockLoadRuns(...args),
  },
}));

import ExecutionCard from '@/frontend/components/PlannedExecutions/ExecutionCard';

const entry = (status: Partial<PlannedExecutionListEntry['status']> = {}): PlannedExecutionListEntry => ({
  execution: { id: 'morning', name: 'Morning report', flowId: 'flow', enabled: true, trigger: { type: 'schedule', cron: '0 9 * * *' } },
  status: { running: false, armed: true, ...status },
  lastRun: null,
} as unknown as PlannedExecutionListEntry);

const mount = (value: PlannedExecutionListEntry, onRanNow = jest.fn(), onTakeOver = jest.fn()) => render(
  <I18nProvider>
    <ExecutionCard
      entry={value}
      paused={false}
      folders={[]}
      onEdit={jest.fn()}
      onDelete={jest.fn()}
      onToggleEnabled={jest.fn()}
      onTakeOver={onTakeOver}
      onSetFolder={jest.fn()}
      onRanNow={onRanNow}
    />
  </I18nProvider>,
);

const runNowButton = () => screen.getAllByRole('button', { name: translate('en', 'automations.card.runNow') })[0];

beforeEach(() => {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, 'en');
  mockRunNow.mockReset();
  mockLoadRuns.mockReset().mockResolvedValue([]);
});
afterEach(() => window.localStorage.clear());

describe('Run now on an automation card (#1553)', () => {
  it('stays busy when the server says a "Run now" is still going, also after coming back to the page', () => {
    mount(entry({ running: true, manualRunning: true }));
    expect(runNowButton()).toBeDisabled();
  });

  it('can run again while only a scheduled run is going', () => {
    mount(entry({ running: true, manualRunning: false }));
    expect(runNowButton()).toBeEnabled();
  });

  it('says why a run did not start', async () => {
    mockRunNow.mockResolvedValue({ success: false, error: 'No planned execution with id "morning"' });
    const onRanNow = jest.fn();
    mount(entry(), onRanNow);
    fireEvent.click(runNowButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      translate('en', 'automations.card.runNowFailed', { error: 'No planned execution with id "morning"' }),
    );
    expect(onRanNow).toHaveBeenCalled();
  });

  it('says the run may still be going when the answer never came back', async () => {
    mockRunNow.mockResolvedValue({ success: false, error: 'Failed to fetch', lostContact: true });
    mount(entry());
    fireEvent.click(runNowButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(translate('en', 'automations.card.runNowLostContact'));
  });

  it('says the automation is still running when the server refuses a second run', async () => {
    mockRunNow.mockResolvedValue({ success: false, error: 'already running', alreadyRunning: true });
    mount(entry());
    fireEvent.click(runNowButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(translate('en', 'automations.card.alreadyRunning'));
  });
});

describe('an automation nobody is recorded for (#1970)', () => {
  it('asks for somebody to take it over', () => {
    const value = { ...entry(), needsStarter: true };
    const onTakeOver = jest.fn();
    mount(value, jest.fn(), onTakeOver);
    expect(screen.getByRole('alert')).toHaveTextContent(translate('en', 'automations.card.needsStarter'));
    fireEvent.click(screen.getByRole('button', { name: translate('en', 'automations.card.takeOver') }));
    expect(onTakeOver).toHaveBeenCalledWith(value.execution);
  });

  it('asks nothing when somebody is recorded', () => {
    mount(entry());
    expect(screen.queryByRole('button', { name: translate('en', 'automations.card.takeOver') })).not.toBeInTheDocument();
  });
});
