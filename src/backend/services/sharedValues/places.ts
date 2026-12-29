import type { MCPServerConfig } from '@/shared/types/mcp';
import { keyDestinationNames, type KeyDestination } from '@/shared/types/model/keyDestination';
import type { ValuePlace } from '@/shared/types/valuePlaces';
import { knownOAuthIssuer } from '@/utils/mcp/oauthIssuer';
import { shippedDescriptorForConfig, startsAsShipped } from '../mcp/shippedServers';

export const placeOfModel = (model: KeyDestination & { displayName?: string; name?: string }): ValuePlace => ({
  kind: 'ai', name: model.displayName || model.name || '', address: keyDestinationNames(model).join(', '),
});

export const placeOfAgent = ({ name, url }: { name: string; url: string }): ValuePlace => ({ kind: 'agent', name, address: addressSent(url) });

function addressSent(address: string): string {
  try {
    const url = new URL(address);
    url.hash = '';
    return url.href;
  } catch {
    return address;
  }
}

const word = (text: string) => /^[^\s"\\]+$/.test(text) ? text : JSON.stringify(text);

/** What FLUJO starts for an app on this computer. Its own programs keep their name when they move with an update. */
function programOf(config: Extract<MCPServerConfig, { transport: 'stdio' }>): string {
  const own = startsAsShipped(config) ? shippedDescriptorForConfig(config)?.packageId : undefined;
  return own ?? [config.command, ...(config.args ?? []), ...(config.cwd ? [`(${config.cwd})`] : [])].map(part => word(String(part))).join(' ');
}

function addressOf(config: MCPServerConfig): string {
  if (config.transport === 'stdio') return programOf(config);
  return addressSent(config.transport === 'websocket' ? config.websocketUrl : config.serverUrl);
}

export const placeOfApp = (config: MCPServerConfig): ValuePlace => ({ kind: 'app', name: config.name, address: addressOf(config) });

/** The sign-in service an app names gets the app's own secret, not the app. */
export const placeOfSignIn = (config: { name: string; serverUrl: string; oauthIssuer?: string }): ValuePlace => ({
  kind: 'app', name: config.name, address: addressSent(config.oauthIssuer || knownOAuthIssuer(config.serverUrl) || config.serverUrl),
});
