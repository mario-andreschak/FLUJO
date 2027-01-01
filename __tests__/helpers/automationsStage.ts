/** The stage of the tests that work with automations the way a person does: a real FLUJO with its scheduler and a played AI. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { MCPStdioConfig } from '@/shared/types/mcp/mcp';
import type { Model } from '@/shared/types/model';
import type { RunRecord } from '@/shared/types/plannedExecution';
import { RealChatServer } from './realChatServer';
import { waitUntil } from './waitFor';

export let flujo: RealChatServer;

export const PLAYED_MODEL: Model = { id: 'played', name: 'played', provider: 'openai', adapter: 'openai', ApiKey: 'played' };

/** Half a day away, so that nothing starts by its time while a test runs. */
export const quietHour = (new Date().getHours() + 12) % 24;

let count = 0;
export const nextId = (prefix: string) => `${prefix}-${count += 1}`;

export const scheduler = () =>
  flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler').getSchedulerService();

/** What the page asks. It is loaded anew after FLUJO started again. */
export const pagePlannedExecutions = () =>
  (require('@/frontend/services/plannedExecutions') as typeof import('@/frontend/services/plannedExecutions')).plannedExecutionsService;

export const pageFlowService = () => (require('@/frontend/services/flow') as typeof import('@/frontend/services/flow')).flowService;

export const pageMcpService = () => (require('@/frontend/services/mcp') as typeof import('@/frontend/services/mcp')).mcpService;

export async function ensureSchedulerStarted(workspace?: string): Promise<void> {
  global.__flujo_shutdown_hooks_registered = true;
  const { status } = await fetch(withWorkspaceUrl('/api/planned-executions/reconcile', workspace), { method: 'POST' });
  expect(status).toBe(200);
}

/** FLUJO is killed and started again, and the page is opened anew. */
export async function restartFlujo(meanwhile?: () => Promise<void>): Promise<void> {
  await flujo.restart(meanwhile);
  pageFlowService().forgetFlows();
  pageMcpService().clearToolsCache();
  pageMcpService().clearCapabilitiesCache();
  await ensureSchedulerStarted();
}

/** No chat and no agent with memory works any more, and the notes are made. */
export async function allAtRest(): Promise<void> {
  await flujo.rest();
  const { listPersonaFlowDispatches, reconcilePersonaFlowDispatches } =
    flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>('backend/services/enduringAgents/personaDispatcher');
  await waitUntil(async () => {
    await reconcilePersonaFlowDispatches();
    return (await listPersonaFlowDispatches()).every(({ state }) => state !== 'queued' && state !== 'running');
  }, { waitingFor: 'agents with memory to finish' });
  await flujo
    .part<typeof import('@/backend/services/enduringAgents/behaviorMaintenance')>('backend/services/enduringAgents/behaviorMaintenance')
    .reconcileBehaviorMaintenanceRuns();
  await flujo.rest();
}

export async function entryOf(id: string): Promise<PlannedExecutionListEntry> {
  const { executions } = await pagePlannedExecutions().list({ throwOnError: true });
  const found = executions.find(({ execution }) => execution.id === id);
  if (!found) throw new Error(`Automation ${id} not in list`);
  return found;
}

export async function waitForRuns(id: string, areThere: (runs: RunRecord[]) => boolean, waitingFor = `runs of ${id}`): Promise<RunRecord[]> {
  let runs: RunRecord[] = [];
  await waitUntil(async () => {
    runs = (await pagePlannedExecutions().loadRuns(id))?.runs ?? [];
    return areThere(runs);
  }, { waitingFor });
  return runs;
}

/** The automation in the list of the page. */
export const rowOf = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[data-automation-id]')].find(item => item.textContent?.startsWith(name));

/** An app on this computer. Without changes it echoes what it is told. */
export async function connectStdioApp(name: string, changes: Partial<MCPStdioConfig> = {}): Promise<void> {
  const config = {
    name,
    transport: 'stdio',
    command: process.execPath,
    args: [path.resolve('__tests__/mcp/fixtures/classicStdioServer.mjs')],
    env: {},
    disabled: false,
    ...changes,
  } as MCPStdioConfig;
  expect(await flujo.withApps(apps => apps.updateServerConfig(name, config, { add: true }))).toMatchObject({ name });
}

export async function newWorkFolder(name: string): Promise<string> {
  const folder = path.join(await fs.realpath(process.env.FLUJO_DATA_DIR!), name);
  await fs.mkdir(folder, { recursive: true });
  await flujo
    .part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore')
    .addProject(folder, false);
  return folder;
}

export async function cleanupAutomations(ids: readonly string[]): Promise<void> {
  for (const id of ids) await scheduler().delete(id).catch(() => undefined);
}

/** FLUJO runs for all rows of a test file. After each of them nobody works and nothing is paused. */
export function stageAutomations(): void {
  beforeAll(async () => {
    flujo = await RealChatServer.start();
    const { passphrase, unlockPrivateFixtureInCurrentWorkspace } =
      require('../utils/privateProfileFixture') as typeof import('../utils/privateProfileFixture');
    await unlockPrivateFixtureInCurrentWorkspace();
    flujo.passphrase = passphrase;
    await ensureSchedulerStarted();
  });
  afterEach(async () => {
    flujo.ai.thinks = false;
    flujo.ai.refusesWith = undefined;
    flujo.ai.finishAll();
    await pagePlannedExecutions().setPaused(false);
    await allAtRest();
  });
  afterAll(async () => {
    await global.__flujo_init_promise?.catch(() => undefined);
    await flujo
      .part<typeof import('@/backend/services/enduringAgents/behaviorMaintenance')>('backend/services/enduringAgents/behaviorMaintenance')
      .admitMissedBehaviorMaintenanceRuns()
      .catch(() => undefined);
    await flujo.close();
  });
}
