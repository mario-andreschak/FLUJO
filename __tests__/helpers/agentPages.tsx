/** What a person does on the pages of agents with memory: the real pages against a real FLUJO, whose AI is played. */
import './pageBesideServer';
import React from 'react';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import type { ApprovalLevel } from '@/shared/types/approval';
import { letTheBrowserMeasure } from './browserParts';
import { RealChatServer } from './realChatServer';
import { stubMatchMedia } from './scrollStub';
import { waitUntil } from './waitFor';

jest.mock('next/link', () => jest.requireActual('../frontend/components/AgentWithMemory/addressBar').linkModule);

export let flujo: RealChatServer;

beforeAll(async () => {
  // FLUJO answers whenever it is ready, not within an `act`.
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
  configure({ getElementError: message => new Error(message?.split('\n')[0]) });
  letTheBrowserMeasure();
  stubMatchMedia(() => false);
  flujo = await RealChatServer.start();
});
beforeEach(() => { flujo.ai.thinks = true; });
afterEach(async () => {
  flujo.ai.finishAll();
  await atRest();
  cleanup();
  window.localStorage.clear();
});
afterAll(() => flujo.close());

/** Opens an address anew, as after a reload, or in the one window there is. */
export async function open(address: string): Promise<void> {
  cleanup();
  window.history.replaceState(null, '', address);
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const { ThemeProvider } = require('@/frontend/contexts/ThemeContext') as typeof import('@/frontend/contexts/ThemeContext');
  const { AskFlujoProvider } = require('@/frontend/contexts/AskFlujoContext') as typeof import('@/frontend/contexts/AskFlujoContext');
  const { default: AgentWithMemory } = require('@/frontend/components/AgentWithMemory') as typeof import('@/frontend/components/AgentWithMemory');
  const { default: AgentsPage } = require('@/frontend/components/Agents/AgentsPage') as typeof import('@/frontend/components/Agents/AgentsPage');
  const { default: AllAgents } = require('@/frontend/components/AgentWithMemory/all/AllAgents') as typeof import('@/frontend/components/AgentWithMemory/all/AllAgents');
  const { ChatStoreProvider } = require('@/frontend/chat/store/react') as typeof import('@/frontend/chat/store/react');
  const { usePathname } = require('next/navigation') as typeof import('next/navigation');
  function Pages() {
    const pathname = usePathname();
    const id = /^\/personas\/([^/]+)$/.exec(pathname)?.[1];
    if (pathname === '/personas') return <AllAgents />;
    return id ? <AgentWithMemory key={id} agentId={decodeURIComponent(id)} /> : <AgentsPage />;
  }
  await act(async () => { render(<I18nProvider><ThemeProvider><ChatStoreProvider><AskFlujoProvider><Pages /></AskFlujoProvider></ChatStoreProvider></ThemeProvider></I18nProvider>); });
}

export async function found<Part>(find: () => Part | null | undefined, what: string): Promise<Part> {
  let part: Part | null | undefined;
  await waitUntil(() => Boolean(part = find()), { waitingFor: what });
  return part!;
}
export const roleOf = (role: string, name: string | RegExp, within_: HTMLElement = document.body) => found(
  () => within(within_).queryAllByRole<HTMLInputElement>(role, { name })[0], `the ${role} "${name}"`);
export const press = async (name: string | RegExp) => {
  fireEvent.click(await found(() => screen.queryAllByRole<HTMLButtonElement>('button', { name }).find(button => !button.disabled), `the button "${name}"`));
};
export const words = (text: string | RegExp) => found(() => screen.queryAllByText(text)[0], `"${text}"`);
export const gone = (text: string | RegExp) => waitUntil(() => screen.queryAllByText(text).length === 0, { waitingFor: `"${text}" to be gone` });
export const fieldOf = (name: string | RegExp) => found(() => screen.queryAllByLabelText<HTMLInputElement>(name)[0], `the field "${name}"`);
export const type = async (name: string | RegExp, value: string) => {
  const field = await fieldOf(name);
  fireEvent.change(field, { target: { value } });
  return field;
};
export const tab = async (name: string) => { fireEvent.click(await roleOf('tab', name)); };
export const from = async (menu: string | RegExp, item: string | RegExp) => {
  await press(menu);
  fireEvent.click(await roleOf('menuitem', item));
};

/** The agent works, and nothing else is on its way. */
export async function atRest(): Promise<void> {
  await flujo.rest();
  const dispatcher = flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>('backend/services/enduringAgents/personaDispatcher');
  await waitUntil(async () => {
    await dispatcher.reconcilePersonaFlowDispatches();
    return (await dispatcher.listPersonaFlowDispatches()).every(({ state }) => state !== 'queued' && state !== 'running');
  }, { waitingFor: 'the agents with memory to finish' });
  await flujo.rest();
}

export async function makeAgent(name: string, mission: string): Promise<string> {
  await open('/flows?new=memory');
  await type('Name', name);
  await type('What is it there for?', mission);
  await press('Create');
  await roleOf('tab', 'Overview');
  return window.location.pathname;
}

/** Undo beside this message. */
export async function undo(message: string | RegExp): Promise<void> {
  let part: HTMLElement | null = await words(message);
  while (part && !within(part).queryByRole('button', { name: 'Undo' })) part = part.parentElement;
  fireEvent.click(within(part!).getByRole('button', { name: 'Undo' }));
}
export const idOf = (page: string) => page.split('/').pop()!;
export const sheetIsClosed = () => waitUntil(() => screen.queryAllByRole('dialog').length === 0, { waitingFor: 'the sheet to close' });

export async function addNote(text: string): Promise<void> {
  await press('Add a note');
  await type(/What should it know/, text);
  fireEvent.click(await roleOf('button', 'Add a note', await roleOf('dialog', 'Add a note')));
  await sheetIsClosed();
}

export const askIn = (chat: string, page: string, text: string, level: ApprovalLevel = 'never') => flujo.api().sendMessage(chat, {
  clientId: `${chat}-1`, text, when: 'now', setup: { answerer: { kind: 'memory', id: idOf(page), name: 'it' }, apps: [], level },
});

export async function isThinkingAbout(text: string): Promise<void> {
  await waitUntil(() => flujo.ai.isThinkingAbout(text), { waitingFor: `the AI to think about "${text}"` });
}
