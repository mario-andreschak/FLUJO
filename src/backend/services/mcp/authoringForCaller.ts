import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { mayChangeFlujo, TOKEN_ONLY_USES } from '@/backend/services/accounts/tokenRights';
import { authoringCallTool, authoringToolDefinitions } from './flowAuthoringTools';

/** The tools that make agents and add apps, as the address of the agents offers them to whoever asks there. */
export const authoringToolsForCaller = (): Tool[] => mayChangeFlujo() ? authoringToolDefinitions() : [];

export async function callAuthoringToolForCaller(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  if (mayChangeFlujo()) return authoringCallTool(name, args);
  return { content: [{ type: 'text', text: TOKEN_ONLY_USES.error }], isError: true };
}
