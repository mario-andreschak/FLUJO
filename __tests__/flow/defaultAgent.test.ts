const getFlowMock = jest.fn();
const saveFlowMock = jest.fn();

jest.mock('@/backend/services/flow/index', () => ({
  flowService: {
    getFlow: (...args: unknown[]) => getFlowMock(...args),
    saveFlow: (...args: unknown[]) => saveFlowMock(...args),
  },
}));

const loadModelsMock = jest.fn();
jest.mock('@/backend/services/model', () => ({ modelService: { loadModels: () => loadModelsMock() } }));

import {
  adoptFirstModelForDefaultAgent,
  adoptSavedModelForDefaultAgent,
  buildDefaultFlujoAgent,
  DEFAULT_FLUJO_AGENT_ID,
  DEFAULT_FLUJO_AGENT_SERVERS,
  DEFAULT_FLUJO_AGENT_TOOLS,
  DEFAULT_FLUJO_AGENT_VERSION,
  ensureDefaultFlujoAgent,
} from '@/backend/services/flow/defaultAgent';
import { FLEET_TOOL_NAMES } from '@/backend/services/fleet/fleetCaller';

beforeEach(() => {
  jest.clearAllMocks();
  saveFlowMock.mockResolvedValue({ success: true });
});

describe('default FLUJO Agent', () => {
  it('builds the prompt-free Start -> Process -> Finish agent with all shipped servers', () => {
    const flow = buildDefaultFlujoAgent();

    expect(flow).toMatchObject({
      id: DEFAULT_FLUJO_AGENT_ID,
      name: 'FLUJO',
      favorite: true,
    });

    const start = flow.nodes.find((node) => node.type === 'start');
    const process = flow.nodes.find((node) => node.type === 'process');
    const finish = flow.nodes.find((node) => node.type === 'finish');
    const mcpNodes = flow.nodes.filter((node) => node.type === 'mcp');

    expect(flow.nodes.filter((node) => node.type === 'start')).toHaveLength(1);
    expect(flow.nodes.filter((node) => node.type === 'process')).toHaveLength(1);
    expect(flow.nodes.filter((node) => node.type === 'finish')).toHaveLength(1);
    expect(start?.data.label).toBe('Start Node');
    expect(process?.data.label).toBe('Process Node');
    expect(finish?.data.label).toBe('Finish Node');
    expect(start?.data.properties?.promptTemplate).toBe('');
    expect(process?.data.properties).toMatchObject({
      promptTemplate: '',
      inputMode: 'full-history',
      defaultAgentVersion: DEFAULT_FLUJO_AGENT_VERSION,
    });
    expect(process?.data.properties).not.toHaveProperty('boundModel');

    expect(mcpNodes.map((node) => node.data.properties?.boundServer)).toEqual(
      DEFAULT_FLUJO_AGENT_SERVERS,
    );
    expect(Object.fromEntries(mcpNodes.map((node) => [
      node.data.properties?.boundServer,
      node.data.properties?.enabledTools,
    ]))).toEqual(DEFAULT_FLUJO_AGENT_TOOLS);
    expect(mcpNodes.every((node) =>
      flow.edges.some((edge) =>
        edge.source === process?.id
        && edge.target === node.id
        && edge.data?.edgeType === 'mcp'
      )
    )).toBe(true);

    expect(flow.edges).toEqual(expect.arrayContaining([
      expect.objectContaining({
        source: start?.id,
        target: process?.id,
        data: expect.objectContaining({ edgeType: 'standard' }),
      }),
      expect.objectContaining({
        source: process?.id,
        target: finish?.id,
        data: expect.objectContaining({ edgeType: 'standard' }),
      }),
    ]));
  });

  it('seeds only when missing and never overwrites an edited default agent', async () => {
    const edited = { ...buildDefaultFlujoAgent(), description: 'User edited' };
    getFlowMock.mockResolvedValueOnce(edited);

    expect(await ensureDefaultFlujoAgent()).toBe(edited);
    expect(saveFlowMock).not.toHaveBeenCalled();

    getFlowMock.mockResolvedValueOnce(null);
    const seeded = (await ensureDefaultFlujoAgent())!;
    expect(seeded.id).toBe(DEFAULT_FLUJO_AGENT_ID);
    expect(saveFlowMock).toHaveBeenCalledTimes(1);
  });

  it('upgrades the prior toolless default without replacing other agent fields', async () => {
    const legacy = buildDefaultFlujoAgent();
    const process = legacy.nodes.find((node) => node.type === 'process')!;
    process.data.properties = {
      ...process.data.properties,
      promptTemplate: 'Keep my prompt',
    };
    delete process.data.properties.defaultAgentVersion;
    for (const node of legacy.nodes.filter((candidate) => candidate.type === 'mcp')) {
      node.data.properties = { ...node.data.properties, enabledTools: [] };
    }
    getFlowMock.mockResolvedValueOnce(legacy);

    const upgraded = (await ensureDefaultFlujoAgent())!;

    expect(upgraded.nodes.find((node) => node.type === 'process')?.data.properties)
      .toMatchObject({
        promptTemplate: 'Keep my prompt',
        defaultAgentVersion: DEFAULT_FLUJO_AGENT_VERSION,
      });
    expect(Object.fromEntries(upgraded.nodes
      .filter((node) => node.type === 'mcp')
      .map((node) => [
        node.data.properties?.boundServer,
        node.data.properties?.enabledTools,
      ])))
      .toEqual(DEFAULT_FLUJO_AGENT_TOOLS);
    expect(saveFlowMock).toHaveBeenCalledWith(upgraded);
  });

  it('adopts the first connected AI so the shipped agent can answer', async () => {
    const shipped = buildDefaultFlujoAgent();
    getFlowMock.mockResolvedValueOnce(shipped);

    expect(await adoptFirstModelForDefaultAgent({ id: 'first-ai' })).toBe(true);

    const saved = saveFlowMock.mock.calls[0][0];
    expect(saved.nodes.find((node: { type: string }) => node.type === 'process').data.properties)
      .toMatchObject({ boundModel: 'first-ai', defaultAgentVersion: DEFAULT_FLUJO_AGENT_VERSION });
    expect(saved.nodes.filter((node: { type: string }) => node.type === 'mcp')).toHaveLength(DEFAULT_FLUJO_AGENT_SERVERS.length);
  });

  it('keeps an AI the user already chose, and skips AIs that cannot use tools or a missing agent', async () => {
    const chosen = buildDefaultFlujoAgent();
    chosen.nodes.find((node) => node.type === 'process')!.data.properties!.boundModel = 'user-choice';
    getFlowMock.mockResolvedValueOnce(chosen);
    expect(await adoptFirstModelForDefaultAgent({ id: 'first-ai' })).toBe(false);

    expect(await adoptFirstModelForDefaultAgent({ id: 'image-only', supportsTools: false })).toBe(false);

    getFlowMock.mockResolvedValueOnce(null);
    expect(await adoptFirstModelForDefaultAgent({ id: 'first-ai' })).toBe(false);
    expect(saveFlowMock).not.toHaveBeenCalled();
  });

  it('answers with an AI that was connected before the agent came', async () => {
    loadModelsMock.mockResolvedValue([{ id: 'image-only', supportsTools: false }, { id: 'older-ai' }]);
    getFlowMock.mockResolvedValueOnce(buildDefaultFlujoAgent());
    await adoptSavedModelForDefaultAgent();
    const saved = saveFlowMock.mock.calls[0][0];
    expect(saved.nodes.find((node: { type: string }) => node.type === 'process').data.properties.boundModel).toBe('older-ai');
  });

  it('reports a failed save instead of claiming the agent adopted the AI', async () => {
    getFlowMock.mockResolvedValueOnce(buildDefaultFlujoAgent());
    saveFlowMock.mockResolvedValueOnce({ success: false, error: 'disk full' });
    await expect(adoptFirstModelForDefaultAgent({ id: 'first-ai' })).rejects.toThrow('disk full');
  });

  const toolsOf = (flow: ReturnType<typeof buildDefaultFlujoAgent>, server: string) =>
    flow.nodes.find((node) => node.data.properties?.boundServer === server)?.data.properties?.enabledTools;
  const versionOf = (flow: ReturnType<typeof buildDefaultFlujoAgent>) =>
    flow.nodes.find((node) => node.type === 'process')?.data.properties?.defaultAgentVersion;
  const fleetTools = DEFAULT_FLUJO_AGENT_TOOLS.flujo.filter((tool) => tool.startsWith('fleet_'));
  const missingFrom = (version: number, tool: string) => tool === 'system_screenshot'
    || (version < 5 && ['fleet_copy', 'fleet_remove'].includes(tool)) || (version < 4 && tool.startsWith('fleet_'));
  const shipped = (version: 2 | 3 | 4 | 5) => {
    const flow = buildDefaultFlujoAgent();
    const process = flow.nodes.find((node) => node.type === 'process')!;
    process.data.properties = { ...process.data.properties, defaultAgentVersion: version, promptTemplate: 'Mine' };
    const flujo = flow.nodes.find((node) => node.data.properties?.boundServer === 'flujo')!;
    flujo.data.properties = {
      ...flujo.data.properties,
      enabledTools: DEFAULT_FLUJO_AGENT_TOOLS.flujo.filter((tool) => !missingFrom(version, tool)),
    };
    if (version === 2) {
      const bash = flow.nodes.find((node) => node.data.properties?.boundServer === 'bash')!;
      bash.data.properties = { ...bash.data.properties, enabledTools: DEFAULT_FLUJO_AGENT_TOOLS.bash.filter((tool) => tool !== 'shell_info') };
    }
    return flow;
  };

  describe('version 3 adds shell_info, which the bash run tool tells the model to call (#1701)', () => {
    it('ships shell_info with the other bash tools', () => {
      expect(DEFAULT_FLUJO_AGENT_TOOLS.bash).toContain('shell_info');
    });

    it('gives an install with exactly the shipped version 2 lists shell_info and the fleet tools, keeping everything else', async () => {
      getFlowMock.mockResolvedValueOnce(shipped(2));
      const upgraded = (await ensureDefaultFlujoAgent())!;
      expect(toolsOf(upgraded, 'bash')).toContain('shell_info');
      expect(toolsOf(upgraded, 'flujo')).toEqual(expect.arrayContaining(fleetTools));
      expect(upgraded.nodes.find((node) => node.type === 'process')?.data.properties).toMatchObject({ defaultAgentVersion: DEFAULT_FLUJO_AGENT_VERSION, promptTemplate: 'Mine' });
      expect(saveFlowMock).toHaveBeenCalledTimes(1);
    });

    it('leaves an edited bash selection alone', async () => {
      const edited = shipped(2);
      const bash = edited.nodes.find((node) => node.data.properties?.boundServer === 'bash')!;
      bash.data.properties = { ...bash.data.properties, enabledTools: ['run', 'status'] };
      getFlowMock.mockResolvedValueOnce(edited);
      const upgraded = (await ensureDefaultFlujoAgent())!;
      expect(toolsOf(upgraded, 'bash')).toEqual(['run', 'status']);
      expect(toolsOf(upgraded, 'flujo')).toEqual(expect.arrayContaining(fleetTools));
    });
  });

  describe('later versions add work with the person\'s other FLUJO machines (#1894, #1917) and a look at the screen', () => {
    it('ships every fleet tool of the FLUJO tool server', () => {
      expect(fleetTools).toEqual([...FLEET_TOOL_NAMES]);
      expect(toolsOf(buildDefaultFlujoAgent(), 'flujo')).toEqual(expect.arrayContaining(fleetTools));
    });

    it('can ask to look at the screen, which Settings lets the person allow', () => {
      expect(toolsOf(buildDefaultFlujoAgent(), 'flujo')).toContain('system_screenshot');
    });

    it.each([3, 4, 5] as const)('gives an install with exactly the shipped version %i FLUJO tools the ones it lacks, keeping everything else', async (version) => {
      getFlowMock.mockResolvedValueOnce(shipped(version));
      const upgraded = (await ensureDefaultFlujoAgent())!;
      expect(toolsOf(upgraded, 'flujo')).toHaveLength(DEFAULT_FLUJO_AGENT_TOOLS.flujo.length);
      expect(toolsOf(upgraded, 'flujo')).toEqual(expect.arrayContaining([...DEFAULT_FLUJO_AGENT_TOOLS.flujo]));
      expect(toolsOf(upgraded, 'bash')).toEqual([...DEFAULT_FLUJO_AGENT_TOOLS.bash]);
      expect(upgraded.nodes.find((node) => node.type === 'process')?.data.properties).toMatchObject({ defaultAgentVersion: DEFAULT_FLUJO_AGENT_VERSION, promptTemplate: 'Mine' });
      expect(saveFlowMock).toHaveBeenCalledTimes(1);
    });

    it('leaves an edited FLUJO tool selection, and an agent already on the newest version, alone', async () => {
      const edited = shipped(3);
      const flujo = edited.nodes.find((node) => node.data.properties?.boundServer === 'flujo')!;
      flujo.data.properties = { ...flujo.data.properties, enabledTools: ['list_models'] };
      getFlowMock.mockResolvedValueOnce(edited);
      expect(await ensureDefaultFlujoAgent()).toBe(edited);
      const current = buildDefaultFlujoAgent();
      getFlowMock.mockResolvedValueOnce(current);
      expect(await ensureDefaultFlujoAgent()).toBe(current);
      expect(saveFlowMock).not.toHaveBeenCalled();
      expect(versionOf(edited)).toBe(3);
    });
  });
});
