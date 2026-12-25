import type { MCPServerConfig } from '@/shared/types/mcp';
import { isValidOAuthIssuer, knownOAuthIssuer } from '@/utils/mcp/oauthIssuer';
import { mcpValueRecord } from '@/utils/mcp/values';
import type { AppChanges } from './appsStore';

export const WAYS = ['stdio', 'streamable', 'sse', 'websocket'] as const;
export type Way = typeof WAYS[number];

/** How an app is reached, as its fields show it. */
export interface ConnectionDraft {
  way: Way;
  command: string;
  /** One per line. */
  arguments: string;
  folder: string;
  /** Where a program answers that FLUJO starts and then talks to over HTTP. */
  programAddress?: string;
  address: string;
  clientId: string;
  clientSecret: string;
  issuer: string;
}

export type ConnectionProblem = 'command' | 'address' | 'programAddress' | 'issuer';

const linesOf = (text: string) => text.split(/\r?\n/).filter(line => line.trim() !== '');

const hasScheme = (address: string, schemes: readonly string[]) => URL.canParse(address) && schemes.includes(new URL(address).protocol);
const isWeb = (address: string) => hasScheme(address, ['http:', 'https:']);

export function connectionDraftOf(app: Partial<MCPServerConfig>): ConnectionDraft {
  const { transport = 'stdio' } = app;
  const all = app as Record<string, unknown>;
  const text = (field: string) => typeof all[field] === 'string' ? all[field] : '';
  const http = all.http as { url?: string } | undefined;
  return {
    way: transport,
    command: text('command'),
    arguments: Array.isArray(all.args) ? all.args.join('\n') : '',
    folder: app.rootPath ?? '',
    ...(http?.url === undefined ? {} : { programAddress: http.url }),
    address: text(transport === 'websocket' ? 'websocketUrl' : 'serverUrl'),
    clientId: text('oauthClientId'),
    clientSecret: text('oauthClientSecret'),
    issuer: text('oauthIssuer'),
  };
}

export function problemsOf(draft: ConnectionDraft): ConnectionProblem[] {
  if (draft.way === 'stdio') {
    return [
      ...(draft.command.trim() ? [] : ['command' as const]),
      ...(draft.programAddress === undefined || isWeb(draft.programAddress.replace('${port}', '80')) ? [] : ['programAddress' as const]),
    ];
  }
  const isReachable = draft.way === 'websocket' ? hasScheme(draft.address, ['ws:', 'wss:']) : isWeb(draft.address);
  const issuer = draft.issuer || knownOAuthIssuer(draft.address);
  return [
    ...(isReachable ? [] : ['address' as const]),
    ...(draft.way === 'streamable' && draft.clientId && !isValidOAuthIssuer(issuer) ? ['issuer' as const] : []),
  ];
}

/** Keys are only for the place they were entered for. At another one they have to be entered again. */
export function keysToEnterAgain(app: Partial<MCPServerConfig>, draft: ConnectionDraft): string[] {
  const before = connectionDraftOf(app);
  if (before.way === 'stdio' || draft.way === 'stdio' || (before.way === draft.way && before.address === draft.address)) return [];
  const headers = 'headers' in app ? app.headers : undefined;
  return Object.entries(mcpValueRecord(headers)).filter(([, value]) => typeof value !== 'string' && value.metadata.isSecret).map(([name]) => name);
}

/** What a save sends. */
export function connectionChanges(app: Partial<MCPServerConfig>, draft: ConnectionDraft): AppChanges {
  const { way, folder } = draft;
  if (way === 'stdio') {
    const http = 'http' in app ? app.http : undefined;
    return {
      transport: way,
      command: draft.command.trim(),
      args: linesOf(draft.arguments),
      rootPath: folder.trim(),
      ...(http && draft.programAddress ? { http: { ...http, url: draft.programAddress.trim() } } : {}),
    };
  }
  if (way === 'websocket') return { transport: way, websocketUrl: draft.address.trim() };
  const again = keysToEnterAgain(app, draft);
  const headers = 'headers' in app ? app.headers : undefined;
  return {
    transport: way,
    serverUrl: draft.address.trim(),
    ...(again.length ? {
      headers: { ...headers, ...Object.fromEntries(again.map(name => [name, { value: '', metadata: { isSecret: true } }])) },
      requiredValues: [...new Set([...app.requiredValues ?? [], ...again])],
    } : {}),
    ...(way === 'streamable' ? {
      oauthClientId: draft.clientId.trim(),
      oauthClientSecret: draft.clientSecret,
      oauthIssuer: draft.issuer.trim() || (draft.clientId ? knownOAuthIssuer(draft.address) ?? '' : ''),
    } : {}),
  };
}
