/** Bringing in the chats of other apps: the line on the start page, the panel, the progress and the file. */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { DetailsProvider } from '@/frontend/chat/details/place';
import { Origin } from '@/frontend/chat/details/progress/Origin';
import { BringInLine } from '@/frontend/components/BringIn/BringInLine';
import { BringInSheet } from '@/frontend/components/BringIn/BringInSheet';
import { ComingInLine } from '@/frontend/components/BringIn/ComingInLine';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import type { BringingIn, BroughtIn, OtherChat, OtherChats } from '@/shared/types/broughtChats';

const mockSettings: { otherChatsLine?: 'gone' } = {};
jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({
    settings: mockSettings, settingsHydrated: true,
    updateSettings: async (change: (now: object) => object) => { Object.assign(mockSettings, change(mockSettings)); },
  }),
}));

const mockRow: { broughtIn?: BroughtIn } = {};
jest.mock('@/frontend/chat/store/react', () => ({
  useChatStore: (read: (state: object) => unknown) => read({ rows: new Map([['c1', mockRow]]), chats: new Map() }),
}));

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 24, 12);
const originalFetch = global.fetch;
const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as Response;

const chat = (id: string, daysAgo: number, more: Partial<OtherChat> = {}): OtherChat => (
  { id, app: 'claude-code', title: `Chat ${id}`, folder: '/home/anna/shop', at: NOW - daysAgo * DAY, bytes: 40_000, ...more }
);
const job = (more: Partial<BringingIn> = {}): BringingIn => (
  { id: 'j1', createdAt: NOW, state: 'running', progress: 0, came: [], alreadyHere: 0, damaged: 0, notRead: [], ...more }
);

function serve({ here, imports = [], mayBringBackBackups = true }: { here?: OtherChats | 'not allowed' | 'broken'; imports?: BringingIn[]; mayBringBackBackups?: boolean }) {
  const server = { here, imports, calls: [] as Array<{ method: string; path: string; body?: { chats?: Array<{ id: string }>; ids?: string[]; uploadId?: string } }> };
  global.fetch = jest.fn(async (input: string, init: RequestInit = {}) => {
    const { pathname, search } = new URL(input, 'http://localhost');
    const method = init.method ?? 'GET';
    server.calls.push({ method, path: pathname + (pathname.includes('here') ? search : ''), body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
    if (pathname.startsWith('/api/uploads/')) return answer({ received: (init.body as Blob | undefined)?.size ?? 0 });
    if (method === 'POST' && pathname.startsWith('/api/chat-imports')) {
      server.imports = [job()];
      return answer({ import: server.imports[0] }, 202);
    }
    if (method === 'DELETE') { server.imports = []; return answer(undefined, 204); }
    if (pathname === '/api/chat-imports') return answer({ imports: server.imports, mayBringBackBackups });
    if (pathname !== '/api/chat-imports/here') return answer({ deleted: [], kept: [] });
    if (server.here === 'not allowed') return answer({ error: 'No', code: 'HOST_ACCESS_REQUIRED' }, 403);
    if (server.here === 'broken') return answer({ error: 'No' }, 500);
    return answer(search ? { apps: ['claude-code', 'codex'] } : server.here);
  }) as unknown as typeof fetch;
  return server;
}
const later = (milliseconds = 1_100) => act(async () => { await jest.advanceTimersByTimeAsync(milliseconds); });
const list = (chats: OtherChat[], more: Partial<OtherChats> = {}): OtherChats => ({ chats, unreadable: [], isReading: false, ...more });
const panel = () => render(<BringInSheet open onClose={() => undefined} />);
const posted = (server: ReturnType<typeof serve>) => server.calls.find(({ method }) => method === 'POST');

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  localStorage.clear();
  delete mockSettings.otherChatsLine;
});
afterEach(() => {
  jest.useRealTimers();
  global.fetch = originalFetch;
  act(() => knownWorkspaces.set([]));
});

