/** @jest-environment node */
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlowNode } from '@/shared/types/flow';

const loadServerConfigs = jest.fn();
jest.mock('@/backend/services/mcp', () => ({ mcpService: { loadServerConfigs: () => loadServerConfigs(), listServerTools: async () => ({ tools: [] }) } }));
const saved = new Map<string, SharedState>();
jest.mock('@/utils/storage/backend', () => ({ saveCollectionItem: async (_collection: string, id: string, state: SharedState) => { saved.set(id, state); } }));
jest.mock('@/backend/services/model', () => ({ modelService: { loadModels: async () => [
  { id: 'haiku', name: 'Haiku' }, { id: 'fleet:m:1', name: 'model-Haiku', provider: 'fleet', adapter: 'fleet' },
] } }));
jest.mock('@/backend/services/flow/index', () => ({ flowService: {} }));
jest.mock('@/backend/execution/flow/conversationExecutionLock', () => ({ withConversationExecutionLock: (_id: string, run: () => unknown) => run() }));
jest.mock('@/backend/execution/flow/cancellation', () => ({ unmarkConversationDeleted: jest.fn() }));
jest.mock('@/backend/execution/flow/conversationSummaryStore', () => ({ persistConversationSummary: jest.fn() }));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({ loadConversationState: async () => undefined }));

import { createTeamChat } from '@/backend/services/ultrateam/teamChat';

const shipped = (name: string, disabled = false) => ({ name, transport: 'stdio', disabled, source: { type: 'marketplace', id: `@mario.andreschak/mcp-${name}` } });
async function appsOf(options: { modelId: string; agentTools?: boolean }): Promise<Record<string, string[]>> {
  const id = await createTeamChat({ title: 'Team', ...options });
  const apps = saved.get(id)!.flowSnapshot!.nodes.filter((node: FlowNode) => node.type === 'mcp');
  return Object.fromEntries(apps.map((node: FlowNode) => [node.data.properties!.boundServer, node.data.properties!.enabledTools]));
}

describe('the chat of a team that started without one (#1965)', () => {
  beforeEach(() => { saved.clear(); loadServerConfigs.mockResolvedValue(['bash', 'browser', 'filesystem', 'flujo'].map((name) => shipped(name))); });

  it('has the shell and the files of the built-in agent, so its members can run what they write', async () => {
    const apps = await appsOf({ modelId: 'haiku', agentTools: true });
    expect(apps.bash).toContain('run');
    expect(apps.filesystem).toEqual(expect.arrayContaining(['read_file', 'write_file']));
    expect(Object.keys(apps).sort()).toEqual(['bash', 'browser', 'filesystem', 'flujo']);
  });

  it('leaves out an app that is switched off or gone here, so members still work', async () => {
    loadServerConfigs.mockResolvedValue([shipped('bash'), shipped('browser', true), shipped('flujo')]);
    expect(Object.keys(await appsOf({ modelId: 'haiku', agentTools: true })).sort()).toEqual(['bash', 'flujo']);
  });

  it('keeps only FLUJO\'s own connection for members of another machine\'s team, and none for a Fleet model', async () => {
    expect(Object.keys(await appsOf({ modelId: 'haiku' }))).toEqual(['flujo']);
    expect(await appsOf({ modelId: 'fleet:m:1', agentTools: true })).toEqual({});
  });
});
