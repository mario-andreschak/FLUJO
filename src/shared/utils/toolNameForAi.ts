const MAX_NAME_LEN = 64;
const PREFIX = 'mcp';

/** Replaces every character AI providers do not take in the name of a tool. */
export const safeToolName = (name: string): string => name.replace(/[^a-zA-Z0-9_-]/g, '_');

/** FNV-1a 32-bit hash, base36-encoded (<= 7 chars). Stable and dependency-free. */
export function shortHash(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * Deterministic, OpenAI-safe model-facing name for an MCP (server, tool) pair.
 * Uses NUL to join so the hash domain is unambiguous regardless of separators in
 * the names themselves.
 */
export function encodeToolName(server: string, tool: string): string {
  const hash = shortHash(`${server}\0${tool}`);
  // Reserve room for "mcp_" + "_" + hash, fill the rest with a readable slug.
  const room = MAX_NAME_LEN - (PREFIX.length + 2 + hash.length);
  return `${PREFIX}_${safeToolName(tool).slice(0, Math.max(0, room))}_${hash}`;
}
