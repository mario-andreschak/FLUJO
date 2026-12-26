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
  useI18n: () => ({ t: (key: string) => key, locale: mockLocale }),
}));
let mockLocale = 'en';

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

    const checkboxes = screen.getAllByLabelText('tickets.action.select');
    fireEvent.click(checkboxes[0]);
    fireEvent.click(checkboxes[1]);

    fireEvent.click(screen.getByText('tickets.bulk.deleteSelected'));

    await waitFor(() => expect(deleteTickets).toHaveBeenCalledWith(['a', 'b']));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('deletes only the selected tickets the filter still shows (#1554)', async () => {
    render(<AllTicketsDialog onAsk={jest.fn()} open onClose={jest.fn()} onChanged={jest.fn()} />);
    await waitFor(() => expect(screen.getByText('restart the worker')).toBeInTheDocument());
    const checkboxes = screen.getAllByLabelText('tickets.action.select');
    fireEvent.click(checkboxes[0]);
    fireEvent.click(checkboxes[1]);

    listTickets.mockResolvedValue({ items: [tickets[1]], total: 1, hasMore: false });
    fireEvent.change(screen.getByLabelText('tickets.search.placeholder'), { target: { value: 'header' } });
    await waitFor(() => expect(screen.queryByText('restart the worker')).not.toBeInTheDocument());

    fireEvent.click(screen.getByText('tickets.bulk.deleteSelected'));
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

    fireEvent.click(screen.getByLabelText('tickets.action.markDone'));
    fireEvent.change(screen.getByLabelText('tickets.search.placeholder'), { target: { value: 'header' } });
    await waitFor(() => expect(screen.queryByText('restart the worker')).not.toBeInTheDocument());

    await act(async () => { finishUpdate(); });
    await waitFor(() => expect(listTickets).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'header' })));
    expect(screen.queryByText('restart the worker')).not.toBeInTheDocument();
  });

  it('restores the same trash operation when Undo is pressed', async () => {
    render(<AllTicketsDialog onAsk={jest.fn()} open onClose={jest.fn()} onChanged={jest.fn()} />);
    await waitFor(() => expect(screen.getByText('restart the worker')).toBeInTheDocument());
    fireEvent.click(screen.getAllByLabelText('tickets.action.select')[0]);
    fireEvent.click(screen.getByText('tickets.bulk.deleteSelected'));

    await waitFor(() => expect(screen.getByText('trash.deleted')).toBeInTheDocument());
    fireEvent.click(screen.getByText('ui.undo'));
    await waitFor(() => expect(restoreTrash).toHaveBeenCalledWith('undo-1'));
  });

  it('keeps the bulk delete disabled until something is selected', async () => {
    render(<AllTicketsDialog onAsk={jest.fn()} open onClose={jest.fn()} onChanged={jest.fn()} />);
    await waitFor(() => expect(screen.getByText('restart the worker')).toBeInTheDocument());

    expect(screen.getByText('tickets.bulk.deleteSelected').closest('button')).toBeDisabled();

    fireEvent.click(screen.getAllByLabelText('tickets.action.select')[0]);
    expect(screen.getByText('tickets.bulk.deleteSelected').closest('button')).not.toBeDisabled();
  });

  it('renders empty instead of throwing on a malformed payload', async () => {
    listTickets.mockResolvedValue({});

    render(<AllTicketsDialog onAsk={jest.fn()} open onClose={jest.fn()} onChanged={jest.fn()} />);

    await waitFor(() => expect(screen.getByText('tickets.dialog.empty')).toBeInTheDocument());
    expect(screen.queryByText('tickets.bulk.selectAll')).not.toBeInTheDocument();
  });

  it('reports a failed load without wiping out the dialog', async () => {
    listTickets.mockRejectedValue(new Error('boom'));

    render(<AllTicketsDialog onAsk={jest.fn()} open onClose={jest.fn()} onChanged={jest.fn()} />);

    await waitFor(() => expect(screen.getByText('tickets.toast.loadFailed')).toBeInTheDocument());
  });
});