it('offers the chats in one line, looks at no chat before the click, and is gone for good after it', async () => {
  const server = serve({ here: list([chat('a', 1)]) });
  const { unmount } = render(<BringInLine />);
  await later();
  expect(server.calls.map(({ path }) => path)).toEqual(['/api/chat-imports/here?apps=1']);
  fireEvent.click(screen.getByRole('button', { name: 'Bring in your chats from Claude Code and Codex' }));
  await later();
  expect(screen.getByRole('dialog', { name: 'Bring in chats' })).toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: 'Chat a' })).toBeChecked();
  unmount();
  render(<BringInLine />);
  await later();
  expect(screen.queryByRole('button')).toBeNull();
});

it('looks into no folder of the computer for people who may not use it: they bring a file', async () => {
  knownWorkspaces.set([{ name: 'default-workspace', color: '#6656E8', isDefault: true, roots: [], may: ['read', 'edit', 'run'] }]);
  const server = serve({ here: 'not allowed', mayBringBackBackups: false });
  render(<BringInLine />);
  panel();
  await later();
  expect(screen.getByRole('button', { name: /^From a file/ })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Bring in your chats/ })).toBeNull();
  expect(server.calls.map(({ path }) => path)).not.toContainEqual(expect.stringContaining('/here'));
});

it('goes away without opening anything when it is closed', async () => {
  serve({ here: list([]) });
  render(<BringInLine />);
  await later();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await later();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(mockSettings.otherChatsLine).toBe('gone');
});

it('says nothing to somebody who may not look into folders of this computer, who can still bring a file', async () => {
  serve({ here: 'not allowed' });
  const { unmount } = render(<BringInLine />);
  await later();
  expect(screen.queryByRole('button')).toBeNull();
  unmount();
  const server = serve({ here: 'not allowed', mayBringBackBackups: false });
  panel();
  await later();
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.getByText('Choose the file that ChatGPT or Claude saved with your chats.')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('From a file', { selector: 'input' }), { target: { files: [new File(['[]'], 'conversations.json')] } });
  await later();
  expect(posted(server)).toMatchObject({ path: '/api/chat-imports', body: { fileName: 'conversations.json' } });
});

it('ticks the last 30 days, folder by folder, and brings in what is ticked', async () => {
  const server = serve({ here: list([
    chat('a', 1), chat('b', 40), chat('c', 2, { folder: '/home/anna/garden' }),
    chat('d', 3, { here: { chat: 'copy-d' } }), chat('e', 4, { here: { chat: 'copy-e', grown: true } }),
  ]) });
  panel();
  await later();
  expect(screen.getByRole('button', { name: 'Bring in 3 chats' })).toBeEnabled();
  expect(screen.getByRole('checkbox', { name: 'shop' })).toHaveAttribute('data-indeterminate', 'true');
  expect(screen.queryByRole('checkbox', { name: 'Chat d' })).toBeNull();
  expect(screen.getByRole('link', { name: /^Chat d Already here/ })).toHaveAttribute('href', '/chat?conversation=copy-d');

  fireEvent.click(screen.getByRole('checkbox', { name: 'shop' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'garden' }));
  fireEvent.click(screen.getByRole('button', { name: 'Bring in 3 chats' }));
  await later();
  expect(posted(server)?.body?.chats?.map(({ id }) => id)).toEqual(['a', 'b', 'e']);
  expect(screen.getByRole('progressbar')).toBeInTheDocument();
});

it('finds a chat by its title and folder, and "All" then means what was found', async () => {
  serve({ here: list([chat('a', 100, { title: 'Repair the till' }), chat('b', 100, { folder: '/home/anna/garden' })]) });
  panel();
  await later();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'garden' } });
  expect(screen.queryByText('Repair the till')).toBeNull();
  fireEvent.click(screen.getByRole('checkbox', { name: 'All' }));
  expect(screen.getByRole('button', { name: 'Bring in 1 chat' })).toBeEnabled();
});

