import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import AiModelsPage from '@/frontend/components/models/page/AiModelsPage';
import { SetupServicesContext, createSetupServices, type SetupServices } from '@/frontend/chat/setup/services';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { flowService } from '@/frontend/services/flow';
import { getModelService } from '@/frontend/services/model';
import { trashService } from '@/frontend/services/trash';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import { WORKSPACE_STORAGE_KEY } from '@/frontend/utils/workspaceSelection';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { changedModel, movedBefore } from '@/shared/types/model/changes';

/** next/navigation in the shape this page uses: the address of the window, also after pushState. */
export function navigationOfTheWindow() {
  const { useSyncExternalStore, useMemo } = jest.requireActual<typeof React>('react');
  const listeners = new Set<() => void>();
  const tell = () => listeners.forEach(listener => listener());
  window.addEventListener('popstate', tell);
  for (const name of ['pushState', 'replaceState'] as const) {
    const real = window.history[name].bind(window.history);
    window.history[name] = (...args: Parameters<History['pushState']>) => { real(...args); tell(); };
  }
  return {
    useRouter: () => ({ push: (address: string) => window.history.pushState(null, '', address) }),
    usePathname: () => '/models',
    useSearchParams: () => {
      const search = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => window.location.search);
      return useMemo(() => new URLSearchParams(search), [search]);
    },
  };
}

export const model = (id: string, more: Partial<Model> = {}): Model => ({
  id, name: `${id}-technical`, displayName: id, ApiKey: 'saved', provider: 'openrouter', adapter: 'openai', baseUrl: 'https://openrouter.ai/api/v1', ...more,
});

let workspaces = 0;
/** Nothing of another test is there: neither in the browser nor waiting to be saved. */
export function startAfresh() {
  window.localStorage.clear();
  window.localStorage.setItem(WORKSPACE_STORAGE_KEY, `test-${++workspaces}`);
}

/** A FLUJO that keeps what the page saves. */
export function renderPage(saved: Model[], { address = '/models', agents = [], setup = {} }: { address?: string; agents?: Flow[]; setup?: Partial<SetupServices> } = {}) {
  const flujo = { models: saved, agents, trash: new Map<string, { model: Model; at: number }>() };
  const changeModel = jest.spyOn(getModelService(), 'changeModel').mockImplementation(async (id, changes) => {
    flujo.models = flujo.models.map(item => item.id === id ? changedModel(item, changes) : item);
    if (changes.before !== undefined) flujo.models = movedBefore(flujo.models, id, changes.before);
    return { success: true, model: flujo.models.find(item => item.id === id) };
  });
  jest.spyOn(getModelService(), 'tryLoadModels').mockImplementation(async () => flujo.models);
  jest.spyOn(getModelService(), 'fetchProviderModels').mockResolvedValue([]);
  const addModel = jest.spyOn(getModelService(), 'addModel').mockImplementation(async added => {
    flujo.models = [...flujo.models, added];
    return { success: true, model: added };
  });
  jest.spyOn(getModelService(), 'deleteModel').mockImplementation(async id => {
    const at = flujo.models.findIndex(item => item.id === id);
    flujo.trash.set(`trash-${id}`, { model: flujo.models[at], at });
    flujo.models = flujo.models.filter(item => item.id !== id);
    return { success: true, deleted: { trashId: `trash-${id}`, kind: 'model', name: id, runningChats: 0, needsReplacement: 0, needsReplacementNames: [] } } as unknown as Awaited<ReturnType<ReturnType<typeof getModelService>['deleteModel']>>;
  });
  jest.spyOn(trashService, 'restore').mockImplementation(async trashId => {
    const kept = flujo.trash.get(trashId)!;
    flujo.models = [...flujo.models.slice(0, kept.at), kept.model, ...flujo.models.slice(kept.at)];
  });
  jest.spyOn(flowService, 'loadFlows').mockImplementation(async () => flujo.agents);
  window.history.replaceState(null, '', address);
  const services = { ...createSetupServices(), subscriptions: async () => [], ...setup };
  const page = () => (
    <I18nProvider>
      <ThemeProvider theme={createAppTheme('light')}>
        <SetupServicesContext.Provider value={services}><AiModelsPage /></SetupServicesContext.Provider>
      </ThemeProvider>
    </I18nProvider>
  );
  return { flujo, changeModel, addModel, ...render(page()) };
}

export const rows = () => screen.getAllByRole('listitem').flatMap(item => {
  const [row] = within(item).queryAllByRole('link');
  return row ? [row] : [];
});
export const rowNames = () => rows().map(row => row.querySelector('span')?.textContent);
