import { render } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import AgentsPage from '@/frontend/components/Agents/AgentsPage';
import { SetupServicesContext, createSetupServices } from '@/frontend/chat/setup/services';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { flowService } from '@/frontend/services/flow';
import { mcpService } from '@/frontend/services/mcp';
import { getModelService } from '@/frontend/services/model';
import { personasService } from '@/frontend/services/personas';
import { rolesService } from '@/frontend/services/roles';
import { trashService } from '@/frontend/services/trash';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import type { AgentRow } from '@/shared/types/agents';
import type { PersonaCreationDraft, PersonaCreationDraftPayload, PublicRole } from '@/shared/types/enduringAgent';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import { mergeFlows } from '@/shared/utils/mergeFlows';

export const ai = (id: string): Model => ({ id, name: `${id}-technical`, displayName: id, ApiKey: 'saved', provider: 'openrouter', adapter: 'openai', baseUrl: 'https://openrouter.ai/api/v1' });
export const app = (name: string): MCPServerConfig => ({ name, transport: 'stdio', command: 'node', args: [], env: {}, disabled: false }) as unknown as MCPServerConfig;
export const template = (id: string, name: string): PublicRole => ({
  id, name, description: `${name} does it.`, status: 'published', currentVersionId: `${id}-v1`, version: 1, suggestedApps: [], suggestedBehaviors: [],
}) as unknown as PublicRole;

const stepsWithAi = (flow: Flow) => flow.nodes.filter(node => node.data.type === 'process');
const rowOf = (flow: Flow): AgentRow => {
  const chosen = stepsWithAi(flow).map(node => (node.data.properties as { boundModel?: string } | undefined)?.boundModel);
  return { id: flow.id, name: flow.name, description: flow.description, models: [...new Set(chosen.filter(id => id !== undefined))], needsAi: chosen.includes(undefined) };
};

interface Flujo {
  agents: Flow[];
  models: Model[];
  apps: MCPServerConfig[];
  templates: PublicRole[];
  unfinished: PersonaCreationDraft[];
  trash: Map<string, Flow>;
}

const unusedRequest = async () => new Response('{}', { status: 404 });

/** A FLUJO that keeps what the page saves. */
export function renderAgents({ address = '/flows', ...saved }: Partial<Omit<Flujo, 'trash'>> & { address?: string } = {}) {
  const flujo: Flujo = { agents: [], models: [ai('Claude')], apps: [], templates: [template('helper', 'Helper')], unfinished: [], trash: new Map(), ...saved };
  const agent = (id: string) => flujo.agents.find(flow => flow.id === id);
  global.fetch = jest.fn(unusedRequest) as unknown as typeof fetch;
  jest.spyOn(flowService, 'listAgents').mockImplementation(async () => flujo.agents.map(rowOf));
  jest.spyOn(flowService, 'agentUse').mockResolvedValue({ uses: [], hasOutsidePrograms: false, chats: [] });
  jest.spyOn(flowService, 'listFlowVersions').mockResolvedValue([]);
  jest.spyOn(flowService, 'readFlow').mockImplementation(async id => agent(id) ?? null);
  jest.spyOn(flowService, 'addFlow').mockImplementation(async flow => {
    flujo.agents = [...flujo.agents, flow];
    return { success: true };
  });
  const saveChanges = jest.spyOn(flowService, 'saveChanges').mockImplementation(async (base, mine) => {
    const { flow } = mergeFlows(base, mine, agent(mine.id)!);
    flujo.agents = flujo.agents.map(item => item.id === flow.id ? flow : item);
    return flow;
  });
  jest.spyOn(flowService, 'deleteFlow').mockImplementation(async id => {
    const flow = agent(id)!;
    flujo.trash.set(`trash-${id}`, flow);
    flujo.agents = flujo.agents.filter(item => item !== flow);
    return { success: true, deleted: { trashId: `trash-${id}`, kind: 'flow', name: flow.name, runningChats: 0, needsReplacement: 0, needsReplacementNames: [] } } as unknown as Awaited<ReturnType<typeof flowService.deleteFlow>>;
  });
  jest.spyOn(trashService, 'restore').mockImplementation(async trashId => { flujo.agents = [...flujo.agents, flujo.trash.get(trashId)!]; });
  jest.spyOn(getModelService(), 'loadModels').mockImplementation(async () => flujo.models);
  jest.spyOn(mcpService, 'loadServerConfigs').mockImplementation(async () => flujo.apps);
  jest.spyOn(rolesService, 'list').mockImplementation(async () => ({ roles: flujo.templates, ownerWorkspace: 'test', currentWorkspace: 'test' }) as unknown as Awaited<ReturnType<typeof rolesService.list>>);
  jest.spyOn(personasService, 'listDrafts').mockImplementation(async () => flujo.unfinished);
  const saveUnfinished = jest.spyOn(personasService, 'updateDraft').mockImplementation(async (id, { payload }) => {
    const saved = { id, payload: payload as PersonaCreationDraftPayload } as PersonaCreationDraft;
    flujo.unfinished = [...flujo.unfinished.filter(item => item.id !== id), saved];
    return saved;
  });
  window.history.replaceState(null, '', address);
  const page = render(
    <I18nProvider>
      <ThemeProvider theme={createAppTheme('light')}>
        <SetupServicesContext.Provider value={{ ...createSetupServices(), subscriptions: async () => [] }}><AgentsPage /></SetupServicesContext.Provider>
      </ThemeProvider>
    </I18nProvider>,
  );
  return { flujo, saveChanges, saveUnfinished, ...page };
}
