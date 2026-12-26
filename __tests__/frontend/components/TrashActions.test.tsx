import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mockFetch = jest.fn();
jest.mock('@/frontend/contexts/I18nContext', () => ({
  useI18n: () => ({
    t: (key: string, values?: Record<string, unknown>) => values ? `${key} ${JSON.stringify(values)}` : key,
    formatDate: (value: number) => String(value),
  }),
}));

import { useState } from 'react';
import { GoneLine } from '@/frontend/components/trash/Gone';
import { RecentlyDeletedMenu, TrashUndoToast } from '@/frontend/components/trash/TrashActions';

const item = (id: string, more = 0) => ({ id, kind: 'ticket', itemId: id, label: id, deletedAt: 1, expiresAt: 2, counts: { more } });
const answer = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body });
const realFetch = global.fetch;
beforeEach(() => {
  mockFetch.mockReset();
  global.fetch = mockFetch;
});
afterEach(() => { global.fetch = realFetch; });

const openList = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'trash.more' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'trash.recentlyDeleted' }));
};

it('keeps Undo while the person clicks elsewhere, and restores with it', async () => {
  mockFetch.mockResolvedValue(answer({ restored: true }));
  const onClose = jest.fn();
  const onRestored = jest.fn();
  render(<TrashUndoToast notices={[{ trashId: 'trash-1', name: 'Digest', message: 'Deleted' }]} onClose={onClose} onRestored={onRestored} />);
  // The click-away listener of the toast starts one turn after it opened.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  fireEvent.click(document.body);
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'ui.undo' }));
  await waitFor(() => expect(onRestored).toHaveBeenCalled());
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(mockFetch).toHaveBeenCalledWith('/api/trash/trash-1/restore', expect.objectContaining({ method: 'POST' }));
});

it('offers Undo for each of two quick deletes', async () => {
  mockFetch.mockResolvedValue(answer({ restored: true }));
  function Page() {
    const [notices, setNotices] = useState([{ trashId: 'one', name: 'First', message: 'Deleted' }, { trashId: 'two', name: 'Second', message: 'Deleted' }]);
    return <TrashUndoToast notices={notices} onClose={(id) => setNotices((shown) => shown.filter(({ trashId }) => trashId !== id))} onRestored={jest.fn()} />;
  }
  render(<Page />);
  const buttons = screen.getAllByRole('button', { name: 'ui.undo' });
  expect(buttons).toHaveLength(2);
  fireEvent.click(buttons[0]);
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'ui.undo' })).toHaveLength(1));
  expect(mockFetch).toHaveBeenCalledWith('/api/trash/one/restore', expect.objectContaining({ method: 'POST' }));
  expect(screen.getByText('Second')).toBeInTheDocument();
});

it('says when Undo did not work and still offers it', async () => {
  mockFetch.mockResolvedValue(answer({}, false));
  render(<TrashUndoToast notices={[{ trashId: 'trash-1', name: 'Digest', message: 'Deleted' }]} onClose={jest.fn()} onRestored={jest.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'ui.undo' }));
  expect(await screen.findByText('trash.restoreFailed')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'ui.undo' })).toBeEnabled();
});

it('lists what was deleted, restores one thing and deletes another for good', async () => {
  let items = [item('one', 2), item('two')];
  mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method !== 'POST' && init?.method !== 'DELETE') return answer(items);
    items = items.filter(({ id }) => !url.includes(id));
    return answer({});
  });
  const onRestored = jest.fn();
  render(<RecentlyDeletedMenu kind="ticket" onRestored={onRestored} />);
  await openList();
  expect(await screen.findByText('trash.labelAndMore {"name":"one","count":2}')).toBeInTheDocument();
  expect(mockFetch).toHaveBeenCalledWith('/api/trash?kind=ticket', expect.objectContaining({ method: 'GET' }));

  fireEvent.click(screen.getAllByRole('button', { name: 'trash.restore' })[0]);
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'trash.restore' })).toHaveLength(1));
  expect(onRestored).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'trash.deleteForGood' }));
  expect(await screen.findByText('trash.none')).toBeInTheDocument();
  expect(mockFetch).toHaveBeenCalledWith('/api/trash/two', expect.objectContaining({ method: 'DELETE' }));
});

it('lists several kinds together, the last deleted first, and names a draft without a name', async () => {
  mockFetch.mockImplementation(async (url: string) => answer(url.includes('draft') ? [{ ...item(''), id: 'draft', deletedAt: 5 }] : [item('Ada')]));
  render(<RecentlyDeletedMenu kind={['persona', 'persona-draft']} onRestored={jest.fn()} />);
  await openList();
  const [draft, ada] = [await screen.findByText(/agents\.untitled/), screen.getByText(/Ada/)];
  expect(draft.compareDocumentPosition(ada)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

it('says when the list could not be loaded instead of calling it empty', async () => {
  mockFetch.mockResolvedValue(answer({}, false));
  render(<RecentlyDeletedMenu kind="ticket" onRestored={jest.fn()} />);
  await openList();
  expect(await screen.findByText('trash.loadFailed')).toBeInTheDocument();
  expect(screen.queryByText('trash.none')).not.toBeInTheDocument();
});

it('names a deleted ticket of FLUJO in the language of the page, and by its saved name when it cannot (#2020)', async () => {
  mockFetch.mockResolvedValue(answer([
    { ...item('Problem in Inbox', 1), ticketEvent: { kind: 'problem-report', agent: 'Inbox', reports: [] } },
    { ...item('Kept name'), ticketEvent: { kind: 'something-new' } },
  ]));
  render(<RecentlyDeletedMenu kind="ticket" onRestored={jest.fn()} />);
  await openList();
  expect(await screen.findByText(/tickets\.problem\.title/)).toHaveTextContent('Inbox');
  expect(screen.getByText('Kept name')).toBeInTheDocument();
});

it('says why something deleted did not come back, and that a machine which left needs an invitation', async () => {
  mockFetch.mockResolvedValue(answer({ code: 'PEER_REFUSED' }, false));
  render(<GoneLine gone={{ kind: 'machine', id: 'box', name: 'Box', trashId: 'machine~box' }} />);
  fireEvent.click(screen.getByRole('button', { name: 'gone.bringBack' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('gone.failed The other machine has ended the connection itself. Connect it with an invitation.');
  expect(mockFetch).toHaveBeenCalledWith('/api/fleet/links/deleted/box', expect.objectContaining({ method: 'POST' }));
});
