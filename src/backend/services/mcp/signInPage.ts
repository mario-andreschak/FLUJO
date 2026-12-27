import { createLogger } from '@/utils/logger';
import { probeOAuthSupport } from '@/utils/mcp/oauthProbe';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { BundledFlujoWorkloadError } from '../security/bundledFlujoWorkload';
import { saveConfig, type loadServerConfigs } from './config';
import { readOAuthChallenge } from './oauth';
import { withServerConfigTurn } from './serverConfigTurn';

const log = createLogger('backend/services/mcp/signInPage');

/**
 * Whether an app that refused a connection has a sign-in page. What the probe asks on the
 * public internet it never asks in a private network, so an app there counts when its own
 * refusal names where its sign-in is described.
 */
export async function hasSignInPage(serverUrl: string): Promise<boolean> {
  if ((await probeOAuthSupport(serverUrl)).oauthCapable) return true;
  return (await readOAuthChallenge(serverUrl)).resourceMetadataUrl !== undefined;
}

/** The page Apps offers the sign-in of an app whose settings name what it may ask for. */
export async function rememberSignInPage(config: MCPServerConfig, load: typeof loadServerConfigs): Promise<void> {
  if (config.transport !== 'streamable' || config.oauthScopes?.length) return;
  try {
    await withServerConfigTurn(async (turn) => {
      const configs = await load();
      if (!Array.isArray(configs)) return;
      const index = configs.findIndex(({ name }) => name === config.name);
      const stored = configs[index];
      if (stored?.transport !== 'streamable' || stored.oauthScopes?.length) return;
      configs[index] = { ...stored, oauthScopes: ['read'] };
      await saveConfig(new Map(configs.map(one => [one.name, one])), turn);
      log.info(`Updated config for ${config.name} to enable OAuth`);
    });
  } catch (error) {
    if (error instanceof BundledFlujoWorkloadError) throw error;
    log.warn(`Failed to update config for ${config.name} to enable OAuth:`, error);
  }
}
