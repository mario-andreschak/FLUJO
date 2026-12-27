import { isOAuthAuthenticationError } from '@/utils/mcp/utils';

const registry = globalThis as { __flujoMcpSignInEnded?: WeakSet<object> };
const ended = registry.__flujoMcpSignInEnded ??= new WeakSet<object>();

/** The connection of this client closes because its sign-in is over. */
export const signInEnded = (client: object): void => { ended.add(client); };

/** A request failed for want of a sign-in, also one made after the connection closed for it. */
export const wantsSignIn = (client: object, error: unknown): boolean => ended.has(client) || isOAuthAuthenticationError(error);

export const signInRefusal = (serverName: string, toolName: string) => ({
  success: false,
  error: `"${serverName}" did not do this: it wants a person to sign in first. They find the button on the page Apps, at "${serverName}".`,
  errorType: 'sign-in-needed', toolName, statusCode: 401, requiresAuthentication: true,
});
