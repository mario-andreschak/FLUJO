/** @jest-environment jsdom */
import { useEffect, useState } from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { SetupSheetOfChat } from '@/frontend/chat/setup/SetupSheet';
import { useChatActions } from '@/frontend/chat/store/react';
import type { SetupServices } from '@/frontend/chat/setup/services';
import type { ChatSetup } from '@/shared/types/chatPage';
import { StandInServer } from '../standInServer';
import { letTheBrowserMeasure, showPart } from './setupPage';

beforeAll(letTheBrowserMeasure);
beforeEach(() => window.localStorage.clear());

const claude: ChatSetup = {
  answerer: { kind: 'ai', id: 'claude', name: 'Claude Sonnet' },
  apps: [],
  level: 'ask',
};

function OpenChat() {
  const { openChat } = useChatActions();
  useEffect(() => openChat('trip'), [openChat]);
  const [isOpen, setIsOpen] = useState(true);
  return <SetupSheetOfChat chatId="trip" at={isOpen ? 'setup' : undefined} onClose={() => setIsOpen(false)} />;
}

async function openSetup(setup: Partial<ChatSetup> = {}, services: Partial<SetupServices> = {}) {
  const server = new StandInServer();
  server.addChat({ id: 'trip', title: 'Trip', setup: { ...claude, ...setup } });
  const part = await showPart(<OpenChat />, { server, services });
  const sheet = within(await screen.findByRole('dialog', { name: 'Setup of this chat' }));
  return { ...part, sheet, saved: () => server.openChat('trip', {}).setup };
}

test('every change is saved at once, without a button for all of them', async () => {
  const { sheet, saved } = await openSetup();
  fireEvent.click(sheet.getByRole('radio', { name: /Ask when it matters/ }));
  await waitFor(() => expect(saved().level).toBe('matters'));

  fireEvent.change(sheet.getByLabelText('Instructions'), { target: { value: 'Keep it short.' } });
  fireEvent.blur(sheet.getByLabelText('Instructions'));
  await waitFor(() => expect(saved().instructions).toBe('Keep it short.'));

  fireEvent.click(sheet.getByRole('button', { name: /^Folder and branch/ }));
  fireEvent.click(await sheet.findByRole('button', { name: /^website/ }));
  await waitFor(() => expect(saved().folder).toMatchObject({ name: 'website', branch: 'main' }));
  expect(saved()).toMatchObject({ level: 'matters', instructions: 'Keep it short.', answerer: { id: 'claude' } });
});

test('words typed right before the sheet is closed are saved', async () => {
  const { sheet, saved } = await openSetup();
  fireEvent.change(sheet.getByLabelText('Instructions'), { target: { value: 'Only in Spanish.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(saved().instructions).toBe('Only in Spanish.'));
});

test('another AI does not keep the settings only the first one has', async () => {
  const { sheet, saved } = await openSetup({ options: { effort: 'high' } });
  fireEvent.click(sheet.getByRole('button', { name: /^Who answers/ }));
  fireEvent.click(await sheet.findByRole('button', { name: /^ChatGPT/ }));
  await waitFor(() => expect(saved().answerer).toMatchObject({ kind: 'ai', id: 'chatgpt' }));
  expect(saved().options).toBeUndefined();
  expect(sheet.getByRole('button', { name: /^Who answers/ }).textContent).toContain('ChatGPT');
});

test('single tools of an app are chosen on a page of their own', async () => {
  const { sheet, saved } = await openSetup();
  fireEvent.click(sheet.getByRole('button', { name: /^Apps and tools/ }));
  fireEvent.click(await sheet.findByRole('checkbox', { name: /^Files/ }));
  await waitFor(() => expect(saved().apps).toEqual([{ server: 'files' }]));

  const chooseTools = sheet.getByRole('button', { name: 'Choose tools of Files' });
  act(() => chooseTools.focus());
  fireEvent.click(chooseTools);
  fireEvent.click(await sheet.findByRole('checkbox', { name: /^send_message/ }));
  await waitFor(() => expect(saved().apps).toEqual([{ server: 'files', tools: ['search_files', 'read_file', 'write_file'] }]));
  fireEvent.click(sheet.getByRole('button', { name: 'Back' }));
  expect(document.activeElement).toBe(chooseTools);
});

test('AIs in an order become who answers', async () => {
  const { sheet, saved } = await openSetup();
  fireEvent.click(sheet.getByRole('button', { name: /^Who answers/ }));
  fireEvent.click(await sheet.findByRole('button', { name: 'Put AIs in an order' }));
  fireEvent.click(await sheet.findByRole('button', { name: 'Claude Sonnet' }));
  fireEvent.click(sheet.getByRole('button', { name: 'ChatGPT' }));
  fireEvent.click(sheet.getByRole('button', { name: 'Put ChatGPT earlier' }));
  fireEvent.click(sheet.getByRole('button', { name: 'Use this order' }));
  await waitFor(() => expect(saved().answerer).toMatchObject({ kind: 'choice', name: 'ChatGPT → Claude Sonnet' }));
});

test('an agent says that there is a newer version, and one button takes it', async () => {
  const agent = { kind: 'agent', id: 'agent-mail', name: 'Mail helper', version: '3' } as const;
  const { sheet, saved } = await openSetup({ answerer: agent, newerVersion: true });
  expect(sheet.queryByRole('button', { name: /^Save as agent/ })).toBeNull();
  fireEvent.click(sheet.getByRole('button', { name: 'Use it' }));
  await waitFor(() => expect(saved().answerer).toEqual({ kind: 'agent', id: 'agent-mail', name: 'Mail helper' }));
  await waitFor(() => expect(sheet.queryByText('This agent has a newer version.')).toBeNull());
});

test('the setup becomes an agent, and the chat stays as it is', async () => {
  const saveAsAgent = jest.fn(async (name: string) => ({ id: 'new', name }));
  const { sheet, saved } = await openSetup({ instructions: 'Plan trips.' }, { saveAsAgent });
  const before = saved();
  fireEvent.click(sheet.getByRole('button', { name: /^Save as agent/ }));
  fireEvent.change(sheet.getByLabelText('Name of the agent'), { target: { value: 'Travel' } });
  fireEvent.click(sheet.getByRole('button', { name: 'Save as agent' }));
  expect(await sheet.findByText('Travel is saved.')).toBeTruthy();
  expect(saveAsAgent).toHaveBeenCalledWith('Travel', expect.objectContaining({ instructions: 'Plan trips.' }));
  expect(saved()).toEqual(before);
});

test('while the agent works, the sheet says from when a change counts', async () => {
  const { sheet, server } = await openSetup();
  expect(sheet.queryByText(/Changes count from the next message/)).toBeNull();
  await act(async () => server.startRun('trip'));
  expect(await sheet.findByText('The agent is working. Changes count from the next message.')).toBeTruthy();
});

test('what could not be read says so and can be read again', async () => {
  const agents = jest.fn().mockRejectedValueOnce(new Error('gone')).mockResolvedValue([{ id: 'a', name: 'Mail helper' }]);
  const { sheet } = await openSetup({}, { agents });
  fireEvent.click(sheet.getByRole('button', { name: /^Who answers/ }));
  expect(await sheet.findByText('Your agents could not be loaded.')).toBeTruthy();
  fireEvent.click(sheet.getByRole('button', { name: 'Try again' }));
  expect(await sheet.findByRole('button', { name: 'Mail helper' })).toBeTruthy();
  expect(agents).toHaveBeenCalledTimes(2);
});
