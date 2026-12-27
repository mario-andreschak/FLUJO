import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import WaitingRoom from '@/frontend/access/WaitingRoom';
import { useWayIn } from '@/frontend/access/useWayIn';
import type { PeopleNews } from '@/shared/types/peopleNews';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import { NeedsYouNews } from '@/frontend/chat/list/NeedsYouNews';
import { useMyPeopleNews } from '@/frontend/access/PeopleNews';

jest.mock('@/frontend/chat/store/react', () => ({ useChatStore: (read: (state: unknown) => unknown) => read({ list: { needsYou: mockChatsThatNeedYou, order: [] }, rows: new Map() }) }));

let mockChatsThatNeedYou = 2;

const originalFetch = global.fetch;
const sent: [string, string, unknown][] = [];
let news: PeopleNews;
const workspace = { name: 'default-workspace', color: '#000', isDefault: true, roots: [] };
let workspaces: object[];

beforeEach(() => {
  mockChatsThatNeedYou = 2;
  sent.length = 0;
  workspaces = [{ ...workspace, may: ['read'] }];
  news = { invitations: [{ teamId: 't_office', team: 'office', from: 'Ravi' }], deletedWorkspaces: [] };
  global.fetch = (async (url: string, { method = 'GET', body }: RequestInit = {}) => {
    if (method !== 'GET') {
      sent.push([method, url, JSON.parse(String(body))]);
      news = { invitations: [], deletedWorkspaces: [] };
      workspaces = [...workspaces, { ...workspace, name: 'office-ws', title: 'Our office', isDefault: false, may: ['read'], owner: { kind: 'team', id: 't_office', name: 'office' } }];
    }
    return { ok: true, status: 200, json: async () => (url === '/api/workspaces' ? { workspaces } : news) };
  }) as never;
});
afterAll(() => { global.fetch = originalFetch; });

const onOpen = jest.fn();
function NewsHere() {
  const people = useMyPeopleNews();
  return people.count > 0 || people.joined ? <NeedsYouNews people={people} onOpen={onOpen} onPutAway={jest.fn()} /> : <p>nothing</p>;
}

test('an invitation needs the person, with who asks, and Yes says where they are now', async () => {
  knownWorkspaces.set([{ ...workspace, may: ['read'] }]);
  render(<NewsHere />);
  expect(await screen.findByRole('region', { name: /Needs you.*3/ })).toHaveTextContent('Ravi invites you to office.');
  fireEvent.click(screen.getByRole('button', { name: 'Accept the invitation to office' }));
  expect(await screen.findByText('You are in office now.')).toBeInTheDocument();
  expect(sent).toEqual([['PATCH', '/api/accounts/teams', { teamId: 't_office', answer: 'accept' }]]);
  fireEvent.click(await screen.findByRole('button', { name: 'Open Our office' }));
  expect(onOpen).toHaveBeenCalledWith('office-ws');
  fireEvent.click(screen.getByRole('button', { name: 'OK' }));
  expect(await screen.findByText('nothing')).toBeInTheDocument();
});

test('no number stands there once nothing waits any more', async () => {
  mockChatsThatNeedYou = 0;
  knownWorkspaces.set([{ ...workspace, may: ['read'] }]);
  render(<NewsHere />);
  expect(await screen.findByRole('heading', { name: /Needs you.*1/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Accept the invitation to office' }));
  await screen.findByText('You are in office now.');
  expect(screen.getByRole('heading')).toHaveTextContent(/^Needs you$/);
});

test('somebody hears that their workspace was deleted, and brings it back', async () => {
  knownWorkspaces.set([{ ...workspace, may: ['read'] }]);
  news = { invitations: [], deletedWorkspaces: [{ name: 'eva-ws', title: 'My plans', by: 'Ravi', keptUntil: Date.UTC(2030, 0, 15, 12) }] };
  render(<NewsHere />);
  expect(await screen.findByText('Ravi deleted your workspace My plans. It can be brought back until January 15, 2030.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Bring it back' }));
  await waitFor(() => expect(sent).toEqual([['POST', '/api/workspaces/deleted/eva-ws', {}]]));
  expect(await screen.findByText('nothing')).toBeInTheDocument();
});

test('nothing is asked where nobody signs in', () => {
  knownWorkspaces.set([workspace]);
  const fetched = jest.spyOn(global, 'fetch');
  render(<NewsHere />);
  expect(fetched).not.toHaveBeenCalled();
});

test('somebody who may open no workspace learns who can help, and an invitation lets them in', async () => {
  const lookAgain = jest.fn();
  render(<WaitingRoom notInYet={{ kind: 'no-workspace' }} lookAgain={lookAgain} />);
  expect(screen.getByRole('heading', { name: 'There is no workspace you can open at the moment.' })).toBeInTheDocument();
  expect(screen.getByText('An admin or the owner of a team can let you in. FLUJO then opens here by itself.')).toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: 'Accept the invitation to office' }));
  await waitFor(() => expect(lookAgain).toHaveBeenCalled());
});

test('FLUJO opens by itself once somebody lets the person in', async () => {
  jest.useFakeTimers();
  try {
    const open = jest.fn(({ names }: { names: ReadonlySet<string> }) => (names.size ? undefined : { kind: 'no-workspace' as const }));
    let isIn = false;
    global.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ person: 'u_ravi', workspaces: isIn ? workspaces : [] }) })) as never;
    const { result } = renderHook(() => useWayIn(open));
    await waitFor(() => expect(result.current.notInYet.kind).toBe('no-workspace'));
    isIn = true;
    await act(() => jest.advanceTimersByTimeAsync(10_000));
    expect(open).toHaveBeenLastCalledWith(expect.objectContaining({ names: new Set(['default-workspace']) }));
  } finally {
    jest.useRealTimers();
  }
});
