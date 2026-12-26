import type { SharedValues } from '@/backend/utils/resolveGlobalVars';
import { createLogger } from '@/utils/logger';
import { mcpService } from '.';
import { valuesAppWaitsFor } from './valuesAppWaitsFor';

const log = createLogger('backend/services/mcp/startWaitingApps');

/** Values apps share were saved: an app that waited for one of them starts by itself. */
export async function startWaitingApps(before: SharedValues, after: SharedValues): Promise<void> {
  const configs = await mcpService.loadServerConfigs();
  if (!Array.isArray(configs)) throw new Error(configs.error ?? 'The list of apps could not be read');
  await Promise.all(configs.map(async (config) => {
    if (config.disabled || mcpService.getClient(config.name)) return;
    const [waited, waits] = await Promise.all([valuesAppWaitsFor(config, before), valuesAppWaitsFor(config, after)]);
    if (waited.length === 0 || waits.length > 0) return;
    const { success, error } = await mcpService.connectServer(config.name);
    if (!success) log.info(`${config.name} has its values now and still does not start`, { error });
  }));
}
