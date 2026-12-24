import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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

const mount = (value: PlannedExecutionListEntry, onRanNow = jest.fn(), onTakeOver = jest.fn(), onEdit = jest.fn()) => render(
  <I18nProvider>
    <ExecutionCard
      entry={value}
      paused={false}
      folders={[]}
      onEdit={onEdit}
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
  mockLoadRuns.mockReset().mockResolvedValue({ runs: [], older: null });
});
afterEach(() => window.localStorage.clear());

it.each([['agent', 'automations.card.agentDeleted'], ['app', 'automations.card.appDeleted']] as const)(
  'says that the %s of an automation was deleted and opens the automation to choose another', (missing, text) => {
    const onEdit = jest.fn();
    mount({ ...entry(), missing }, undefined, undefined, onEdit);
    expect(screen.getByText(translate('en', text))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: translate('en', 'automations.card.choose') }));
    expect(onEdit).toHaveBeenCalledTimes(1);
  },
);

describe('Run now on an automation card (#1553)', () => {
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

  it('shows the full waiting count and time without cutting it off', () => {
    mount(entry({ waitingStarts: 1, oldestWaitingAt: '2026-12-23T12:00:00.000Z' }));
    const waitingText = screen.getAllByText(/1 waiting since/);
    expect(waitingText.length).toBeGreaterThan(0);
    for (const message of waitingText) expect(message).not.toHaveClass('MuiTypography-noWrap');
  });

  it('puts every click on the start line', async () => {
    mockRunNow.mockResolvedValue({ success: true, runId: 'run-1', queuedAt: '2026-12-23T12:00:00.000Z' });
    mount(entry({ running: true }));
    fireEvent.click(runNowButton());
    fireEvent.click(runNowButton());
    expect(mockRunNow).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(runNowButton()).toBeEnabled());
  });

  it('offers to run an interrupted run again with the same data', async () => {
    mockRunNow.mockResolvedValue({ success: true, runId: 'run-2', queuedAt: '2026-12-23T12:00:00.000Z' });
    mockLoadRuns.mockResolvedValue({ older: null, runs: [{
      runId: 'run-1', conversationId: '', firedAt: '2026-12-23T12:00:00.000Z', status: 'error', interrupted: true,
      triggerSummary: 'Webhook', error: 'FLUJO stopped during this run.',
    }] });
    mount(entry());
    fireEvent.click(screen.getAllByRole('button', { name: translate('en', 'automations.card.showHistory') })[0]);
    expect(await screen.findByText(translate('en', 'automations.card.interrupted'))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: translate('en', 'automations.card.runAgain') }));
    await waitFor(() => expect(mockRunNow).toHaveBeenCalledWith('morning', 'run-1'));
  });

  it('reaches every run, also those before the newest ones', async () => {
    const run = (index: number) => ({
      runId: `run-${index}`, conversationId: '', firedAt: '2026-12-23T12:00:00.000Z', status: 'completed', triggerSummary: `Start ${index}`,
    });
    mockLoadRuns.mockImplementation(async (_id: string, before?: number) => (
      before === undefined ? { runs: [run(2)], older: 7 } : { runs: [run(0), run(1)], older: null }
    ));
    mount(entry());
    fireEvent.click(screen.getAllByRole('button', { name: translate('en', 'automations.card.showHistory') })[0]);
    expect(await screen.findByText(/Start 2/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: translate('en', 'automations.card.showOlderRuns') }));
    expect(await screen.findByText(/Start 0/)).toBeInTheDocument();
    expect(screen.getByText(/Start 1/)).toBeInTheDocument();
    expect(mockLoadRuns).toHaveBeenLastCalledWith('morning', 7);
    expect(screen.queryByRole('button', { name: translate('en', 'automations.card.showOlderRuns') })).not.toBeInTheDocument();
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
