import { buildQuickChatFlow } from '@/backend/services/flow/quickChat';

/**
 * A Quick Chat of a Fleet model (#1954): the model runs on its own machine as that machine's agent, with that
 * machine's tools, checklist and workflows. This chat adds none of its own and so needs no FLUJO connection here;
 * tools a person adds to the chat still go along.
 */
const mockModels = jest.fn();
const mockConfigs = jest.fn();
const mockTools = jest.fn();
jest.mock('@/backend/services/model', () => ({ modelService: { loadModels: (...args: unknown[]) => mockModels(...args) } }));
jest.mock('@/backend/services/mcp', () => ({ mcpService: {
  loadServerConfigs: (...args: unknown[]) => mockConfigs(...args),
  listServerTools: (...args: unknown[]) => mockTools(...args),
} }));
jest.mock('@/utils/logger', () => ({ createLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }) }));

const ONE = 'm_abcdefghijklmnopqrstuvwxyz';
const fleetModel = {
  id: `fleet:${ONE}:0123456789ab`, name: 'model-Claude Haiku', displayName: 'Claude Haiku · Fly.io 1', provider: 'fleet', adapter: 'fleet',
  fleet: { machineId: ONE, offered: 'Claude Haiku', callAs: 'model-Claude Haiku', kind: 'model' },
};
const discovery = { name: 'FLUJO', transport: 'stdio', command: 'node', args: ['./dist/index.js'], source: { type: 'marketplace', id: '@mario.andreschak/mcp-flujo' } };

function processNode(flow: { nodes: Array<{ type: string; data: { properties?: Record<string, unknown> } }> }) {
  return flow.nodes.find(node => node.type === 'process')!.data.properties!;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockModels.mockResolvedValue([fleetModel, { id: 'local', name: 'Local AI' }]);
  mockConfigs.mockResolvedValue([discovery, { name: 'Calendar', transport: 'streamable' }]);
  mockTools.mockResolvedValue({ tools: [{ name: 'read_events' }] });
});

it('adds no discovery tools, checklist or workflows of this machine to a Fleet model\'s chat', async () => {
  const result = await buildQuickChatFlow({ conversationId: 'quick', modelId: fleetModel.id });
  if (!result.success) throw new Error(result.error);
  expect(result.flow.nodes.filter(node => node.type === 'mcp')).toEqual([]);
  const properties = processNode(result.flow as never);
  expect(properties.boundModel).toBe(fleetModel.id);
  expect(properties).not.toHaveProperty('enableTodoTool');
  expect(properties).not.toHaveProperty('ultracode');
  expect(properties).not.toHaveProperty('prompt');
});

it('lets a Fleet model\'s answer end the turn, so no hand-off of this chat travels to the other machine as a tool', async () => {
  const result = await buildQuickChatFlow({ conversationId: 'quick', modelId: fleetModel.id });
  if (!result.success) throw new Error(result.error);
  expect(result.flow.nodes.map(node => node.type).sort()).toEqual(['process', 'start']);
  const chat = result.flow.nodes.find(node => node.type === 'process')!;
  expect(result.flow.edges.filter(edge => edge.source === chat.id)).toEqual([]);
  const local = await buildQuickChatFlow({ conversationId: 'quick', modelId: 'local' });
  if (!local.success) throw new Error(local.error);
  expect(local.flow.nodes.some(node => node.type === 'finish')).toBe(true);
});

it('needs no FLUJO connection here for a Fleet model, but still does for a model of this machine', async () => {
  mockConfigs.mockResolvedValue([]);
  expect(await buildQuickChatFlow({ conversationId: 'quick', modelId: fleetModel.id })).toMatchObject({ success: true });
  expect(await buildQuickChatFlow({ conversationId: 'quick', modelId: 'local' })).toMatchObject({ success: false, needsFlujoConnection: true });
});

it('finds the Fleet model by its name too', async () => {
  mockConfigs.mockResolvedValue([]);
  expect(await buildQuickChatFlow({ conversationId: 'quick', modelId: 'Claude Haiku · Fly.io 1' })).toMatchObject({ success: true });
});

it('keeps the apps a person adds to the chat, so their tools go along to the other machine', async () => {
  const result = await buildQuickChatFlow({ conversationId: 'quick', modelId: fleetModel.id, servers: [{ name: 'Calendar' }] });
  if (!result.success) throw new Error(result.error);
  const apps = result.flow.nodes.filter(node => node.type === 'mcp');
  expect(apps).toHaveLength(1);
  expect(apps[0].data.properties).toMatchObject({ boundServer: 'Calendar', enabledTools: ['read_events'] });
});

it('still gives a model of this machine its discovery tools and checklist', async () => {
  const result = await buildQuickChatFlow({ conversationId: 'quick', modelId: 'local' });
  if (!result.success) throw new Error(result.error);
  expect(result.flow.nodes.filter(node => node.type === 'mcp')).toHaveLength(1);
  expect(processNode(result.flow as never)).toMatchObject({ enableTodoTool: true, ultracode: 'when-asked' });
});
