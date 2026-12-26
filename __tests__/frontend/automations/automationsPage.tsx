import React from 'react';
import { render, screen } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import AutomationsPage from '@/frontend/components/automations/AutomationsPage';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import type { SupportedLocale } from '@/frontend/i18n/locales';
import { automationMapService } from '@/frontend/services/automationMap';
import { flowService } from '@/frontend/services/flow';
import { mcpService } from '@/frontend/services/mcp';
import { ModelService } from '@/frontend/services/model';
import { personasService } from '@/frontend/services/personas';
import { plannedExecutionsService, type PlannedExecutionListEntry, type PlannedExecutionPatch } from '@/frontend/services/plannedExecutions';
import { trashService } from '@/frontend/services/trash';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import type { Flow } from '@/frontend/types/flow/flow';
import type { Model } from '@/shared/types/model';
import type { NewChat } from '@/shared/types/chatPage';
import type { Persona } from '@/shared/types/enduringAgent';
import type { PlannedExecution, RunRecord } from '@/shared/types/plannedExecution';
import type { StatisticsSummary } from '@/shared/types/statistics';
import type { AutomationMapResponse } from '@/shared/types/waves/automationMap';
import { entry, NOW } from './automations';
import { withMissing } from '../../helpers/missingThings';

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
    useSearchParams: () => {
      const search = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => window.location.search);
      return useMemo(() => new URLSearchParams(search), [search]);
    },
  };
}

export const flows = [{ id: 'research', name: 'Research assistant' }, { id: 'write', name: 'Writer' }].map(flow => ({ ...flow, nodes: [], edges: [] }) as unknown as Flow);

const emptyMap = { paused: false, flows: [], executions: [], relations: [], waves: [] } as unknown as AutomationMapResponse;

/** A FLUJO that keeps what the page changes. */
export function renderPage(saved: PlannedExecutionListEntry[], { address = '/automation/triggers', before, runs = [], map = emptyMap, locale = 'en', timezone, readFlows, withMemory = [], startsWithComputer = null, ais = [], newChat = { level: 'matters' } as NewChat, month = {} }: {
  address?: string; /** Where the person was before. */ before?: string; runs?: RunRecord[]; map?: AutomationMapResponse; locale?: SupportedLocale; timezone?: string;
  /** For a window that knows no agents yet. */
  readFlows?: () => Promise<Flow[]>;
  withMemory?: Persona[] | Promise<Persona[]>;
  ais?: Model[];
  newChat?: NewChat;
  /** `null` without the desktop app. */
  startsWithComputer?: boolean | null;
  /** What the runs of this month used. */
  month?: Partial<StatisticsSummary>;
} = {}) {
  const flujo = { entries: saved, paused: false, trash: new Map<string, PlannedExecutionListEntry>(), runs };
  const changed = (id: string, changes: PlannedExecutionPatch) => {
    flujo.entries = flujo.entries.map(item => item.execution.id === id ? { ...item, execution: { ...item.execution, ...changes } as PlannedExecution } : item);
    return { success: true, ...flujo.entries.find(item => item.execution.id === id)! };
  };
  const list = jest.spyOn(plannedExecutionsService, 'list').mockImplementation(async () => ({ paused: flujo.paused, timezone, executions: flujo.entries }));
  const update = jest.spyOn(plannedExecutionsService, 'update').mockImplementation(async (id, changes) => changed(id, changes));
  const create = jest.spyOn(plannedExecutionsService, 'create').mockImplementation(async ({ id = 'made', ...input }) => {
    flujo.entries = [...flujo.entries, entry(id, input as Partial<PlannedExecution>)];
    return { success: true, ...flujo.entries.at(-1)! };
  });
  const remove = jest.spyOn(plannedExecutionsService, 'delete').mockImplementation(async id => {
    flujo.trash.set(`trash-${id}`, flujo.entries.find(item => item.execution.id === id)!);
    flujo.entries = flujo.entries.filter(item => item.execution.id !== id);
    return { success: true, undoId: `trash-${id}` };
  });
  const setPaused = jest.spyOn(plannedExecutionsService, 'setPaused').mockImplementation(async paused => { flujo.paused = paused; return { success: true }; });
  const runNow = jest.spyOn(plannedExecutionsService, 'runNow').mockResolvedValue({ success: true });
  jest.spyOn(plannedExecutionsService, 'loadRunsBetween').mockImplementation(async (from, to) => {
    const ran = flujo.runs.filter(({ firedAt }) => Date.parse(firedAt) >= from && Date.parse(firedAt) < to);
    return ran.length ? [{ id: flujo.entries[0].execution.id, count: ran.length, runs: ran }] : [];
  });
  const loadRuns = jest.spyOn(plannedExecutionsService, 'loadRuns').mockImplementation(async () => ({ runs: flujo.runs, older: null }));
  jest.spyOn(plannedExecutionsService, 'previewSchedule').mockResolvedValue({ valid: true, nextRuns: [new Date(NOW + 60_000).toISOString()] });
  jest.spyOn(trashService, 'restore').mockImplementation(async trashId => { flujo.entries = [...flujo.entries, flujo.trash.get(trashId)!]; });
  jest.spyOn(automationMapService, 'load').mockResolvedValue(map);
  jest.spyOn(flowService, 'loadFlows').mockResolvedValue(readFlows ? [] : flows);
  if (readFlows) jest.spyOn(flowService, 'readFlows').mockImplementation(readFlows);
  jest.spyOn(ModelService.prototype, 'tryLoadModels').mockResolvedValue(ais);
  jest.spyOn(personasService, 'list').mockReturnValue(Promise.resolve(withMemory));
  jest.spyOn(mcpService, 'loadServerConfigs').mockResolvedValue([]);
  let starts = startsWithComputer;
  global.fetch = withMissing(jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') ({ starts } = JSON.parse(String(init.body)) as { starts: boolean });
    const answer = url === '/api/start-with-computer' ? { starts }
      : url.startsWith('/api/statistics?') ? { summary: { runs: 0, usage: { totalTokens: 0 }, ...month } }
      : url === '/v1/chat/new-chat' ? newChat
      : { tickets: [] };
    return { ok: true, status: 200, json: async () => answer } as Response;
  }) as typeof fetch);
  window.localStorage.setItem('flujo.locale', locale);
  if (before) {
    window.history.replaceState(null, '', before);
    window.history.pushState(null, '', address);
  } else window.history.replaceState(null, '', address);
  const page = <I18nProvider><ThemeProvider theme={createAppTheme('light')}><AutomationsPage /></ThemeProvider></I18nProvider>;
  return { flujo, list, update, create, remove, setPaused, runNow, loadRuns, ...render(page) };
}

export const rowOf = (name: string) => [...document.querySelectorAll<HTMLElement>('[data-automation-id]')].find(item => item.textContent?.startsWith(name));
export const rowNames = () => [...document.querySelectorAll('[data-automation-id]')].map(row => (row as HTMLElement).dataset.automationId);
