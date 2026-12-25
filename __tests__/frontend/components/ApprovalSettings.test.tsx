import { act, fireEvent, render, screen, within } from '@testing-library/react';
import ApprovalSettings from '@/frontend/components/Settings/ApprovalSettings';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import type { PermissionsAnswer } from '@/shared/types/approval';
import { chooseOption } from '../../helpers/chooseOption';

const pushes = {
  id: 'one', app: 'Shell', tool: 'run', reason: 'publish', only: 'git push', allowedAt: 1, place: { folder: '/home/anna/shop' },
} as const;
const sends = {
  id: 'two', app: 'Mail', tool: 'send_mail', reason: 'appSend', allowedAt: 2, place: { chat: 'chat-1', title: 'Letters' },
} as const;

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });

/** The server of this page: what it knows, and what it was asked to do. */
async function opened(facts: Partial<PermissionsAnswer> = {}) {
  const server = {
    now: { permissions: [pushes, sends], atLeast: 'never', mayChangeAtLeast: true, ...facts } as PermissionsAnswer,
    asked: [] as string[],
    isBroken: false,
  };
  global.fetch = jest.fn(async (address: string, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(address, 'http://localhost');
    const method = init?.method ?? 'GET';
    if (method !== 'GET') server.asked.push(`${method} ${pathname} ${searchParams.get('id') ?? String(init?.body)}`);
    if (server.isBroken) return { ok: false, status: 500, json: async () => ({ error: 'broken' }) };
    if (method === 'DELETE') server.now = { ...server.now, permissions: server.now.permissions.filter(({ id }) => id !== searchParams.get('id')) };
    if (method === 'PUT') server.now = { ...server.now, ...JSON.parse(String(init?.body)) };
    return { ok: true, status: 200, json: async () => server.now };
  }) as never;
  await act(async () => { render(<I18nProvider><ApprovalSettings /></I18nProvider>); });
  return server;
}

const allowed = () => screen.getByRole('list', { name: 'Always allowed' });

it('shows what was allowed for good, where it counts, and takes it back', async () => {
  const server = await opened();
  expect(within(allowed()).getAllByRole('listitem').map(({ textContent }) => textContent)).toEqual([
    'git pushPublishing something, in the folder /home/anna/shopTake back',
    'send_mail · MailSending or publishing something through an app, in the chat “Letters”Take back',
  ]);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Take back: git push' })); });
  expect(server.asked).toEqual(['DELETE /api/permissions one']);
  expect(within(allowed()).getAllByRole('listitem')).toHaveLength(1);
  expect(screen.getByText('Taken back. The next time, you are asked again.')).toBeVisible();
});

it('says that a folder that may be deleted or changed counts with everything in it', async () => {
  await opened({ permissions: [{ ...pushes, app: 'Files', tool: 'delete', reason: 'delete', only: '/home/anna/old' }] });
  expect(within(allowed()).getByText('/home/anna/old and everything in it')).toBeVisible();
});

it('says so when it could not be taken back, and keeps it in the list', async () => {
  const server = await opened();
  server.isBroken = true;
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Take back: git push' })); });
  expect(screen.getByRole('alert')).toHaveTextContent('This could not be taken back. Please try again.');
  expect(within(allowed()).getAllByRole('listitem')).toHaveLength(2);
});

it('tells what matters, and that nothing was allowed yet', async () => {
  await opened({ permissions: [] });
  expect(screen.getByText('Deleting outside the chat’s folder')).toBeVisible();
  expect(screen.getByText('Reading passwords, keys or other secrets')).toBeVisible();
  expect(screen.getByText(/^Nothing yet\./)).toBeVisible();
});

it('lets the person say how often this computer asks at least', async () => {
  const server = await opened();
  await chooseOption('This computer asks at least', 'When it matters');
  expect(server.asked).toEqual(['PUT /api/permissions {"atLeast":"matters"}']);
});

it('leaves that choice to an admin', async () => {
  await opened({ mayChangeAtLeast: false, atLeast: 'matters' });
  expect(screen.getByText('Only an admin of this computer can change this.')).toBeVisible();
  expect(screen.getByRole('combobox', { name: 'This computer asks at least' })).toHaveAttribute('aria-disabled', 'true');
});
