/** @jest-environment ./jest.environment.jsdom.cjs */

import { fireEvent, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ChatPage } from '@/frontend/chat/ChatPage';
import { MatterCard } from '@/frontend/chat/talk/lazily';
import { matterOfMissing, type Matter, type MatterMachine, type MissingThing } from '@/shared/types/chatPage';
import type { StandInServer } from '../../chat/standInServer';
import { closeBrowser, hoursAgo, linkOf, menuOf, openBrowser, openPage, pass, rowOf, serverWith, shownGroups, shownNames } from './listPage';

jest.mock('next/navigation', () => jest.requireActual('./navigation'));
// These ship ESM, which Jest cannot load. The browser checks show real Markdown.
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

const thing: MissingThing = {
  kind: 'agent', id: 'report', automations: ['Morning', 'Noon', 'Evening'], agents: [],
  others: [{ id: 'mail', name: 'Mail helper' }, { id: 'news', name: 'News reader' }],
};
const REPORT = matterOfMissing(thing);

function lose(server: StandInServer, facts: Partial<Matter> = {}, machine?: MatterMachine): void {
  const id = machine ? `${machine.id}~${REPORT}` : REPORT;
  const matter: Matter = {
    id, kind: 'missing', source: 'automation', chat: id, title: 'Report writer', text: 'Needed by: Morning, Noon, Evening', options: thing,
    actions: ['replace', 'bring-back', 'let-rest'], askedAt: hoursAgo(1), ...(machine ? { machine } : {}), ...facts,
  };
  server.waits(matter);
}

const click = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await pass();
};

