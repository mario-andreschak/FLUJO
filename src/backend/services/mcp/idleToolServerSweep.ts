/**
 * Close tool servers nobody has used for a while, in every workspace.
 *
 * A server starts at launch, when its workspace is opened or on first use, and
 * used to run until FLUJO stopped, so memory crept back up as workspaces were
 * used. Once a minute this sweep closes each warm server that has no lease, no
 * pin (always-on, triggers, model turns, proxy requests, open App connections)
 * and no request for the workspace's idle time, then closes the least recently
 * used idle servers while more run than the machine's limit. A closed server
 * starts again on its next use, so nothing waits on a restart of FLUJO.
 */
import { Cron } from 'croner';
import { idleCloseMs } from '@/shared/config/mcpIdleClose';
import { StorageKey, type Settings } from '@/shared/types/storage/storage';
import { rememberedItem } from '@/utils/storage/collectionIndex';
import { createLogger } from '@/utils/logger';
import { runWithWorkspace } from '@/utils/workspace';
import { mcpService } from './index';
import { listAllRuntimes, type McpRuntimeRecord } from './lifecycleCoordinator';
import { capacityVictim, DEFAULT_IDLE_CLOSE_MS, evictForCapacity, sweepIdleServers } from './mcpLeasePool';

const log = createLogger('backend/services/mcp/idleToolServerSweep');

declare global {
  var __flujo_idle_tool_server_cron: Cron | undefined;
}

/**
 * The workspace's idle time in milliseconds, or undefined when its tool
 * servers stay running (Settings > Tool server startup set to never).
 */
export async function resolveIdleCloseMs(): Promise<number | undefined> {
  try {
    const settings = await rememberedItem<Settings | undefined>(StorageKey.SPEECH_SETTINGS, undefined);
    return idleCloseMs(settings?.mcp?.idleCloseMinutes);
  } catch (error) {
    log.debug('Could not read the idle time; using the default:', error);
    return DEFAULT_IDLE_CLOSE_MS;
  }
}

export interface ClosedToolServer {
  workspace: string;
  server: string;
  reason: 'idle' | 'capacity';
}

/** One pass over every workspace that has a running tool server. */
export async function sweepIdleToolServers(): Promise<ClosedToolServer[]> {
  const workspaces = new Set(listAllRuntimes().filter(r => r.state === 'warm').map(r => r.workspace));
  const closing = new Set<string>();
  const closed: ClosedToolServer[] = [];

  for (const workspace of workspaces) {
    try {
      await runWithWorkspace(workspace, async () => {
        const idleMs = await resolveIdleCloseMs();
        if (idleMs === undefined) return;
        closing.add(workspace);
        for (const server of await sweepIdleServers(mcpService, idleMs)) {
          closed.push({ workspace, server, reason: 'idle' });
        }
      });
    } catch (error) {
      log.warn(`Idle tool server sweep failed for workspace ${workspace}:`, error);
    }
  }

  const tried = new Set<string>();
  const isRunning = (r: McpRuntimeRecord) => runWithWorkspace(r.workspace, () => mcpService.getClient(r.serverName)) !== undefined;
  const mayClose = (r: McpRuntimeRecord) => closing.has(r.workspace) && !tried.has(r.key);
  for (let victim = capacityVictim(isRunning, mayClose); victim; victim = capacityVictim(isRunning, mayClose)) {
    const record = victim;
    tried.add(record.key);
    const evicted = await runWithWorkspace(record.workspace, () => evictForCapacity(mcpService, record))
      .catch((error: unknown) => {
        log.warn(`Closing ${record.serverName} over the server limit failed:`, error);
        return false;
      });
    if (evicted) closed.push({ workspace: record.workspace, server: record.serverName, reason: 'capacity' });
  }
  return closed;
}

/** Arm the once-a-minute sweep once per process; `protect` keeps passes from overlapping. */
export function armIdleToolServerSweep(): void {
  if (global.__flujo_idle_tool_server_cron) return;
  global.__flujo_idle_tool_server_cron = new Cron('* * * * *', { unref: true, protect: true }, async () => {
    try {
      const closed = await sweepIdleToolServers();
      if (closed.length > 0) {
        log.info(`Closed ${closed.length} unused tool server(s): ${closed.map(c => `${c.workspace}/${c.server}`).join(', ')}`);
      }
    } catch (error) {
      log.warn('Idle tool server sweep failed:', error);
    }
  });
  log.info('Armed idle tool server sweep (every minute)');
}

/** Test-only: stop the sweep. */
export function _stopIdleToolServerSweepForTests(): void {
  global.__flujo_idle_tool_server_cron?.stop();
  global.__flujo_idle_tool_server_cron = undefined;
}
