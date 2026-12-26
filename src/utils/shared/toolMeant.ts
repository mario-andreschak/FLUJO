import { encodeToolName, safeToolName } from '@/shared/utils/toolNameForAi';

export interface ToolMeant {
  server: string;
  /** Missing when the whole app is meant. */
  tool?: string;
}

const SEPARATORS = ['/', '__'];
const alike = (one: string, other: string) => safeToolName(one).toLowerCase() === safeToolName(other).toLowerCase();

/** The app and its tool a text names, however the tool list of an AI writes them: `app`, `app/tool`, `app__tool`, `mcp__app__tool`, `mcp_tool_1abc2d` or the tool alone when only one app has it. */
export function toolMeant(ref: string, servers: readonly string[], serverTools: Readonly<Record<string, readonly string[]>> = {}): ToolMeant | undefined {
  if (servers.includes(ref)) return { server: ref };
  const longestFirst = [...servers].sort((one, other) => other.length - one.length);
  for (const spelled of [ref, ref.replace(/^mcp__/, ''), ref.replace(/^mcp__flujo__/, '')]) {
    for (const server of longestFirst) {
      if (alike(spelled, server)) return { server };
      const rest = spelled.slice(server.length);
      const separator = SEPARATORS.find(candidate => rest.startsWith(candidate) && rest.length > candidate.length);
      if (!separator || !alike(spelled.slice(0, server.length), server)) continue;
      const tool = rest.slice(separator.length);
      return { server, tool: serverTools[server]?.find(known => alike(known, tool)) ?? tool };
    }
  }
  const all = servers.flatMap(server => (serverTools[server] ?? []).map(tool => ({ server, tool })));
  const encoded = all.find(({ server, tool }) => encodeToolName(server, tool) === ref);
  if (encoded) return encoded;
  const byTool = all.filter(({ tool }) => tool === ref);
  return byTool.length === 1 ? byTool[0] : undefined;
}

/** Every app and tool by the name a reference can use, to offer the closest ones for an unknown one. */
export const toolNames = (servers: readonly string[], serverTools: Readonly<Record<string, readonly string[]>> = {}): string[] =>
  servers.flatMap(server => [server, ...(serverTools[server] ?? []).map(tool => `${server}/${tool}`)]);
