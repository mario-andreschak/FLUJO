import type { FlujoChatMessage } from '@/shared/types/chat';
import { openWindow, settle } from '../../chat/chatWindow';
import { StandInServer } from '../../chat/standInServer';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const talk = (count: number, facts: (index: number) => Partial<FlujoChatMessage> = () => ({})) =>
  Array.from({ length: count }, (_, index) => ({
    id: `m-${index}`, role: index % 2 ? 'assistant' : 'user', content: `Text ${index}`, timestamp: index + 1, ...facts(index),
  }) as FlujoChatMessage);

async function openChat(messages: FlujoChatMessage[]) {
  const server = new StandInServer();
  server.addChat({ id: 'a', title: 'Shop', messages });
  const page = await openWindow(server, { chat: 'a' });
  const done = async <Value>(work: Promise<Value>) => {
    const [answer] = await Promise.all([work, settle(200)]);
    return answer;
  };
  return { server, page, done };
}

describe('a place in a talk', () => {
  it('is left out at once, and shown again when the server says no', async () => {
    const { server, page, done } = await openChat(talk(4));
    const isLeftOut = () => Boolean(page.messages()[1].disabled);
    page.network.held = [];
    void page.store.leaveOut('a', 'm-1', true);
    expect(isLeftOut()).toBe(true);
    page.network.release();
    page.network.held = undefined;
    await settle();
    expect([isLeftOut(), server.talk('a').messages[1].disabled]).toEqual([true, true]);
    page.network.refuseNext('leaveOut', 404);
    await done(page.store.leaveOut('a', 'm-1', false));
    expect(isLeftOut()).toBe(true);
    expect(page.problems()).toContain('message:m-1');
  });

  it('finds what goes when the person goes back to an answer, also where it is not loaded yet', async () => {
    const { page, done } = await openChat(talk(200, index => index === 101 ? { role: 'tool' } : index === 102 ? { depth: 1 } : {}));
    page.store.readAround('a', 'm-71');
    await settle();
    expect(page.content()!.pages[0].after).toBe('m-100');
    expect(await done(page.store.firstToTakeOut('a', 'm-100', false))).toBe('m-103');
    expect(await done(page.store.firstToTakeOut('a', 'm-100', true))).toBe('m-100');
    expect(await done(page.store.firstToTakeOut('a', 'm-199', false))).toBeUndefined();
  });

  it('puts the words of a message in front of what stands in the box, and takes only them out again', async () => {
    const { page, done } = await openChat(talk(4));
    page.store.changeDraft('a', { text: 'Already here' });
    const preview = await done(page.store.previewGoBack('a', 'm-2'));
    await done(page.store.goBack('a', preview, 'chat-only', { text: 'Text 2' }));
    expect(page.state().drafts.get('a')?.text).toBe('Text 2\n\nAlready here');
    expect(page.messages().map(({ id }) => id)).toEqual(['m-0', 'm-1']);
    await done(page.store.undoGoBack([...page.state().wentBack.keys()][0]));
    expect(page.state().drafts.get('a')?.text).toBe('Already here');
    expect(page.messages().map(({ id }) => id)).toEqual(['m-0', 'm-1', 'm-2', 'm-3']);
  });

  it('that is not loaded any more is not taken for the first one of the chat', async () => {
    const { server, page } = await openChat(talk(4));
    const before = server.wholeList().length;
    await expect(page.store.sendInBranch('a', 'gone', { text: 'Better' }, 'Branch')).rejects.toThrow('could not be read');
    await settle();
    expect(server.wholeList()).toHaveLength(before);
  });

  it('sends a changed first message in a chat that begins with it, with the same setup', async () => {
    const { server, page, done } = await openChat(talk(2));
    page.store.changeDraft('new', { text: 'Something else' });
    const branch = await done(page.store.sendInBranch('a', 'm-0', { text: 'Better' }, 'Split'));
    expect(branch).not.toBe('a');
    expect(server.talk(branch).messages.map(({ content }) => content)).toEqual(['Better']);
    expect(server.openChat(branch, {}).setup).toEqual(server.openChat('a', {}).setup);
    expect(page.state().drafts.get('new')?.text).toBe('Something else');
    expect(page.network.count('branchChat')).toBe(0);
  });
});
