import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { installChangeStream } from '../../helpers/changeStream';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { LOCALE_STORAGE_KEY, translate, type TranslationKey } from '@/frontend/i18n';

const mockList = jest.fn();
const mockPause = jest.fn();
const mockDelete = jest.fn();
const mockRestore = jest.fn();

jest.mock('@/frontend/services/plannedExecutions', () => ({
  plannedExecutionsService: {
    list: (...args: unknown[]) => mockList(...args),
    setPaused: (...args: unknown[]) => mockPause(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
  },
}));
jest.mock('@/frontend/services/trash', () => ({
  trashService: { restore: (...args: unknown[]) => mockRestore(...args) },
}));
jest.mock('@/frontend/components/PlannedExecutions/ExecutionModal', () => ({
  __esModule: true, default: () => null,
}));
jest.mock('@/frontend/components/PlannedExecutions/ExecutionCard', () => ({
  __esModule: true,
  default: ({ entry, onDelete }: { entry: PlannedExecutionListEntry; onDelete: () => void }) => (
    <article aria-label={entry.execution.name}>
      {entry.execution.name}<button onClick={onDelete}>remove {entry.execution.name}</button>
    </article>
  ),
}));
jest.mock('@/frontend/hooks/useAutoFocusSearch', () => ({ useAutoFocusSearch: () => null }));
jest.mock('@/frontend/hooks/useListScrollNav', () => ({ useListScrollNav: () => ({ ref: null, clusterProps: {} }) }));
jest.mock('@/frontend/components/shared/ScrollNavCluster', () => ({ __esModule: true, default: () => null }));

import PlannedExecutionsManager from '@/frontend/components/PlannedExecutions';

const entry = {
  execution: { id: 'morning', name: 'Morning report', flowId: 'flow', enabled: true, trigger: { type: 'schedule', cron: '0 9 * * *' } },
  status: { running: false, armed: true }, lastRun: null,
};
const saved = { paused: true, executions: [entry] };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  window.localStorage.clear();
  mockList.mockReset().mockResolvedValue(saved);
  mockPause.mockReset().mockResolvedValue({ success: true });
  mockDelete.mockReset().mockResolvedValue({ success: true, undoId: 'undo-1' });
  mockRestore.mockReset().mockResolvedValue(undefined);
});
afterEach(() => { window.localStorage.clear(); jest.useRealTimers(); });

