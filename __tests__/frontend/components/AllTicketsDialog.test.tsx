/**
 * "See all" ticket dialog (issue #379): search/filter, multi-select and the
 * immediate trash with Undo. Also pins the same defensive contract as the dashboard
 * section — a malformed list payload must render an empty dialog, not throw.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const listTickets = jest.fn();
const deleteTickets = jest.fn();
const updateTicket = jest.fn();

const restoreTrash = jest.fn();
const listTrash = jest.fn();
jest.mock('@/frontend/services/trash', () => ({
  trashService: {
    restore: (...args: unknown[]) => restoreTrash(...args),
    list: (...args: unknown[]) => listTrash(...args),
  },
}));

jest.mock('@/frontend/services/ticket', () => ({
  ticketService: {
    listTickets: (...args: unknown[]) => listTickets(...args),
    deleteTickets: (...args: unknown[]) => deleteTickets(...args),
    updateTicket: (...args: unknown[]) => updateTicket(...args),
  },
}));

jest.mock('@/frontend/contexts/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key, tp: (key: string) => key, locale: mockLocale, formatDayAndTime: String }),
}));
let mockLocale = 'en';

jest.mock('@/frontend/components/ui/RichText', () => ({
  RichText: ({ text }: { text: string }) => {
    const React = jest.requireActual<typeof import('react')>('react');
    return React.createElement('div', { 'data-rich-text': '' }, text);
  },
}));

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
}));

jest.mock('@/utils/logger', () => ({
  createLogger: () => ({ debug: jest.fn(), verbose: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));

import { AllTicketsDialog } from '@/frontend/components/Tickets/AllTicketsDialog';

const tickets = [
  { id: 'a', message: 'restart the worker', labels: ['ops'], status: 'open', createdAt: 2, updatedAt: 2 },
  { id: 'b', message: 'polish the header', labels: ['ux'], status: 'done', createdAt: 1, updatedAt: 1 },
];

beforeEach(() => {
  mockLocale = 'en';
  jest.clearAllMocks();
  listTickets.mockResolvedValue({ items: tickets, total: 2, hasMore: false });
  deleteTickets.mockResolvedValue({ deleted: 2, errors: 0, undoId: 'undo-1' });
  restoreTrash.mockResolvedValue(undefined);
  listTrash.mockResolvedValue([]);
});

describe('AllTicketsDialog', () => {
  it('loads the full list when opened', async () => {
    render(<AllTicketsDialog onAsk={jest.fn()} open onClose={jest.fn()} onChanged={jest.fn()} />);

    await waitFor(() => expect(screen.getByText('restart the worker')).toBeInTheDocument());
    expect(listTickets).toHaveBeenCalledWith(expect.objectContaining({ limit: 100 }));
  });

  it('does not query while closed', () => {
    render(<AllTicketsDialog onAsk={jest.fn()} open={false} onClose={jest.fn()} onChanged={jest.fn()} />);
    expect(listTickets).not.toHaveBeenCalled();
  });

  it('shows selection only after Choose several', async () => {
    render(<AllTicketsDialog onAsk={jest.fn()} open onClose={jest.fn()} onChanged={jest.fn()} />);
    await waitFor(() => expect(screen.getByText('restart the worker')).toBeInTheDocument());

    expect(screen.queryByLabelText('tickets.action.select')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'ui.list.chooseSeveral' }));
    expect(screen.getAllByLabelText('tickets.action.select')).toHaveLength(2);
  });

  it('re-queries the backend with the search term', async () => {
    render(<AllTicketsDialog onAsk={jest.fn()} open onClose={jest.fn()} onChanged={jest.fn()} />);
    await waitFor(() => expect(listTickets).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText('tickets.search.placeholder'), { target: { value: 'header' } });

    await waitFor(() =>
      expect(listTickets).toHaveBeenCalledWith(expect.objectContaining({ search: 'header' })));
  });

  it('searches again in the new language when the language changes (#2020)', async () => {
    const dialog = () => <AllTicketsDialog onAsk={jest.fn()} open onClose={jest.fn()} onChanged={jest.fn()} />;
    const { rerender } = render(dialog());
    fireEvent.change(screen.getByLabelText('tickets.search.placeholder'), { target: { value: 'lauf' } });
    await waitFor(() => expect(listTickets).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'lauf', locale: 'en' })));
    mockLocale = 'de';
    rerender(dialog());
    await waitFor(() => expect(listTickets).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'lauf', locale: 'de' })));
  });

  it('names the labels of FLUJO\'s own tickets in the filter and filters by the saved label (#2020)', async () => {
    listTickets.mockResolvedValue({ items: [
      ...tickets,
      { ...tickets[0], id: 'c', labels: ['saved-values'], event: { kind: 'saved-values-damaged', file: 'x' } },
    ], total: 3, hasMore: false });
    render(<AllTicketsDialog onAsk={jest.fn()} open onClose={jest.fn()} onChanged={jest.fn()} />);
    await waitFor(() => expect(screen.getByText('tickets.savedValues.title')).toBeInTheDocument());
    fireEvent.mouseDown(screen.getByRole('combobox'));
    fireEvent.click(screen.getByRole('option', { name: 'tickets.label.savedValues' }));
    await waitFor(() => expect(listTickets).toHaveBeenLastCalledWith(expect.objectContaining({ label: 'saved-values' })));
  });

  it('re-queries with the status filter', async () => {
    render(<AllTicketsDialog onAsk={jest.fn()} open onClose={jest.fn()} onChanged={jest.fn()} />);
    await waitFor(() => expect(listTickets).toHaveBeenCalled());

    fireEvent.click(screen.getByText('tickets.filter.done'));

    await waitFor(() => expect(listTickets).toHaveBeenCalledWith(expect.objectContaining({ status: 'done' })));
  });

  it('moves the selected tickets to trash immediately', async () => {
    const onChanged = jest.fn();
    render(<AllTicketsDialog onAsk={jest.fn()} open onClose={jest.fn()} onChanged={onChanged} />);
    await waitFor(() => expect(screen.getByText('restart the worker')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'ui.list.chooseSeveral' }));
    const checkboxes = screen.getAllByLabelText('tickets.action.select');
    fireEvent.click(checkboxes[0]);
    fireEvent.click(checkboxes[1]);

    fireEvent.click(screen.getByText('ui.list.delete'));

    await waitFor(() => expect(deleteTickets).toHaveBeenCalledWith(['a', 'b']));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('deletes only the selected tickets the filter still shows (#1554)', async () => {
    render(<AllTicketsDialog onAsk={jest.fn()} open onClose={jest.fn()} onChanged={jest.fn()} />);
    await waitFor(() => expect(screen.getByText('restart the worker')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'ui.list.chooseSeveral' }));
    const checkboxes = screen.getAllByLabelText('tickets.action.select');
    fireEvent.click(checkboxes[0]);
    fireEvent.click(checkboxes[1]);

    listTickets.mockResolvedValue({ items: [tickets[1]], total: 1, hasMore: false });
    fireEvent.change(screen.getByLabelText('tickets.search.placeholder'), { target: { value: 'header' } });
    await waitFor(() => expect(screen.queryByText('restart the worker')).not.toBeInTheDocument());

    fireEvent.click(screen.getByText('ui.list.delete'));
    await waitFor(() => expect(deleteTickets).toHaveBeenCalledWith(['b']));
  });

  it('keeps the list of the latest search when an older answer arrives last (#1554)', async () => {
    const answers: Record<string, (page: unknown) => void> = {};
    listTickets.mockImplementation(({ search }: { search?: string }) => new Promise((resolve) => { answers[search ?? ''] = resolve; }));
    render(<AllTicketsDialog onAsk={jest.fn()} open onClose={jest.fn()} onChanged={jest.fn()} />);
    const box = screen.getByLabelText('tickets.search.placeholder');
    fireEvent.change(box, { target: { value: 'res' } });
    fireEvent.change(box, { target: { value: 'header' } });
    await waitFor(() => expect(answers.header).toBeDefined());

    await act(async () => { answers.header({ items: [tickets[1]], total: 1, hasMore: false }); });
    await act(async () => { answers.res({ items: [tickets[0]], total: 1, hasMore: false }); });
    await act(async () => { answers['']?.({ items: tickets, total: 2, hasMore: false }); });

    expect(screen.getByText('polish the header')).toBeInTheDocument();
    expect(screen.queryByText('restart the worker')).not.toBeInTheDocument();
  });

  it('a reload after a status change keeps the newest search (#1554)', async () => {
    listTickets.mockImplementation(async ({ search }: { search?: string }) => (
      search === 'header'
        ? { items: [tickets[1]], total: 1, hasMore: false }
        : { items: tickets, total: 2, hasMore: false }));
    let finishUpdate!: () => void;
    updateTicket.mockReturnValue(new Promise<void>((resolve) => { finishUpdate = resolve; }));
    render(<AllTicketsDialog onAsk={jest.fn()} open onClose={jest.fn()} onChanged={jest.fn()} />);
    await waitFor(() => expect(screen.getByText('restart the worker')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'tickets.action.markDone' }));
    fireEvent.change(screen.getByLabelText('tickets.search.placeholder'), { target: { value: 'header' } });
    await waitFor(() => expect(screen.queryByText('restart the worker')).not.toBeInTheDocument());

    await act(async () => { finishUpdate(); });
    await waitFor(() => expect(listTickets).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'header' })));
    expect(screen.queryByText('restart the worker')).not.toBeInTheDocument();
  });

  it('restores the same trash operation when Undo is pressed', async () => {
    render(<AllTicketsDialog onAsk={jest.fn()} open onClose={jest.fn()} onChanged={jest.fn()} />);
    await waitFor(() => expect(screen.getByText('restart the worker')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'ui.list.chooseSeveral' }));
    fireEvent.click(screen.getAllByLabelText('tickets.action.select')[0]);
    fireEvent.click(screen.getByText('ui.list.delete'));

    await waitFor(() => expect(screen.getByText(/^trash\.deletedName/)).toBeInTheDocument());
    fireEvent.click(screen.getByText('ui.undo'));
    await waitFor(() => expect(restoreTrash).toHaveBeenCalledWith('undo-1'));
  });

  it('offers Delete after something is selected', async () => {
    render(<AllTicketsDialog onAsk={jest.fn()} open onClose={jest.fn()} onChanged={jest.fn()} />);
    await waitFor(() => expect(screen.getByText('restart the worker')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'ui.list.chooseSeveral' }));

    expect(screen.queryByText('ui.list.delete')).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByLabelText('tickets.action.select')[0]);
    expect(screen.getByText('ui.list.delete')).toBeInTheDocument();
  });

  it('renders empty instead of throwing on a malformed payload', async () => {
    listTickets.mockResolvedValue({});

    render(<AllTicketsDialog onAsk={jest.fn()} open onClose={jest.fn()} onChanged={jest.fn()} />);

    await waitFor(() => expect(screen.getByText('tickets.dialog.none')).toBeInTheDocument());
    expect(screen.queryByText('ui.list.chooseSeveral')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'tickets.filter.done' }));
    expect(await screen.findByText('tickets.dialog.empty')).toBeInTheDocument();
  });

  describe('with more tickets than the server gives at once', () => {
    const many = Array.from({ length: 195 }, (_, at) => ({ id: `t${at}`, message: `ticket ${at}`, labels: [], status: 'open', createdAt: 195 - at, updatedAt: 1 }));
    let atTheEnd: () => void;
    let kept = many;
    beforeEach(() => {
      kept = many;
      listTickets.mockImplementation(async ({ offset = 0, limit }: { offset?: number; limit: number }) => (
        { items: kept.slice(offset, offset + limit), total: kept.length, hasMore: offset + limit < kept.length }
      ));
      deleteTickets.mockImplementation(async (ids: string[]) => {
        kept = kept.filter(({ id }) => !ids.includes(id));
        return { deleted: ids.length, errors: 0 };
      });
      global.IntersectionObserver = class {
        constructor(tell: (entries: unknown[]) => void) { atTheEnd = () => tell([{ isIntersecting: true }]); }
        observe() {}
        disconnect() {}
      } as unknown as typeof IntersectionObserver;
      render(<AllTicketsDialog onAsk={jest.fn()} open onClose={jest.fn()} onChanged={jest.fn()} />);
    });
    afterEach(() => { Reflect.deleteProperty(global, 'IntersectionObserver'); });

    it('loads on while the person scrolls, up to the last one', async () => {
      await screen.findByText('ticket 99');
      expect(screen.queryByText('ticket 100')).toBeNull();
      await act(async () => atTheEnd());
      expect(await screen.findByText('ticket 194')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'ui.showMore' })).toBeNull();
    });

    it('leaves none out when others delete some meanwhile', async () => {
      await screen.findByText('ticket 99');
      kept = many.slice(10);
      await act(async () => atTheEnd());
      expect(await screen.findByText('ticket 194')).toBeInTheDocument();
      expect(screen.getAllByText(/^ticket \d+$/).map(({ textContent }) => textContent)).toEqual(many.slice(10).map(({ message }) => message));
    });

    it('goes on after a part did not come', async () => {
      await screen.findByText('ticket 99');
      listTickets.mockRejectedValueOnce(new Error('boom'));
      await act(async () => atTheEnd());
      expect(await screen.findByText('tickets.toast.loadFailed')).toBeInTheDocument();
      expect(screen.getByText('ticket 99')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'ui.showMore' }));
      expect(await screen.findByText('ticket 194')).toBeInTheDocument();
      expect(screen.queryByText('tickets.toast.loadFailed')).toBeNull();
    });

    it('chooses all of them, also the ones not shown yet', async () => {
      await screen.findByText('ticket 99');
      fireEvent.click(screen.getByRole('button', { name: 'ui.list.chooseSeveral' }));
      fireEvent.click(screen.getByRole('button', { name: 'ui.list.chooseAll' }));
      await screen.findByText('ticket 194');
      fireEvent.click(screen.getByRole('button', { name: 'ui.list.delete' }));
      await waitFor(() => expect(deleteTickets).toHaveBeenCalledWith(many.map(({ id }) => id)));
      expect(await screen.findByText('tickets.dialog.none')).toBeInTheDocument();
    });
  });

  it('reports a failed load without wiping out the dialog', async () => {
    listTickets.mockRejectedValue(new Error('boom'));

    render(<AllTicketsDialog onAsk={jest.fn()} open onClose={jest.fn()} onChanged={jest.fn()} />);

    await waitFor(() => expect(screen.getByText('tickets.toast.loadFailed')).toBeInTheDocument());
  });

  it('translates an event initialLabel even when no matching ticket remains', async () => {
    listTickets.mockResolvedValue({ items: [], total: 0, hasMore: false, labels: [{ label: 'ops' }] });

    render(<AllTicketsDialog onAsk={jest.fn()} open initialLabel="problem-report" onClose={jest.fn()} onChanged={jest.fn()} />);

    await waitFor(() => expect(listTickets).toHaveBeenCalledWith(expect.objectContaining({ label: 'problem-report' })));
    expect(screen.getByRole('combobox')).toHaveTextContent('tickets.label.problemReport');
  });
});
