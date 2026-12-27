import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ToolResultBound } from '@/shared/toolResultLimit';
import { toolResultModelText } from '@/shared/toolResultModelText';

/**
 * The two pure steps every tool-result path shares (issue #1226): measuring a
 * result against the bound from `resolveToolResultBound`, and putting a
 * bounded preview back into an MCP result for an agent CLI. Kept apart from
 * `boundToolResult` (which writes to the store) so callers can use them
 * without the store.
 */

export interface ToolResultMeasure {
  over: boolean;
  totalBytes: number;
  /** Lines counted (0 when no line limit is active). */
  totalLines: number;
  /** The text that was measured: what the model reads for this result (#1863). */
  text: string;
}

/** Whether a saved tool result is over the bound — the one test every path uses. */
export function measureToolResult(saved: string, bound: Pick<ToolResultBound, 'maxBytes' | 'maxLines'>): ToolResultMeasure {
  return measureText(toolResultModelText(saved), bound);
}

export function countLines(text: string): number {
  let lines = 1;
  for (let end = text.indexOf('\n'); end >= 0; end = text.indexOf('\n', end + 1)) lines++;
  return lines;
}

/** The same test for text kept exactly as given (the native broker's preserved response). */
export function measureText(content: string, bound: Pick<ToolResultBound, 'maxBytes' | 'maxLines'>): ToolResultMeasure {
  // Byte check first (cheap) — only count lines when a line budget is active.
  const totalBytes = Buffer.byteLength(content, 'utf8');
  const overBytes = bound.maxBytes > 0 && totalBytes > bound.maxBytes;
  const totalLines = bound.maxLines > 0 ? countLines(content) : 0;
  return { over: overBytes || totalLines > bound.maxLines, totalBytes, totalLines, text: content };
}

/**
 * Put a bounded preview into an MCP tool result for an agent CLI. Media blocks
 * stay (the text was too big, never the picture). `structuredContent` goes:
 * it carries the same payload, and a CLI that prefers it would otherwise still
 * hand the model the full result.
 */
export function withBoundedToolText(
  result: CallToolResult,
  mediaItems: CallToolResult['content'],
  text: string,
): CallToolResult {
  const bounded: CallToolResult = { ...result, content: [...mediaItems, { type: 'text', text }] };
  delete bounded.structuredContent;
  return bounded;
}
