import type { FlujoChatMessage } from '@/shared/types/chat';
import { openWindow, settle, type ChatWindow } from '../../chat/chatWindow';
import { StandInServer, type StandInNetwork } from '../../chat/standInServer';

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
    expect((await done(page.store.previewGoBack('a', 'm-100', false)))!.messageId).toBe('m-103');
    expect((await done(page.store.previewGoBack('a', 'm-100', true)))!.messageId).toBe('m-100');
    expect(await done(page.store.previewGoBack('a', 'm-199', false))).toBeUndefined();
  });

  it.each<[string, (page: ChatWindow) => Promise<unknown>]>([
    ['goes back again', page => page.store.previewGoBack('a', 'm-2', true)],
    ['goes on in another chat', page => page.store.branchChat('a', 'm-2')],
    ['corrects it', page => page.store.sendCorrected('a', 'm-2', { text: 'Better' })],
  ])('that an "Undo" brings back is there for the person who %s at once', async (_what, work) => {
    const { page, done } = await openChat(talk(4));
    await done(page.store.goBack('a', (await done(page.store.previewGoBack('a', 'm-2', true)))!, 'chat-only'));
    page.network.held = [];
    void page.store.undo([...page.state().undos.keys()][0]);
    await settle();
    const next = work(page);
    await settle();
    page.network.release(held => [...held].reverse());
    await expect(done(next)).resolves.toBeDefined();
  });

  it('puts the words of a message in front of what stands in the box, and takes only them out again', async () => {
    const { page, done } = await openChat(talk(4));
    page.store.changeDraft('a', { text: 'Already here' });
    const preview = await done(page.store.previewGoBack('a', 'm-2', true));
    await done(page.store.goBack('a', preview!, 'chat-only', { text: 'Text 2' }));
    expect(page.state().drafts.get('a')?.text).toBe('Text 2\n\nAlready here');
    expect(page.messages().map(({ id }) => id)).toEqual(['m-0', 'm-1']);
    await done(page.store.undo([...page.state().undos.keys()][0]));
    expect(page.state().drafts.get('a')?.text).toBe('Already here');
    expect(page.messages().map(({ id }) => id)).toEqual(['m-0', 'm-1', 'm-2', 'm-3']);
  });

  it('that is not loaded any more is not taken for the first one of the chat', async () => {
    const { server, page } = await openChat(talk(4));
    const before = server.wholeList().length;
    await expect(page.store.sendCorrected('a', 'gone', { text: 'Better' })).rejects.toThrow('gone');
    await settle();
    expect(server.wholeList()).toHaveLength(before);
  });

  it.each([
    ['comes', () => {}], ['got lost', (network: StandInNetwork) => { network.loseNextAnswer('correctMessage'); }],
  ])('leaves no empty version when the person cancels and the answer %s, also when the server is busy at first', async (_what, before) => {
    const { server, page } = await openChat(talk(2));
    const calledOff = new AbortController();
    before(page.network);
    page.network.refuseNext('dropVersion', 503);
    const makesVersion = server.correctMessage.bind(server);
    jest.spyOn(server, 'correctMessage').mockImplementation((...asked) => {
      calledOff.abort();
      return makesVersion(...asked);
    });
    await expect(page.store.sendCorrected('a', 'm-0', { text: 'Better' }, { signal: calledOff.signal })).rejects.toThrow();
    await settle(5_000);
    expect(page.network.count('dropVersion')).toBe(2);
    expect(server.wholeList()).toEqual(['a']);
    expect(server.row('a').versions).toBeUndefined();
  });

  it('sends a changed first message in a version that begins with it, with the same setup and what stands in the box', async () => {
    const { server, page, done } = await openChat(talk(2));
    page.store.changeDraft('a', { text: 'Half written' });
    const branch = await done(page.store.sendCorrected('a', 'm-0', { text: 'Better' }));
    expect(branch).not.toBe('a');
    expect(server.talk(branch).messages.map(({ content }) => content)).toEqual(['Better']);
    expect(server.openChat(branch, {}).setup).toEqual(server.openChat('a', {}).setup);
    expect(page.state().drafts.get(branch)?.text).toBe('Half written');
    expect(page.state().drafts.get('a')).toBeUndefined();
  });
});
