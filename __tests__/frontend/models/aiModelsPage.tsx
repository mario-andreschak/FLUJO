import { render, screen, within } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import AiModelsPage from '@/frontend/components/models/page/AiModelsPage';
import { SetupServicesContext, createSetupServices, type SetupServices } from '@/frontend/chat/setup/services';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { flowService } from '@/frontend/services/flow';
import { personasService } from '@/frontend/services/personas';
import { getModelService } from '@/frontend/services/model';
import { plannedExecutionsService, type PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import { WORKSPACE_STORAGE_KEY } from '@/frontend/utils/workspaceSelection';
import type { Flow } from '@/shared/types/flow';
import { answererOfAi, NOBODY } from '@/frontend/chat/setup/answerers';
import { answersNewChats, newChatAiOf } from '@/shared/types/model/newChats';
import { thisComputer } from '../chat/setup/standInServices';
import { installChangeStream } from '../../helpers/changeStream';
import type { Model } from '@/shared/types/model';
import { changedModel, movedBefore } from '@/shared/types/model/changes';
import { withMissing } from '../../helpers/missingThings';
import { standInDeletions } from '../../helpers/standInDeletions';

export const model = (id: string, more: Partial<Model> = {}): Model => ({
  id, name: `${id}-technical`, displayName: id, ApiKey: 'saved', provider: 'openrouter', adapter: 'openai', baseUrl: 'https://openrouter.ai/api/v1', ...more,
});

let workspaces = 0;
/** Nothing of another test is there: neither in the browser nor waiting to be saved. */
export function startAfresh() {
  window.localStorage.clear();
  window.localStorage.setItem(WORKSPACE_STORAGE_KEY, `test-${++workspaces}`);
  installChangeStream();
}

/** A FLUJO that keeps what the page saves. */
export function renderPage(saved: Model[], { address = '/models', agents = [], automations = [], setup = {}, readModels, answer = async () => ({ ok: false, status: 404, json: async () => ({}) }) }: { address?: string; agents?: Flow[]; automations?: PlannedExecutionListEntry[]; setup?: Partial<SetupServices>; readModels?: () => Promise<Model[]>; answer?: (address: string) => Promise<Pick<Response, 'ok' | 'status' | 'json'>> } = {}) {
  const flujo = { models: saved, agents, trash: new Map<string, { model: Model; at: number }>() };
  const changeModel = jest.spyOn(getModelService(), 'changeModel').mockImplementation(async (id, changes) => {
    flujo.models = flujo.models.map(item => item.id === id ? changedModel(item, changes) : item);
    if (changes.before !== undefined) flujo.models = movedBefore(flujo.models, id, changes.before);
    return { success: true, model: flujo.models.find(item => item.id === id) };
  });
  jest.spyOn(getModelService(), 'readModels').mockImplementation(readModels ?? (async () => flujo.models));
  jest.spyOn(getModelService(), 'fetchProviderModels').mockResolvedValue([]);
  const addModel = jest.spyOn(getModelService(), 'addModel').mockImplementation(async added => {
    flujo.models = [...flujo.models, added];
    return { success: true, model: added };
  });
  const deletions = standInDeletions({
    take({ id }) {
      const at = flujo.models.findIndex(item => item.id === id);
      flujo.trash.set(`trash-${id}`, { model: flujo.models[at], at });
      flujo.models = flujo.models.filter(item => item.id !== id);
    },
    putBack(trashId) {
      const kept = flujo.trash.get(trashId)!;
      flujo.models = [...flujo.models.slice(0, kept.at), kept.model, ...flujo.models.slice(kept.at)];
    },
  });
  jest.spyOn(personasService, 'list').mockResolvedValue([]);
  jest.spyOn(plannedExecutionsService, 'list').mockResolvedValue({ paused: false, executions: automations });
  jest.spyOn(flowService, 'loadFlows').mockImplementation(async () => flujo.agents);
  global.fetch = withMissing(jest.fn(answer) as unknown as typeof fetch);
  window.history.replaceState(null, '', address);
  const services = { ...createSetupServices(),
    subscriptions: async () => [], computer: async () => thisComputer,
    newChat: async () => {
      const ai = answersNewChats(flujo.models, newChatAiOf(flujo.agents));
      return { answerer: ai ? answererOfAi(ai) : NOBODY, level: 'matters' as const };
    },
    forgetLastAnswerer: jest.fn(async () => undefined),
    ...setup,
  };
  const page = () => (
    <I18nProvider>
      <ThemeProvider theme={createAppTheme('light')}>
        <SetupServicesContext.Provider value={services}><AiModelsPage /></SetupServicesContext.Provider>
      </ThemeProvider>
    </I18nProvider>
  );
  return { flujo, services, changeModel, addModel, deletions, ...render(page()) };
}

export const rows = () => screen.getAllByRole('listitem').flatMap(item => {
  const [row] = within(item).queryAllByRole('link');
  return row ? [row] : [];
});
export const rowNames = () => rows().map(row => row.querySelector('span')?.textContent);
