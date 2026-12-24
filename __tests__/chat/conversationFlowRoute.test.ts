import { NextRequest } from 'next/server';
import type { SharedState } from '@/backend/execution/flow/types';
import type { Flow } from '@/shared/types/flow';
import { loadConversationStateReadOnly } from '@/backend/execution/flow/loadConversationState';
import { ConversationLogReadPressureError } from '@/backend/execution/flow/conversationLogReadAdmission';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { flowService } from '@/backend/services/flow';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { GET } from '@/app/v1/chat/conversations/[conversationId]/flow/route';

jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({ loadConversationStateReadOnly: jest.fn() }));
jest.mock('@/backend/services/flow', () => ({ flowService: { getFlow: jest.fn(), getFlowAsOf: jest.fn() } }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn() }));

const agent = (id: string, name: string) => ({ id, name, nodes: [], edges: [] }) as unknown as Flow;
const chat = (state: Partial<SharedState> | undefined) =>
  jest.mocked(loadConversationStateReadOnly).mockResolvedValue(state as SharedState | undefined);
const read = (host = 'localhost') => GET(
  new NextRequest(`http://${host}/v1/chat/conversations/chat-1/flow`, { headers: { host } }),
  { params: Promise.resolve({ conversationId: 'chat-1' }) },
);

const priorExposure = process.env.FLUJO_EXPOSURE_MODE;

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(assertUnlocked).mockResolvedValue(null);
  jest.mocked(flowService.getFlow).mockResolvedValue(null);
  jest.mocked(flowService.getFlowAsOf).mockResolvedValue(null);
});

afterEach(() => {
  if (priorExposure === undefined) delete process.env.FLUJO_EXPOSURE_MODE;
  else process.env.FLUJO_EXPOSURE_MODE = priorExposure;
});

describe('GET /v1/chat/conversations/{conversationId}/flow', () => {
  it("returns the chat's own copy without asking for a saved agent", async () => {
    chat({ flowId: 'quickchat-chat-1', status: 'completed', flowSnapshot: agent('quickchat-chat-1', 'Quick Chat') });

    const response = await read();

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toMatchObject({ id: 'quickchat-chat-1', name: 'Quick Chat' });
    expect(flowService.getFlow).not.toHaveBeenCalled();
    expect(flowService.getFlowAsOf).not.toHaveBeenCalled();
  });

  it.each(['completed', 'error', 'capped'] as const)('returns the saved agent as the %s chat last used it', async (status) => {
    chat({ flowId: 'agent-1', status, updatedAt: 500 });
    jest.mocked(flowService.getFlowAsOf).mockResolvedValue(agent('agent-1', 'As it was'));

    expect(await (await read()).json()).toMatchObject({ name: 'As it was' });
    expect(flowService.getFlowAsOf).toHaveBeenCalledWith('agent-1', 500);
  });

  it('returns the saved agent as it was when a restart cut the run off', async () => {
    chat({ flowId: 'agent-1', status: 'running', updatedAt: 500 });
    jest.mocked(flowService.getFlowAsOf).mockResolvedValue(agent('agent-1', 'As it was'));

    expect(await (await read()).json()).toMatchObject({ name: 'As it was' });
  });

  it.each([undefined, 'running', 'awaiting_tool_approval', 'paused_debug'] as const)(
    "returns today's saved agent while the chat still works with it (%s)", async (status) => {
      chat({ flowId: 'agent-1', status, updatedAt: 500 });
      jest.mocked(flowService.getFlow).mockResolvedValue(agent('agent-1', 'Today'));
      jest.spyOn(executionEventBus, 'currentSeq').mockReturnValue(1);

      expect(await (await read()).json()).toMatchObject({ name: 'Today' });
      expect(flowService.getFlowAsOf).not.toHaveBeenCalled();
    });

  it('answers 404 for a deleted agent, a chat without an agent and an unknown chat', async () => {
    chat({ flowId: 'deleted-agent', status: 'completed', updatedAt: 500 });
    expect((await read()).status).toBe(404);
    chat({ flowId: '', status: undefined });
    expect((await read()).status).toBe(404);
    expect(flowService.getFlow).not.toHaveBeenCalled();
    chat(undefined);
    expect((await read()).status).toBe(404);
  });

  it('keeps the agent of a Persona chat on this computer, like the chat itself', async () => {
    chat({ flowId: 'agent-1', personaTargetId: 'persona-1', flowSnapshot: agent('agent-1', 'Ability') });
    delete process.env.FLUJO_EXPOSURE_MODE;
    expect((await read()).status).toBe(200);
    process.env.FLUJO_EXPOSURE_MODE = 'network';
    expect((await read()).status).toBe(403);
  });

  it('refuses other sites and a locked FLUJO before it reads the chat', async () => {
    delete process.env.FLUJO_EXPOSURE_MODE;
    expect((await read('evil.example')).status).toBe(403);
    jest.mocked(assertUnlocked).mockResolvedValue(new Response(null, { status: 423 }) as never);
    expect((await read()).status).toBe(423);
    expect(loadConversationStateReadOnly).not.toHaveBeenCalled();
  });

  it('leaves a busy read to the shared wrapper, which tells the page when to try again', async () => {
    const pressure = new ConversationLogReadPressureError('CONVERSATION_LOG_READ_BUSY', 429);
    jest.mocked(loadConversationStateReadOnly).mockRejectedValue(pressure);
    await expect(read()).rejects.toBe(pressure);
  });
});
