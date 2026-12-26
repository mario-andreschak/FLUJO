import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import OtherFolderNotice from '@/frontend/components/OtherFolderNotice';
import DataFolderSettings from '@/frontend/components/Settings/DataFolderSettings';
import type { DataFolderNews, LookedInto } from '@/shared/types/dataFolder';
import { installChangeStream } from '../../helpers/changeStream';

const originalFetch = global.fetch;
let news: DataFolderNews;
let found: LookedInto;
let sent: unknown[];
let stream: ReturnType<typeof installChangeStream>;

const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });

beforeEach(() => {
  stream = installChangeStream();
  sent = [];
  found = { place: '/disk/flujo', holdsData: false };
  news = { folder: '/home/me/.flujo', isGiven: false, isWaiting: false, canOpen: true };
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/update') return answer({ currentVersion: '3.52.0', canStartAgain: true, working: 0, stopping: 0 });
    if (url.startsWith('/api/data-folder?look=')) return answer({ ...found });
    if (init?.method === 'POST') sent.push(JSON.parse(String(init.body)));
    return answer({ ...news });
  }) as never;
});

afterAll(() => { global.fetch = originalFetch; });

const choose = async (folder: string) => {
  fireEvent.click(await screen.findByRole('button', { name: 'Move to another folder' }));
  fireEvent.change(await screen.findByRole('textbox', { name: 'Folder for your data' }), { target: { value: folder } });
};

it('takes the data along to an empty folder, or begins empty there', async () => {
  render(<DataFolderSettings />);
  expect(await screen.findByText('/home/me/.flujo')).toBeInTheDocument();
  await choose('/disk/flujo');
  expect(await screen.findByText(/What is in \/home\/me\/\.flujo now stays there as it is/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Begin empty there' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Take my data along' }));
  await waitFor(() => expect(sent).toEqual([{ folder: '/disk/flujo', how: 'taken' }]));
});

it('keeps what it says while the person types on, until it knows about the new folder', async () => {
  render(<DataFolderSettings />);
  await choose('/disk/flujo');
  await screen.findByRole('button', { name: 'Take my data along' });
  found = { place: '/disk/flujo2', holdsData: true };
  fireEvent.change(screen.getByRole('textbox', { name: 'Folder for your data' }), { target: { value: '/disk/flujo2' } });
  expect(screen.getByRole('button', { name: 'Take my data along' })).toBeInTheDocument();
  expect(await screen.findByRole('button', { name: 'Use what is there' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Take my data along' })).toBeNull();
});

it('says when FLUJO has data there already, and offers only that', async () => {
  found = { place: '/disk/flujo', holdsData: true };
  render(<DataFolderSettings />);
  await choose('/disk/flujo');
  fireEvent.click(await screen.findByRole('button', { name: 'Use what is there' }));
  expect(screen.queryByRole('button', { name: 'Take my data along' })).toBeNull();
  await waitFor(() => expect(sent).toEqual([{ folder: '/disk/flujo', how: 'there' }]));
});

it('says at the field why a folder does not work', async () => {
  found = { problem: 'noRights' };
  render(<DataFolderSettings />);
  await choose('/root');
  expect(await screen.findByText('FLUJO may not write in this folder.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Take my data along' })).toBeNull();
});

it('shows how far the data is, and stops when asked', async () => {
  render(<DataFolderSettings />);
  await screen.findByText('/home/me/.flujo');
  news = { ...news, moving: { to: '/disk/flujo', share: 40 } };
  act(() => stream.changed('versions'));
  expect(await screen.findByText(/on its way to \/disk\/flujo: 40 %/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Move to another folder' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Stop, and stay here' }));
  await waitFor(() => expect(sent).toEqual([{ action: 'stop' }]));
});

it('says on every page what happened to the folder, with the way back', async () => {
  news = { ...news, folder: '/disk/flujo', before: { folder: '/home/me/.flujo', how: 'empty', isSaid: false } };
  render(<OtherFolderNotice />);
  expect(await screen.findByText(/FLUJO began empty in \/disk\/flujo\. Your chats, agents and AIs are still in \/home\/me\/\.flujo\./)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Go back to the folder before' }));
  expect(await screen.findByText(/What was done since then stays in \/disk\/flujo/)).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole('button', { name: 'Go back to the folder before' }).at(-1)!);
  await waitFor(() => expect(sent).toEqual([{ folder: '/home/me/.flujo', how: 'there' }]));
});

it('keeps quiet once the person has read it', async () => {
  news = { ...news, before: { folder: '/old', how: 'taken', isSaid: false } };
  render(<OtherFolderNotice />);
  const stay = await screen.findByRole('button', { name: 'Stay with this' });
  news = { ...news, before: { folder: '/old', how: 'taken', isSaid: true } };
  fireEvent.click(stay);
  await waitFor(() => expect(screen.queryByText(/Your data lies in/)).toBeNull());
  expect(sent).toEqual([{ action: 'known' }]);
});