it('offers a report without anything of the chats when an app writes in a new way', async () => {
  serve({ here: list([chat('a', 1, { title: 'Secret plan' })], { unreadable: [{ app: 'codex', version: '9.0.0', count: 2 }] }) });
  panel();
  await later();
  expect(screen.getByText(/This version of Codex 9\.0\.0 writes its chats in a way FLUJO cannot read yet\. It is about 2 chats\./)).toBeInTheDocument();
  const report = decodeURIComponent(screen.getByRole('link', { name: 'Report it' }).getAttribute('href')!);
  expect(report).toContain('Codex');
  expect(report).not.toContain('Secret');
});

it('shows the progress in one line, then what came and what did not, and can be undone', async () => {
  const server = serve({ here: list([]), imports: [job({ progress: 0.42, title: 'Chat a' })] });
  render(<ComingInLine />);
  await later();
  expect(screen.getByRole('button', { name: 'Bringing in chats, 42%' })).toBeInTheDocument();
  server.imports = [job({
    state: 'finished', progress: 1, alreadyHere: 1, damaged: 2,
    came: [{ chat: 'copy-a', title: 'Chat a', isNew: true }, { chat: 'copy-b', title: 'Chat b', isNew: false }],
    notRead: [{ title: 'Chat c', reason: 'gone' }],
  })];
  await later();
  fireEvent.click(screen.getByRole('button', { name: '1 chat came in · 1 got its new part · 1 was already here' }));
  await later();
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByRole('link', { name: 'Chat a' })).toHaveAttribute('href', '/chat?conversation=copy-a');
  expect(dialog.getByText('Chat c: the other app no longer has it')).toBeInTheDocument();
  expect(dialog.getByText('2 damaged lines were left out.')).toBeInTheDocument();
  fireEvent.click(dialog.getByRole('button', { name: 'Undo' }));
  await later();
  expect(posted(server)).toMatchObject({ path: '/v1/chat/conversations/delete', body: { ids: ['copy-a'] } });
  expect(server.imports).toEqual([]);
});

it('says that it waits while the disk is full, and stops when the person wants it', async () => {
  const server = serve({ here: list([]), imports: [job({ state: 'disk-full' })] });
  panel();
  await later();
  expect(screen.getByText(/^Waiting: the disk is almost full\./)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  await later();
  expect(server.calls).toContainEqual(expect.objectContaining({ method: 'DELETE', path: '/api/chat-imports/j1' }));
});

it('says in the details where a chat is from, and which folder is not there any more', () => {
  mockRow.broughtIn = { app: 'claude-code', at: NOW, mark: 'm', goneFolder: '/home/anna/old-shop' };
  render(<DetailsProvider chatId="c1"><Origin chatId="c1" /></DetailsProvider>);
  expect(screen.getByText('From Claude Code, December 24, 2026')).toBeInTheDocument();
  expect(screen.getByText('Worked in /home/anna/old-shop, which is not there any more')).toBeInTheDocument();
});

it.each([
  ['no-chats', 'FLUJO could not find chats in this file.'],
  ['backup-not-allowed', 'This is a backup of FLUJO. Only somebody who manages this workspace can bring it back.'],
  [undefined, 'This did not work. Choose the chats or the file once more.'],
] as const)('says why nothing came: %s', async (problem, words) => {
  serve({ here: list([]), imports: [job({ state: 'failed', problem })] });
  panel();
  await later();
  expect(screen.getByText(words)).toBeInTheDocument();
});

it('says that it tries again when the list could not be read, and shows it then', async () => {
  const server = serve({ here: 'broken' });
  panel();
  await later(100);
  expect(screen.getByText('The chats could not be read just now. FLUJO tries again.')).toBeInTheDocument();
  server.here = list([chat('a', 1), chat('b', 2, { app: 'codex' })]);
  await later(5_000);
  expect(screen.getByText(/^Codex · .* 2026/)).toBeInTheDocument();
});
