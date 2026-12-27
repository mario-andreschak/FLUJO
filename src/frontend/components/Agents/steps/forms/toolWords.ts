import type { MCPToolResponse } from '@/shared/types/mcp';

export type ToolSection = 'readOnly' | 'destructive' | 'otherChanges';

/**
 * MCP's display-name precedence is `title`, then the legacy annotation title,
 * then the programmatic name. Keeping it in one helper avoids showing technical
 * identifiers when a server has supplied a friendlier label.
 */
export function nameOfTool(tool: MCPToolResponse): string {
  return tool.title?.trim() || tool.annotations?.title?.trim() || tool.name;
}

/**
 * Put a tool into one mutually-exclusive, user-facing behavior section.
 *
 * MCP deliberately uses cautious defaults: an omitted readOnlyHint is false
 * and, for a tool that changes state, an omitted destructiveHint is true.
 * readOnlyHint wins when a server sends the otherwise-inconsistent combination
 * of readOnly=true and destructive=true because destructiveHint is meaningful
 * only for non-read-only tools.
 */
export function sectionOfTool(tool: MCPToolResponse): ToolSection {
  if (tool.annotations?.readOnlyHint === true) return 'readOnly';
  if (tool.annotations?.destructiveHint === false) return 'otherChanges';
  return 'destructive';
}
