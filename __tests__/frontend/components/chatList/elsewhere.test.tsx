/** @jest-environment ./jest.environment.jsdom.cjs */

import { fireEvent, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ChatPage } from '@/frontend/chat/ChatPage';
import { chooseMore, closeBrowser, hoursAgo, linkOf, menuOf, openBrowser, openPage, pass, rowOf, serverWith, shownGroups } from './listPage';

jest.mock('next/navigation', () => jest.requireActual('./navigation'));
// These ship ESM, which Jest cannot load. The browser checks show real Markdown.
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

const studio = { id: `m_${'a'.repeat(26)}`, name: 'Studio' };
const day = `${studio.id}~day`;

async function openWithTrip(machine: typeof studio & { knownAt?: number } = studio) {
  const server = serverWith({ id: 'Shop' });
  server.askElsewhere(machine, 'Trip', 'day', { text: 'Which day?', options: [{ prompt: 'Which day?', options: ['Friday', 'Sunday'] }] });
  const page = await openPage(server, { page: <ChatPage /> });
  return { ...page, async openTrip() { fireEvent.click(linkOf('Trip')); await pass(); } };
}
const click = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await pass();
};

describe('a chat on a linked machine that waits for the person', () => {
  const realFetch = global.fetch;
  beforeEach(() => {
    openBrowser();
    global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    Element.prototype.scrollIntoView = () => {};
  });
  afterEach(() => {
    global.fetch = realFetch;
    closeBrowser();
  });

  it('stands with the others that wait, with the name of its machine, and offers only what can be done from here', async () => {
    await openWithTrip();
    expect(shownGroups()['Needs you· 1']).toEqual(['Trip']);
    expect(rowOf('Trip')).toHaveTextContent('Studio · Asks: Which day?');
    await menuOf('Trip');
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Copy link']);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await pass();
    await chooseMore('Choose several chats');
    expect(within(rowOf('Shop')).getByRole('checkbox')).toBeInTheDocument();
    expect(within(rowOf('Trip')).queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('is answered here, leaves the list, and keeps its name on its page', async () => {
    const { server, openTrip } = await openWithTrip();
    await openTrip();
    expect(screen.getByRole('heading', { level: 1, name: 'Trip' })).toBeInTheDocument();
    expect(screen.getByText('This chat is on Studio.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Message')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'Friday' }));
    await click('Send');
    expect(server.given.get(day)).toEqual({ action: 'answer', answers: [['Friday']] });
    expect(screen.queryByText('Trip', { selector: '[data-part="title"]' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Trip' })).toBeInTheDocument();
    expect(screen.getByText('Nothing waits for you in this chat.')).toBeInTheDocument();
  });

  it('says who answered when the person was faster on another machine', async () => {
    const { server, network, openTrip } = await openWithTrip();
    await openTrip();
    network.heldWords = [];
    server.answer(day, { action: 'answer', answers: [['Sunday']] }, 'Laptop');
    fireEvent.click(screen.getByRole('radio', { name: 'Friday' }));
    await click('Send');
    expect(screen.getByText('This was already answered on Laptop. That answer counts.')).toBeInTheDocument();
    expect(server.given.get(day)).toMatchObject({ answers: [['Sunday']] });
  });

  it('says from when the words are while the machine is away, and sends the answer when it is back', async () => {
    const { server, network, openTrip } = await openWithTrip({ ...studio, knownAt: hoursAgo(2) });
    expect(rowOf('Trip')).toHaveTextContent(/Studio, as of 10:00\sAM · Asks/);
    await openTrip();
    expect(screen.getByText(/^Studio does not answer right now\. This is from 10:00\sAM\./)).toBeInTheDocument();
    network.refuseNext('answerMatter', 504);
    fireEvent.click(screen.getByRole('radio', { name: 'Friday' }));
    await click('Send');
    await pass(60_000);
    expect(server.given.get(day)).toMatchObject({ answers: [['Friday']] });
  });

  it('opens on its machine, and says why when that is not possible', async () => {
    const { openTrip } = await openWithTrip();
    await openTrip();
    window.open = jest.fn(() => null);
    const ask = jest.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ url: 'https://studio.test/chat' }) }));
    global.fetch = ask as never;
    await click('Open it there');
    const [address, request] = ask.mock.calls[0] as unknown as [string, RequestInit];
    expect(address).toContain(`/api/fleet/machines/${studio.id}/open`);
    expect(JSON.parse(request.body as string)).toEqual({ path: expect.stringMatching(/Trip/) });
    expect(JSON.stringify(request.body)).not.toContain('~');
    expect(window.open).toHaveBeenLastCalledWith('https://studio.test/chat', '_blank', 'noopener');
    ask.mockResolvedValueOnce({ ok: false, status: 502, text: async () => JSON.stringify({ problem: { code: 'PEER_UNREACHABLE', message: 'No way there', at: '' } }) });
    await click('Open it there');
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('is not kept as a chat of this machine for the next visit', async () => {
    const { device } = await openWithTrip();
    fireEvent(window, new Event('pagehide'));
    expect(device.list?.rows.map(({ id }) => id)).toEqual(['Shop']);
  });
});
