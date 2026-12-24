import { mergeRefreshedChat, refreshLeavesGap } from '@/frontend/components/Chat/refreshedChat';

interface TestChat {
  status?: string;
  messages: { id: string; content: string }[];
  transcriptWindow?: { truncated: boolean; loadedCount: number; totalCount: number; source: 'durable-log' };
}

const messages = (from: number, to: number) => Array.from(
  { length: to - from + 1 },
  (_, index) => ({ id: `m${from + index}`, content: `Message ${from + index}` }),
);
const chat = (from: number, to: number, totalCount = to, status = 'completed'): TestChat => ({
  status,
  messages: messages(from, to),
  transcriptWindow: {
    truncated: totalCount > to - from + 1,
    loadedCount: to - from + 1,
    totalCount,
    source: 'durable-log',
  },
});
const ids = (value: TestChat) => value.messages.map(message => message.id);
const idRange = (from: number, to: number) => ids({ messages: messages(from, to) });

describe('putting a refresh into the chat on screen', () => {
  it('keeps older messages that were already loaded and adds the new ones', () => {
    const loaded = chat(1, 400);
    const refreshed = chat(203, 402);

    expect(refreshLeavesGap(loaded, refreshed)).toBe(false);
    const merged = mergeRefreshedChat(loaded, refreshed, loaded);

    expect(ids(merged)).toEqual(idRange(1, 402));
    expect(merged.transcriptWindow).toEqual({ truncated: false, loadedCount: 402, totalCount: 402, source: 'durable-log' });
  });

  it('still offers earlier messages that were never loaded', () => {
    const loaded = chat(201, 400);
    const refreshed = chat(203, 402);

    expect(refreshLeavesGap(loaded, refreshed)).toBe(false);
    const merged = mergeRefreshedChat(loaded, refreshed, loaded);

    expect(ids(merged)).toEqual(idRange(201, 402));
    expect(merged.transcriptWindow).toMatchObject({ truncated: true, loadedCount: 202, totalCount: 402 });
  });

  it('keeps unchanged messages as they are and takes over changed ones', () => {
    const loaded = chat(1, 3);
    const refreshed = chat(1, 3);
    refreshed.messages[2] = { ...refreshed.messages[2], content: 'Longer answer' };

    const merged = mergeRefreshedChat(loaded, refreshed, loaded);

    expect(merged.messages[0]).toBe(loaded.messages[0]);
    expect(merged.messages[2].content).toBe('Longer answer');
  });

  it('drops what the server no longer has, also after going back far', () => {
    expect(ids(mergeRefreshedChat(chat(1, 400), chat(51, 250), chat(1, 400)))).toEqual(idRange(1, 250));
    expect(ids(mergeRefreshedChat(chat(201, 400), chat(51, 250), chat(201, 400)))).toEqual(idRange(51, 250));
    expect(ids(mergeRefreshedChat(chat(1, 400), chat(1, 40), chat(1, 400)))).toEqual(idRange(1, 40));
  });

  it('keeps messages that came in while the refresh was on its way', () => {
    const asked = chat(1, 3);
    const loaded = { ...asked, messages: messages(1, 4) };

    expect(ids(mergeRefreshedChat(loaded, chat(1, 3), asked))).toEqual(idRange(1, 4));
  });

  it('keeps the answer that is still being written', () => {
    const loaded = { ...chat(1, 3), messages: messages(1, 4) };

    expect(ids(mergeRefreshedChat(loaded, chat(1, 3, 3, 'running'), loaded))).toEqual(idRange(1, 4));
    expect(ids(mergeRefreshedChat(loaded, chat(1, 3), loaded))).toEqual(idRange(1, 3));
  });

  it('keeps a message the server never had in its place until the server has it', () => {
    const unsent = { id: 'unsent', content: 'Never arrived' };
    const unconfirmed = new Set([unsent.id]);
    const loaded = { ...chat(1, 4), messages: [...messages(1, 3), unsent, ...messages(4, 4)] };

    expect(ids(mergeRefreshedChat(loaded, chat(1, 5), loaded, unconfirmed))).toEqual(['m1', 'm2', 'm3', 'unsent', 'm4', 'm5']);
    expect(ids(mergeRefreshedChat(loaded, chat(1, 5), loaded))).toEqual(idRange(1, 5));
    expect(ids(mergeRefreshedChat({ messages: [unsent, ...messages(1, 1)] }, chat(1, 2), loaded, unconfirmed))).toEqual(['unsent', 'm1', 'm2']);

    const newest = chat(4, 6);
    expect(refreshLeavesGap(loaded, newest, unconfirmed)).toBe(false);
    const merged = mergeRefreshedChat(loaded, newest, loaded, unconfirmed);
    expect(ids(merged)).toEqual(['m1', 'm2', 'm3', 'unsent', 'm4', 'm5', 'm6']);
    expect(merged.transcriptWindow).toMatchObject({ truncated: false, loadedCount: 6, totalCount: 6 });
  });

  it('notices messages missing between the loaded ones and the refresh', () => {
    expect(refreshLeavesGap(chat(1, 200), chat(301, 500))).toBe(true);
    expect(refreshLeavesGap({ ...chat(1, 200), messages: [...messages(1, 200), ...messages(500, 500)] }, chat(301, 500))).toBe(true);
    expect(refreshLeavesGap(chat(201, 400), chat(51, 250))).toBe(false);
    expect(refreshLeavesGap({ messages: messages(1, 10) }, chat(1, 12))).toBe(false);
  });
});
