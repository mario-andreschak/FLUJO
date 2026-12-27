/** @jest-environment ./jest.environment.jsdom.cjs */
import '@testing-library/jest-dom';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { ChatPage } from '@/frontend/chat/ChatPage';
import { fileNameOf } from '@/frontend/chat/exportTalk';
import { saveFile } from '@/frontend/utils/saveFile';
import { completeWindow } from '../components/chatBox/boxWindow';
import { showPart } from './setup/setupPage';
import { StandInServer, standInSetup } from './standInServer';
import { letTheBrowserMeasure, wordsOf } from '../../helpers/browserParts';

// These ship ESM, which Jest cannot load. The browser checks show real Markdown.
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('next/navigation', () => jest.requireActual('../components/chatList/navigation'));
jest.mock('@/frontend/utils/saveFile', () => ({ saveFile: jest.fn() }));

const saved = jest.mocked(saveFile);
beforeAll(completeWindow);
beforeAll(letTheBrowserMeasure);
beforeEach(() => saved.mockClear());

async function openGarden(messages = 1) {
  const server = new StandInServer();
  server.addChat({
    id: 'garden',
    title: 'Garden: plan / 2027',
    messages: Array.from({ length: messages }, (_, index) => ({
      id: `g${index}`, role: index % 2 ? 'assistant' as const : 'user' as const, content: `Line ${index}`, timestamp: index,
    })),
  });
  window.history.replaceState(null, '', '/chat?conversation=garden');
  const page = await showPart(<ChatPage />, { server });
  const choose = async (name: string) => {
    fireEvent.click(await screen.findByRole('button', { name: 'Actions for Garden: plan / 2027' }));
    fireEvent.click(await within(screen.getByRole('menu')).findByRole('menuitem', { name }));
  };
  return { ...page, choose };
}

test('Delete for good in the chat header opens its question', async () => {
  const { choose, server } = await openGarden();
  server.changeRow('garden', { deletedAt: 5 });

  await choose('Delete for good');

  expect(await screen.findByRole('dialog')).toHaveTextContent('Delete 1 chat for good?');
  expect(screen.getByRole('button', { name: 'Delete for good' })).toBeInTheDocument();
});

test('the whole chat is saved as a text file, in the order it was said', async () => {
  const { choose } = await openGarden(1_200);
  await choose('Export');
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  const [{ blob, filename }] = saved.mock.calls[0];
  expect(filename).toBe('Garden plan 2027.md');
  const lines = (await wordsOf(blob)).split('\n').filter(line => line.startsWith('Line '));
  expect(lines).toEqual(Array.from({ length: 1_200 }, (_, index) => `Line ${index}`));
});

test('a chat that could not be read completely makes no file, and says so', async () => {
  const { choose, network } = await openGarden();
  network.refuseNext('messages', 403);
  await choose('Export');
  expect(await screen.findByText(/could not be read completely, so no file was made/)).toBeInTheDocument();
  expect(saved).not.toHaveBeenCalled();
});

test('the file is made once, also when it is asked for twice and a part of the chat has to be read again', async () => {
  const { choose, network } = await openGarden();
  network.refuseNext('messages', 500);
  await choose('Export');
  await choose('Export');
  await waitFor(() => expect(saved).toHaveBeenCalled(), { timeout: 5_000 });
  expect(saved).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/no file was made/)).not.toBeInTheDocument();
});

test('a file has a name every computer takes', () => {
  expect(fileNameOf('a/b:c*?"<>|\n d')).toBe('a b c d.md');
  expect(fileNameOf('///')).toBe('chat.md');
});

test.each([
  ['an AI', { kind: 'ai', id: 'sonnet', name: 'Sonnet' }, 1],
  ['an agent', { kind: 'agent', id: 'gardener', name: 'Gardener' }, 0],
] as const)('whether a chat with %s can be saved as an agent', async (_who, answerer, offers) => {
  const server = new StandInServer();
  server.addChat({ id: 'garden', title: 'Garden', setup: { ...standInSetup, answerer } });
  window.history.replaceState(null, '', '/chat?conversation=garden');
  await showPart(<ChatPage />, { server });
  await screen.findByRole('button', { name: new RegExp(answerer.name) });
  fireEvent.click(screen.getByRole('button', { name: 'Actions for Garden' }));
  expect(within(screen.getByRole('menu')).queryAllByRole('menuitem', { name: 'Save as agent' })).toHaveLength(offers);
});

test('the menu finds in the chat and opens its setup, and a press on the name changes it', async () => {
  const { choose, server } = await openGarden();
  await choose('Find in this chat');
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  expect(screen.getByRole('searchbox', { name: 'Find in this chat' })).toHaveFocus();
  await choose('Setup');
  const sheet = await screen.findByRole('dialog', { name: 'Setup of this chat' });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole('button', { name: 'Garden: plan / 2027' }));
  const name = await screen.findByRole('textbox', { name: /name/i });
  fireEvent.change(name, { target: { value: 'Balcony' } });
  fireEvent.keyDown(name, { key: 'Enter' });
  expect(await screen.findByRole('heading', { name: 'Balcony' })).toBeInTheDocument();
  await waitFor(() => expect(server.row('garden')?.title).toBe('Balcony'));
});

test.each(['Enter', 'Escape'])('after a new name the focus is back on the name: %s', async key => {
  await openGarden();
  fireEvent.click(await screen.findByRole('button', { name: /^Garden: plan/ }));
  const field = screen.getByRole('textbox', { name: /name/i });
  fireEvent.change(field, { target: { value: 'Orchard' } });
  fireEvent.keyDown(field, { key });
  await waitFor(() => expect(screen.getByRole('button', { name: key === 'Enter' ? /^Orchard/ : /^Garden: plan/ })).toHaveFocus());
});
