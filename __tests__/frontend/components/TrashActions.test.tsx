import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RecentlyDeletedMenu, TrashUndoToast } from '@/frontend/components/trash/TrashActions';

jest.mock('@/frontend/contexts/I18nContext', () => ({
  useI18n: () => ({
    t: (key: string) => ({
      'trash.more': 'More options',
      'trash.recentlyDeleted': 'Recently deleted',
      'trash.none': 'Nothing was deleted recently.',
      'trash.restore': 'Restore',
      'trash.restoreFailed': 'Could not restore this item.',
      'trash.close': 'Close',
      'trash.undo': 'Undo',
    }[key] ?? key),
  }),
}));

describe('deleted item actions', () => {
  const fetchMock = jest.fn();
  const response = (body: unknown) => ({ ok: true, json: async () => body }) as Response;

  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock;
  });

  it('restores the newest deletion from Undo', async () => {
    fetchMock.mockResolvedValue(response({ restored: true }));
    const onClose = jest.fn();
    const onRestored = jest.fn();

    render(
      <TrashUndoToast
        notice={{ trashId: 'trash-1', message: 'Deleted.' }}
        onClose={onClose}
        onRestored={onRestored}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/trash/trash-1/restore', { method: 'POST' }));
    expect(onRestored).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('lists and restores older items from the more menu', async () => {
    fetchMock
      .mockResolvedValueOnce(response([{
        id: 'trash-2',
        kind: 'flow',
        itemId: 'flow-2',
        label: 'Research agent',
        deletedAt: 1,
        expiresAt: 2,
      }]))
      .mockResolvedValueOnce(response({ restored: true }))
      .mockResolvedValueOnce(response([]));
    const onRestored = jest.fn();

    render(<RecentlyDeletedMenu kind="flow" onRestored={onRestored} />);
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Recently deleted' }));

    expect(await screen.findByText('Research agent')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/trash/trash-2/restore', { method: 'POST' }));
    expect(onRestored).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Nothing was deleted recently.')).toBeInTheDocument();
  });
});
