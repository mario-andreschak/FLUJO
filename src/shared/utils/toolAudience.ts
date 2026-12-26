import type { MCPToolResponse } from '@/shared/types/mcp';

export type ToolAudience = 'model' | 'app';

type ToolWithMeta = Pick<MCPToolResponse, '_meta'>;

const DEFAULT_TOOL_VISIBILITY: readonly ToolAudience[] = ['model', 'app'];

/**
 * Read `_meta.ui.visibility` using the stable MCP Apps rules.
 *
 * Omission defaults to both audiences. An explicitly malformed declaration is
 * fail-closed instead of being treated as omitted: a server must not gain model
 * or app access by supplying an invalid value that the core MCP Tool schema does
 * not understand.
 */
export function getToolVisibility(tool: ToolWithMeta): readonly ToolAudience[] {
  const meta = tool._meta;
  if (meta === undefined) return DEFAULT_TOOL_VISIBILITY;
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return [];

  const metaRecord = meta as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(metaRecord, 'ui')) {
    return DEFAULT_TOOL_VISIBILITY;
  }
  const ui = metaRecord.ui;
  if (!ui || typeof ui !== 'object' || Array.isArray(ui)) return [];

  const uiRecord = ui as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(uiRecord, 'visibility')) {
    return DEFAULT_TOOL_VISIBILITY;
  }

  const declared = uiRecord.visibility;
  if (
    !Array.isArray(declared) ||
    !declared.every((scope): scope is ToolAudience => scope === 'model' || scope === 'app')
  ) {
    return [];
  }

  return Array.from(new Set(declared));
}

export function isToolVisibleTo(
  tool: ToolWithMeta,
  audience: ToolAudience
): boolean {
  return getToolVisibility(tool).includes(audience);
}
