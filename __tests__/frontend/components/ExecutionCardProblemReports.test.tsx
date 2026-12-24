/**
 * #1701 plan PR 9: problems an automation run reported show in its run
 * history: a badge on the row, each report in the run's details, a link to
 * their ticket on Home when the run saved its conversation, and "Stalled"
 * when a step stopped without handing off.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import type { RunRecord } from '@/shared/types/plannedExecution/plannedExecution';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { LOCALE_STORAGE_KEY, translate } from '@/frontend/i18n';

const mockLoadRuns = jest.fn();
jest.mock('@/frontend/services/plannedExecutions', () => ({
  plannedExecutionsService: { runNow: jest.fn(), loadRuns: (...args: unknown[]) => mockLoadRuns(...args) },
}));

import ExecutionCard from '@/frontend/components/PlannedExecutions/ExecutionCard';

const record: RunRecord = {
  runId: 'run-1',
  conversationId: 'conv-1',
  firedAt: '2026-12-11T09:00:00.000Z',
  finishedAt: '2026-12-11T09:02:00.000Z',
  status: 'completed',
  stalled: true,
  triggerSummary: 'Schedule',
  problemReports: [
    { kind: 'credential', detail: 'The mail server refused the sign-in.', canContinue: false, reportedAt: '2026-12-11T09:01:00.000Z', count: 2 },
    { kind: 'missing_input', detail: 'This fallback must not be shown.', systemDetail: { kind: 'unanswered_question', asked: 'Which folder? (inbox / archive)' }, canContinue: true, reportedAt: '2026-12-11T09:01:30.000Z', count: 1 },
    { kind: 'other', detail: 'This fallback must not be shown.', systemDetail: { kind: 'step_circle', step: 'Worker' }, canContinue: false, reportedAt: '2026-12-11T09:01:45.000Z', count: 1 },
  ],
};

const mount = (saveConversations: boolean) => render(
  <I18nProvider>
    <ExecutionCard
      entry={{
        execution: { id: 'inbox', name: 'Inbox sorter', flowId: 'flow', enabled: true, saveConversations, trigger: { type: 'schedule', cron: '0 9 * * *' } },
        status: { running: false, armed: true },
        lastRun: record,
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

async function openHistoryAndDetails() {
  mockLoadRuns.mockResolvedValue({ runs: [record], older: null });
  fireEvent.click(screen.getAllByRole('button', { name: translate('en', 'automations.card.showHistory') })[0]);
  expect(await screen.findByText(translate('en', 'automations.card.problemsReported', { count: 3 }))).toBeInTheDocument();
  expect(screen.getByText(translate('en', 'automations.card.stalled'))).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole('button', { name: translate('en', 'automations.card.fullOutput') })[0]);
  return screen.findByRole('region', { name: translate('en', 'automations.card.problemsTitle') });
}

beforeEach(() => window.localStorage.setItem(LOCALE_STORAGE_KEY, 'en'));
afterEach(() => window.localStorage.clear());

it('shows each report of a run, with a link to its ticket when the run saved its conversation', async () => {
  mount(true);
  const list = await openHistoryAndDetails();
  expect(within(list).getByText(/Sign-in or key · it could not go on · 2 times: The mail server refused the sign-in\./)).toBeInTheDocument();
  expect(within(list).getByText(/Missing input · it went on: Asked while nobody could answer: Which folder\? \(inbox \/ archive\)/)).toBeInTheDocument();
  expect(within(list).getByText(/Other · it could not go on: “Worker” gave the same answer again without choosing a route. The run stopped because the step is in a real circle./)).toBeInTheDocument();
  expect(within(list).queryByText(/fallback must not be shown/)).toBeNull();
  expect(within(list).getByRole('link', { name: translate('en', 'automations.card.problem.ticketLink') })).toHaveAttribute('href', '/?tickets=problem-report');
});

it('offers no ticket link for runs that keep no conversation, since they file no ticket', async () => {
  mount(false);
  const list = await openHistoryAndDetails();
  expect(within(list).queryByRole('link')).toBeNull();
});