describe('an agent that others need was deleted', () => {
  beforeAll(() => MatterCard.bring());
  beforeEach(() => {
    openBrowser();
    global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    Element.prototype.scrollIntoView = () => {};
  });
  afterEach(closeBrowser);

  async function open(facts: Partial<Matter> = {}, machine?: MatterMachine) {
    const server = serverWith({ id: 'Shop' });
    lose(server, facts, machine);
    await openPage(server, { page: <ChatPage /> });
    return server;
  }
  const card = () => within(screen.getByRole('region', { name: '“Report writer” was deleted' }));

  it('stands under "Needs you" and says what needs it, without anything that only a chat has', async () => {
    await open();
    expect(shownGroups()['Needs you· 1']).toEqual(['Report writer']);
    expect(rowOf('Report writer')).toHaveTextContent('3 automations need another agent');
    await menuOf('Report writer');
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument();
  });

  it('is solved from the list with another agent, and leaves it', async () => {
    const server = await open();
    fireEvent.click(linkOf('Report writer'));
    await pass();
    expect(screen.getByRole('heading', { level: 1, name: 'Report writer' })).toBeInTheDocument();
    expect(card().getByText('Morning, Noon, and Evening')).toBeInTheDocument();
    await click('Choose another');
    fireEvent.change(screen.getByRole('combobox', { name: 'The agent to use instead' }), { target: { value: 'news' } });
    fireEvent.click(await screen.findByRole('option', { name: 'News reader' }));
    await pass();
    expect(server.given.get(REPORT)).toEqual({ action: 'replace', value: 'news' });
    expect(shownNames()).toEqual(['Shop']);
    expect(screen.getByText('Nothing to do here any more.')).toBeInTheDocument();
    expect(screen.getByText('Changed to “News reader”: Morning, Noon, and Evening')).toBeInTheDocument();
    await click('Undo');
    expect(server.given.get(REPORT)).toEqual({ action: 'put-back' });
    expect(screen.queryByText(/^Changed to/)).not.toBeInTheDocument();
  });

  const terra: MissingThing = {
    kind: 'ai', id: 'terra', automations: ['Morning'], agents: ['Boss', 'Mail reader'], suggested: 'gpt-6.1-terra',
    others: [{ id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra' }, { id: 'gpt-6-astra', name: 'GPT-6 Astra' }],
  };
  const TERRA = '“gpt-5.6-terra” is not offered any more';
  const openTerra = async (facts: Partial<Matter> = {}, machine?: MatterMachine) => {
    const server = await open({ title: 'gpt-5.6-terra', options: terra, actions: ['replace', 'let-rest'], ...facts }, machine);
    fireEvent.click(linkOf('gpt-5.6-terra'));
    await pass();
    return server;
  };

  it('is an AI whose model is gone: one click gives all that uses it the one most like it', async () => {
    const server = await openTerra();
    const said = within(screen.getByRole('region', { name: TERRA }));
    expect(said.getByText('3 agents and automations use this AI and cannot work')).toBeInTheDocument();
    expect(said.getByText('Morning, Boss, and Mail reader')).toBeInTheDocument();
    await click('Use GPT-6.1 Terra');
    expect(server.given.get(REPORT)).toEqual({ action: 'replace', value: 'gpt-6.1-terra' });
    expect(shownNames()).toEqual(['Shop']);
  });

  it('is an AI whose model is gone: any other model of the service can be chosen', async () => {
    const server = await openTerra();
    await click('Choose another model');
    fireEvent.change(screen.getByRole('combobox', { name: 'The model to use instead' }), { target: { value: 'astra' } });
    fireEvent.click(await screen.findByRole('option', { name: 'GPT-6 Astra' }));
    await pass();
    expect(server.given.get(REPORT)).toEqual({ action: 'replace', value: 'gpt-6-astra' });
  });

  it('leads to the settings of the AI when nobody knows what else its service has', async () => {
    await openTerra({ options: { ...terra, automations: [], agents: [], others: [], suggested: undefined }, actions: ['let-rest'] });
    const said = within(screen.getByRole('region', { name: TERRA }));
    expect(said.getByText('It cannot answer in chats any more')).toBeInTheDocument();
    expect(said.getByRole('link', { name: 'Open the AI' })).toHaveAttribute('href', '/models?edit=terra');
  });

  it('is a person whose automations wait: what helps stands there, and somebody else can let them go on', async () => {
    const person = { kind: 'starter' as const, id: 'u_anna', automations: ['Morning', 'Noon'], agents: [], others: [] };
    const server = await open({ title: 'Anna', options: person, actions: ['take-over', 'let-rest'] });
    expect(rowOf('Anna')).toHaveTextContent('2 automations wait');
    fireEvent.click(linkOf('Anna'));
    await pass();
    const said = within(screen.getByRole('region', { name: 'Anna can no longer run things here' }));
    expect(said.getByText(/^The work goes on as soon as this person may run things here again/)).toBeInTheDocument();
    await click('Use my rights');
    expect(server.given.get(REPORT)).toEqual({ action: 'take-over' });
  });

  it('is an owner who is switched off: it says what an administrator can do', async () => {
    await open({ title: '', options: { kind: 'owner', id: 'shop', automations: ['Morning'], agents: [], others: [] }, actions: ['let-rest'] });
    const title = 'Everybody who may run things here is turned off';
    expect(rowOf(title)).toHaveTextContent('1 automation waits');
    fireEvent.click(linkOf(title));
    await pass();
    expect(within(screen.getByRole('region', { name: title })).getByText(/^An admin can turn a person on again .* “People”\.$/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use my rights' })).not.toBeInTheDocument();
  });

  it.each([['Bring it back', 'bring-back'], ['Leave it like this', 'let-rest']])('goes with "%s"', async (button, action) => {
    const server = await open();
    fireEvent.click(linkOf('Report writer'));
    await pass();
    await click(button);
    expect(server.given.get(REPORT)).toEqual({ action });
    expect(shownNames()).toEqual(['Shop']);
  });

  it('has a name for what the trash does not have any more, and does not offer to bring it back', async () => {
    await open({ title: '', actions: ['replace', 'let-rest'], options: { ...thing, agents: ['Boss'] } });
    expect(rowOf('A deleted agent')).toHaveTextContent('3 automations need another agent · 1 agent needs another agent to work with');
    fireEvent.click(linkOf('A deleted agent'));
    await pass();
    expect(screen.getByRole('region', { name: 'An agent was deleted' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Bring it back' })).not.toBeInTheDocument();
  });

  it('is told with its machine when it is missing on a linked one, and can be opened there', async () => {
    const studio = { id: `m_${'a'.repeat(26)}`, name: 'Studio' };
    const server = await open({}, studio);
    expect(rowOf('Report writer')).toHaveTextContent('Studio · 3 automations need another agent');
    fireEvent.click(linkOf('Report writer'));
    await pass();
    expect(screen.queryByText('This chat is on Studio.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open it there' })).toBeInTheDocument();
    await click('Bring it back');
    expect(server.given.get(`${studio.id}~${REPORT}`)).toEqual({ action: 'bring-back' });
    expect(shownNames()).toEqual(['Shop']);
  });
});
