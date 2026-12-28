/** @jest-environment ./jest.environment.jsdom.cjs */
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import { TicketsSection, useOpenTickets } from '@/frontend/components/Tickets/TicketsSection';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { ticketService } from '@/frontend/services/ticket';
import { trashService } from '@/frontend/services/trash';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import { RequestError } from '@/frontend/utils/request';
import { __resetWorkspaceSelectionForTests, setSelectedWorkspace, WORKSPACE_STORAGE_KEY } from '@/frontend/utils/workspaceSelection';
import { installChangeStream } from '../../helpers/changeStream';
import { showDetails } from '../../helpers/showDetails';

jest.mock('@/frontend/components/ui/RichText', () => ({
  RichText: ({ text }: { text: string }) => <div data-rich-text="">{text}</div>,
}));

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

function Page() {
  const tickets = useOpenTickets();
  return <TicketsSection tickets={tickets} isKnownHere onAsk={jest.fn()} />;
}

const renderTickets = async () => {
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <I18nProvider>
        <ThemeProvider theme={createAppTheme('light')}>
          <Page />
        </ThemeProvider>
      </I18nProvider>,
    );
  });
  return view;
};

let workspaces = 0;

beforeEach(() => {
  __resetWorkspaceSelectionForTests();
  window.localStorage.clear();
  window.localStorage.setItem(WORKSPACE_STORAGE_KEY, `tickets-test-${++workspaces}`);
  installChangeStream();
  jest.spyOn(ticketService, 'listTickets').mockResolvedValue({ items: [], total: 0, hasMore: false });
  jest.spyOn(trashService, 'list').mockResolvedValue([]);
});

afterEach(() => {
  jest.restoreAllMocks();
  __resetWorkspaceSelectionForTests();
});

it('keeps what was typed in a new ticket across closing, leaving the page, workspace switches and server errors until created', async () => {
  const createTicket = jest.spyOn(ticketService, 'createTicket').mockRejectedValueOnce(new RequestError({ error: 'Service unavailable' }, 503));

  const first = await renderTickets();
  fireEvent.click(await screen.findByRole('button', { name: 'New ticket' }));
  fireEvent.change(await screen.findByLabelText('Name (optional)'), { target: { value: 'Call Hollmann Mill' } });
  fireEvent.change(screen.getByLabelText('What needs doing?'), { target: { value: 'Ask about Tuesday flour delivery\nand Friday rye.' } });

  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);

  fireEvent.keyDown(screen.getByRole('dialog', { name: 'New ticket' }), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New ticket' })).not.toBeInTheDocument());

  fireEvent.click(screen.getByRole('button', { name: 'New ticket' }));
  expect(await screen.findByLabelText('Name (optional)')).toHaveValue('Call Hollmann Mill');
  expect(screen.getByLabelText('What needs doing?')).toHaveValue('Ask about Tuesday flour delivery\nand Friday rye.');

  first.unmount();
  await renderTickets();
  fireEvent.click(await screen.findByRole('button', { name: 'New ticket' }));
  expect(await screen.findByLabelText('Name (optional)')).toHaveValue('Call Hollmann Mill');
  expect(screen.getByLabelText('What needs doing?')).toHaveValue('Ask about Tuesday flour delivery\nand Friday rye.');

  const homeWorkspace = window.localStorage.getItem(WORKSPACE_STORAGE_KEY)!;
  act(() => setSelectedWorkspace('other-workspace'));
  expect(screen.getByLabelText('Name (optional)')).toHaveValue('');
  expect(screen.getByLabelText('What needs doing?')).toHaveValue('');

  act(() => setSelectedWorkspace(homeWorkspace));
  expect(screen.getByLabelText('Name (optional)')).toHaveValue('Call Hollmann Mill');
  expect(screen.getByLabelText('What needs doing?')).toHaveValue('Ask about Tuesday flour delivery\nand Friday rye.');

  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Ticket action failed');
  expect(screen.getByLabelText('Name (optional)')).toHaveValue('Call Hollmann Mill');
  expect(screen.getByLabelText('What needs doing?')).toHaveValue('Ask about Tuesday flour delivery\nand Friday rye.');

  createTicket.mockRejectedValueOnce(new RequestError({ error: 'That ticket name is reserved.' }, 400));
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  await showDetails();
  expect(await screen.findByRole('alert')).toHaveTextContent('That ticket name is reserved.');
  expect(screen.getByLabelText('What needs doing?')).toHaveValue('Ask about Tuesday flour delivery\nand Friday rye.');

  createTicket.mockResolvedValueOnce({
    id: 't-1',
    title: 'Call Hollmann Mill',
    message: 'Ask about Tuesday flour delivery\nand Friday rye.',
    source: 'person',
    status: 'open',
    labels: [],
    createdAt: 1,
    updatedAt: 1,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New ticket' })).not.toBeInTheDocument());
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);

  fireEvent.click(screen.getByRole('button', { name: 'New ticket' }));
  expect(await screen.findByLabelText('Name (optional)')).toHaveValue('');
  expect(screen.getByLabelText('What needs doing?')).toHaveValue('');
});
