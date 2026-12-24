import { render, screen, within } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import AppsPage from '@/frontend/components/mcp/page/AppsPage';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { flowService } from '@/frontend/services/flow';
import { mcpService } from '@/frontend/services/mcp';
import { trashService } from '@/frontend/services/trash';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { AppStatuses } from '@/shared/types/mcp/appStatus';

let ears: EventTarget[] = [];
class Ear extends EventTarget {
  constructor() { super(); ears.push(this); }
  close() { ears = ears.filter(ear => ear !== this); }
}
/** FLUJO says to the page that something about the apps is different. */
export const tellChange = () => ears.forEach(ear => ear.dispatchEvent(new MessageEvent('changed', { data: JSON.stringify({ topics: ['servers'] }) })));

type Answer<Name extends keyof typeof mcpService> = (typeof mcpService)[Name] extends (...args: never[]) => infer Result ? Awaited<Result> : never;

/** A FLUJO that keeps what the page saves. */
export function renderPage(saved: MCPServerConfig[], { address = '/mcp', statuses = {} }: { address?: string; statuses?: AppStatuses } = {}) {
  const flujo = { apps: saved, statuses, trash: new Map<string, MCPServerConfig>() };
  jest.spyOn(mcpService, 'loadServerConfigs').mockImplementation(async () => flujo.apps as Answer<'loadServerConfigs'>);
  jest.spyOn(mcpService, 'loadStatuses').mockImplementation(async () => (
    { ...Object.fromEntries(flujo.apps.map(({ name }) => [name, { status: 'connected', toolCount: 2 }])), ...flujo.statuses }
  ));
  const update = jest.spyOn(mcpService, 'updateServerConfig').mockImplementation(async (name, changes) => {
    flujo.apps = flujo.apps.map(item => item.name === name ? { ...item, ...changes } as MCPServerConfig : item);
    return { success: true, data: flujo.apps.find(item => item.name === (changes.name ?? name)) } as unknown as Answer<'updateServerConfig'>;
  });
  const create = jest.spyOn(mcpService, 'createServerConfig').mockImplementation(async added => {
    const isTaken = flujo.apps.some(({ name }) => name === added.name);
    const data = { ...added, name: isTaken ? `${added.name}-2` : added.name } as MCPServerConfig;
    flujo.apps = [...flujo.apps, data];
    return { success: true, data } as Answer<'createServerConfig'>;
  });
  const remove = jest.spyOn(mcpService, 'deleteServerConfig').mockImplementation(async name => {
    flujo.trash.set(`trash-${name}`, flujo.apps.find(item => item.name === name)!);
    flujo.apps = flujo.apps.filter(item => item.name !== name);
    return { status: 'deleted', deleted: { trashId: `trash-${name}`, kind: 'mcp-server', name, runningChats: 0, needsReplacement: 0, needsReplacementNames: [] } } as unknown as Answer<'deleteServerConfig'>;
  });
  jest.spyOn(trashService, 'restore').mockImplementation(async trashId => { flujo.apps = [...flujo.apps, flujo.trash.get(trashId)!]; });
  const restart = jest.spyOn(mcpService, 'restartServer').mockResolvedValue({ success: true });
  jest.spyOn(mcpService, 'listServerTools').mockResolvedValue({
    tools: [{ name: 'find', description: 'Finds things', inputSchema: { type: 'object', properties: { words: { type: 'string' } } } }],
  } as Answer<'listServerTools'>);
  jest.spyOn(mcpService, 'listServerResources').mockResolvedValue({ resources: [], resourceTemplates: [] });
  jest.spyOn(mcpService, 'listServerPrompts').mockResolvedValue({ prompts: [] });
  const callTool = jest.spyOn(mcpService, 'callTool').mockResolvedValue({ success: true, data: { content: [{ type: 'text', text: 'three things' }] } } as Answer<'callTool'>);
  jest.spyOn(flowService, 'loadFlows').mockResolvedValue([]);
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ cache: null, servers: [], metadata: {} }) })) as unknown as typeof fetch;
  Object.defineProperty(globalThis, 'EventSource', { value: Ear, configurable: true, writable: true });
  window.history.replaceState(null, '', address);
  return {
    flujo, update, create, remove, restart, callTool,
    ...render(<I18nProvider><ThemeProvider theme={createAppTheme('light')}><AppsPage /></ThemeProvider></I18nProvider>),
  };
}

export const rows = () => screen.getAllByRole('listitem').flatMap(item => item.dataset.appName ? within(item).getAllByRole('link') : []);
export const rowNames = () => screen.getAllByRole('listitem').flatMap(item => item.dataset.appName ?? []);
