/**
 * #1701 plan PR 2: a run that stopped at a limit shows as such in the
 * automation's run history, with the limit it reached, instead of "Running".
 */
import { fireEvent, render, screen } from '@testing-library/react';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import type { RunRecord } from '@/shared/types/plannedExecution/plannedExecution';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { LOCALE_STORAGE_KEY, translate } from '@/frontend/i18n';

const mockLoadRuns = jest.fn();
jest.mock('@/frontend/services/plannedExecutions', () => ({
  plannedExecutionsService: { runNow: jest.fn(), loadRuns: (...args: unknown[]) => mockLoadRuns(...args) },
}));

import ExecutionCard from '@/frontend/components/PlannedExecutions/ExecutionCard';

const run = (cappedReason: RunRecord['cappedReason']): RunRecord => ({
  runId: `run-${cappedReason}`,
  conversationId: 'conv',
  firedAt: '2026-12-11T09:00:00.000Z',
  finishedAt: '2026-12-11T09:05:00.000Z',
  status: 'capped',
  cappedReason,
  triggerSummary: 'Schedule',
  outputText: 'SUMMARY: sorted 40 mails, 12 left.',
});

const mount = (lastRun: RunRecord) => render(
  <I18nProvider>
    <ExecutionCard
      entry={{
        execution: { id: 'inbox', name: 'Inbox sorter', flowId: 'flow', enabled: true, trigger: { type: 'schedule', cron: '0 9 * * *' } },
        status: { running: false, armed: true },
        lastRun,
      } as unknown as PlannedExecutionListEntry}
      paused={false}
      folders={[]}
      onEdit={jest.fn()}
      onDelete={jest.fn()}
      onToggleEnabled={jest.fn()}
      onTakeOver={jest.fn()}
      onSetFolder={jest.fn()}
      onRanNow={jest.fn()}
    />
  </I18nProvider>,
);

beforeEach(() => window.localStorage.setItem(LOCALE_STORAGE_KEY, 'en'));
afterEach(() => window.localStorage.clear());

it.each([
  ['runLimit', 'automations.card.capped.runLimit'],
  ['maxTurns', 'automations.card.capped.maxTurns'],
] as const)('a run capped by %s says which limit it reached', async (reason, key) => {
  const record = run(reason);
  mockLoadRuns.mockResolvedValue({ runs: [record], older: null });
  mount(record);
  expect(screen.queryByText(translate('en', 'automations.card.status.running'))).toBeNull();
  fireEvent.click(screen.getAllByRole('button', { name: translate('en', 'automations.card.showHistory') })[0]);
  expect(await screen.findByText(translate('en', key))).toBeInTheDocument();
});