describe.each(['en', 'es'] as const)('schedule recovery in %s', (locale) => {
  const t = (key: TranslationKey) => translate(locale, key);
  const mount = () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    return render(<I18nProvider><PlannedExecutionsManager /></I18nProvider>);
  };

  it('keeps unknown state disabled during loading, distinguishes failure from empty, and retries', async () => {
    const pending = deferred<typeof saved>();
    mockList.mockReturnValueOnce(pending.promise);
    mount();
    expect(screen.getByRole('switch')).toBeDisabled();
    expect(screen.queryByText(t('automations.list.active'))).not.toBeInTheDocument();
    await act(async () => pending.resolve({ paused: true, executions: [] }));
    expect(await screen.findByText(t('automations.list.noTriggers'))).toBeInTheDocument();
    expect(screen.getByRole('switch')).toBeEnabled();
    mockList.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: t('automations.list.refreshAria') }));
    expect(await screen.findByRole('alert')).toHaveTextContent(t('automations.list.stale'));
    expect(screen.queryByText(t('automations.list.noTriggers'))).not.toBeInTheDocument();
    mockList.mockResolvedValue(saved);
    fireEvent.click(screen.getByRole('button', { name: t('common.tryAgain') }));
    expect(await screen.findByRole('article', { name: 'Morning report' })).toBeInTheDocument();
    expect(mockList).toHaveBeenLastCalledWith({ throwOnError: true });
  });

  it('shows an initial error without claiming the user has no schedules', async () => {
    mockList.mockRejectedValue(new Error('offline'));
    mount();
    expect(await screen.findByRole('alert')).toHaveTextContent(t('automations.list.loadFailed'));
    expect(screen.queryByText(t('automations.list.noTriggers'))).not.toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.getByRole('switch')).toBeDisabled();
    mockList.mockResolvedValue(saved);
    fireEvent.click(screen.getByRole('button', { name: t('common.tryAgain') }));
    expect(await screen.findByRole('article')).toBeInTheDocument();
  });

  it('retains schedules, pause state, and search input when reading them again fails', async () => {
    jest.useFakeTimers();
    const stream = installChangeStream();
    mount();
    await act(async () => { await Promise.resolve(); });
    fireEvent.change(screen.getByPlaceholderText(t('automations.list.search')), { target: { value: 'Morning' } });
    mockList.mockRejectedValueOnce(new Error('offline'));
    await act(async () => { stream.changed('automations'); await jest.advanceTimersByTimeAsync(2_000); });
    expect(screen.getByRole('article')).toHaveTextContent('Morning report');
    expect(screen.getByRole('switch')).not.toBeChecked();
    expect(screen.getByPlaceholderText(t('automations.list.search'))).toHaveValue('Morning');
    expect(screen.getByText(t('automations.list.stale'))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t('common.tryAgain') }));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByText(t('automations.list.stale'))).not.toBeInTheDocument();
  });

  it('does not display a pause change before confirmation, prevents duplicates, and offers retry', async () => {
    const pending = deferred<{ success: boolean }>();
    mockPause.mockReturnValueOnce(pending.promise).mockResolvedValue({ success: true });
    mount();
    await screen.findByRole('article');
    fireEvent.click(screen.getByRole('switch'));
    expect(screen.getByRole('switch')).not.toBeChecked();
    expect(screen.getByRole('switch')).toBeDisabled();
    fireEvent.click(screen.getByRole('switch'));
    expect(mockPause).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve({ success: false }));
    expect(screen.getByText(t('automations.list.pauseFailed'))).toBeInTheDocument();
    expect(screen.getByRole('switch')).not.toBeChecked();
    mockList.mockResolvedValue({ ...saved, paused: false });
    fireEvent.click(screen.getByRole('button', { name: t('common.tryAgain') }));
    await waitFor(() => expect(screen.getByRole('switch')).toBeChecked());
    expect(mockPause).toHaveBeenLastCalledWith(false);
    expect(screen.queryByText(t('automations.list.pauseFailed'))).not.toBeInTheDocument();
  });

  it('moves an automation to trash immediately and restores it with Undo', async () => {
    mount();
    const remove = await screen.findByRole('button', { name: 'remove Morning report' });
    mockList.mockResolvedValue({ paused: true, executions: [] });
    fireEvent.click(remove);
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith('morning'));
    expect(await screen.findByText(t('trash.deleted'))).toBeInTheDocument();
    expect(screen.queryByRole('article')).not.toBeInTheDocument();

    // A click anywhere else keeps the offer.
    fireEvent.click(document.body);
    mockList.mockResolvedValue(saved);
    fireEvent.click(screen.getByRole('button', { name: t('trash.undo') }));
    await waitFor(() => expect(mockRestore).toHaveBeenCalledWith('undo-1'));
    expect(await screen.findByRole('article')).toHaveTextContent('Morning report');
  });

  it('ignores a list response begun before a successful pause change', async () => {
    const pauseWrite = deferred<{ success: boolean }>();
    mockPause.mockReturnValueOnce(pauseWrite.promise);
    mount();
    await screen.findByRole('article');
    const oldRead = deferred<typeof saved>();
    const newRead = deferred<typeof saved>();
    mockList.mockReturnValueOnce(oldRead.promise).mockReturnValueOnce(newRead.promise);
    fireEvent.click(screen.getByRole('button', { name: t('automations.list.refreshAria') }));
    fireEvent.click(screen.getByRole('switch'));
    expect(mockPause).toHaveBeenCalledTimes(1);
    expect(mockPause).toHaveBeenCalledWith(false);
    expect(screen.getByRole('switch')).not.toBeChecked();
    expect(screen.getByRole('switch')).toBeDisabled();
    await act(async () => pauseWrite.resolve({ success: true }));
    await waitFor(() => {
      expect(screen.getByRole('switch')).toBeChecked();
      expect(screen.getByRole('switch')).toBeEnabled();
    });
    expect(mockList).toHaveBeenCalledTimes(3);
    await act(async () => oldRead.resolve(saved));
    expect(screen.getByRole('switch')).toBeChecked();
    await act(async () => newRead.resolve({ ...saved, paused: false }));
    expect(screen.getByRole('switch')).toBeChecked();
  });

  it.each([true, false])('clears a lost pause response only when a fresh read confirms paused=%s', async (nextPaused) => {
    const initial = { ...saved, paused: !nextPaused };
    mockList.mockResolvedValue(initial);
    mockPause.mockResolvedValue({ success: false, error: 'Network connection lost' });
    mount();
    await screen.findByRole('article');
    fireEvent.change(screen.getByPlaceholderText(t('automations.list.search')), { target: { value: 'Morning' } });
    const oldRead = deferred<typeof saved>();
    const confirmation = deferred<typeof saved>();
    mockList.mockReturnValueOnce(oldRead.promise).mockReturnValueOnce(confirmation.promise);
    fireEvent.click(screen.getByRole('button', { name: t('automations.list.refreshAria') }));
    fireEvent.click(screen.getByRole('switch'));
    expect(await screen.findByText(t('automations.list.pauseFailed'))).toBeInTheDocument();
    // Even an old response matching the requested state cannot confirm the write.
    await act(async () => oldRead.resolve({ ...saved, paused: nextPaused }));
    expect(screen.getByText(t('automations.list.pauseFailed'))).toBeInTheDocument();
    expect(screen.getByRole('switch')).toHaveProperty('checked', nextPaused);
    // A fresh read of the original state still leaves the retry available.
    await act(async () => confirmation.resolve(initial));
    expect(screen.getByText(t('automations.list.pauseFailed'))).toBeInTheDocument();
    expect(screen.getByRole('switch')).toHaveProperty('checked', nextPaused);
    mockList.mockResolvedValue({ ...saved, paused: nextPaused });
    fireEvent.click(screen.getByRole('button', { name: t('automations.list.refreshAria') }));
    await waitFor(() => expect(screen.queryByText(t('automations.list.pauseFailed'))).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: t('common.tryAgain') })).not.toBeInTheDocument();
    expect(screen.getByRole('switch')).toHaveProperty('checked', !nextPaused);
    expect(screen.getByRole('switch')).toBeEnabled();
    expect(screen.getByRole('article')).toHaveTextContent('Morning report');
    expect(screen.getByPlaceholderText(t('automations.list.search'))).toHaveValue('Morning');
    expect(mockPause).toHaveBeenCalledTimes(1);
    expect(mockPause).toHaveBeenCalledWith(nextPaused);
  });

  it('keeps the automation visible when moving it to trash fails', async () => {
    mockDelete.mockResolvedValue({ success: false, error: 'Network connection lost' });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'remove Morning report' }));
    expect(await screen.findByText(t('automations.list.deleteFailed'))).toBeInTheDocument();
    expect(screen.getByRole('article')).toHaveTextContent('Morning report');
    expect(mockDelete).toHaveBeenCalledTimes(1);
  });

  it('does not restore a trashed automation from a stale read', async () => {
    const deleteWrite = deferred<{ success: boolean; undoId?: string }>();
    mockDelete.mockReturnValueOnce(deleteWrite.promise);
    mount();
    await screen.findByRole('article');
    const oldRead = deferred<typeof saved>();
    mockList.mockReturnValueOnce(oldRead.promise).mockResolvedValue({ paused: true, executions: [] });
    fireEvent.click(screen.getByRole('button', { name: t('automations.list.refreshAria') }));
    fireEvent.click(screen.getByRole('button', { name: 'remove Morning report' }));
    await act(async () => deleteWrite.resolve({ success: true, undoId: 'undo-1' }));
    await waitFor(() => expect(screen.queryByRole('article')).not.toBeInTheDocument());
    await act(async () => oldRead.resolve(saved));
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
  });
});
