/** @jest-environment jsdom */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { formatDate } from '@/frontend/i18n/core';
import type { PersonaWorkItem } from '@/shared/types/enduringAgent';

const controlWorkItemMock = jest.fn();
const updateWorkItemMock = jest.fn();
jest.mock('@/frontend/services/personas', () => ({ personasService: {
  controlWorkItem: (...args: unknown[]) => controlWorkItemMock(...args),
  updateWorkItem: (...args: unknown[]) => updateWorkItemMock(...args),
} }));

import PersonaGoalCard from '@/frontend/components/Personas/PersonaGoalCard';

const item: PersonaWorkItem = {
  schemaVersion: 1, id: 'work_marketing', personaId: 'persona_frederik', title: 'Make FLUJO known',
  status: 'open', priority: 'normal', dependencyIds: [], createdAt: 1, updatedAt: 42,
  nextAction: 'Publish the research-backed launch article.',
  goal: {
    successCriteria: 'Continue growing the audience until stopped', continuationIntervalMs: 60_000,
    maxConsecutiveFailures: 3, maxRoundsPerDay: 100, dailyWindowStartedAt: 1, roundsInWindow: 4,
    state: 'active', rounds: 4, consecutiveFailures: 0, lastProgressAt: 1_000, nextRunAt: 20_000,
    recoveryCount: 1, progressSummary: 'Finished audience research and drafted an article.',
    interventionReason: 'LinkedIn signup requires account verification; publishing on the project site continues.',
  },
};
const mutate = jest.fn(async (action: () => Promise<unknown>) => { await action(); return true; });

beforeEach(() => { jest.clearAllMocks(); controlWorkItemMock.mockResolvedValue({}); updateWorkItemMock.mockResolvedValue({}); });

