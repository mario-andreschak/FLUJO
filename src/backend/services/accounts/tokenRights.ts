import { requiredOwnerScopes } from '@/backend/services/security/ownerAccess';
import type { AccountTokenScope } from '@/shared/types/accounts';
import { currentAccountPrincipal } from './context';

const FOR_MCP_PROGRAMS = /^\/(?:mcp-flows|mcp-proxy)(?:\/|$)/;
const TO_CHANGE_FLUJO = ['control:admin', 'secrets:read'] as const satisfies readonly AccountTokenScope[];

/**
 * What the API token of a person needs for a request. The addresses for programs that speak MCP offer agents and the
 * apps somebody opened for other programs; what changes FLUJO itself asks {@link mayChangeFlujo} there.
 */
export const scopesOfTokenFor = (request: Request): readonly AccountTokenScope[] =>
  FOR_MCP_PROGRAMS.test(new URL(request.url).pathname) ? ['mcp:access'] : requiredOwnerScopes(request);

/** Whether whoever asks may change FLUJO itself, such as its agents and apps. A token that was made only to use them may not. */
export function mayChangeFlujo(): boolean {
  const principal = currentAccountPrincipal();
  return principal?.kind !== 'api-token' || TO_CHANGE_FLUJO.every(scope => principal.scopes.includes(scope));
}

export const TOKEN_ONLY_USES = {
  error: 'This API token may use agents, AI models and apps, but it may not change FLUJO. '
    + 'One that may do everything its person may do is made under Settings → People → Your API tokens.',
  code: 'TOKEN_SCOPE_MISSING',
} as const;
