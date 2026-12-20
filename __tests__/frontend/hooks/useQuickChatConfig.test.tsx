import { act, renderHook } from '@testing-library/react';

const mockSave = jest.fn();
jest.mock('@/frontend/services/chat', () => ({
  chatService: { updateConversationQuickChatConfig: (...args: unknown[]) => mockSave(...args) },
}));

import { useQuickChatConfig, type QuickChatConfig } from '@/frontend/components/Chat/hooks/useQuickChatConfig';
import { useState } from 'react';

type Reply = { resolve: (config: QuickChatConfig) => void; reject: (error: Error) => void };

function setup(unsaved: string[] = []) {
  const replies: Reply[] = [];
  mockSave.mockReset().mockImplementation(() => new Promise((resolve, reject) => { replies.push({ resolve, reject }); }));
  const onFailed = jest.fn();
  const view = renderHook(({ id }: { id: string }) => {
    const [chats, setChats] = useState<Record<string, QuickChatConfig>>({ a: { quickChatModelId: 'm1' }, b: { quickChatModelId: 'm1' } });
    const controls = useQuickChatConfig({
      conversationId: id,
      saved: chats[id],
      isUnsaved: (chat) => unsaved.includes(chat),
      onSaved: (chat, config) => setChats((all) => ({ ...all, [chat]: config })),
      onFailed,
    });
    return { ...controls, chats };
  }, { initialProps: { id: 'a' } });
  const answer = async (index: number, reply: (entry: Reply) => void) => act(async () => { reply(replies[index]); });
  return { ...view, replies, answer, onFailed };
}

describe('useQuickChatConfig', () => {
  it('shows a change at once and holds the next message until it is saved', async () => {
    const { result, answer } = setup();
    act(() => result.current.change({ modelOverrides: { reasoningEffort: 'high' } }));
    expect(result.current.config).toEqual({ quickChatModelId: 'm1', modelOverrides: { reasoningEffort: 'high' } });

    const sent = jest.fn();
    void result.current.settled('a').then(sent);
    await act(async () => undefined);
    expect(sent).not.toHaveBeenCalled();

    await answer(0, ({ resolve }) => resolve({ quickChatModelId: 'm1', modelOverrides: { reasoningEffort: 'high' } }));
    expect(sent).toHaveBeenCalled();
    expect(result.current.chats.a.modelOverrides).toEqual({ reasoningEffort: 'high' });
  });

  it('saves one change after another and takes back only the one that failed', async () => {
    const { result, answer, replies, onFailed } = setup();
    act(() => result.current.change({ modelOverrides: { reasoningEffort: 'high' } }));
    act(() => result.current.change({ quickChatModelId: 'm2' }));
    await act(async () => undefined);
    expect(replies).toHaveLength(1);

    await answer(0, ({ resolve }) => resolve({ quickChatModelId: 'm1', modelOverrides: { reasoningEffort: 'high' } }));
    expect(result.current.config.quickChatModelId).toBe('m2');
    await answer(1, ({ reject }) => reject(new Error('refused')));

    expect(onFailed).toHaveBeenCalledWith('a', expect.any(Error));
    expect(result.current.config).toEqual({ quickChatModelId: 'm1', modelOverrides: { reasoningEffort: 'high' } });
  });

  it('never lets one chat change or hold up another', async () => {
    const { result, answer, rerender } = setup();
    act(() => result.current.change({ modelOverrides: { maxTokens: 20 } }));
    rerender({ id: 'b' });
    expect(result.current.config).toEqual({ quickChatModelId: 'm1' });

    const sent = jest.fn();
    void result.current.settled('b').then(sent);
    await act(async () => undefined);
    expect(sent).toHaveBeenCalled();

    await answer(0, ({ resolve }) => resolve({ quickChatModelId: 'm1', modelOverrides: { maxTokens: 20 } }));
    expect(result.current.config).toEqual({ quickChatModelId: 'm1' });
    rerender({ id: 'a' });
    expect(result.current.config.modelOverrides).toEqual({ maxTokens: 20 });
  });

  it('clears the settings of the chat with null', async () => {
    const { result } = setup();
    act(() => result.current.change({ modelOverrides: undefined }));
    await act(async () => undefined);
    expect(mockSave).toHaveBeenCalledWith('a', { modelOverrides: null });
  });

  it('asks the server nothing for a split chat that was not sent yet', () => {
    const { result, rerender } = setup(['b']);
    rerender({ id: 'b' });
    act(() => result.current.change({ quickChatModelId: 'm2' }));
    expect(mockSave).not.toHaveBeenCalled();
    expect(result.current.config).toEqual({ quickChatModelId: 'm2' });
  });
});
