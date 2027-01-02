import { render } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import LookOnly from '@/frontend/access/LookOnly';
import AgentsPage from '@/frontend/components/Agents/AgentsPage';
import { SetupServicesContext, createSetupServices } from '@/frontend/chat/setup/services';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { flowService } from '@/frontend/services/flow';
import { mcpService } from '@/frontend/services/mcp';
import { getModelService } from '@/frontend/services/model';
import { personasService } from '@/frontend/services/personas';
import { rolesService } from '@/frontend/services/roles';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';
import type { AgentRow } from '@/shared/types/agents';
import type { PersonaCreationDraft, PersonaCreationDraftPayload, PublicRole } from '@/shared/types/enduringAgent';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import { mergeFlows } from '@/shared/utils/mergeFlows';
import type { Deletion } from '@/shared/types/deletion';
import type { DeletedAnswer } from '@/shared/types/trash';
import { withMissing } from '../../helpers/missingThings';
import { standInDeletions } from '../../helpers/standInDeletions';

export const ai = (id: string): Model => ({ id, name: `${id}-technical`, displayName: id, ApiKey: 'saved', provider: 'openrouter', adapter: 'openai', baseUrl: 'https://openrouter.ai/api/v1' });
export const app = (name: string): MCPServerConfig => ({ name, transport: 'stdio', command: 'node', args: [], env: {}, disabled: false }) as unknown as MCPServerConfig;
export const template = (id: string, name: string): PublicRole => ({
  id, name, prompt: `${name} does it.`, behaviors: [], archived: false, currentVersionId: `${id}-v1`, createdAt: 0, updatedAt: 0, suggestedApps: [],
});

const stepsWithAi = (flow: Flow) => flow.nodes.filter(node => node.data.type === 'process');
const rowOf = (flow: Flow): AgentRow => {
  const chosen = stepsWithAi(flow).map(node => (node.data.properties as { boundModel?: string } | undefined)?.boundModel);
  return { id: flow.id, name: flow.name, description: flow.description, isShipped: flow.id === DEFAULT_FLUJO_AGENT_ID || undefined, favorite: flow.favorite, models: [...new Set(chosen.filter(id => id !== undefined))], needsAi: chosen.includes(undefined), steps: flow.nodes.length, missingApps: [] };
};

interface Flujo {
  agents: Flow[];
  models: Model[];
  apps: MCPServerConfig[];
  templates: PublicRole[];
  unfinished: PersonaCreationDraft[];
  trash: Map<string, Flow>;
}

type Answered = Pick<Response, 'ok' | 'status' | 'json'>;
export const answered = (value: object): Answered => ({ ok: true, status: 200, json: async () => value });
export const notFound: Answered = { ok: false, status: 404, json: async () => ({}) };

/** A FLUJO that keeps what the page saves. */
export function renderAgents({ address = '/flows', answer = async () => notFound, running, takeMemory = () => ({}), ...saved }: Partial<Omit<Flujo, 'trash'>> & { running?: Deletion[]; takeMemory?: () => Partial<DeletedAnswer>; address?: string; answer?: (address: string) => Promise<Answered> } = {}) {
  const flujo: Flujo = { agents: [], models: [ai('Claude')], apps: [], templates: [template('helper', 'Helper')], unfinished: [], trash: new Map(), ...saved };
  const agent = (id: string) => flujo.agents.find(flow => flow.id === id);
  global.fetch = withMissing(jest.fn((input: RequestInfo | URL) => answer(String(input))) as unknown as typeof fetch);
  jest.spyOn(flowService, 'listAgents').mockImplementation(async () => flujo.agents.map(rowOf));
  jest.spyOn(flowService, 'agentUse').mockResolvedValue({ uses: [], teams: [], hasOutsidePrograms: false, chats: [] });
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
  const deletions = standInDeletions({
    take({ id, kind }) {
      if (kind !== 'agent') return takeMemory();
      const flow = agent(id)!;
      flujo.trash.set(`trash-${id}`, flow);
      flujo.agents = flujo.agents.filter(item => item !== flow);
      return undefined;
    },
    putBack(trashId) { flujo.agents = [...flujo.agents, flujo.trash.get(trashId)!]; },
    running,
  });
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
        <SetupServicesContext.Provider value={{ ...createSetupServices(), subscriptions: async () => [] }}><LookOnly><AgentsPage /></LookOnly></SetupServicesContext.Provider>
      </ThemeProvider>
    </I18nProvider>,
  );
  return { flujo, saveChanges, saveUnfinished, deletions, ...page };
}
