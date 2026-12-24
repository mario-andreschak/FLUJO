/** @jest-environment ./jest.environment.jsdom.cjs */
import { act, screen } from '@testing-library/react';
import type { McpAppFrameProps } from '@/frontend/components/Chat/McpAppFrame';
import { openTalk, wait } from './openTalk';
import { asks, calls, results } from './talkFixtures';

const mockPainted: McpAppFrameProps[] = [];
const mockSettings = { requireAppLaunchClick: false };
jest.mock('@/frontend/components/Chat/McpAppFrame', () => ({
  __esModule: true,
  default: (props: McpAppFrameProps) => {
    mockPainted.push(props);
    return <div data-testid="app" />;
  },
}));
jest.mock('@/frontend/contexts/StorageContext', () => ({
  ...jest.requireActual('@/frontend/contexts/StorageContext'),
  useStorage: () => ({ settings: { mcp: mockSettings } }),
}));

beforeEach(() => {
  mockPainted.length = 0;
  mockSettings.requireAppLaunchClick = false;
});

const showsMap = [
  asks('1'), calls('2', 'a', 'maps__show'), results('3', 'a', 'map', { ui: { serverName: 'maps', uri: 'ui://map' } }),
];

describe('the view of an app', () => {
  it('sends its own words and leaves what the person writes where it is', async () => {
    const { server, store } = await openTalk(showsMap);
    act(() => store.changeDraft('chat', { text: 'Half of a long question' }));
    act(() => { mockPainted.at(-1)!.onAppMessage!('Paris was chosen'); });
    await wait(1000);
    expect(server.talk('chat').messages.at(-1)?.content).toBe('Paris was chosen');
    expect(store.getState().drafts.get('chat')?.text).toBe('Half of a long question');
  });

  it('opens by itself when it comes while the person looks, unless they want to be asked', async () => {
    const { server } = await openTalk(showsMap);
    expect(mockPainted.at(-1)!.defaultExpanded).toBe(false);
    const comes = async (id: string) => {
      for (const message of [calls(`${id}1`, id, 'maps__show'), results(`${id}2`, id, 'map', { ui: { serverName: id, uri: 'ui://map' } })]) {
        server.addMessage('chat', message);
      }
      await wait(1000);
      return mockPainted.findLast(({ serverName }) => serverName === id)!.defaultExpanded;
    };
    expect(await comes('7')).toBe(true);
    mockSettings.requireAppLaunchClick = true;
    expect(await comes('8')).toBe(false);
  });

  it('is not painted again for every word the AI writes', async () => {
    const { server } = await openTalk(showsMap, on => on.startRun('chat'));
    const painted = mockPainted.length;
    for (let word = 0; word < 50; word += 1) {
      server.write('chat', 'answer', `word${word} `);
      await wait(50);
    }
    expect(screen.getByText(/word49/)).toBeTruthy();
    expect(mockPainted).toHaveLength(painted);
  });
});
