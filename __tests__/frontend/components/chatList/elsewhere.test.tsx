import { fireEvent, screen, within } from '@testing-library/react';
import { closeBrowser, openBrowser, openPage, pass, searchFor, serverWith } from './listPage';

jest.mock('next/navigation', () => jest.requireActual('./navigation'));

const answers: Record<string, unknown> = {
  '/api/flow/list': [{ id: 'f1', name: 'Garden planner', models: [], missingApps: [] }],
  '/api/planned-executions': { paused: false, executions: [{ execution: { id: 'a1', name: 'Garden news' } }] },
  '/api/mcp/servers': [{ name: 'garden-app', shownName: 'Garden tools' }],
  '/api/model': [{ id: 'm1', name: 'garden-ai', displayName: 'Garden AI' }],
};
const asked = jest.fn();

beforeEach(() => {
  openBrowser();
  asked.mockClear();
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const address = String(input).split('?')[0];
    asked(address);
    const answer = answers[address];
    return { ok: answer !== undefined, status: answer === undefined ? 404 : 200, json: async () => answer ?? {} } as Response;
  });
});
afterEach(closeBrowser);

const elsewhere = () => within(screen.getByRole('list', { name: 'Elsewhere in FLUJO' }));
const links = () => elsewhere().getAllByRole('link').map(link => [link.textContent, link.getAttribute('href')]);
const find = async (words: string) => {
  await searchFor(words);
  await pass(1_000);
};

it('finds agents, automations, apps and AIs by name, above the chats, however many there are', async () => {
  await openPage(serverWith({ id: 'Garden party' }));
  expect(asked).not.toHaveBeenCalledWith('/api/planned-executions');
  await find('garden');
  const chat = screen.getByText('Garden party', { selector: '[data-part="title"]' });
  const opener = screen.getByRole('button', { name: '4 elsewhere in FLUJO' });
  expect(opener.compareDocumentPosition(chat) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByRole('list', { name: 'Elsewhere in FLUJO' })).not.toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'ArrowDown' });
  expect(chat.closest('[data-chat]')).toContainElement(document.activeElement as HTMLElement);
  fireEvent.click(opener);
  expect(links()).toEqual([
    ['Garden plannerAgents', '/flows?flow=f1&mode=edit'],
    ['Garden newsAutomations', '/automation/triggers?automation=a1'],
    ['Garden toolsApps', '/mcp?server=garden-app'],
    ['Garden AIAI models', '/models?edit=m1'],
  ]);
});

it('finds pages and settings where no chat fits, and the arrow goes there', async () => {
  await openPage(serverWith({ id: 'Holiday' }));
  await find('language');
  expect(screen.getByText('No chat fits.')).toBeInTheDocument();
  expect(links()[0]).toEqual([expect.stringContaining('Settings'), '/settings?section=appearance']);
  fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'ArrowDown' });
  expect(elsewhere().getAllByRole('link')[0]).toHaveFocus();
  await find('settings');
  expect(links()[0]).toEqual(['Settings', '/settings']);
  await find('zzqx');
  expect(screen.queryByRole('button', { name: /elsewhere in FLUJO/ })).not.toBeInTheDocument();
});