it('shows ongoing progress, recovery, and a scheduled continuation while an external dependency waits', () => {
  render(<PersonaGoalCard item={item} busy={false} mutate={mutate} />);
  expect(screen.getByText('Ongoing goal')).toBeInTheDocument();
  expect(screen.getByText(item.goal!.progressSummary!)).toBeInTheDocument();
  expect(screen.getByText('Working around a dependency')).toBeInTheDocument();
  expect(screen.getByText(item.goal!.interventionReason!)).toBeInTheDocument();
  expect(screen.getByText(/Next work session:/)).toBeInTheDocument();
  expect(screen.getByText('1 recovery plan(s)')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Continue goal' })).not.toBeInTheDocument();
});

it('offers Pause and Stop while the durable goal is waiting between sessions', async () => {
  render(<PersonaGoalCard item={item} busy={false} mutate={mutate} />);
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  await waitFor(() => expect(controlWorkItemMock).toHaveBeenCalledWith('persona_frederik', 'work_marketing', 'pause'));
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  await waitFor(() => expect(controlWorkItemMock).toHaveBeenCalledWith('persona_frederik', 'work_marketing', 'stop'));
});

it('says that work was interrupted and lets the person go on or start again', async () => {
  const held = { ...item, goal: { ...item.goal!, state: 'needs_input' as const, nextRunAt: undefined } };
  const task = { state: 'ready' as const, priority: 'normal' as const, blockerTitles: [], interrupted: true as const, expectedUpdatedAt: 42 };
  render(<PersonaGoalCard item={held} interrupted={[{ ...task, id: item.id, title: item.title }]} busy={false} mutate={mutate} />);
  expect(screen.getByText('This work was interrupted. What it had already done is not certain.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Continue goal' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Go on' }));
  await waitFor(() => expect(controlWorkItemMock).toHaveBeenCalledWith('persona_frederik', 'work_marketing', 'retry'));
  fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
  await waitFor(() => expect(controlWorkItemMock).toHaveBeenCalledWith('persona_frederik', 'work_marketing', 'restart'));
});

it('names the interrupted task of a goal that itself goes on', async () => {
  render(<PersonaGoalCard item={item} interrupted={[{ id: 'work_article', title: 'Write the article', state: 'blocked', priority: 'normal',
    blockerTitles: [], interrupted: true, expectedUpdatedAt: 1 }]} busy={false} mutate={mutate} />);
  expect(screen.getByText('Write the article')).toBeInTheDocument();
  expect(screen.getByText(/Next work session:/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Go on' }));
  await waitFor(() => expect(controlWorkItemMock).toHaveBeenCalledWith('persona_frederik', 'work_article', 'retry'));
});

it('shows a due pending session as current but preserves a future retry time', () => {
  const pending = { ...item, goal: { ...item.goal!, pendingTaskId: item.id, nextRunAt: Date.now() - 120_000 } };
  const view = render(<PersonaGoalCard item={pending} busy={false} mutate={mutate} />);
  expect(screen.getByText('Work session queued or in progress')).toBeInTheDocument();
  expect(screen.queryByText(/Next work session:|Next attempt:/)).not.toBeInTheDocument();

  view.rerender(<PersonaGoalCard item={{ ...pending, goal: { ...pending.goal, nextRunAt: Date.now() + 60_000 } }} busy={false} mutate={mutate} />);
  expect(screen.getByText(/Next attempt:/)).toBeInTheDocument();
  expect(screen.queryByText('Work session queued or in progress')).not.toBeInTheDocument();
});

describe('when the next attempt is due', () => {
  const start = Date.parse('2026-11-28T10:00:00Z');
  const pendingAt = (nextRunAt: number): PersonaWorkItem => ({ ...item, goal: { ...item.goal!, pendingTaskId: item.id, nextRunAt } });
  const nextAttemptText = (at: number) => `Next attempt: ${formatDate('en', at, { dateStyle: 'medium', timeStyle: 'short' })}`;
  const advance = (ms: number) => act(() => { jest.advanceTimersByTime(ms); });

  beforeEach(() => { jest.useFakeTimers({ now: start }); });
  afterEach(() => { jest.useRealTimers(); });

  it('shows the next attempt time and switches to the current session when that time arrives', () => {
    render(<PersonaGoalCard item={pendingAt(start + 60_000)} busy={false} mutate={mutate} />);
    expect(screen.getByText(nextAttemptText(start + 60_000))).toBeInTheDocument();

    advance(59_999);
    expect(screen.getByText(nextAttemptText(start + 60_000))).toBeInTheDocument();
    advance(1);
    expect(screen.getByText('Work session queued or in progress')).toBeInTheDocument();
    expect(screen.queryByText(/Next attempt:/)).not.toBeInTheDocument();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('follows a newer snapshot that moves the next attempt, measuring from the current time', () => {
    const view = render(<PersonaGoalCard item={pendingAt(start + 60_000)} busy={false} mutate={mutate} />);
    advance(120_000);
    expect(screen.getByText('Work session queued or in progress')).toBeInTheDocument();

    view.rerender(<PersonaGoalCard item={pendingAt(start + 150_000)} busy={false} mutate={mutate} />);
    expect(screen.getByText(nextAttemptText(start + 150_000))).toBeInTheDocument();
    advance(29_999);
    expect(screen.getByText(nextAttemptText(start + 150_000))).toBeInTheDocument();
    advance(1);
    expect(screen.getByText('Work session queued or in progress')).toBeInTheDocument();

    view.rerender(<PersonaGoalCard item={pendingAt(start + 100_000)} busy={false} mutate={mutate} />);
    expect(screen.getByText('Work session queued or in progress')).toBeInTheDocument();
  });

  it('does not read the clock while redrawing', () => {
    const view = render(<PersonaGoalCard item={pendingAt(start + 60_000)} busy={false} mutate={mutate} />);
    const clock = jest.spyOn(Date, 'now');
    try {
      view.rerender(<PersonaGoalCard item={pendingAt(start + 60_000)} busy mutate={mutate} />);
      expect(screen.getByText(nextAttemptText(start + 60_000))).toBeInTheDocument();
      expect(clock).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });
});

it('lets the owner remove an exhausted total budget before continuing the existing goal', async () => {
  const limited: PersonaWorkItem = { ...item, status: 'blocked', goal: { ...item.goal!, maxRounds: 4, state: 'needs_input' } };
  render(<PersonaGoalCard item={limited} busy={false} mutate={mutate} />);
  fireEvent.click(screen.getByText('Success criteria and limits'));
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Maximum work sessions (optional)' }), { target: { value: '' } });
  expect(screen.getByRole('button', { name: 'Continue goal' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(updateWorkItemMock).toHaveBeenCalledWith('persona_frederik', 'work_marketing', {
    expectedUpdatedAt: 42,
    goal: { successCriteria: item.goal!.successCriteria, completionPolicy: 'success_criteria', continuationIntervalMs: 60_000, maxRounds: null, maxRoundsPerDay: 100 },
  }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Continue goal' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Continue goal' }));
  await waitFor(() => expect(controlWorkItemMock).toHaveBeenCalledWith('persona_frederik', 'work_marketing', 'retry'));
});

it('does not overwrite an edited budget with a newer polling snapshot or silently upgrade its revision', async () => {
  const view = render(<PersonaGoalCard item={item} busy={false} mutate={mutate} />);
  fireEvent.click(screen.getByText('Success criteria and limits'));
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Maximum work sessions (optional)' }), { target: { value: '50' } });
  view.rerender(<PersonaGoalCard item={{ ...item, updatedAt: 100, goal: { ...item.goal!, maxRounds: 20 } }} busy={false} mutate={mutate} />);
  expect(screen.getByRole('spinbutton', { name: 'Maximum work sessions (optional)' })).toHaveValue(50);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(updateWorkItemMock).toHaveBeenCalledWith('persona_frederik', 'work_marketing', expect.objectContaining({ expectedUpdatedAt: 42 })));
});

it('keeps an indefinite responsibility active when milestones change unless the owner enables automatic completion', async () => {
  const indefinite: PersonaWorkItem = { ...item, goal: { ...item.goal!, completionPolicy: 'until_stopped' } };
  render(<PersonaGoalCard item={indefinite} busy={false} mutate={mutate} />);
  expect(screen.getByText('Continues until stopped')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Success criteria and limits'));
  const completion = screen.getByRole('checkbox', { name: 'Finish automatically when success criteria are met' });
  expect(completion).not.toBeChecked();
  fireEvent.change(screen.getByRole('textbox', { name: 'Success criteria' }), { target: { value: 'Grow the audience and verify each milestone' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(updateWorkItemMock).toHaveBeenLastCalledWith('persona_frederik', 'work_marketing', expect.objectContaining({
    goal: expect.objectContaining({ completionPolicy: 'until_stopped' }),
  })));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument());
  fireEvent.click(completion);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(updateWorkItemMock).toHaveBeenLastCalledWith('persona_frederik', 'work_marketing', expect.objectContaining({
    goal: expect.objectContaining({ completionPolicy: 'success_criteria' }),
  })));
});

it.each([
  ['textbox', 'Success criteria', '   ', 'A clear milestone', 'Describe what success looks like.'],
  ['spinbutton', 'Seconds between work sessions', '9', '60', 'Enter a whole number from 10 to 604,800.'],
  ['spinbutton', 'Seconds between work sessions', '604801', '60', 'Enter a whole number from 10 to 604,800.'],
  ['spinbutton', 'Daily work session limit', '', '100', 'Enter a whole number from 1 to 10,000.'],
  ['spinbutton', 'Daily work session limit', '10001', '100', 'Enter a whole number from 1 to 10,000.'],
  ['spinbutton', 'Maximum work sessions (optional)', '1.5', '', 'Enter a whole number of 1 or more, or leave empty.'],
])('explains an invalid %s field %s with value %s and clears the error when corrected', (role, name, invalid, corrected, message) => {
  render(<PersonaGoalCard item={item} busy={false} mutate={mutate} />);
  fireEvent.click(screen.getByText('Success criteria and limits'));
  const field = screen.getByRole(role, { name });
  fireEvent.change(field, { target: { value: invalid } });
  expect(field).toHaveAttribute('aria-invalid', 'true');
  expect(field).toHaveAccessibleDescription(message);
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save).toBeDisabled();
  fireEvent.click(save);
  expect(updateWorkItemMock).not.toHaveBeenCalled();

  fireEvent.change(field, { target: { value: corrected } });
  expect(field).toHaveAttribute('aria-invalid', 'false');
  expect(screen.queryByText(message)).not.toBeInTheDocument();
  expect(save).toBeEnabled();
});

it('keeps unsaved changes and recovery actions visible when settings are collapsed', async () => {
  const paused: PersonaWorkItem = { ...item, goal: { ...item.goal!, state: 'paused' } };
  render(<PersonaGoalCard item={paused} busy={false} mutate={mutate} />);
  const summary = screen.getByText('Success criteria and limits');
  const details = summary.closest('details')!;
  fireEvent.click(summary);
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Maximum work sessions (optional)' }), { target: { value: '50' } });
  fireEvent.click(summary);
  expect(details).not.toHaveAttribute('open');
  expect(screen.getByRole('status')).toHaveTextContent('You have unsaved changes.');
  const save = screen.getByRole('button', { name: 'Save' });
  const discard = screen.getByRole('button', { name: 'Discard changes' });
  expect(save.closest('details')).toBeNull();
  expect(discard.closest('details')).toBeNull();
  expect(screen.getByRole('button', { name: 'Continue goal' })).toBeDisabled();

  fireEvent.click(discard);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Continue goal' })).toBeEnabled();
  fireEvent.click(summary);
  expect(screen.getByRole('spinbutton', { name: 'Maximum work sessions (optional)' })).toHaveValue(null);
  expect(updateWorkItemMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Continue goal' }));
  await waitFor(() => expect(controlWorkItemMock).toHaveBeenCalledWith(item.personaId, item.id, 'retry'));
});

it('discards edits against the current snapshot before accepting its newer revision', async () => {
  const view = render(<PersonaGoalCard item={item} busy={false} mutate={mutate} />);
  fireEvent.click(screen.getByText('Success criteria and limits'));
  const limit = screen.getByRole('spinbutton', { name: 'Maximum work sessions (optional)' });
  fireEvent.change(limit, { target: { value: '50' } });
  view.rerender(<PersonaGoalCard item={{ ...item, updatedAt: 100, goal: { ...item.goal!, maxRounds: 20 } }} busy={false} mutate={mutate} />);
  expect(limit).toHaveValue(50);
  fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
  expect(limit).toHaveValue(20);
  fireEvent.change(limit, { target: { value: '30' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(updateWorkItemMock).toHaveBeenCalledWith(item.personaId, item.id, expect.objectContaining({ expectedUpdatedAt: 100 })));
});
