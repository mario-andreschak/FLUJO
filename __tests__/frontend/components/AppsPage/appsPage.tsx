import { render, screen, within } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import AppsPage from '@/frontend/components/mcp/page/AppsPage';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { mcpService } from '@/frontend/services/mcp';
import { trashService } from '@/frontend/services/trash';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import { WORKSPACE_STORAGE_KEY } from '@/frontend/utils/workspaceSelection';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { AppStatuses } from '@/shared/types/mcp/appStatus';
import type { WhereUsed } from '@/utils/shared/whereUsed';
import { installChangeStream } from '../../../helpers/changeStream';
import { withMissing } from '../../../helpers/missingThings';

type Answer<Name extends keyof typeof mcpService> = (typeof mcpService)[Name] extends (...args: never[]) => infer Result ? Awaited<Result> : never;

let pages = 0;

/** A FLUJO that keeps what the page saves, in a workspace of its own. */
export function renderPage(saved: MCPServerConfig[], { address = '/mcp', statuses = {}, usage = {} }: { address?: string; statuses?: AppStatuses; usage?: WhereUsed } = {}) {
  pages += 1;
  window.localStorage.setItem(WORKSPACE_STORAGE_KEY, `apps-${pages}`);
  const flujo = { apps: saved, statuses, trash: new Map<string, MCPServerConfig>() };
  jest.spyOn(mcpService, 'loadServerConfigs').mockImplementation(async () => flujo.apps as Answer<'loadServerConfigs'>);
  jest.spyOn(mcpService, 'loadStatuses').mockImplementation(async () => (
    { ...Object.fromEntries(flujo.apps.map(({ name }) => [name, { status: 'connected', toolCount: 2 }])), ...flujo.statuses }
  ));
  jest.spyOn(mcpService, 'loadUsage').mockResolvedValue(usage);
  const update = jest.spyOn(mcpService, 'updateServerConfig').mockImplementation(async (name, changes) => {
    flujo.apps = flujo.apps.map(item => item.name === name ? { ...item, ...JSON.parse(JSON.stringify(changes)) } as MCPServerConfig : item);
    return { success: true, data: flujo.apps.find(item => item.name === (changes.name ?? name))! };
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
  const install = jest.spyOn(mcpService, 'startInstallation').mockResolvedValue(undefined);
  const endInstallation = jest.spyOn(mcpService, 'endInstallation').mockResolvedValue(undefined);
  const restart = jest.spyOn(mcpService, 'restartServer').mockResolvedValue({ success: true });
  jest.spyOn(mcpService, 'listServerTools').mockResolvedValue({
    tools: [{ name: 'find', description: 'Finds things', inputSchema: { type: 'object', properties: { words: { type: 'string' } } } }],
  } as Answer<'listServerTools'>);
  jest.spyOn(mcpService, 'listServerResources').mockResolvedValue({ resources: [], resourceTemplates: [] });
  jest.spyOn(mcpService, 'listServerPrompts').mockResolvedValue({ prompts: [] });
  jest.spyOn(mcpService, 'listServerSkills').mockResolvedValue({ resultType: 'complete', availability: 'available', serverName: 'notes', skills: [] });
  const callTool = jest.spyOn(mcpService, 'callTool').mockResolvedValue({ success: true, data: { content: [{ type: 'text', text: 'three things' }] } } as Answer<'callTool'>);
  global.fetch = withMissing(jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ cache: null, servers: [], metadata: {} }) })) as unknown as typeof fetch);
  window.history.replaceState(null, '', address);
  return {
    flujo, update, create, remove, restart, install, endInstallation, callTool, stream: installChangeStream(),
    ...render(<I18nProvider><ThemeProvider theme={createAppTheme('light')}><AppsPage /></ThemeProvider></I18nProvider>),
  };
}

const appRows = () => [...document.querySelectorAll<HTMLElement>('[data-app-name]')];
export const rows = () => appRows().flatMap(item => within(item).getAllByRole('link'));
export const rowNames = () => appRows().map(item => item.dataset.appName);
/** The rows while several are chosen. */
export const boxes = () => appRows().map(item => within(item).getAllByRole('checkbox')[0]);
