import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mockChat = {
  synthesizeQuickChat: jest.fn(),
  createConversation: jest.fn(),
  getConversation: jest.fn(),
  deleteConversation: jest.fn(),
};
const mockAskFlujo = {
  open: true,
  closeDock: jest.fn(),
  getPageContext: () => ({ scopeId: 'flows', pageType: 'flows', title: 'My agents' }),
  applyPageAction: jest.fn(),
};
jest.mock('@/frontend/services/chat', () => ({ get chatService() { return mockChat; } }));
jest.mock('@/frontend/services/mcp', () => ({ mcpService: { loadServerConfigs: async () => [] } }));
jest.mock('@/frontend/services/model', () => ({
  modelService: { loadModels: async () => [{ id: 'one', name: 'Model one' }, { id: 'two', name: 'Model two' }] },
}));
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({ useAskFlujo: () => mockAskFlujo }));
jest.mock('@/frontend/contexts/StorageContext', () => ({ useStorage: () => ({ settings: {} }) }));
jest.mock('@/frontend/components/Chat/ChatMessages', () => ({ ToolCallTimeline: () => null }));
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => <div>{children}</div> }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

import AskFlujoDock from '@/frontend/components/AskFlujo/AskFlujoDock';

function later<T>() {
  let answer!: (value: T) => void;
  const promise = new Promise<T>((resolve) => { answer = resolve; });
  return { promise, answer: (value: T) => act(async () => answer(value)) };
}

const reply = (text: string) => ({
  ok: true,
  json: async () => ({ choices: [{ message: { content: text } }] }),
}) as unknown as Response;

async function ask(question: string) {
  const input = await screen.findByPlaceholderText(/Ask about this page/);
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.change(input, { target: { value: question } });
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
}

const startOver = () => act(async () => {
  fireEvent.click(screen.getByRole('button', { name: /New Ask FLUJO conversation/ }));
});

describe('AskFlujoDock', () => {
  const realFetch = global.fetch;
  const answers: Array<ReturnType<typeof later<Response>> & { signal?: AbortSignal | null }> = [];

  beforeEach(() => {
    answers.length = 0;
    window.localStorage.clear();
    HTMLElement.prototype.scrollIntoView = jest.fn();
    mockChat.synthesizeQuickChat.mockReset().mockResolvedValue({ flow: { id: 'quick' } });
    mockChat.createConversation.mockReset().mockResolvedValue({});
    mockChat.getConversation.mockReset().mockResolvedValue({ messages: [] });
    mockChat.deleteConversation.mockReset().mockResolvedValue(undefined);
    global.fetch = jest.fn((_url: string, init?: RequestInit) => {
      const answer = { ...later<Response>(), signal: init?.signal };
      answers.push(answer);
      return answer.promise;
    }) as unknown as typeof fetch;
  });
  afterEach(() => { global.fetch = realFetch; });

  it('stops the running answer when the person starts over, and never shows it', async () => {
    render(<AskFlujoDock />);
    await ask('Old question');
    await waitFor(() => expect(answers).toHaveLength(1));

    await startOver();
    expect(answers[0].signal?.aborted).toBe(true);
    expect(mockChat.deleteConversation).toHaveBeenCalledTimes(1);

    await ask('New question');
    await waitFor(() => expect(answers).toHaveLength(2));
    await answers[0].answer(reply('Old answer'));
    expect(screen.queryByText('Old answer')).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Ask about this page/)).toBeDisabled();

    await answers[1].answer(reply('New answer'));
    expect(await screen.findByText('New answer')).toBeInTheDocument();
  });

  it('removes a conversation that was still being created when the person chose another AI', async () => {
    const creating = later<unknown>();
    mockChat.createConversation.mockReturnValueOnce(creating.promise);
    render(<AskFlujoDock />);
    await ask('Question for the first AI');
    await waitFor(() => expect(mockChat.createConversation).toHaveBeenCalledTimes(1));

    fireEvent.mouseDown(screen.getByRole('combobox'));
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: 'Model two' })); });
    await creating.answer({});

    expect(mockChat.deleteConversation).toHaveBeenCalledWith(mockChat.createConversation.mock.calls[0][0].id);
    expect(answers).toHaveLength(0);

    await ask('Question for the second AI');
    await waitFor(() => expect(mockChat.synthesizeQuickChat).toHaveBeenLastCalledWith(expect.objectContaining({ modelId: 'two' })));
  });

  it('uses the newly chosen AI at once, even while the old conversation is still being deleted', async () => {
    mockChat.deleteConversation.mockReturnValue(new Promise(() => {}));
    render(<AskFlujoDock />);
    await ask('First question');
    await waitFor(() => expect(answers).toHaveLength(1));
    await answers[0].answer(reply('First answer'));

    fireEvent.mouseDown(screen.getByRole('combobox'));
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: 'Model two' })); });
    await ask('Second question');

    await waitFor(() => expect(mockChat.synthesizeQuickChat).toHaveBeenLastCalledWith(expect.objectContaining({ modelId: 'two' })));
  });
});
